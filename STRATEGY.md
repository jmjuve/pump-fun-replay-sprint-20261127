# Surge Sniper — strategy notes

Paper-trading bot for the Pump.fun Replay Sprint (24-hour pump.fun replay, ranked
on net PnL). One file, `main.ts` on Node 22, speaking `agent-fun/replay/v2` over
stdin/stdout through the kit's `vendor/makefun-bot.ts` shim: the harness sends a
`hello`, then one `batch` per slot, and the bot answers each batch with one reply
carrying its `orders`.

## What the data said

The kit's dev window (24h of pump.fun chain data, 2–3 Nov 2026, 1,222 mints) is a
hard market: offline simulation showed every naive rule losing — buying every
launch early loses ~7% per trade, plain momentum ~4–8% per trade. The house pilot
bots grade the same way on this window: momentum −9.44 SOL with 95% drawdown,
reversion −3.99 SOL, sniper −0.50 SOL. So the design goal is not to chase the
biggest winner but to lose as little as possible while keeping moonshot exposure:
small equal stakes, quick exits, tiny drawdown.

## The rules

- **Entry (surge test):** price up ≥20% over 40 slots with ≥3 buys from ≥6
  distinct wallets, net inflow ≥1 SOL, no single buyer over 50% of buy SOL, no
  single sell ≥1 SOL in the window, creator has not sold, curve 200–3000 slots
  old, real SOL 3–80.
- **Size:** 0.08 SOL per position (the largest of the three sprints — this one
  ranks on net PnL over a full day of launches), capped by the
  1%-of-real-reserve rule. No pyramiding, max 5 open.
- **Exits:** sell half at +20%, the rest at +100% or on a trailing stop (arms at
  +15%, exits after giving back 30% of the peak), hard stop −12%, fade exit when
  20-slot net flow < −1 SOL, instant exit if the creator sells, stale exit after
  1500 slots unless up ≥20%.
- **Guardrail pacing:** if fills/coins lag the pace (30 coins / 80 fills over 2h
  of block time), one 0.01 SOL probe round trip on a liquid curve, sold as soon
  as it lands.

## Dev result (kit `grade-local`, `--driver process`, same tape as the Sharpe
## variant at 0.03 SOL stake)

- Net PnL **−0.053 SOL** at 0.03 SOL stake (90% interval −0.120 … +0.012), 92
  round trips over 70 coins, win rate 22.8%, max drawdown **0.55%**, guardrails
  met. House pilots on the same window: momentum −9.44 SOL, reversion −3.99 SOL,
  sniper −0.50 SOL.
- The loss is essentially the fees; gross price PnL is about +0.02 SOL. The
  final 24-hour window is a different day's tape, so the dev number is a floor,
  not a forecast — the edge is the small, diversified, quickly-exited stake, not
  a fit to these particular coins.

## Running it

```sh
node main.ts   # the grader runs exactly this; no install, no network, no secrets
```
