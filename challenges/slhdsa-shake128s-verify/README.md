# slhdsa-shake128s-verify

Make the C that a future Plutus SLH-DSA verify builtin (CIP-0206) would call
faster: SLH-DSA-SHAKE-128s verification (FIPS 205) of a 32-byte message, in
portable C with optional x86_64 and aarch64 backends in assembly or
intrinsics, accepting and rejecting exactly what FIPS 205 does. A submission
is a patch to `src/`. The judge compiles it under strict rules, checks its
machine code against an instruction allowlist, checks its answers on both
code paths in five builds, under Valgrind and, for aarch64, under an emulator,
and times its native path against the reference's on one core, as the CPU
time of sandboxed processes.

**Status: draft.** Not open for submissions yet. On the GitHub x86_64 runners
the reference's native path takes 570 to 1,150 µs a verify, depending on the
CPU model, and its portable path 1,190 to 1,990 µs ([SCORING.md](SCORING.md)).
Tracking issue: Ryun1/improve.blue#74.

This is one of two sibling challenges with one judge:

| Challenge | Hash | What the native path leans on |
|---|---|---|
| `slhdsa128s-verify` | SHA-256 (SLH-DSA-SHA2-128s) | the x86 SHA instructions |
| `slhdsa-shake128s-verify` | SHAKE256 (SLH-DSA-SHAKE-128s) | several Keccak permutations at once on AVX2 |

This README is for anyone who wants to know what is judged and how. To take
part, follow [SUBMITTING.md](SUBMITTING.md); a coding agent is handed
[PROMPT.md](PROMPT.md). [RULES.md](RULES.md), [SCORING.md](SCORING.md),
[SAFETY.md](SAFETY.md) and [THREAT_MODEL.md](THREAT_MODEL.md) have the
detail.

## Why

SLH-DSA is the conservative one of NIST's post-quantum signatures: its
security rests on a hash function and nothing else. CIP-0206 proposes a
Plutus builtin for it beside ML-DSA. Every verify builtin Plutus has today is
C behind the FFI, in or called from `cardano-crypto-class`, and this one will
be the same. That C does not exist in cardano-base yet, and its speed sets
the builtin's price.

The path upstream is a cardano-base pull request, then the Plutus builtin,
`budgeting-bench` and a fitted cost model, activated at a hard fork. A record
here is the fastest C found for that pull request, not a cost.

Today's builtins' C uses no AVX and no SHA instructions, though blst detects
ADX and BMI2 at run time. Allowing them here goes beyond that precedent,
knowingly; the portable path stays guarded for every CPU without them.

## The interface

`baseline/include/pqverify.h`, frozen:

```c
int slhdsa_shake_128s_verify(const uint8_t pk[32], const uint8_t msg[32],
    const uint8_t sig[7856]);
int slhdsa_shake_128s_verify_x86_64(const uint8_t pk[32], const uint8_t msg[32],
    const uint8_t sig[7856]);
int slhdsa_shake_128s_verify_aarch64(const uint8_t pk[32], const uint8_t msg[32],
    const uint8_t sig[7856]);
```

FIPS 205 Algorithm 24 with an empty context (M′ = `0x00 ‖ 0x00 ‖ msg`). `pk`
is `PK.seed ‖ PK.root` and `sig` is `R ‖ SIG_FORS ‖ SIG_HT`, the raw FIPS 205
encodings; CIP-0206's version header is parsed in Haskell before the call.
Each returns 1 if valid, 0 if not; never reads past the given lengths; never
fails. The first is required and portable; the other two are optional,
defined only by `src/x86_64/` and `src/aarch64/`, and must give the same
answers. The header also defines `PQV_DECLASSIFY`, which marks the
constant-time exemptions, and the three functions through which the x86 SHA
instructions are used ([RULES.md](RULES.md)).

## The baseline and the reference

Derived from
[pq-code-package/slhdsa-c](https://github.com/pq-code-package/slhdsa-c) (commit
`4d41884`), rewritten for one parameter set, verify only, and for this judge's
rules: 10 files, 29,220 bytes. `reference/` is a frozen copy.

- **Portable part**: `src/pqverify.c` over `src/slhdsa/`: one hash at a
  time, no tables but the round constants, Merkle nodes swapped with masks
  so that no index picks a branch or an address.
- **`src/x86_64/`**: the same verify with four WOTS+ chains or FORS trees at
  a time on a four-way AVX2 Keccak in intrinsics, written for this
  challenge.
- **No aarch64 backend.** The portable C is what runs there. A submission may
  add one; it is run for its answers, never ranked.

It is a plain, honest starting point, not a tuned one. Licences:
[NOTICE](NOTICE).

## How a submission is judged

`setup.sh` builds the judge (`judge/`, Rust, plus the launcher and the
Ed25519 timer) and the reference's runners, and self-tests the launcher. Then,
for each submission:

1. **Build** (`build.sh`, the only step that compiles submission bytes;
   sandboxed in CI). The source policy; the cross-compiles (clang-18: x86_64
   for Linux, macOS and Windows, aarch64 for Linux and macOS); then ten
   runners,
   `.bin/{gcc,gcc-soft,clang,asan,ct,gcc-16,gcc-32,gcc-48,gcc-portable,gcc-aarch64}`:
   the scored build at four code placements, the same with the header's SHA
   functions in plain C (what Valgrind can run), a second compiler, the
   sanitizers, the constant-time build, the portable part alone and the aarch64
   build. Every object and every linked runner is disassembled and checked.
   [RULES.md](RULES.md) has the detail.
2. **Verify** (`verifier/run`). 257 cases and 2,078 differential cases from
   the seed ([SAFETY.md](SAFETY.md)). The frozen reference must give every
   expected answer on both of its paths first. Then the candidate: every
   build, both paths, every code placement; the sanitizers; memcheck; the
   constant-time check; the stack limit (64 KiB); and the aarch64 build under
   `qemu-aarch64-static` on the 257 cases and every fifth differential case.
   The first failure is the verdict.
3. **Score** (`bench/run`). 256 cases from the seed, half of them ground for
   long WOTS+ chains, a quarter invalid ([SCORING.md](SCORING.md)). Both sides
   must answer all of them. Then the reference and the candidate are timed in
   12 mirrored blocks on the native path and 8 on the portable path.

`judge/bin/cases` prints a seed's cases as JSON lines: `cases verify 7`,
`cases workload 7`, `cases differential 7`, or `--raw` for the driver's
encoding.

### Where the cases come from

An honest SLH-DSA-128s signature takes over two million hashes, too slow to
make thousands per run. A verifier never sees that work, though: it checks
one path. So the judge signs honestly in the top XMSS tree only, fills the
lower layers with random nodes, and computes what each layer has to sign. The
result is a signature FIPS 205's verify accepts, made in about a
two-hundredth of the time, with chain lengths the judge can choose.
RustCrypto's `slh-dsa` crate checks every case when it is made, and the
frozen C checks it again when it is used. Four signatures a run are made the
honest way, and the judge's own signer agrees with the crate byte for byte
(`judge/harness/tests/vectors.rs`).

## The kit

The generic part of the judge is the **C verify kit** of
[`mldsa44-verify`](../mldsa44-verify/README.md), at version 2:
`judge/ckit/` and `judge/c/` ([judge/ckit/README.md](judge/ckit/README.md),
`KIT_VERSION`). Version 2 adds the SHA instructions and the `gcc-soft`
build. The two SLH-DSA challenges' judges are the same files except
`judge/harness/src/family.rs` and the interface header;
`scripts/test/kit-siblings.test.sh` fails if they drift apart.

## Layout

```text
challenge.toml  context.toml  NOTICE  KIT_VERSION  results.jsonl  export.toml
README.md PROMPT.md RULES.md SCORING.md SAFETY.md SUBMITTING.md THREAT_MODEL.md
setup.sh        build the judge and the reference's runners
build.sh        judge/bin/cbuild: candidate/src -> .bin/, ten runners
verifier/run    judge/bin/verify
bench/run       judge/bin/bench
baseline/       include/pqverify.h (frozen), src/ (editable)
reference/      frozen copy of baseline/
vectors/        NIST ACVP sigVer cases, trimmed (vectors/SOURCE.md)
preflight/broken/  wrong verifiers cb preflight must see refused by verify
preflight/policy/  patches the build or verify must refuse
submissions/    landed patches
judge/          ckit/ (the kit), c/ (driver, launcher, header, Ed25519 timer),
                harness/ (the cases and the cbuild, verify, bench, cases
                binaries), crosscheck/ (OpenSSL, run by hand)
```

## Requirements

The judge runs on Linux x86_64 (the `ubuntu-24.04` runner) with seccomp,
Landlock ABI 3 or later, and a CPU with AVX2, POPCNT, BMI1, BMI2, ADX and
SHA: gcc-13, clang-18, Valgrind, binutils, Rust, libsodium, and for the
aarch64 build `gcc-13-aarch64-linux-gnu`, `libc6-dev-arm64-cross` and
`qemu-user-static`. `setup.sh` names what is missing. It does not run on
macOS.

## Not measured yet

How a record's margin moves across CPU models; the timing noise under
Accept's actual load; `implied_cpu_units` against a local `budgeting-bench`;
the judge on an aarch64 machine; and whether today's mainnet pools' CPUs all
have the SHA instructions. None of these changes how a submission is judged.
