# Is there room for a wallet UTxO-selection challenge in the Dijkstra era?

**The latest scores are in [RESULTS.md](RESULTS.md).** The go / no-go below is about the first prototype and is kept as it was.

A prototype to answer that question before a judge is built. `sim.py` has the rules, the validator and the
score, `ledger.py` the sizes and fees, `gen.py` the scenarios, made from `traffic.json`; `rules.py` has CIP-2's
two algorithms and simple rules; `run.py` scores them. What follows is about the first version, whose
scenarios were made otherwise; the docstring of `gen.py` says how they are made now.

    python3 run.py --n 4 --only cip2 1 2 3
    python3 run.py --n 4 --module mine:Strategy 1 2 3
    python3 run.py --n 4 --set chain=no --set failed=200000 --only cip2 1 2 3      what-if settings: gen.Settings
    python3 -m unittest test_sim test_gen test_payable                             or each in its own process

## Go / no-go, fixed on 2026-12-28 before any strategy beyond `rules.py` was run

**Go** only if, on seeds nobody tuned on, the best strategy of any kind

1. scores at least 8% lower than the best simple rule, and
2. beats it on each of 5 seeds.

A *simple rule* has no search or lookahead, at most three numeric parameters, and fits in about 40 lines
on top of the shared helpers. It counts whether it is in `rules.py` or found later. If simple rules hold
up, there is no race to run: the best one goes straight into the CIP.

## Where the numbers come from

- Wallets: the shapes (coins, asset kinds, policies, address count) of 153 staking wallets picked at random
  from those that sent one or two transactions in 360 mainnet blocks on 2026-12-28. `shapes.json` has
  rounded shapes only, no addresses, ids or token names.
- Payments: 605 plain wallet transactions of the same window: 88% pay one party, 19% of outputs carry
  tokens, mostly one kind, 35% go to an address without a stake part, 6% share a block with another
  transaction of the same wallet.
- Guesses: 15% of deposits go to the account (nobody can do that on mainnet yet), deposit rate, payment
  size relative to the wallet, wallets capped at 20,000 ADA per UTxO, and 1 ADA for a failed payment.
- Sizes: equal to the model of auto-research-challenge-builder#119 (3,000 random cases) and, with
  withdrawals and direct deposits, to the checker that agrees with cardano-node 12.0.1 (2,000 cases).
