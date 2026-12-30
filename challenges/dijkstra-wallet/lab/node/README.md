# What may a wallet do before its last transaction is in a block?

Asked of a real node on a local devnet, 2026-12-29: cardano-node 12.0.1, cardano-cli 12.0.0.0, protocol
version 12, mainnet's fee settings and block size, 1-second slots, a block every 20 seconds on average.
It tests the rules under "The game" in the design. Sizes, minimum fees and single withdrawals were
checked before, in the batcher's `fixtures/devnet.jsonl`, and are not repeated.

"Pending" means accepted by the node and in no block yet. Each account held 10 ada at the start of its case.

| | Case | The design's rule | The node | Agree? |
|---|---|---|---|---|
| a | B spends A's change, A pending | allowed | accepted; both in one block | yes |
| | the same B, sent before A | - | refused: `AllInputsAreSpent`, or `BadInputsUTxO` if another input does exist | - |
| b | five in a row, each spending the last one's change | allowed | accepted; all in one block | yes |
| | a chain of six that does not fit in one block | allowed | accepted; five in one block, the sixth in the next | yes |
| c | A deposits, B withdraws more than was there before A, A pending | **not before the next step** | **accepted**; both in one block | **node allows more** |
| | the same with a full block between them | not before the next step | accepted; in two blocks | node allows more |
| | the same B, sent before A | refused | refused: `WithdrawalAmountsExceedingOriginalBalance` | yes |
| | B takes 1 lovelace more than old balance + A's deposit | refused | refused, and names that sum as the limit | yes |
| d | A takes 4 ada and B 6 of 10, A pending | allowed | accepted; both in one block | yes |
| | then 1 lovelace more | refused | refused, limit 0 | yes |
| | A takes 4 ada, B 6 ada + 1 lovelace, A pending | refused | refused, limit 6 ada; on an account without A it is accepted | yes |
| | that B again, once A is in a block | refused | refused, limit 6 ada | yes |
| | take all, deposit 79.8 ada, take all again, all pending | **not in one step** | **accepted**; all in one block | **node allows more** |
| e | one transaction pays another's account and deposits its own change | allowed | accepted | yes |
| | the wallet withdraws that deposit, it pending | not before the next step | accepted; same block | node allows more |
| | the payee withdraws the payment, it pending | the design has no such case | accepted; same block | - |
| | one transaction withdraws, pays an account and deposits its change | allowed | accepted | yes |
| f | withdraw all in the block right after the deposits, one its own and one from somebody else | allowed | accepted; the very next block | yes |

**The node's rule**: a transaction is checked against the state left by everything before it, pending
transactions included. For UTxOs and accounts alike it makes no difference whether they share a block.
Only within one transaction is a deposit of no use to a withdrawal (batcher fixture 15).

**What the design forbids and the node does not**: withdrawing in a step what the wallet deposited in the
same step. The design's rule is on the safe side: nothing it allows was refused. It is not changed here.

**Order matters, and an account does not enforce it.** In (c) A and B share no UTxO. A node that hears of
B first refuses it. When B spends A's change, B cannot come first, but it can still arrive first and be
refused. A real wallet must send them in order, and send again what was refused.

**`AllInputsAreSpent` can mislead.** The node gives it when none of a transaction's inputs exist, whether they
are not there yet (B before A), were spent by the same transaction while pending, or by it in a block.
A wallet cannot take it to mean "already done".

## How we know that A was pending

- The pool makes every block, so `cases.py` asks for its schedule and submits a whole case between two blocks.
- The node's log has the time of each answer and of each removal from the mempool. The script fails a case
  if a block took any of its transactions before the last was answered.
- `seen` in `chain.jsonl`, from that log and the node's chain database: `answered` and `taken` (seconds
  since the devnet's start), `mempool` (transactions in it after the answer), `block` and `slot`.
- Every accepted transaction was found byte for byte in a block, and the accounts held the expected
  lovelace at the end.

## What this does not show

- Several nodes: transactions arriving out of order or not at all, or a block that is rolled back. This
  devnet has one node that makes every block. On mainnet a rollback can undo A, and B with it.
- Mainnet's load: a full mempool, or a long wait. No transaction here had an expiry slot.
- Mainnet's own version of the rules, if it changes after node 12.0.1.
- Scripts and nested transactions. With older Plutus scripts a withdrawal must be zero or take everything.

## Files

`chain.jsonl` has one transaction per line, in the order sent, with the fields of the batcher's `devnet.jsonl`
(`name, accepted, node, decodes, fee_too_small, size, min_fee, cbor`) and `seen`. `min_fee` is by the script's
own encoder. The keys were made at random for the run and are not in the repository.

To run it again, with a downloaded and unpacked cardano-node 12.0.1 release:

    ./run.sh path/to/cardano-node-12.0.1 /tmp/wallet-node

It takes about 6 minutes, listens on 127.0.0.1 only, contacts nobody, stops its node, and writes
`chain.jsonl` and the node's log into the new folder. The keys, times and block numbers differ each time.
`cases.py` holds the answers above and exits with an error if one changes.
