// Polar Night SOL hourly bot: trend + momentum, volatility-scaled, cash-aware.
// Long only, deterministic. Designed to generalize to an unseen 3-day window:
// sit in cash when nothing trends, concentrate on risk-adjusted momentum leaders,
// size by ATR so wild memecoins get small tickets, exit on trend break / ATR stop / time.
import { BPS, runBars, type Bar, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const FAST = 9;
const SLOW = 24;
const ATR_N = 14;
const MAX_POS = 4;
const MAX_SLIPPAGE_BPS = 250;
const COOLDOWN_BARS = 6;
const MAX_HOLD_BARS = 48;
const DRAWDOWN_HALT = 0.88; // halt new entries if equity falls 12% from peak

interface SymState {
  closes: number[];
  highs: number[];
  lows: number[];
  fast: number | null;
  slow: number | null;
  atr: number | null;
  prevClose: number | null;
  trSum: number;
  trCount: number;
  lastBarSeq: number;
}
interface HeldInfo {
  entryClose: number;
  entrySeq: number;
  atrAtEntry: number;
  highWater: number;
}

const syms = new Map<string, SymState>();
const heldInfo = new Map<string, HeldInfo>();
const cooldownUntil = new Map<string, number>();
let peakEquity = 0n;
let halted = false;
let tradeCount = 0;
let lastProbeSeq = -100;

function getSym(symbol: string): SymState {
  let s = syms.get(symbol);
  if (!s) {
    s = { closes: [], highs: [], lows: [], fast: null, slow: null, atr: null, prevClose: null, trSum: 0, trCount: 0, lastBarSeq: -1 };
    syms.set(symbol, s);
  }
  return s;
}

function pushBar(bar: Bar, seq: number): void {
  const s = getSym(bar.symbol);
  const c = Number(bar.c);
  const h = Number(bar.h);
  const l = Number(bar.l);
  if (!(c > 0)) return;
  s.closes.push(c);
  s.highs.push(h);
  s.lows.push(l);
  if (s.closes.length > 200) { s.closes.shift(); s.highs.shift(); s.lows.shift(); }
  s.lastBarSeq = seq;
  // EMA step
  const kF = 2 / (FAST + 1);
  const kS = 2 / (SLOW + 1);
  s.fast = s.fast === null ? c : s.fast + kF * (c - s.fast);
  s.slow = s.slow === null ? c : s.slow + kS * (c - s.slow);
  // ATR: Wilder-ish smoothing via running mean after seeding
  const tr = s.prevClose === null ? Math.max(h - l, 0) : Math.max(h - l, Math.abs(h - s.prevClose), Math.abs(l - s.prevClose));
  if (s.atr === null) {
    s.trSum += tr; s.trCount += 1;
    if (s.trCount >= ATR_N) s.atr = s.trSum / ATR_N;
  } else {
    s.atr = (s.atr * (ATR_N - 1) + tr) / ATR_N;
  }
  s.prevClose = c;
  const hi = heldInfo.get(bar.symbol);
  if (hi && c > hi.highWater) hi.highWater = c;
}

function retN(s: SymState, n: number): number | null {
  if (s.closes.length <= n) return null;
  const now = s.closes[s.closes.length - 1]!;
  const then = s.closes[s.closes.length - 1 - n]!;
  if (!(then > 0)) return null;
  return now / then - 1;
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) pushBar(bar, batch.seq);
    if (state.warmingUp) return [];
    if (state.equity > peakEquity) peakEquity = state.equity;
    if (peakEquity > 0n && state.equity * 100n < peakEquity * BigInt(Math.round(DRAWDOWN_HALT * 100))) halted = true;

    const { caps, fees } = state.hello;
    const minNotional = BigInt(fees.min_notional_quote_units);
    const orders: (SellInput | BuyInput)[] = [];

    // --- Exits first ---
    for (const { symbol } of state.hello.symbols) {
      const held = state.positions.get(symbol);
      if (!held) continue;
      const s = syms.get(symbol);
      if (!s || s.closes.length === 0) continue;
      const info = heldInfo.get(symbol);
      const close = s.closes[s.closes.length - 1]!;
      const atr = s.atr ?? close * 0.03;
      let exit = false;
      let reason = '';
      if (info) {
        if (close <= info.entryClose - 2.5 * info.atrAtEntry) { exit = true; reason = 'atr-stop'; }
        else if (close >= info.entryClose + 6.0 * info.atrAtEntry) { exit = true; reason = 'atr-take'; }
        else if (info.highWater > info.entryClose && close <= info.highWater - 3.0 * atr) { exit = true; reason = 'trail'; }
        if (batch.seq - info.entrySeq >= MAX_HOLD_BARS) { exit = true; reason = 'time'; }
      }
      if (s.fast !== null && s.slow !== null && s.fast < s.slow) { exit = true; reason = 'trend-break'; }
      if (exit) {
        if (orders.length < caps.max_orders_per_bar) {
          orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          heldInfo.delete(symbol);
          cooldownUntil.set(symbol, batch.seq + COOLDOWN_BARS);
          tradeCount += 1;
          void reason;
        }
      }
    }

    if (halted) return orders;

    // --- Entries: risk-adjusted momentum among trending symbols ---
    // Count pending buys (heldInfo) as well as filled positions, so a burst of
    // signals across consecutive bars cannot overshoot MAX_POS before fills land.
    const pendingCount = [...heldInfo.keys()].filter((s) => !state.positions.has(s)).length;
    const openCount = state.positions.size + pendingCount;
    const room = MAX_POS - openCount;
    if (room <= 0) return orders;

    interface Cand { symbol: string; score: number; atrPct: number; ret24: number; close: number; atr: number }
    const cands: Cand[] = [];
    for (const { symbol } of state.hello.symbols) {
      if (state.positions.has(symbol)) continue;
      if (heldInfo.has(symbol)) continue;
      const cd = cooldownUntil.get(symbol) ?? -1;
      if (batch.seq < cd) continue;
      const s = syms.get(symbol);
      if (!s || s.fast === null || s.slow === null || s.atr === null || s.closes.length < 25) continue;
      const close = s.closes[s.closes.length - 1]!;
      const r24 = retN(s, 24);
      if (r24 === null) continue;
      const atrPct = s.atr / close;
      if (!(s.fast > s.slow)) continue;
      if (!(close > s.slow)) continue;
      if (!(r24 > 0)) continue;
      if (atrPct < 0.002 || atrPct > 0.08) continue;
      const score = r24 / atrPct;
      cands.push({ symbol, score, atrPct, ret24: r24, close, atr: s.atr });
    }
    cands.sort((a, b) => (b.score - a.score) || (a.symbol < b.symbol ? -1 : 1));

    let cash = state.cash;
    const cashFloor = (state.equity * 15n) / 100n;
    const byWeightCap = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
    let bought = 0;
    for (const cand of cands) {
      if (bought >= room || orders.length >= caps.max_orders_per_bar) break;
      // volatility-scaled sizing: calmer symbols get up to ~20%, wild ones shrink
      let volScale = 0.03 / cand.atrPct;
      if (volScale > 1.4) volScale = 1.4;
      if (volScale < 0.35) volScale = 0.35;
      let slice = (state.equity * BigInt(Math.round(0.17 * volScale * 1000))) / 1000n;
      if (slice > byWeightCap) slice = byWeightCap;
      const spendable = cash > cashFloor ? cash - cashFloor : 0n;
      if (slice > spendable) slice = spendable;
      if (slice < minNotional) continue;
      // Liquidity guard: skip pools where this ticket would pay >~150bps impact.
      const impact = state.impactBps(cand.symbol, slice);
      if (impact !== null && impact > 150n) continue;
      orders.push({ side: 'buy', symbol: cand.symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS });
      heldInfo.set(cand.symbol, { entryClose: cand.close, entrySeq: batch.seq, atrAtEntry: cand.atr, highWater: cand.close });
      cash -= slice;
      bought += 1;
      tradeCount += 1;
    }

    // --- Pacing probe: ensure >=8 trades over a 72-bar window without forcing big bets ---
    // Expected trades by now: roughly seq/9. If well behind and flat, take a tiny probe
    // in the least-volatile symbol with non-terrible 6-bar momentum.
    if (bought === 0 && orders.length === 0 && batch.seq >= 30 && batch.seq - lastProbeSeq >= 18) {
      const expected = Math.floor(batch.seq / 9);
      if (tradeCount < expected && state.positions.size === 0) {
        let best: Cand | null = null;
        for (const { symbol } of state.hello.symbols) {
          if (state.positions.has(symbol)) continue;
          const s = syms.get(symbol);
          if (!s || s.atr === null || s.closes.length < 8) continue;
          const r6 = retN(s, 6);
          if (r6 === null || r6 < -0.03) continue;
          const close = s.closes[s.closes.length - 1]!;
          const atrPct = s.atr / close;
          if (atrPct > 0.08) continue;
          const cand: Cand = { symbol, score: r6 / Math.max(atrPct, 0.001), atrPct, ret24: r6, close, atr: s.atr };
          if (!best || cand.score > best.score) best = cand;
        }
        if (best) {
          let slice = (state.equity * 5n) / 100n;
          if (slice > byWeightCap) slice = byWeightCap;
          const spendable = cash > cashFloor ? cash - cashFloor : cash;
          if (slice > spendable) slice = spendable;
          if (slice >= minNotional) {
            orders.push({ side: 'buy', symbol: best.symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS });
            heldInfo.set(best.symbol, { entryClose: best.close, entrySeq: batch.seq, atrAtEntry: best.atr, highWater: best.close });
            tradeCount += 1;
            lastProbeSeq = batch.seq;
          }
        }
      }
    }

    return orders;
  },
});
