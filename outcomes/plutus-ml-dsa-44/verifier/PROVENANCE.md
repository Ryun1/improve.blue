# Provenance of `program.flat.hex`

`program.flat.hex` is the record verifier of the `plutus-ml-dsa-44` challenge, unchanged: a UPLC program `λpk. λmsg. λsig. b` that takes three Data arguments `B pk`, `B msg` and `B sig` and returns a bool constant, the ML-DSA-44 verification of FIPS 204 in pure mode with an empty context.

| | |
|---|---|
| Submission | `maxalexweber1-try13-20261213` |
| Pull request | #122 |
| Patch | `challenges/plutus-ml-dsa-44/submissions/maxalexweber1-try13-20261213.patch`, git blob sha `1bb9a00a0e4733d7fd07135e664b2afd82437571` |
| Builds on | `colll78-v7-20261212` (pull request #116), which builds on the challenge's `baseline` |
| Authors | maxalexweber1, building on colll78's `colll78-v7-20261212` |
| Licence | Apache-2.0, as every submission to the repository ([`LICENSE`](../../../LICENSE), [`RULES.md`](../../../challenges/plutus-ml-dsa-44/RULES.md)) |
| Size | 8,931 bytes of flat |
| sha256 of the hex digits | `af024d52a1196cbf19ce8f2b0d2b58617aef2b447679e3e463db166384d6a616` |

## Checking it

`./check.sh` copies `challenges/plutus-ml-dsa-44/baseline` to a temporary directory, applies the patch with `git apply`, and compares the hex digits of the result with this file's. It exits 0 only if they are equal. `test/verifier.test.ts` runs it and checks the size and sha256 above.
