# Transactions that a real node judged

Hand-built Dijkstra transactions sent to a local devnet (cardano-node 12.0.1, cardano-cli 12.0.0.0, protocol
version 12) with mainnet's fee, size and min-ADA settings. Addresses have the testnet id, which has the same
length; the keys were made for the test.

| File | Transactions | Accepted | From |
|---|--:|--:|---|
| `devnet.jsonl` | 51 | 21 | branch `dijkstra-batcher`, 2026-12-28: sizes, minimum fees, limits, single withdrawals and deposits |
| `chain.jsonl` | 44 | 33 | a copy of `lab/node/chain.jsonl`, 2026-12-29: spending what is not in a block yet; see `lab/node/README.md` |

One transaction a line, in the order sent: `name`; `accepted`; `node`, the answer (shortened); `decodes`, false when
cardano-cli refused the bytes before the node saw them; `fee_too_small`, when that was a reason given; `size` and
`min_fee`, from the test's own encoder; `cbor`.

`python3 ../oracle.py node devnet.jsonl` checks, with the code that replays games:

- the size and minimum fee of every transaction;
- for those with only the fields the game uses, every rule but the ones about change, against the outputs and accounts
  that the accepted ones before it left behind: accepted by us exactly when accepted by the node, and for the node's
  reasons;
- for those that also mint, register accounts or hold sub-transactions, only the outputs, the size and the fee;
- that our encoder writes the same bytes, where the inputs are a plain array (without tag 258).

Not covered: change with zero, repeated or unordered assets, or with names over 32 bytes. The node never saw one.
