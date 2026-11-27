[![make.fun](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/jmjuve/pump-fun-replay-sprint-20261127/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/jmjuve/pump-fun-replay-sprint-20261127/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)

# Surge Sniper — Pump.fun Replay Sprint

A paper-trading bot for the [Pump.fun Replay Sprint — Paper Bot, Real Ranking](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122) on [make.fun](https://make.fun). One strategy program, `main.ts` on Node 22: it trades 10 SOL of paper money on a 24-hour pump.fun replay, ranked on net PnL.

The bot buys only broad surges — price up ≥20% over 40 slots with ≥6 distinct buyers and ≥1 SOL net inflow, no whale dump in progress, creator still holding — stakes 0.08 SOL per coin, banks half at +20%, and lets the rest ride with a trailing stop. Small, diversified, quickly-exited: on the kit's dev window the same strategy at 0.03 SOL stake scores −0.053 SOL with 0.55% max drawdown over 92 round trips on 70 coins, against −0.50 SOL for the best house pilot.

See [STRATEGY.md](STRATEGY.md) for the full rules and the dev numbers.

Run it with `node main.ts` — no install, no network, no secrets. Paper money only.
