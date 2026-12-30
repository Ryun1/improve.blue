# dijkstra-wallet: how should a wallet choose its UTxOs in the Dijkstra era?

Status: approved by Ryan, 2026-12-29; the simulator is built and the judge was given the go-ahead the same day, with
our planner as the opening record. Plans: part 1 (done) and part 2 in `docs/superpowers/plans/`. Items marked **[call]** are the author's choices, not Ryan's.

## Why

Wallets still choose UTxOs with ideas from CIP-2 (2020), which knows nothing about native tokens,
min-ADA for tokens, or the spendable accounts that Dijkstra adds (CIP-159). CPS-9 has asked for a
successor and has no accepted answer. We want to find out everything we can about the problem in
public, and turn what we learn into that CIP.

## Goals

1. Find the cheapest way for an ordinary wallet to make its payments, however complex the strategy.
2. Learn why it is cheap: which ideas matter, by how much, and for which wallets.
3. Learn how far a simple rule can follow the best strategy, because the CIP needs a rule that a
   wallet team can implement from a page.
4. Leave a simulator that others can use to check the CIP's claims.

Not goals: nested transactions (CIP-118; Ryan's decision), scripts, staking actions, wallets with
several accounts, several payments joined in one transaction, privacy (shown, not scored).

What would make this a failure: a record won by luck; a record won by exploiting the simulator; a
winner nobody can explain.

## What we know already

The room test's go / no-go, fixed beforehand, said **no-go**: the best strategy had to beat the best
simple rule by 8% and on all five fresh seeds. It won by 3.5% and lost one seed. Ryan chose to run
the challenge anyway, as research. This design keeps the reasons for the no-go in mind.

| Lovelace per payment, lower is better | As tested | Own change spendable at once |
|---|--:|--:|
| Planner (about 300 lines, looks ahead) | 10,881 | 8,333 |
| Half and half (simple rule, 40 lines) | 11,279 | 8,896 |
| CIP-2 largest-first, extended to tokens | 42,670 | 29,478 |
| CIP-2 random-improve, extended to tokens | 75,900 | 56,670 |
| Wallets played | 300 | 120 |

- The planner's lead is 3.5% in the first case (95% interval -0.1% to 7.2%) and 6.3% in the second
  (2.8% to 10.4%). It is 4.6% when no deposits reach the account, and 0.9% when payees are paid into
  their accounts; those two were run with own change locked until it confirms.
- With own change spendable at once, 1 payment in 14,400 failed, against about 1 in 400 before. Rare
  1 ADA failures were most of the noise.
- Splitting token change is worth more than anything else, then using the account.
- The author of the planner guesses that 3 to 6% is left below it. A lower bound argued for the
  first case is far below (about 3,500), but it is loose.

**Those numbers are from the first prototype.** On the simulator built from mainnet data, on seeds that nobody had
tuned on (2026-12-29, 200 wallets a class, 95% intervals):

| Lovelace per payment, lower is better | Score | Against one big UTxO |
|---|--:|--:|
| Planner, rewritten | 8,225 | -5.9% (-6.5 to -5.4), ahead on all 5 seeds |
| One big UTxO (simple rule, `lab/one_big.py`) | 8,741 | |
| Half and half | 13,205 | +51% |
| CIP-2 largest-first, extended to tokens | 32,277 | 3.7 times |
| CIP-2 random-improve, extended to tokens | 76,394 | 8.7 times |

At 3,000 wallets the difference between the first two has a standard deviation of 0.12% by resampling these wallets, and 0.17% over twenty real runs
(0.23% over twenty others on 2026-12-30, with the score compared class by class; 0.22% on the same runs without).

## Approaches considered

| | For | Against |
|---|---|---|
| **A. Any strategy** | finds the true best score and the most ideas | winners may be long and tuned to the simulator |
| B. Short rules only | the winner goes almost straight into the CIP | room unknown; hides what complexity could buy |
| C. Token-heavy wallets only | the costliest wallets | leaves out most wallets |

**Ryan picked A**: "this is a big research project, we want to findout everything". The answer to its
weakness is the what-if table and the distillation step below, not a limit on entries.

## The game

One wallet plays one scenario: a starting wallet, then steps in which UTxOs and account deposits
arrive and payments are asked for, one at a time. For each payment the strategy sees the wallet and
returns a transaction (inputs, change outputs, withdrawal, deposit, fee) or "cannot pay".

- The wallet has one account and 1 to 8 payment keys. It can deposit into its account and withdraw
  part of it. Every transaction spends at least one UTxO, as the ledger demands.
- **A wallet may spend its own change before it confirms** (Ryan's decision). It sees which UTxOs are
  unconfirmed. The same goes for the account: a deposit can be withdrawn by its next transaction, and a
  withdrawal cannot exceed what is left after everything before it. Within one transaction a deposit does
  not help a withdrawal. (Changed on 2026-12-29: the first version made deposits wait for the next step, but
  cardano-node 12.0.1 does not; see `lab/node/README.md`. The old rule is in the what-if table.)
- Sizes, fees, min-ADA and limits are the ledger's, protocol version 12.
- Every account in the game is registered. Inputs and witnesses are plain CBOR arrays, without the optional set tag (6 bytes).
  Token change must be in the ledger's canonical order, which is stricter than the ledger.
- "Cannot pay" costs 1 ADA. An invalid transaction rejects the entry in verify, and in the score it forfeits the wallet: all its
  payments count as not made, 3% to 7% of the score. (Changed on 2026-12-30: it rejected in the score too. The review showed that a
  record failing now and then would then keep every challenger from being compared with it.)
- The strategy may keep notes between payments of one wallet. Nothing survives to the next wallet.
- At the start of each wallet the strategy is told the settings: whether own change can be spent at once,
  and what a failed payment costs. The interface has this from the first day, so that the what-if table
  can change them.

The order of events in a step: UTxOs arrive; the account is credited; the payments are asked for one at a
time, each transaction taking effect, deposits included, before the next request.

## The score

Approved by Ryan on 2026-12-28:

    cost = [ fees above the cheapest possible for each payment
             + the cost of sweeping up what is left at the end
             + 1 ADA for each payment not made ] / payments asked

- The cheapest possible fee for a payment is that of the same payment with one input, one key's witness,
  no change, no withdrawal and no deposit.
- The sweep is `44 x (37 per UTxO + 101 per key among them + 139 if the account is not empty)`.
- Small (1-5 UTxOs), medium (6-30) and large (31+) wallets count a third each. Within a class, the cost is
  the sum over its wallets divided by the sum of their payments. The class is the wallet's **starting**
  shape and nothing more: the strategy decides how many UTxOs it has later.
- `cost_ratio = the cost of one big UTxO / your cost` on the same wallets; higher wins. It is made class by class:
  1 / the mean of your cost / its cost in small, medium and large wallets. (Changed on 2026-12-30, by Ryan's decision: it
  divided the means in lovelace, which counted small wallets 22%, medium 37% and large 41%, not a third each.) **[call]** A ratio
  is how the other challenges score, and it cancels most of the luck of the draw.
- Shown, never ranked: the cost by the ADA that a wallet starts with (added on 2026-12-30; a fee does not depend on
  it, but a strategy's lead does), the cost in lovelace, by class and by part (inputs, change, tokens, account,
  failures, sweep), locked ADA, UTxO count, keys used together, and the size of the entry's code.

**Luck.** Each scoring run draws fresh wallets after the entry is fixed. From the room test, 3,000
wallets give a standard deviation of about 0.2 to 0.6% between two strategies. So 3,000 wallets a run
and a bar of **1%** for a new record, which both of Accept's runs must clear. **[call]** The numbers
are measured again on the finished judge before opening.

## Making the simulator fair

An open race rewards exploiting the simulator, so these known flaws are fixed first:

| Flaw found in the prototype | Fix |
|---|---|
| Always 120 payments, so a strategy can plan for the end | A random length, 60 to 240, unknown to the strategy |
| Small wallets grow rich and the classes converge | A wallet's ADA balance stays level on average: income is drawn to match its spending. Arrivals per payment follow mainnet |
| Extra ADA arrives just before a payment that the wallet could not afford, which gives the payment away | No top-ups. A payment is drawn only as large as the wallet can afford at that moment, so a failure is the strategy's doing. The generator keeps its own books for this and never looks at the strategy |
| Tokens to send are drawn evenly from all kinds held, junk included | Most kinds never move, a few move often, fitted to mainnet |
| A strategy could edit the wallet it was checked against | Entries run in their own memory and only exchange messages |
| Shapes of 153 wallets and 605 payments from one afternoon | A larger sample over several days, with wallet histories so that token use can be fitted. Koios's public API, as before; the script is committed; the data is rounded, with no addresses or ids |

Since 2026-12-30 a wallet also starts with what its real staking account held (it was always empty before).

What stays a guess, because mainnet cannot show it yet, is stated on the challenge's page: how much
arrives in accounts (15% of deposits), and the 1 ADA price of a failed payment.

If the fixes change the picture (the planner's lead, or the order of the rules), Ryan hears before
the challenge opens. They do not reopen the decision to run it.

## The what-if table

Every new record is also played, unranked, under other assumptions: a failed payment costing 0, 0.2
or 5 ADA; own change, or only own deposits, locked until they confirm; no deposits to the account, and 40%; payees paid into
their accounts; wallets that hold no tokens; wallets that hold 40 kinds or more; the quarter of the wallets with the least ADA; other wallet lengths.
A strategy that wins only under the scored assumptions shows up here. This table is where most of the
CIP's evidence comes from. **[call]** It runs outside the scoring jobs, started by a maintainer.

Entries are told the settings but need not support them: one that sends an invalid transaction in an
unscored setting gets "did not run" in that row, and keeps its record. The table is a file in the
challenge's folder. It exists before opening, filled in for the planner, one big UTxO and CIP-2's two
algorithms. Showing it on the site can come later.

## Entries

- A Rust patch to `baseline/src/`, like the repository's other patch challenges. The interface crate is
  frozen. No dependencies beyond it. The build is offline, with a pinned `rustc`, to WebAssembly.
- The judge runs it with no clock, no files, no network and no randomness of its own (a strategy can
  carry its own fixed seed). A fuel limit counts instructions, so the result is the same on every machine.
- **Budget:** about 1 billion instructions per wallet, spent as the strategy likes, and 256 MiB of
  memory. **[call]** The planner should need well under half of that; porting it settles the number.
  Running out is treated like an invalid transaction.
- The judge must finish one scoring run in 10 minutes on a 4-core GitHub runner, because Accept needs
  four of them inside its 75-minute job. That needs an engine that compiles, not an interpreter. If it does
  not fit, the budget shrinks first, to no less than twice what the planner needs; then the wallets, to
  no fewer than 2,000, with the bar measured again. If that is not enough, the choice goes to Ryan.
- Each entry's note says what the idea is and what it was worth. That is asked for, not enforced.

**The planner is the opening record** (Ryan, 2026-12-29, "lets do it"). `baseline/src/` holds our best strategy, so nobody
takes the first record by handing in our own code. It also holds the simple rule, one big UTxO, and one line in `lib.rs`
says which of the two is entered: a newcomer can start from about 60 lines. **[call]**

**Scores are measured against one big UTxO**, which is part of the judge: `cost_ratio = its cost / yours`, on the same wallets.
It scores 1.00 and the planner about 1.06. A record must beat the standing record by 1%.

**Reference lines** on the site: one big UTxO, half and half, and both CIP-2 algorithms, with a note that CIP-2 was never
meant for tokens or accounts and that these are our extensions.

## The judge

- **Reused from the batcher** (branch `dijkstra-batcher`): the byte model and encoder in
  `judge/core`, which agreed with an independent checker on 4,500 cases, and the 51 transactions a real
  Dijkstra node judged. It is adapted, not copied: it assumes 4 payment keys and one fixed account, and it
  counts the real length of an input's index where the prototype charges 36 bytes. The judge uses the
  real length. The changed parts are compared with the checker and the node cases again.
- **New:** the wallet game and scenario generator in Rust, the WebAssembly host, the message format.
- **Checked by a second implementation:** a Python checker written from the rules in this document and
  the ledger's, not from the Rust. Both must agree on every transaction and every score, over thousands of
  games including hostile replies. It runs in the judge's tests and in Preflight, not at each promotion,
  so Accept's shared workflow stays as it is. **[call]**
- **Checked against a node:** spending one's own unconfirmed change, partial withdrawals and deposits,
  on a Dijkstra devnet. If the node disagrees with a rule above, the node wins and Ryan is told.
- The judge's failures are infrastructure failures. The entry's are rejections in verify and forfeited wallets in the score.
- Broken patches for preflight: `partial`, `constant`, `off-by-one`, and one for each refusal that a
  hostile entry could try: min-ADA, balance, size, foreign or repeated input, too large a withdrawal,
  endless loop, too much memory, malformed reply.

## From records to the CIP

1. Each record gets a short write-up: the idea, what each part is worth, and its what-if row.
2. When records stop, the best ideas are distilled into one rule: parts are removed one at a time, and a
   part stays only if its gain justifies its length. The CIP states what the simple rule gives up.
3. The CIP follows CIP-1's structure, says `Solution To: CPS-0009`, and carries the rule, worked
   examples, its complexity, a reference implementation, the comparison with CIP-2 and the limits of
   the evidence. An earlier attempt (CIPs #785) was abandoned after reviewers asked for exactly these.
4. Nothing goes to the CIPs repository without Ryan's word.

The challenge closes when Ryan says so. The suggestion is to look at it after 30 days without a record.

## Order of work

1. More mainnet data and the fixed generator, in the Python prototype. The planner assumes 120 payments and
   must be adapted to an unknown length and retuned, or its lead would shrink for the wrong reason. Then run
   the known strategies again.
2. Node checks for the rules above.
3. The Rust judge and the Python checker, written separately, until they agree.
4. Ports of the baseline, the planner and CIP-2's two algorithms; calibrate budget, wallets and bar; the
   what-if runner and its first table.
5. The challenge kit and its documents, merged as a **draft**.
6. An adversarial review: try to win without a better strategy.
7. Ryan opens it.

Each of 3, 5 and 6 is a pull request. Merging and opening are Ryan's.

## Where it lives

improve.blue is about post-quantum signatures. Ryan decided that this challenge lives
here, as with the Plutus V4 ones, so the README's description is widened when it is merged.

## Left to the builder

The WebAssembly engine, the message format, crate layout, how the generator balances income, the exact
sample size, the tests, and the documents that improve.blue asks of every challenge.
