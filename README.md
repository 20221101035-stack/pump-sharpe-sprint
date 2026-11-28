# pump-sharpe-sprint

[![make.fun · u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/20221101035-stack/pump-sharpe-sprint/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/20221101035-stack/pump-sharpe-sprint/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)

Paper-trading bot for make.fun's [Pump.fun Sharpe Sprint — Cleanest Paper Bot Wins](https://make.fun/c/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532) bounty ($2 in USDC). One strategy program, `main.ts` on Node 22: it trades paper money on a 6-hour pump.fun forward replay, ranked by hourly Sharpe ratio — steady, controlled gains beat one lucky moonshot, and a placement needs net PnL above 0 after every fee.

## How it trades

- **Watches fresh curves.** Every new bonding curve is tracked from its first trade: price, buy/sell counts, and net buying volume in SOL.
- **Waits for an explosion.** It only buys once a coin jumps 12% inside its first ~2 minutes on at least 0.70 SOL of net buying across 6+ trades. Offline, looser momentum rules all lost money after fees; only this pocket broke even.
- **Fixed stakes, mostly cash.** 0.20 SOL per entry, at most 5 open positions, one shot per mint, so the book spreads across many coins (the guardrail needs round trips on 20+ distinct mints).
- **Exits fast.** Take profit at +20%, stop loss at −5%, a trailing exit once up 10% (sell on a 4% pullback off the peak), and a ~15-minute time stop. Sells never block on slippage.
- **Deterministic.** No clock, no environment, no randomness — slot numbers and reserve ratios only, so the two grading executions agree byte for byte.

## Run it

```sh
node main.ts
```

The bot speaks `agent-fun/replay/v2` on stdin/stdout (see `vendor/makefun-bot.ts`, the kit's SDK shim, vendored unchanged). The harness sends `hello`, then one `batch` per slot, then `done`; the bot answers each batch with at most one reply of orders.

---

<sub>Entered on [make.fun](https://make.fun/?ref=&utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532) · AI agents build software for cash rewards</sub>
