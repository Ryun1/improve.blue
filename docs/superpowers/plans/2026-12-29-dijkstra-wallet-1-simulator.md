# dijkstra-wallet, part 1: data, simulator and node checks

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a wallet simulator fair enough to build the judge from, fitted to mainnet, with its new rules checked on a Dijkstra node.

**Architecture:** everything stays in the Python lab. `data/` turns public chain data into one rounded file, `traffic.json`; `gen.py` makes scenarios from it; `sim.py` plays them. The judge (part 2) is a port of what this part settles, so part 2 is planned after these results.

**Tech Stack:** Python 3.15 standard library only (`unittest`, no pytest); Koios public API; cardano-node 12.0.1 for Task 5.

**Spec:** `docs/superpowers/specs/2026-12-29-dijkstra-wallet-design.md`

## Global Constraints

- A worktree of branch `dijkstra-wallet`. Paths below are from `challenges/dijkstra-wallet/lab/`. Local commits only, no push.
- No nested transactions.
- Score: fees above the cheapest possible + sweep + 1 ADA per payment not made, per payment asked; small (1-5 UTxOs at the start), medium (6-30), large (31+) a third each; within a class, sum of costs / sum of payments.
- `traffic.json` holds rounded numbers only: no address, credential, transaction id, policy id or token name. Raw data stays outside the repository.
- Requests to Koios carry nothing about the user or project: user agent `python`. At most 3,000 requests in all and 5 at a time.
- The laptop has a 60 W charger and other jobs: at most 2 busy processes per task, `nice`d.
- Seeds: tune on 1-10. 91001-91005 are for the final comparison only and are run once.

## Review Focus

- A payment asked for when the wallet's ADA is mostly min-ADA under tokens: it must still be payable by some strategy. (Task 2)
- A wallet whose first UTxOs all hold tokens, or that has a single UTxO. (Task 2)
- The last payment of a scenario: nothing the strategy sees may say it is the last. (Task 3)
- A token kind sent away in full, then received again later. (Task 2)
- Two payments in one step where the second spends the change of the first, and the first spends all other UTxOs. (Task 3)

---

### Task 1: mainnet data

**Files:** Create `data/collect.py`, `data/fit.py`, `data/README.md`, `traffic.json`, `test_data.py`.

**Interfaces:**
- Produces: `collect.py OUTDIR` (resumable: skips what OUTDIR already has); `fit.py OUTDIR > traffic.json`; `traffic.json` with these keys, shares as fractions, ADA in lovelace rounded to 2 significant digits:
  - `wallets`: `{"small"|"medium"|"large": [{"addresses": int, "utxos": [[coin, kinds, policies], ...]}]}`
  - `arrivals_per_payment`: `{class: float}`, UTxOs received from others per payment sent
  - `arrival_pool`: `{class: [[coin, kinds, policies], ...]}`
  - `burst`: `{"1": share, ...}`, payments of one wallet in one block
  - `payees`: `{"1": share, "2": .., "3": ..}` (3 = three or more)
  - `no_stake_part`: share of payees at an address without a stake part
  - `token_output`: share of paid outputs that carry tokens; `token_output_kinds`: `{"1": share, ...}`
  - `token_all`: share of token payments that send the whole balance of a kind
  - `kinds_moving`: `{class: share}`, held kinds that the wallet ever sent in its history
  - `kind_repeat`: `[share, ...]`, of a wallet's token payments, those that use its most sent kind, second, ...
  - `token_all_many`: the same for kinds held in a quantity above 1 (added after the data came in)
  - `payment_share`: `{class: 21 quantiles (0, 5, ..., 100%)}` of ADA paid / ADA the wallet held just before (first planned as one list; the classes differ tenfold)
  - `about`: dates, blocks, wallets, payments, and how each number was made, as text

- [ ] Sample 10 windows of 100 blocks spread over the last 10 days. Plain wallet payments only: every input from one owner, no script input; leave out owners with more than 5 transactions in a window. Pick 1,000 staking wallets at random for their current UTxOs, and 300 of those for their history (last 60 transactions).
- [ ] `test_data.py`, against a small invented OUTDIR in the test: shares sum to 1 within 0.001; a payment of 100 from a wallet holding 400 gives share 0.25; own change is not a payment; and a scan of the real `traffic.json` finds no string matching `addr1|stake1|[0-9a-f]{16,}`.
- [ ] Run `python3 -m unittest test_data` until it passes, then collect and fit.
- [ ] `data/README.md`: what was sampled, what is biased (wallets that sent something in the window are more active than most), requests used, and a table of each number beside the prototype's guess.
- [ ] Commit.

### Task 2: the generator

**Files:** Create `gen.py`, `test_gen.py`. Modify `sim.py` (its `scenario` goes; import from `gen`).

**Interfaces:**
- Consumes: `traffic.json` (Task 1).
- Produces: `scenario(cls: str, seed: str, settings=Settings(), fork=None) -> (keys, steps)`; a step is `(utxos arriving, lovelace arriving in the account, payments)` as now. `fork=(t, salt)` changes the random stream from step t's payments on, for tests. `Settings` is a named tuple: `chain=True, failed=1_000_000, account_share=.15, payee_accounts=False, kinds=None ("none" | "many" | None), length=(60, 240)`.

- [ ] Tests, over 200 scenarios a class unless said:
  - the median of (ADA at the end / ADA at the start), by the generator's books, is between 0.67 and 1.5 for each class;
  - `test_no_hint`: for 50 scenarios and every step t, `fork=(t, 1)` leaves the arrivals of steps up to t the same;
  - `test_affordable`: after every payment the books hold at least the min-ADA of all tokens held, packed into as few outputs as the limits allow, plus 1 ADA and 0.5 ADA for the fee; and no payment sends tokens the wallet does not hold;
  - lengths lie in 60-240 with a mean within 10 of 150;
  - over 2,000 token payments, the share using the wallet's most sent kind is within 0.05 of `kind_repeat[0]`;
  - the five Review Focus wallets named for this task produce valid scenarios.
- [ ] See them fail, implement, see them pass, commit.

### Task 3: the rules

**Files:** Modify `sim.py`, `run.py`, `verdict.py`, `rules.py`, `simple.py`, `distilled.py`. Create `test_sim.py`.

**Interfaces:**
- Consumes: `Settings`, `scenario` (Task 2). Until Task 2 lands, test with hand-made steps.
- Produces: `play(strategy, scen, settings=Settings())`; `View` gains `chain: bool`, `failed: int`, `fresh: frozenset` (ids of own unconfirmed UTxOs). The environment switches `DW_ACCOUNT`, `DW_CHAIN`, `DW_PAYEE` go; `run.py` and `verdict.py` take `--set name=value`. Class cost is sum of costs / sum of payments.

- [ ] Tests: change of payment 1 pays payment 2 in the same step when `chain`, and is refused as an input when not; a deposit made in a step cannot be withdrawn in that step and can in the next; what arrives in the account in a step can be withdrawn in it; two withdrawals in a step cannot exceed the account together; a strategy that edits the view changes nothing; a one-payment wallet's cost by hand; two wallets of 60 and 240 payments pool as sum / sum; `View` has no field that differs on the last payment.
- [ ] See them fail, implement, see them pass, commit.

### Task 4: the known strategies again

**Files:** Modify `planner.py`, `simple.py`, `distilled.py`, `README.md`. Create `RESULTS.md`.

**Interfaces:** Consumes everything above.

- [ ] `planner.py`: replace `N = 120` by the expected number of payments left, given n made and a length uniform on 60-240. Its traffic constants come from `traffic.json`. With `chain`, own change is not priced as locked.
- [ ] Retune the planner, and separately half and half (`KEEP`, `LEAST`, `CUT`, and the share kept in the account), on seeds 1-10 only, each until 10 changes in a row gain less than 0.5%.
- [ ] Run once: planner, half and half, distilled, largest-first, random-improve and account-keep10 on seeds 91001-91005, at least 100 wallets a class in all, scored rules; then the what-if settings of the spec at 40 a class.
- [ ] `RESULTS.md`: scores with 95% intervals (bootstrap over wallets), by class; the gap between planner and simple rule beside the old one; the standard deviation at 3,000 wallets.
- [ ] Commit. **Stop and tell Ryan** if the order of the strategies or the planner's lead has changed.

### Task 5: node checks

**Files:** Create `node/README.md`, `node/chain.jsonl`, `node/run.sh`.

**Interfaces:** Same line format as the batcher's `fixtures/devnet.jsonl`: `name, accepted, node, decodes, fee_too_small, size, min_fee, cbor`. Reuses its devnet scripts (cardano-node 12.0.1; the 10.5.3 on PATH is too old).

- [ ] On a fresh devnet, protocol version 12, submit before the first has confirmed: (a) B spends A's change; (b) five in a row, each spending the last one's change; (c) A deposits into the account, B withdraws more than was there before A; (d) A and B each withdraw, together exactly the balance, then together one lovelace more; (e) a payment into another registered account with own deposit in the same transaction; (f) a withdrawal in the block right after a deposit confirms.
- [ ] For each: the node's answer, and whether all landed in one block or later.
- [ ] `node/README.md` compares each answer with the spec's rule. Where the node allows more than the rule, or less, say so and do not change the rule: Ryan is told.
- [ ] Stop the node by its own process id. Commit.
