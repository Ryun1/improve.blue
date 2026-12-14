# Outcomes

The challenges in [`challenges/`](../challenges/) produce programs that win
on a judge. This directory is for what those programs then did outside the
judge: each entry takes a record, puts it to use, and keeps the code, the
evidence and a write-up together.

Nothing here is audited or meant for real funds. An entry is a
demonstration, run on a test network, with its limits written down.

| Entry | What it shows |
| --- | --- |
| [`plutus-ml-dsa-44/`](plutus-ml-dsa-44/) | The record ML-DSA-44 (post-quantum signature) verifier of plutus-ml-dsa-44, unchanged, inside Plutus V3 contracts on Cardano's preview testnet: two vault spends, three outputs spent with one signature, a token minted under a key's own policy, and nine tampered transactions refused. |
| [`aiken-lms/`](aiken-lms/) | The record LMS (RFC 8554, hash-based, post-quantum) verifier of aiken-lms, unchanged, inside the challenge's counter lock on Cardano's preview testnet: a lock spent in a chain, one fresh leaf of the one-time key per spend, a second lock whose counter starts ahead of the key, a stateful signer that never signs two messages at one leaf, and five tampered spends refused. |

Each entry has its own README, which says how to check and replay it.
The code the entries share is in [`lib/`](lib/). This directory is one npm
package: `npm ci` and `npm test` here install and test the library and
every entry. Entries are not built or tested by the repository's CI.
