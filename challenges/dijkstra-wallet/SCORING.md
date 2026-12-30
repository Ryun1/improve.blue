# How dijkstra-wallet is scored

One number decides, `cost_ratio`: how much one big UTxO, a simple rule, costs
the wallets of a run, over what your entry costs the same wallets. Higher is
better. One big UTxO scores 1.00, and the planner that opens the challenge about
1.06.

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
  its owner. The strategies that we know fail very few.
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

## A run

Each run draws a new seed after the entry is built, makes 1,000 wallets of each
class from it, and plays all 3,000 with your entry and with one big UTxO. The
wallets are drawn from what 649 real ones looked like and did
([README.md](README.md)).

Verify plays 185 other wallets first: 5 odd ones, the same each time (one UTxO;
tokens in every UTxO; 500 UTxOs; a payment of nearly everything; an account and
no UTxO), and 60 fresh ones of each class.

A run counts instructions, not time, so it gives the same score on every machine
for the same seed. An instruction is a WebAssembly instruction. A few cost more:
10 for a division, a remainder, a square root or a call of `memory.copy` or
`memory.fill`, which cost 1 more for each byte; 255 to ask for more memory.

## Wallets that an entry fails in

An invalid transaction, a panic, a garbled reply, or running out of instructions or
memory rejects the entry in verify. In the score it **forfeits the wallet**: all of
that wallet's payments, those before it too, count as not made, 1 ada each. One
such wallet of 3,000 makes `cost_ratio` 3% (large) to 7% (small) worse, and `forfeited` counts them.

The score does not reject, because the record is scored beside every challenger. If
a record that fails now and then ended the run, nobody could be compared with it.

## Luck

A run's wallets are a draw, and `cost_ratio` moves with it: over twenty runs of
3,000 wallets the planner's had a mean of 1.061 and a standard deviation of 0.22%. What decides a record is
the ratio of two entries on the same wallets. Two that choose alike differ by less
than that from run to run, and two that choose very differently by more.

## The bar

A new record must beat the current one by at least 1%
(`min_improvement_bips = 100`), in both of two runs on `main`, each on wallets
of its own that the record plays too.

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

## Shown, never ranked

- `cost` and `cost_reference`: the two costs, in lovelace per payment.
  Each is the mean of the three classes in lovelace, so dividing them gives almost
  `cost_ratio`, but not quite.
- `cost_small`, `cost_medium`, `cost_large`: the entry's cost by class.
  `cost_ratio_small` and so on: one big UTxO's cost over it. `cost_ratio` is made of these.
- `cost_ada_under_100`, `cost_ada_100_to_1k`, `cost_ada_1k_to_100k`, `cost_ada_over_100k`:
  the entry's cost by the ada that a wallet starts with, its account included, all classes together.
  `cost_ratio_ada_under_100` and so on: one big UTxO's cost over it.
  `wallets_ada_under_100` and so on: how many wallets that is.
- `cost_fees`, `cost_sweep`, `cost_failed`: its parts; they add up to `cost`.
- `failed` and `payments`: how many payments were not made, of how many.
  `forfeited`: the wallets that the entry failed in.
- `locked_ada`: Ada that the wallet's UTxOs must hold by the ledger's minimums, on
  average. `utxos`: how many it has, on average.
- `instructions_max`, `instructions_mean`, `memory_max`: what the entry used for a
  wallet. `wasm_bytes`: its size.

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
