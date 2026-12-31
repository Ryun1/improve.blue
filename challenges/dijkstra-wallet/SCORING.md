# How dijkstra-wallet is scored

One number decides, `cost_ratio`: how much one big UTxO, a simple rule, costs
the wallets of a run, over what your entry costs the same wallets. Higher is
better. One big UTxO scores 1.00, and the planner that opens the challenge about
1.06, which means that it costs about 6% less.

- [The formula](#the-formula), [what a byte costs](#what-a-byte-costs) and
  [a worked example](#a-worked-example), from one payment to a score
- [A run](#a-run): which wallets are played, and what is the same each time
- [Reading the result](#reading-the-result): every number that a run prints
- [Benchmarking your own work](#benchmarking-your-own-work): which command to use
  when, and how much of a difference is [luck](#luck)
- [The bar](#the-bar), and [from pull request to record](#from-pull-request-to-record)

## The formula

```text
cost(wallet)  = sum of (fee - cheapest possible fee) + sweep + 1 ada for each payment not made
cost(class)   = sum of cost(wallet) / sum of payments asked for
part(class)   = cost(class) of the entry / cost(class) of one big UTxO
cost_ratio    = 1 / mean of part(small), part(medium), part(large)
```

- **The cheapest possible fee** of a payment is that of the same payment with
  one input, one signature, no change, no withdrawal and no deposit. Nobody can
  go below it, so only what is above it counts.
- **The sweep** is what it would cost to gather what is left at the end: 44
  lovelace × (37 for each UTxO + 101 for each key among them + 139 if the account
  is not empty). It is there so that a wallet cannot save fees by leaving a mess
  behind.
- **1 ada for a payment not made** is a guess at what a failed payment is worth to
  its owner. That is as much as some 120 payments that are made, so paying badly
  nearly always beats not paying. The strategies that we know fail very few: the
  planner about 1 in 10,000.
- **The classes** are set by the UTxOs that a wallet starts with: small 1 to 5,
  medium 6 to 30, large 31 or more. **Each counts a third**: 3% saved in one
  class alone is worth 1%, whichever class it is. That is why the entry is compared with
  one big UTxO class by class. A large wallet's payment costs about twice a small one's, so
  comparing the means in lovelace would have counted small wallets 22% and large ones 41%.

Lower fees are what the score is about. Privacy and the ada that is locked beside
tokens are not in it.

**How much ada a wallet has is not in it either**, because a fee depends on how long a
transaction is, not on how much it moves. But it matters to a strategy: with little ada,
much of it is locked beside tokens, and payments take more of what is left. So the score's
file shows the cost by the ada that wallets start with, in UTxOs and in the account, and the what-if table has a row
for the poorest quarter.

## What a byte costs

A fee is 155,381 lovelace + 44 for each byte of the transaction. Nobody can avoid
the first part, so **the score counts bytes**: those that your choices add to the
shortest transaction that makes the payment.

| What you add to a payment | Bytes | Lovelace |
|---|--:|--:|
| Another input, on a key that signs already | 36 | 1,584 |
| Another input, on another key | 137 | 6,028 |
| Change in a new UTxO, without tokens | 65 | 2,860 |
| Change into the account | 39 | 1,716 |
| A withdrawal from the account, its signature included | 139 | 6,116 |
| A first kind of token in a change output | about 47 | about 2,070 |
| Each further kind there, of another policy | about 45 | about 1,980 |
| Each further kind there, of the same policy | about 14 | about 620 |

The first input and its signature are free, since the cheapest possible
transaction has them too. An amount from about 4,295 ada on takes 4 bytes more. The rows for
tokens are for names of 8 bytes and quantities from 65,536 to about 4.3 thousand
million; others differ by a few bytes. `wallet::ledger` has the exact sizes.

**What is cheapest now need not be cheapest later.** Change into the account is
1,144 lovelace cheaper than a new UTxO, but taking it out again costs 6,116, once,
however many deposits it gathers. A new UTxO can be the free first input of a
later payment. The game is long enough for such choices to come back, and that is
what is being measured.

## A worked example

The second small wallet of `bench` with seed 1 starts with three UTxOs on one key:
1.72 ada, and two that hold a kind of token each, with 1.31 and 11.38 ada. Its account
is empty.

**One payment.** It is asked to pay 4.688851 ada. The cheapest possible
transaction is 218 bytes long and costs 164,973 lovelace. The two strategies
answer:

| | Planner | One big UTxO |
|---|--:|--:|
| Inputs | the 11.38 ada UTxO | the 11.38 and the 1.72 ada UTxOs |
| Change | the token with 1.16 ada; 5.35 ada | the token with 1.16 ada; 7.07 ada |
| Size, in bytes | 393 | 429 |
| Fee | 172,673 | 174,257 |
| − cheapest possible fee | 164,973 | 164,973 |
| **= what counts** | **7,700** | **9,284** |

To see the planner's whole game, compile `baseline/` as [PROMPT.md](PROMPT.md) says and
run `judge/bin/play --class small --name bench:1:1 --entry FILE --transcript game.jsonl`;
`--entry reference` plays one big UTxO.

The planner's 7,700 is 4,840 for the change output with the token and 2,860 for the
other one. One big UTxO pays 1,584 more, for its second input.

**The whole wallet.** 109 payments are asked for, and both make all of them. At
the end each has two UTxOs on one key and something in the account, so each pays
44 × (2 × 37 + 101 + 139) = 13,816 for the sweep.

| Lovelace | Planner | One big UTxO |
|---|--:|--:|
| Fees above the cheapest possible | 579,205 | 605,000 |
| Sweep | 13,816 | 13,816 |
| Payments not made | 0 | 0 |
| **Cost of the wallet** | **593,021** | **618,816** |
| For each payment | 5,441 | 5,677 |

**The whole run.** The costs of a class's 1,000 wallets are added up and divided by all
their payments, so a wallet with more payments weighs more. These are from the first run
of the baseline, the first line of [`results.jsonl`](results.jsonl):

| Lovelace per payment | Planner | One big UTxO | Part |
|---|--:|--:|--:|
| Small | 5,330 | 5,587 | 0.9540 |
| Medium | 8,850 | 9,561 | 0.9257 |
| Large | 9,942 | 10,514 | 0.9457 |
| **Mean of the parts** | | | **0.9418** |

`cost_ratio` = 1 / 0.9418 = **1.0618**.

**What 1% takes.** The planner's cost there is 8,041 lovelace per payment, so the
first record had to save about 80, which is less than 2 bytes. One input fewer in every 20
payments would do. Each record after it has a little less to save, and it is harder to find.

## A run

1. **Your entry is built**, and only then is the run's seed drawn. So nothing in an entry can
   depend on it.
2. **Verify** plays 185 wallets: 5 odd ones, the same each time (one UTxO;
   tokens in every UTxO; 500 UTxOs; a payment of nearly everything; an account and
   no UTxO), and 60 fresh ones of each class. One invalid transaction rejects the
   entry. Costs are not looked at.
3. **Bench** makes 1,000 other wallets of each class from the seed and plays all 3,000
   with your entry and with one big UTxO. Both get the same
   starting UTxOs, arrivals and payments, in the same order.
4. **The costs** are put together as above. A run has about 450,000 payments.

The wallets are drawn from what 649 real ones looked like and did
([README.md](README.md)). Each has 60 to 240 payments. Each starts with a new value of your
type, so nothing is carried from one to the next.

**The same entry and seed give the same score on every machine.** A run counts
instructions, not time, so a slow or busy computer changes nothing but how long you wait. An
instruction is a WebAssembly instruction. A few cost more:
10 for a division, a remainder, a square root or a call of `memory.copy` or
`memory.fill`, which cost 1 more for each byte; 255 to ask for more memory.
**Instructions are a limit, not a part of the score**: an entry that uses 900 million for
a wallet and one that uses 9 million score the same if they choose the same.

## Wallets that an entry fails in

An invalid transaction, a panic, a garbled reply, or running out of instructions or
memory rejects the entry in verify. In the score it **forfeits the wallet**: all of
that wallet's payments, those before it too, count as not made, 1 ada each. One
such wallet of 3,000 makes `cost_ratio` 3% (large) to 7% (small) worse, and `forfeited` counts them.

The score does not reject, because the record is scored beside every challenger. If
a record that fails now and then ended the run, nobody could be compared with it.

## Reading the result

`cb score` writes these to `score.json`, under `metrics`, and every run of a landed entry is in
[`results.jsonl`](results.jsonl). Only `cost_ratio` is ranked. The examples are
from the same run of the baseline as above.

| Metric | Example | What it is |
|---|--:|---|
| `cost_ratio` | 1.0618 | **The score** |
| `cost` | 8,041 | The entry's cost, in lovelace per payment: the mean of the three classes |
| `cost_reference` | 8,554 | The same for one big UTxO |
| `cost_small`, `cost_medium`, `cost_large` | 5,330, 8,850, 9,942 | The entry's cost by class |
| `cost_ratio_small`, `_medium`, `_large` | 1.048, 1.080, 1.057 | One big UTxO's cost over it. `cost_ratio` is made of these |
| `cost_fees` | 7,454 | Part of `cost`: fees above the cheapest possible |
| `cost_sweep` | 493 | Part of `cost`: the sweep |
| `cost_failed` | 94 | Part of `cost`: payments not made. The three add up to `cost` |
| `failed`, `payments` | 42, 448,430 | How many payments were not made, of how many |
| `forfeited` | 0 | The wallets that the entry failed in. Anything but 0 is a bug to find first |
| `cost_ada_under_100`, `_100_to_1k`, `_1k_to_100k`, `_over_100k` | 6,899, 8,833, 8,143, 7,736 | The entry's cost by the ada that a wallet starts with, its account included, all classes together |
| `cost_ratio_ada_under_100` and so on | 1.109, 1.075, 1.043, 1.051 | One big UTxO's cost over it |
| `wallets_ada_under_100` and so on | 519, 808, 1,076, 597 | How many wallets that is |
| `locked_ada` | 44.7 | Ada that the wallet's UTxOs must hold by the ledger's minimums, on average |
| `utxos` | 28.7 | How many UTxOs it has, on average |
| `instructions_max`, `instructions_mean` | 767 million, 280 million | What the entry used for a wallet, of 1,000 million |
| `memory_max` | 5,046,272 | The most memory for a wallet, in bytes, of 256 MiB |
| `wasm_bytes` | 511,931 | The size of the compiled entry |

- **`cost_reference` / `cost` is not quite `cost_ratio`** (1.064 here), because those two are means in
  lovelace and the score compares class by class.
- **Do not compare `cost` between runs.** It moves with the wallets that were drawn;
  `cost_ratio` moves much less, because one big UTxO played the same ones.
- **The ada on the site is the score in other words**: 8.551 / `cost_ratio`, in ada for 1,000
  payments. 8,551 lovelace a payment is what one big UTxO cost on average over the first eight runs
  on `main`. It is fixed, so the ada moves only with the score. It is not a run's `cost`, and the
  cheapest possible fees come on top.
- **Where to look for savings:** 93% of the planner's cost is fees, 6% the sweep and 1% payments not
  made.

## Benchmarking your own work

[PROMPT.md](PROMPT.md) says how to set up and compile. These are run in this directory, but for
`cb score`, which is run at the root of the clone.

| To find out | Use | Wallets |
|---|---|---|
| Whether an idea is worth anything | `judge/bin/whatif --only scored --wallets 200 --seed 1` | 600, the same each time |
| Whether it holds beyond the simulator | `judge/bin/whatif --wallets 200 --seed 1` | 600 for each of 14 settings |
| What it did, payment by payment | `judge/bin/play` | one |
| The score, on wallets that stay the same | `CB_SEED=1 ./bench/run` | 3,000, the same each time |
| The score, as the workflows measure it | `cb score dijkstra-wallet` | 3,000, new each time |
| **Whether it beats the record** | `cb score dijkstra-wallet --against-record` | 3,000, new each time, played by both |

`whatif` takes `--entry` and the compiled file; without it, it plays `.bin/entry.wasm`, as
`bench/run` always does. Seed 1 of the one is not seed 1 of the other: they play different wallets.

**The quick one**, for the baseline:

```text
lovelace per payment     entry    against one big   one big   largest    random
scored                    8108     -5.6% (se 0.4)      8599     31787     74799
```

- `entry`, `one big`, `largest` and `random` are the costs of your entry, of one big UTxO and
  of CIP-2's two algorithms.
- `-5.6%` is the mean of the three parts, less 1. The score is 1 / (1 - 0.056) = 1.059.
- `se 0.4` is the standard error, in points: with other wallets the difference would mostly lie
  within twice that, here between -4.8% and -6.4%. Four times the wallets halve it.

**How to compare two versions.** Play both on the same seed, so that both get the same
wallets, and compare the two differences. Much of the luck is then the same for both and
drops out. Repeat it on a few seeds: a change that helps on one
and hurts on the next is noise. Keep some seeds that you never tune on, and
look at them last.

**`paired.ratio` is what decides.** `--against-record` plays your entry and the record on the same
wallets and writes your `cost_ratio` over the record's to `score.json`. Do not
compare your `cost_ratio` with the record's published one: that was measured on other wallets.

## Luck

A run's wallets are a draw, and `cost_ratio` moves with it: over twenty runs of
3,000 wallets the planner's had a mean of 1.061 and a standard deviation of 0.22%. What decides a record is
the ratio of two entries on the same wallets. Two that choose alike differ by less
than that from run to run, and two that choose very differently by more.

The first records show both. `ryun1-token-cuts` scored 1.0780 and 1.0778 when it was
promoted, and 1.0732 and 1.0757 on other wallets, beside the entry that beat it. But that
entry's `paired.ratio` hardly moved: 1.0170 and 1.0163.

So an entry that is truly 1.0% better than the record clears the bar in only about half
of its runs, and it needs two. With a deviation of 0.2%, one that is 1.5% better
clears both almost always.

## The bar

A new record must beat the current one by at least 1%
(`min_improvement_bips = 100`), in both of two runs on `main`, each on wallets
of its own that the record plays too. That is `paired.ratio` of 1.01 or more. The bar is
against the current record, not against one big UTxO, so it rises with every record.

## From pull request to record

| Step | Where | What happens | Called |
|---|---|---|---|
| 1 | your pull request | The Submission workflow gates it (one patch file, editable paths, an unused id, within the limits), then builds, verifies and scores it once | a **claim** |
| 2 | your pull request | The Comment workflow posts the refusal or the score | |
| 3 | `main` | A valid claim is gated again against `main` and committed with you as its author; the pull request is closed, not merged | **landed** |
| 4 | `main` | The Accept workflow scores it twice more, each time beside the record | |
| 5 | `main` | Both runs clear the bar: **promoted** | the **record** |

Every valid patch lands, whether or not it beats the record. Accept's differential
step does not apply: the judge's rules were checked against a second program
beforehand ([SAFETY.md](SAFETY.md)).

## Verdicts

Checked in this order:

- `infra_failed`: a run failed for infrastructure reasons, or the two runs split
  on the bar. The patch stays on `main`, Accept tries again, and after three such
  verdicts the maintainer looks.
- `rejected`: a run rejected the entry. Its patch file is deleted from `main`, and
  its id can't be used again.
- `promoted`: both runs beat the record by at least 1%. It is the record.
- `valid_not_promoted`: valid, not past the record. It stays on `main`, credited.

## The what-if table

`judge/bin/whatif` plays an entry, one big UTxO and CIP-2's two algorithms under
thirteen other settings, each with one thing changed:

| Setting | What is changed |
|---|---|
| `chain=no` | Own change cannot be spent before the step ends |
| `deposits_at_once=no` | Own deposits cannot be withdrawn before the step ends |
| `failed=0`, `failed=200000`, `failed=5000000` | Lovelace for a payment not made. At 0 not paying would win, so that row says little |
| `account_share=0`, `account_share=0.4` | The share of arrivals that go to the account, 0.15 when scored |
| `payee_accounts=yes` | Payees with a stake address are paid into their accounts |
| `kinds=none`, `kinds=many` | Wallets without tokens; wallets that start with 40 kinds or more |
| `ada=low` | Only the quarter of each class's wallets that starts with the least ada |
| `length=10,60`, `length=240,480` | The fewest and most payments, 60 and 240 when scored |

It is not ranked, and it runs outside the scoring jobs: the maintainer runs it for
each record, and anyone can run it. An entry is told the rules' three settings in
`Strategy::new`; it need not support other than the scored ones. Wallets that
it fails in are forfeited there too, and the table says how many. In these rows it may use four times the
instructions, since some games are longer. An entry that is far better in the
scored row and no better in the others is tuned to the simulator, not to wallets.
