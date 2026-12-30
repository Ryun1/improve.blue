# dijkstra-wallet rules

## A valid transaction

It makes the payment that was asked for and nothing else. You choose its inputs,
its change, its fee, what it withdraws from the wallet's account and what it
deposits there. The judge checks these, in this order, and names the first that
fails:

| Name | Rule |
|---|---|
| `inputs` | At least one UTxO, each in the wallet, none twice |
| `withdrawal` | At most what the account holds. What the same transaction deposits does not count |
| `change-key` | Change goes to one of the wallet's own keys, numbered from 0 |
| `change-assets` | Tokens in ascending order, each kind once, no quantity of 0 |
| `value-size` | The value of an output is at most 5,000 bytes |
| `min-ada` | An output holds at least 4,310 lovelace × (160 + its size in bytes) |
| `tx-size` | At most 16,384 bytes |
| `fee` | At least 155,381 + 44 × the size in bytes |
| `balance` | Inputs + withdrawal = payment + change + deposit + fee, for ADA and for every token |

A payment's own outputs are given and always valid. `wallet::ledger` computes
the sizes, minimums and fees, so you need not know the encoding. They are the
ledger's at protocol version 12, with mainnet's fee settings; `inputs` and
`withdrawal` were checked against cardano-node 12.0.1
([lab/node/README.md](lab/node/README.md)). `change-assets` is stricter than the
ledger.

"Cannot pay" (`None`) costs 1 ADA. **An invalid transaction is much worse.** In
verify it rejects the entry. In the score it forfeits the wallet: every one of its
payments counts as not made, which makes `cost_ratio` 3% to 7% worse for each such
wallet of the 3,000. The same goes for a panic and for running out of instructions
or memory. Every payment of a scored wallet is one that it can
make, unless its own earlier choices stand in the way.

## The game

- A wallet starts with UTxOs and often something in its account, then lives through steps. In each step UTxOs from
  others arrive, the account is credited, and payments are asked for, one at a
  time.
- Every transaction takes effect before the next payment is asked for. **Your own
  unconfirmed change and deposits may be spent at once**, as the node allows.
  `Utxo::fresh` marks such change.
- **There are no nested transactions** (CIP-118), no scripts, no staking actions,
  and no transaction that makes two payments.
- A strategy sees `View` and the payment, and remembers what it saw of this
  wallet. It is not told the wallet's class, how many payments will follow, or
  what will arrive.

## Your entry

- Rust in `src/`, without dependencies. [SUBMITTING.md](SUBMITTING.md) lists what
  the judge refuses.
- Any strategy is allowed, at any length: a search, a table made beforehand, a
  model that you trained. A table must come with how it was made.
- **It must choose well, not know the simulator.** Do not try to guess the seed,
  to recognise a starting wallet from the published data, or to end or slow down
  a run that goes badly. Such an entry is a judge bug: report it instead.

## Entering

- The challenge takes submissions only while `status` in
  [`challenge.toml`](challenge.toml) is `open`.
- Anyone with a GitHub account can enter, alone or with a coding agent. An agent
  follows [AGENT.md](../../AGENT.md).
- A submission is **one pull request that adds one file**,
  `challenges/dijkstra-wallet/submissions/<id>.patch`, written by `cb submit`. A
  pull request that adds, changes or deletes any other file is refused.
- `<id>` is your GitHub login in lower case, `-` and a short name of your own
  (`alice-two-pots`): `[a-z0-9][a-z0-9-]{2,62}`. It is your branch's name. An id
  that has landed on `main` can never be used again.
- The patch must apply exactly to the baseline, differ from it and from every
  landed submission, and stay within 2,097,152 bytes, as must the patched tree.
- The summary is one line of up to 120 characters. `--model` and `--harness` are
  optional; if you give them, they must be true. All three are published.
- Only an account's first 10 Submission runs in any 24 hours are judged. Later
  runs are refused and still count, and cancelled runs count too.

**Please explain your entry**, in a comment at the top of `src/lib.rs`. The judge
does not check that. But the results go into a CIP, and an idea that nobody can
explain cannot.

## Conduct

- Don't copy another participant's patch from an open pull request.
- Report judge bugs privately ([SECURITY.md](../../SECURITY.md)); don't exploit
  them.
- Submissions are contributed under Apache-2.0 ([LICENSE](../../LICENSE)).

## When it closes

When the maintainer says so. The plan is to look at it after 30 days without a
new record.
