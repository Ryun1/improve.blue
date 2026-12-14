# Provenance of `program.flat.hex`

`program.flat.hex` is the record verifier of the `aiken-lms` challenge, unchanged: a UPLC program `λpk. λmsg. λsig. i` that takes three Data arguments `B pk`, `B msg` and `B sig` and returns an integer constant: the leaf index q (0 to 1023) of a valid RFC 8554 HSS signature with L = 1, `LMS_SHA256_M32_H10` and `LMOTS_SHA256_N32_W4` (a 60-byte key, a 2,512-byte signature), and −1 for anything else.

| | |
|---|---|
| Submission | `cardanochest-marker-byte` |
| Pull request | #42 |
| Patch | `challenges/aiken-lms/submissions/cardanochest-marker-byte.patch`, git blob sha `2c0b658aa86e11d847dc0ca1712526ed838a72b3` |
| Builds on | `cardanochest-one-stride` (#38), which builds on `cardanochest-mask-helper` (#36), `cardanochest-try-20261206` (#34) and `thenic95-try-20261206` (#30), which builds on the challenge's `baseline` |
| Authors | cardanochest, building on thenic95's `thenic95-try-20261206` |
| Licence | Apache-2.0, as every submission to the repository ([`LICENSE`](../../../LICENSE), [`RULES.md`](../../../challenges/aiken-lms/RULES.md)) |
| Size | 1,193 bytes of flat |
| sha256 of the hex digits | `d810ee2e26d7c196a2246863bdf9029f509101c80d831428f4d19b292615346e` |

The challenge judges Aiken source as well as the program: the patch also changes `src/lib/lms.ak`, and `program.flat.hex` is what that source builds to with Aiken v1.1.21. This entry uses only the program. The patched tree's `program.flat.hex` wraps its hex digits at 80 columns; this file holds the same digits on one line (the library's build passes the file to `aiken uplc decode`, which reads one line of hex), and `check.sh` compares the digits alone.

## Checking it

`./check.sh` copies `challenges/aiken-lms/baseline` to a temporary directory, applies the patch with `git apply`, and compares the hex digits of the result with this file's. It exits 0 only if they are equal. `test/verifier.test.ts` runs it and checks the size and sha256 above.
