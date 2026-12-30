# Outcomes

The challenges in [`challenges/`](../challenges/) produce programs that win
on a judge. This directory is for what those programs then did outside the
judge: each entry takes a record, puts it to use, and keeps the code, the
evidence and a write-up together.

Nothing here is audited or meant for real funds. An entry is a
demonstration with its limits written down; the three that are contracts
ran on a test network.

| Entry | What it shows |
| --- | --- |
| [`plutus-ml-dsa-44/`](plutus-ml-dsa-44/) | The final record ML-DSA-44 (post-quantum signature) verifier of plutus-ml-dsa-44, unchanged, inside Plutus V3 contracts on Cardano's preprod testnet: two vault spends, three outputs spent with one signature, a token minted under a key's own policy, and nine tampered transactions refused. |
| [`aiken-lms/`](aiken-lms/) | The record LMS (RFC 8554, hash-based, post-quantum) verifier of aiken-lms, unchanged, inside the challenge's counter lock on Cardano's preview testnet: a lock spent in a chain, one fresh leaf of the one-time key per spend, a second lock whose counter starts ahead of the key, a stateful signer that never signs two messages at one leaf, and five tampered spends refused. |
| [`plutus-slh-dsa/`](plutus-slh-dsa/) | A record SLH-DSA-SHA2-128s (hash-based, stateless post-quantum signature) verifier of plutus-slh-dsa (not the final one, which came later), unchanged, inside Plutus V3 contracts on Cardano's preview testnet (four scripts: the challenge's vault, the two of an address spent with one signature over the whole transaction, and a minting policy): nine transactions, among them two vault spends, three outputs spent with one signature and a token minted under a key's own policy, and nine tampered transactions refused. |
| [`aiken-keccak/`](aiken-keccak/) | An Aiken library for Keccak-f[1600], SHA-3 and SHAKE, alone or on up to 32 inputs at once, carrying into plain Aiken the ways the plutus-ml-dsa-44 participants found to compute Keccak cheaply. It is a library with its own tests and benchmarks, not a contract run on a test network. |
| [`mldsa44-verify/`](mldsa44-verify/) | The final record of mldsa44-verify as a C library for messages of any length, a Haskell package around it, and a copy of Plutus's `uplc` with the builtin `verifyMlDsaSignature` that CIP-0206 proposes. The contracts of `plutus-ml-dsa-44/` give the same answers with it on the same saved transactions, for far fewer units. No Cardano network has this builtin, and its price there is a projection from timings. |

Each entry has its own README, which says how to check and replay it.
The code the three contract entries share is in [`lib/`](lib/). This
directory is one npm package: `npm ci` and `npm test` here install and test
the library, those three entries and the comparison in `mldsa44-verify/`;
`aiken-keccak/` is built and tested with Aiken, and the rest of
`mldsa44-verify/` with make, cabal and its own scripts, as their READMEs say. CI's `outcomes` job runs most of it offline
([`scripts/ci/check-outcomes.sh`](../scripts/ci/check-outcomes.sh)): the
type-check, the tests, `aiken-keccak/`'s generated files and `aiken check`, and
the C library's tests. What needs a long build, the Haskell package and the
patched `uplc`, runs when `mldsa44-verify/` or what it reads changes. No demo step
is run.

## The three vault spends side by side

Each entry locks funds under its record and spends them with one
signature. The part below is generated from the three entries' files by
[`lib/src/compare.ts`](lib/src/compare.ts): `node lib/src/compare.ts`
from this directory rewrites it, and `node lib/src/compare.ts --check`
says whether it is current.

<!-- compare:begin -->
Each row is the entry's first vault spend as it ran on its test network: preprod for ML-DSA-44, preview for SLH-DSA-SHA2-128s and LMS (`vault:spend-1` for ML-DSA-44 and SLH-DSA-SHA2-128s, `spend:1` for LMS). The key, signature and record sizes come from each entry's scheme module and `verifier/`, the vault's size from its `contracts/build/scripts.json`, the rest from its results file (`results/preprod.json` or `results/preview.json`). Memory and steps are the units the transaction declared, with their share of the per-transaction limits; a transaction may also be at most 16,384 bytes. The rows are from two networks, but these limits and the prices that make up a fee are the same on both.

| Scheme | Kind | Public key (bytes) | Signature (bytes) | Record, verifier flat (bytes) | Vault script (bytes) | Spend on chain (bytes) | Memory (of 16,500,000) | Steps (of 10,000,000,000) | Fee (tADA) | Network | Transaction |
| --- | --- | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| [ML-DSA-44](plutus-ml-dsa-44/) | lattice | 1,312 | 2,420 | `colll78-v8-20261218`, 11,015 | 11,142 | 2,838 | 14,235,954 (86.28%) | 8,278,994,358 (82.79%) | 1.865759 | preprod | [`67fee27f…7096`](https://preprod.cardanoscan.io/transaction/67fee27f767b54fc0a7fb522b3cfe9542f9fcdc0fe1e7b87fd611d38909d7096) |
| [SLH-DSA-SHA2-128s](plutus-slh-dsa/) | hash-based, stateless | 32 | 7,856 | `cardanochest-shared-prefix`, 2,371 | 2,498 | 8,440 | 3,395,352 (20.58%) | 2,462,868,570 (24.63%) | 0.937741 | preview | [`b8948d83…634c`](https://preview.cardanoscan.io/transaction/b8948d8391b8d6303b470b4866374a3449e4d9fd215aaf65ab21095055fe634c) |
| [LMS](aiken-lms/) | hash-based, stateful | 60 | 2,512 | `cardanochest-marker-byte`, 1,193 | 1,400 | 3,042 | 949,823 (5.76%) | 542,537,181 (5.43%) | 0.404284 | preview | [`679a5786…2eae`](https://preview.cardanoscan.io/transaction/679a578645dc71eb3037e4ccf8e9033c7365e10f83e8ce363c7e55e8fa092eae) |

For ML-DSA-44 the execution budget is what binds: the spend, which checks a signature on a 32-byte message, uses 86.28% of the memory limit and 82.79% of the steps, leaving 13.72% of the memory for anything else, while the transaction is only 17.32% of the size limit. SLH-DSA-SHA2-128s and LMS are not close to any limit with one signature: at most 24.63% and 5.76% of either budget limit, and 51.51% and 18.57% of the size limit. What stops a second SLH-DSA-SHA2-128s signature in one spend is the transaction's size: in a redeemer the 7,856-byte signature takes 8,104 bytes (a Plutus bytestring, in 64-byte chunks each with its header), more than the 7,944 bytes the spend leaves.

LMS is the cheapest: the fee of ML-DSA-44 is 4.61 times that of LMS, and the fee of SLH-DSA-SHA2-128s 2.32 times. But its key is one-time per leaf: each of the key's 1,024 leaves may sign one message only, so the signer must keep state of the leaves it has used, which the two stateless schemes do not need.
<!-- compare:end -->
