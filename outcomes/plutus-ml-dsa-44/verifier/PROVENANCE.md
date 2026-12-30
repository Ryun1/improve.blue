# Provenance of `program.flat.hex`

`program.flat.hex` is the record verifier of the `plutus-ml-dsa-44` challenge, unchanged: a UPLC program `λpk. λmsg. λsig. b` that takes three Data arguments `B pk`, `B msg` and `B sig` and returns a bool constant, the ML-DSA-44 verification of FIPS 204 in pure mode with an empty context.

| | |
|---|---|
| Submission | `colll78-v8-20261218` |
| Pull request | #175 |
| Patch | `challenges/plutus-ml-dsa-44/submissions/colll78-v8-20261218.patch`, git blob sha `53d49daeecc993e1f98da5041a0075f911977e03` |
| Builds on | `maxalexweber1-try15-20261215` (#162), which builds on `maxalexweber1-try14-20261214` (#141), on `maxalexweber1-try13-20261213` (#122), on `colll78-v7-20261212` (#116), on the challenge's `baseline` |
| Authors | colll78, building on maxalexweber1's `maxalexweber1-try15-20261215` |
| Licence | Apache-2.0, as every submission to the repository ([`LICENSE`](../../../LICENSE), [`RULES.md`](../../../challenges/plutus-ml-dsa-44/RULES.md)) |
| Size | 11,015 bytes of flat |
| sha256 of the hex digits | `486802f069b4997fb59f54a355c519c37b44ca5fa61808d3559cec0b0a638322` |

## Checking it

`./check.sh` copies `challenges/plutus-ml-dsa-44/baseline` to a temporary directory, applies the patch with `git apply`, and compares the hex digits of the result with this file's. It exits 0 only if they are equal. `test/verifier.test.ts` runs it and checks the size and sha256 above.
