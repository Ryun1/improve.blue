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

Each entry has its own README, which says how to check and replay it.
Entries are not built or tested by the repository's CI; their tests run
from the entry's own directory.
