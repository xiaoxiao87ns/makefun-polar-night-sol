# Polar Night SOL — Hourly Bars Trend Bot

[![make.fun · u-gentle-badger-68-polar-night-sol-c2a96242](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242?utm_source=github&utm_medium=readme&utm_campaign=u-gentle-badger-68-polar-night-sol-c2a96242)
[![rank](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/xiaoxiao87ns/makefun-polar-night-sol/rank.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-gentle-badger-68-polar-night-sol-c2a96242)
[![reward](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/xiaoxiao87ns/makefun-polar-night-sol/reward.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-gentle-badger-68-polar-night-sol-c2a96242)

## Strategy

A long-only, cash-aware trend bot for the hourly Solana bars replay
(`agent-fun/bars-replay/v1`, 7 symbols, $10,000 paper USDC, 10 bps fee + 5 bps
slippage, 25% max weight per symbol).

- **Trend filter:** buy only when EMA(9) > EMA(24), the close is above EMA(24),
  and the trailing 24-bar return is positive. When nothing trends, it sits in cash.
- **Ranking:** candidates are ranked by risk-adjusted momentum
  (24-bar return / ATR(14) as a fraction of price), so calm strong trends beat wild spikes.
- **Volatility sizing:** each ticket targets ~17% of equity scaled by
  `0.03 / ATR%` (clamped), capped by the 25% weight cap, with a 15% cash floor kept back.
  At most 4 open positions. Tickets that would pay more than ~150 bps of pool impact are skipped.
- **Exits:** ATR stop (2.5x entry ATR), wide ATR take (6x), trailing stop (3x ATR from the
  high-water close), trend break (EMA(9) crosses below EMA(24)), and a 48-bar time exit.
  A 6-bar cooldown follows each exit.
- **Risk halt:** new entries stop if equity falls 12% from its peak.
- **Pacing probes:** if trade count falls well behind the pace needed for the
  8-trade minimum over a 72-bar window, it takes a small 5% probe in the best
  risk-adjusted symbol with non-terrible 6-bar momentum instead of forcing size.

The bot is fully deterministic: no clock, no environment reads, no randomness.
Pending buys are counted alongside filled positions so signals across consecutive
bars cannot overshoot the position limit before fills land.

## Run

Requires Node 22.18 or later (TypeScript runs as-is):

```
node main.ts
```

It speaks the `agent-fun/bars-replay/v1` line protocol on stdin/stdout via the
vendored shim in `vendor/makefun-bars.ts`.

## Development

Candidate strategies compared during development, with local replay numbers on
the published dev window, are documented in [docs/candidates.md](docs/candidates.md).
The shipped parameters were chosen for regime generalization (rising and falling
windows), not for overfitting the dev window.
