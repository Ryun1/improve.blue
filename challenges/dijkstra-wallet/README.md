# dijkstra-wallet

Find the cheapest way for an ordinary Cardano wallet to choose its UTxOs in the
Dijkstra era. A submission is a strategy in Rust: for each payment it picks the
inputs, the change, and what goes into or out of the wallet's account. The judge
plays it on thousands of wallets and adds up what they paid. Any strategy is
allowed, and the best score wins.

**Status: open.**

This README is for anyone who wants to know what is judged, why, and what is
known so far. To take part, follow [SUBMITTING.md](SUBMITTING.md); a coding agent
is handed [PROMPT.md](PROMPT.md). [RULES.md](RULES.md), [SCORING.md](SCORING.md),
[SAFETY.md](SAFETY.md) and [THREAT_MODEL.md](THREAT_MODEL.md) have the detail.

## Why

Wallets still choose UTxOs with ideas from
[CIP-2](https://cips.cardano.org/cip/CIP-0002), of 2020. It knows nothing of
native tokens, of the ada that must lie beside them, or of accounts. The Dijkstra
era, protocol version 12, changes the problem again: a wallet can pay out of its
account, take a part of what is there, and put change into it
([CIP-159](https://cips.cardano.org/cip/CIP-0159)).
[CPS-9](https://cips.cardano.org/cps/CPS-0009) asks for a successor to CIP-2.

**The results of this challenge go into that CIP.** So a record is worth more with
an explanation: which ideas matter, by how much, for which wallets. In the end the
best of them will be boiled down to a rule that a wallet team can write from one
page.

## The game

A wallet starts with its UTxOs and what is in its staking account. UTxOs and deposits
arrive, and 60 to 240 payments are asked for, one at a time. For each the strategy
answers with a transaction or with "cannot pay". Own change and deposits can be spent by the next transaction,
before anything confirms, as cardano-node allows. Nested transactions (CIP-118) are
not part of it. [RULES.md](RULES.md) has the rules, and [SCORING.md](SCORING.md)
the score: fees above the cheapest possible, the cost of sweeping up what is left,
and 1 ada for each payment not made. It also works out an example, from one payment to a score, and
says how to benchmark a strategy and read the result.

## Where the wallets come from

649 staking wallets and their payments, from 2,000 mainnet blocks of 19 to 29
December 2026, each wallet's last 60 transactions and what is in its staking account,
read through Koios's public API. Only rounded shapes, balances and shares are kept, with
no addresses or ids.
[lab/data/README.md](lab/data/README.md) says how each number was made, and
[lab/gen.py](lab/gen.py) how a game is made from them.

**What the data is biased towards:**

- active wallets: one is there because it paid somebody within ten days;
- 11 days over Christmas; one token, NIGHT, is in 30% of the paid outputs that carry
  tokens;
- exchange orders, counted as payments: 23% of the paid outputs go to scripts, and 34%
  of what arrives comes from script transactions;
- wallets with money: those with under 5 ada to spare, 3 in 10 of the small ones, cannot
  play and are left out.

**What is a guess**, because mainnet cannot show it yet or the data does not say:

- that a payment not made is worth 1 ada;
- that 15% of what arrives goes to the account;
- the length of a game, 60 to 240 payments;
- how the numbers are combined into a wallet's life: how income follows spending, which
  tokens arrive, which are sent. The docstring of `lab/gen.py` marks each such choice with
  a `*`.

Other values of the guesses are played in the what-if table ([SCORING.md](SCORING.md)).

## What is known so far

The lab's comparison of 2026-12-29, on 200 wallets of each class that nobody had tuned
on, in lovelace per payment:

| Strategy | Cost | Small | Medium | Large | Against one big UTxO |
|---|--:|--:|--:|--:|--:|
| Planner, the opening record | 8,225 | 5,311 | 9,114 | 10,250 | -5.9% (95%: -6.5 to -5.4) |
| **One big UTxO**, what scores are measured against | 8,741 | 5,564 | 9,795 | 10,864 | |
| Half and half: about half the ada in the account, the rest in up to 5 UTxOs | 13,205 | 12,145 | 14,840 | 12,632 | +51% |
| CIP-2 largest-first | 32,277 | 30,707 | 33,182 | 32,940 | +269% |
| CIP-2 random-improve | 76,394 | 26,959 | 78,933 | 123,291 | +774% |

CIP-2 was not made for tokens or accounts. Its two algorithms were extended for this,
so their numbers are ours, not its authors'. The last column compares the mean costs in
lovelace, as the lab does. The score compares class by class, which makes the planner's
-5.8% over twenty runs. The table was made before wallets started with their real account
balances; that changed little. [lab/RESULTS.md](lab/RESULTS.md) has more.

**On the final wallets, scored as entries are** (2026-12-31, 8 runs of 3,000 wallets,
[lab/known_rules.rs](lab/known_rules.rs)), largest-first scores 0.260, random-improve 0.127 and
half and half 0.630. The site shows the first two beside the record.

**The opening record is the planner, but scores are measured against one big UTxO.** So
the challenge opens at about 1.06, not 1.00, and nobody takes the first record by handing
in our own code. The rule is the yardstick because it is short and will not change.

**The opening record under other settings**, by the judge itself (`whatif --wallets 200 --seed 501`,
2026-12-30; lovelace per payment; the difference is averaged over the three classes, as in the score, and its
standard error is 0.2 to 1.3 points):

| Setting | Planner | One big UTxO | Difference | Largest-first | Random-improve |
|---|--:|--:|--:|--:|--:|
| `scored` | 8,098 | 8,610 | -6.0% | 31,634 | 76,124 |
| `chain=no` | 8,964 | 9,434 | -5.0% | 32,277 | 77,535 |
| `deposits_at_once=no` | 8,121 | 8,650 | -6.2% | 31,634 | 76,124 |
| `failed=0` | 7,903 | 8,566 | -8.6% | 30,436 | 74,540 |
| `failed=200000` | 8,045 | 8,575 | -6.2% | 30,676 | 74,857 |
| `failed=5000000` | 8,360 | 8,785 | -5.2% | 36,426 | 82,463 |
| `account_share=0` | 8,335 | 8,838 | -5.5% | 41,736 | 76,483 |
| `account_share=0.4` | 7,789 | 8,262 | -5.7% | 26,125 | 75,893 |
| `payee_accounts=yes` | 8,066 | 8,569 | -5.9% | 31,657 | 76,306 |
| `kinds=none` | 4,011 | 4,120 | -2.7% | 28,721 | 38,738 |
| `kinds=many` | 11,873 | 12,991 | -8.3% | 52,121 | 135,155 |
| `ada=low` | 8,406 | 9,218 | -8.8% | 50,332 | 81,823 |
| `length=10,60` | 11,361 | 11,894 | -5.5% | 34,459 | 67,701 |
| `length=240,480` | 7,385 | 7,809 | -5.4% | 32,675 | 86,652 |

[SCORING.md](SCORING.md) says what the settings are.

**The room is probably in tokens.** In wallets without tokens the planner is only 2.7%
ahead of the simple rule; in wallets with 40 kinds or more, 8.3%. A UTxO that is spent for
one kind must write out all the others that lay in it again, and a UTxO for each kind
locks ada and has to be swept.

**And in wallets with little ada.** In the quarter of each class that starts with the
least, the planner is 8.8% ahead, against 6.0% in all. How much ada a wallet has is not
in the score, because fees do not depend on it, but there much of it is locked beside
tokens, and a payment takes more of what is left.

**A hint from the review:** kinds of one policy that were never sent are about equally likely
to be sent. A planner that knows this gains about 0.3%.

**What the parts of one big UTxO are worth.** Each line changes one thing; the cost
is against the rule as it is, by the mean in lovelace, on the same 1,500 wallets
(`whatif --seed 41 --wallets 500`, before the score compared class by class;
standard errors from 0.03 to 3 points, larger for larger differences):

| Change | Cost |
|---|--:|
| Token change never cut into several outputs, sent kinds apart from the rest | +6.2% |
| All tokens back in one output | +38% |
| Every kind in an output of its own | +62% |
| Kinds that were sent before are treated like the others | +9.4% |
| Spare ada goes to the account only if it is under 1 ada, else into a UTxO | +6.0% |
| Spare ada always goes to the account | +23% |
| Pay from the largest ada-only UTxO, not the smallest that is enough | +6.9% |
| Do not prefer a UTxO on a key that signs anyway | +0.4% |
| Make an ada-only UTxO from 1 ada on, not from 3 | -0.3% |
| From 20 ada on | +2.5% |

**What has been tried and did not help:**

- keeping several ada-only UTxOs ready, as half and half does. It was the best simple rule
  on the first prototype, but not on wallets like mainnet's: there one is enough;
- the planner boiled down to a rule without search, with three numbers: 41% worse than one
  big UTxO, though it was not tuned for these wallets (`lab/distilled.py`);
- planning for the end of the game. Nobody knows when it comes. The planner once took 240
  payments for the longest, and cost 40% more than the simple rule in games that went on.

## The judge

`judge/` is Rust. `core` makes the wallets, checks every transaction and keeps the score;
`host` compiles an entry to WebAssembly and runs it without files, clock or network, on a
budget of instructions; `strategies` has the reference and CIP-2's rules; `wallet` is all that
an entry sees. `oracle` is a second checker, in Python, written without looking at the first.

`setup.sh` puts five programs in `judge/bin/`: `cbuild`, `verify`, `bench`, and for trying
things out `play` and `whatif`. Its tests: `cargo test --release` in `judge/`, which also builds
the twelve entries of `preflight/broken/` and checks why each is refused. `judge/baseline-tests/`
has the tests of `baseline/`, which CI does not run: run `cargo test --release` there after changing
the planner, one big UTxO or their limits.

`lab/` is the prototype in Python that all this came from. It is slower and is not needed to
take part.
