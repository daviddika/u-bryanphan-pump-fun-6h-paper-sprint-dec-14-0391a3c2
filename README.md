# u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/daviddika/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/daviddika/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)

A risk-managed ensemble paper-trading bot for the Pump.fun 6H Paper Sprint (Dec 14) on make.fun. It trades 10 SOL of paper money only across three small sleeves, preferring to finish near cash over chasing a vertical curve into a dump.

## How it trades

The harness sends a hello, then one batch of chain events per slot; the bot answers each batch with its orders. The vendored shim in vendor/makefun-bot.ts owns that wire; strategy.ts holds every trading decision.

Three sleeves share rug filters — no coin whose creator has sold, whose creator bought more than 2.5 SOL of their own launch, or where lifetime sell volume already rivals buy volume:

- **Reserve climb** (main risk): real SOL reserve 40–85 SOL with at least 5 distinct non-creator buyers gets a 0.5 SOL ticket, capped by the harness order limit. Exits: +15% take profit, −20% stop, 600-slot limit stretching while up 25% or more, immediate exit on a creator sell or one sell eating 30% of the reserve.
- **Crowd momentum** (small, selective): 40–1,200 slots old, 45+ distinct buyers, 70+ trades, sells at most a quarter of buys, 8+ SOL reserve, price 1.15–2.2x creation, 1.5 SOL fresh buys from 12+ wallets in 120 slots. Tickets 0.05 SOL, or 0.08 when every signal is loud. Exits: +35% / −18%, trailing stop armed at +50%, stale and max-hold limits.
- **Sweep** (breadth for the 20-coin bar): coins 40 slots or younger with 3+ SOL reserve, 5+ buyers and buy volume at least 1.5x sell volume get one 0.02 SOL ticket with a fast +12% / −18% / 15-slot exit, capped at 25 trips and 3 open.

A probe backstop watches the pace toward 20 round-tripped coins. Global guards cap total cost exposure at 5 SOL, halve new risk under 9.7 SOL paper equity, and stop real trades under 9.45 SOL. No coin is re-entered and no order is split.

## Determinism

No clock, randomness, network, or environment reads: orders are a pure function of the replay stream, so two runs produce byte-identical action logs.

## Run it

```sh
node main.ts
```

## License

MIT — see [LICENSE](LICENSE).
