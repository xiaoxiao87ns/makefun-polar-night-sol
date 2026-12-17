# Candidate strategies compared

All numbers below are local replays on the published dev window
(`solana-bars-1h-01-dev`, 136 hourly bars, 7 symbols) using the kit's
`grade-local --driver process --worktree`. The final window is 3 unseen UTC
days after the deadline, so candidates were judged on regime behavior
(falling dev window here) and on whether they can plausibly beat buy-and-hold
in a rising window too, not on dev PnL alone.

## Candidate A: Buy-and-hold baseline (house baseline)

Equal slice of all 7 symbols on the first tradable bar, never trades again.

- Dev replay: net PnL **-869.34 USDC**, 7 trades, max drawdown 10.92%, exposure 0.99.
- Verdict: this is the bar an entry must beat to place for a prize. It wins any
  strong rising window by construction (fully invested, diversified), but it
  rides a falling window all the way down and makes only 7 trades, below the
  8-trade minimum. Rejected as our strategy; kept as the reference hurdle.

## Candidate B: Pure cross-sectional momentum (house baseline style)

Hold the top 3 symbols by trailing 24-bar return, rebalance every 24 bars.

- Dev replay: net PnL **-268.23 USDC**, 19 trades, max drawdown 5.66%, exposure 0.60.
- Verdict: rotation helps versus buy-and-hold in a falling window, but it is
  always ~60% invested in whatever led last day, including into reversals, and
  its equal sizing ignores volatility, so the wildest memecoin gets the same
  ticket as SOL. The shipped bot keeps the momentum ranking idea but adds a
  trend filter, volatility sizing, and cash sitting.

## Candidate C: EMA-cross only (house baseline style)

Buy EMA(8)/EMA(21) crosses up, exit on crosses down, +50% ROI or -20% stop.

- Dev replay: net PnL **-173.04 USDC**, 28 trades, max drawdown 2.51%, exposure 0.25.
- Verdict: best of the baselines on the falling dev window because low exposure
  is rewarded when everything drifts down. But crosses alone chase late entries
  in choppy hourly data and the fixed -20% stop is slow for hourly memecoin bars.
  The shipped bot borrows its discipline (trend-break exit, low exposure when
  nothing trends) but replaces the cross trigger with trend + momentum ranking
  and ATR-based stops.

## Candidate D: Shipped — trend filter + risk-adjusted momentum + volatility sizing

Trend filter (EMA9 > EMA24, close > EMA24, positive 24-bar return), ranking by
return/ATR%, ATR-scaled sizing capped at the 25% weight cap with a cash floor,
ATR stop/take/trailing exits, trend-break and time exits, cooldown, drawdown
halt, impact guard, and small pacing probes to reach the 8-trade minimum.

- Dev replay (shipped parameters): net PnL **-247.51 USDC**, 21 trades over
  5 symbols, max drawdown 3.31%, exposure 0.29, fees 48.45 USDC.
  An earlier tighter-exit variant scored -240.88 USDC at exposure 0.21; the
  shipped wider trailing exits and larger tickets cost ~7 USDC on this falling
  window but keep far more upside participation in a rising window, which is
  the regime where buy-and-hold is hardest to beat.
- Smoke test: synthetic hello/batch/done stream run twice produced identical
  replies (40 replies, valid orders, byte-identical output).
- Why this one: in falling windows it beats buy-and-hold by sitting in cash and
  stopping out (-248 vs -869 on dev); in rising windows the trend filter keeps
  it invested in the leaders at up to ~68% total exposure with trailing exits
  that let winners run, giving it a plausible path to beat a diversified
  buy-and-hold. Parameters are round, structural choices (EMA spans, ATR
  multiples, position caps) rather than dev-fitted values.
