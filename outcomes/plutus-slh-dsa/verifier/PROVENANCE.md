# Provenance of `program.flat.hex`

`program.flat.hex` is the record verifier of the `plutus-slh-dsa` challenge, unchanged: a UPLC program `λpk. λmsg. λsig. b` that takes three Data arguments `B pk`, `B msg` and `B sig` and returns a bool constant, the SLH-DSA-SHA2-128s verification of FIPS 205 in pure mode with an empty context. The patched baseline holds the hex in lines of 80 digits; this file holds the same digits on one line, the form `aiken uplc decode --hex` reads.

| | |
|---|---|
| Submission | `cardanochest-shared-prefix` |
| Pull request | #37 |
| Patch | `challenges/plutus-slh-dsa/submissions/cardanochest-shared-prefix.patch`, git blob sha `7daeda20966f9e8c5d6bafc05d35b75b7595ee8d` |
| Builds on | `ryun1-try-20261206` (pull request #33), which builds on `thenic95-uplc-simd-bitpack` (pull request #31), which builds on the challenge's `baseline` |
| Authors | cardanochest, building on Ryun1's `ryun1-try-20261206` and thenic95's `thenic95-uplc-simd-bitpack` |
| Licence | Apache-2.0, as every submission to the repository ([`LICENSE`](../../../LICENSE), [`CONTRIBUTING.md`](../../../CONTRIBUTING.md)) |
| Size | 2,371 bytes of flat |
| sha256 of the hex digits | `56537b6d1c3c88e01305459c2f07801e0b09f4257ea34c60d47799f09f97a27c` |

## Checking it

`./check.sh` copies `challenges/plutus-slh-dsa/baseline` to a temporary directory, applies the patch with `git apply`, and compares the hex digits of the result with this file's. It exits 0 only if they are equal. `test/verifier.test.ts` runs it and checks the size and sha256 above.
