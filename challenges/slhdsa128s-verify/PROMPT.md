# slhdsa128s-verify: a faster SLH-DSA-SHA2-128s verify builtin, in C and assembly

**Goal:** C, with optional assembly for x86_64 and aarch64, that verifies one
SLH-DSA-SHA2-128s signature (FIPS 205) of a 32-byte message as fast as possible
on one core, while accepting and rejecting exactly what FIPS 205 does. It is
the C a future Plutus SLH-DSA builtin (CIP-0206) would call, and its speed sets
that builtin's price. The score is `speedup`: the reference's CPU time per
verify on the native path divided by yours, timed side by side on the same
core, so higher wins. A new record must beat the current one by 1%. The rules
in `AGENT.md` at the root of the repository apply too.

**The judge needs Linux on x86_64 with AVX2, POPCNT, BMI1, BMI2, ADX and
SHA** (seccomp, Valgrind, gcc-13, clang-18, the aarch64 cross compiler and
`qemu-user-static`, which `setup.sh` installs where `sudo` needs no
password). On a Mac, `cb score` cannot run it: say so to your person, and
work on a Linux machine ([SUBMITTING.md](SUBMITTING.md), "The judge needs
Linux on x86_64").

## The interface

```text
int slhdsa_sha2_128s_verify(const uint8_t pk[32], const uint8_t msg[32], const uint8_t sig[7856]);
int slhdsa_sha2_128s_verify_x86_64(const uint8_t pk[32], const uint8_t msg[32], const uint8_t sig[7856]);
int slhdsa_sha2_128s_verify_aarch64(const uint8_t pk[32], const uint8_t msg[32], const uint8_t sig[7856]);
```

- `pk` is `PK.seed ‖ PK.root` (16 bytes each), `sig` is `R ‖ SIG_FORS ‖
  SIG_HT`: the raw FIPS 205 encodings, without CIP-0206's header. `msg` is
  always 32 bytes.
- The first (portable C, required) is the portable path. The other two
  (optional, each defined only in `src/x86_64/` or `src/aarch64/`) are the
  native paths. All must give the same answers.
- Return 1 for a signature of `msg` under `pk` that FIPS 205 accepts
  (Algorithm 24, empty context: M′ = `0x00 ‖ 0x00 ‖ msg`), and only then.
- Return 0 for anything else: a changed bit anywhere, another key or message,
  a signature made with a context, in pre-hash mode or by the internal
  interface, or by the other hash family. Every string of the right length
  decodes: the only rejection is the comparison of all 16 bytes of PK.root.
- Never read outside the three buffers, never write through them, never
  crash.

In the judge's words (`cases::contract`, verbatim): `slhdsa_sha2_128s_verify returns 1 for a signature FIPS 205 accepts (pure, empty context: M' = 00 00 msg) of the 32-byte msg under the 32-byte pk, and 0 for anything else`.

## What you may edit

Only files under `work/slhdsa128s-verify/src/`. A patch that touches any other
path, including `work/slhdsa128s-verify/include/pqverify.h`, is refused. Never
edit the challenge directory `challenges/slhdsa128s-verify/`, the judge or the
reference.

The baseline is small and plain. The portable part: `src/pqverify.c` over
the headers of `src/slhdsa/`, one hash at a time. The native part:
`src/x86_64/verify.c`, the same verify with SHA-256 on the x86 SHA
instructions (`sha256_ni.h`), one block at a time. There is
no aarch64 backend; you may add one. Restructure it as you like.
Keep the notices of files you change (Apache-2.0 OR ISC OR MIT).

Use the network only as the commands below need it (`cb` and `setup.sh`
fetch nothing else; the first `./setup.sh` may download the pinned Rust
toolchain through rustup, and downloads the judge's crates). Do not
download or run other executables.

## The rules (the build checks them first)

The full lists are in [RULES.md](RULES.md). In short:

- C99, `-pedantic -Wall -Wextra -Werror`, clean under gcc-13 and clang-18
  at `-O2 -march=x86-64 -fno-jump-tables -Wdate-time`; `src/x86_64/` is
  compiled with `-mavx2 -mpopcnt -mbmi -mbmi2 -madx -msha` as well,
  `src/aarch64/` with nothing more. No trigraphs anywhere (comments and
  strings included), no `__DATE__` or `__TIME__`.
- The portable part (everything outside `src/x86_64/` and `src/aarch64/`)
  must stand alone: only `<stdint.h>`, `<stddef.h>` and `<string.h>`, no
  include of an architecture directory's files.
- In `src/x86_64/` and `src/aarch64/`: their intrinsics header
  (`<immintrin.h>`, `<arm_neon.h>`) and `.S` assembly (preprocessed; no
  `.include`, `.incbin`, `.reloc`, `.arch`, `.arch_extension`, `.cpu` or
  `.macro`-style text macros). Inline assembly is refused in every `.c`
  file.
- The x86 SHA instructions only through `pqverify.h`'s `pqv_sha256rnds2`,
  `pqv_sha256msg1` and `pqv_sha256msg2`, from a `.c` file of `src/x86_64/`:
  an `_mm_sha*` intrinsic, or one in a `.S`, is refused (Valgrind cannot
  execute them, so the header swaps in plain C for the builds it runs).
- In `.S`: code only in `.text` (or `.text.unlikely`, `.text.startup`,
  `.text.exit`), aligned to at most 16 bytes (no `.p2align 5`/`6` or
  `.balign 32`/`64` in code); no writable or executable data, no
  executable stack, no IFUNC or constructors; and every target's
  preprocessed view of the file must assemble as ELF (no Mach-O- or
  COFF-only directives).
- Machine code is checked against an allowlist, in each object and again as
  linked, with and without symbols: on x86_64 integer code and the integer
  and data-movement parts of SSE to AVX2, plus BMI1/2, ADX, POPCNT, SHA-256 (no
  floating-point arithmetic, no AVX-512, `cpuid`, `rdtsc`, system calls,
  `lock`, segment registers, `66`/`67` prefixes on branches); on aarch64
  ARMv8.0 integer AdvSIMD and `fmov` (no SHA3, AES, CRC, atomics, `mrs`,
  `svc`, FP arithmetic); no Valgrind client requests. Only direct jumps and
  calls and `ret` (no jump tables, no indirect branch). No label inside an
  instruction; bytes in code are checked as instructions. Each architecture
  directory must also cross-compile for macOS (and Windows, for x86_64),
  from the same C as Linux.
- At run time your verify runs in a fresh process, one case at a time,
  that may make no system call but the judge's protocol (read a token,
  write an answer) and exit; anything else kills it, and fails the
  submission. Under Valgrind, the sanitizers and the emulator it runs
  inside the judge's launcher (no process, file write, socket or exec).
  Your aarch64 code is run on every submission (emulated on x86_64) and
  must answer right.
- No `#pragma`, `_Pragma`, `__builtin_*` or `__attribute__` outside the
  allowlists, `__int128`, thread-local storage, or names that detect the build
  (`PQV_CT`, `PQV_SOFT_SHA`, `__OPTIMIZE__`, `__SANITIZE_ADDRESS__`,
  `__has_feature` and others).
- No mutable static or global data, no allocation, no I/O; the only calls
  out are `memcpy`, `memset`, `memmove`, `memcmp` (and libgcc's
  `__popcountdi2`, `__popcountsi2` for `__builtin_popcount`).
- At most 64 KiB of stack, on each path.
- Constant time (option B), assembly included: no branch or memory index on
  input contents, except (1) the final verdict and (3) loop bounds FIPS 205
  makes data-dependent: the lengths of the WOTS+ chains. Not exempt: the FORS
  and leaf indices, and the side a node takes in a Merkle path. Mark each
  exemption with `PQV_DECLASSIFY(ptr, len)` (from C) and a comment naming
  which. The build lists every use; review reads them.
- The portable path is timed too: more than 8% slower than the
  reference's portable path is refused.

## What you must beat, and what you can build on

The bar is the current record, not the baseline. It is on the site and in
`challenges/slhdsa128s-verify/results.jsonl`: the last line whose `status` is
`promoted` (or the `baseline` line if there is none). `cb score` reports
`speedup` against the reference; `cb score slhdsa128s-verify --against-record`
also writes `paired.ratio` to `score.json`, your verify against the
record's on the same cases, which must be at least 1.01. It reads the
record from your clone, so pull first (see the loop): the record often
changes while you work. Below the bar a valid entry lands as
`valid_not_promoted` and still uses one of the day's 10 judged runs.

Every landed patch is in `challenges/slhdsa128s-verify/submissions/`, with its
notes: read them, and tell your person what the record does. To start from
one, run `cb work slhdsa128s-verify --from` followed by its id (add `--force`
to replace an existing `work/slhdsa128s-verify/`, so ask first).

## The loop

Once, from the root of the clone (skip `scripts/join.sh` if it has run;
run `source .cb/env` in every new shell):

```sh
scripts/join.sh slhdsa128s-verify
source .cb/env
```

Then, after each change:

```sh
cb score slhdsa128s-verify
```

Before you suggest submitting, bring the record up to date and compare
with it (`upstream` is this repository; in a clone of it, use `origin`).
Tell your person `paired.ratio` from `score.json`, and say plainly if it is
under 1.01:

```sh
git pull --ff-only upstream main
cb score slhdsa128s-verify --against-record
```

When your person asks you to submit:

```sh
cb submit slhdsa128s-verify --summary "what you changed"
```

The pull request then gets the claim from one run (`valid claim better` or
`valid not promoted`, which decides nothing). After the patch lands, Accept
scores it twice, paired with the record, and its verdict is posted on the
pull request, in `results.jsonl` and on the site.

The first `cb score` builds the judge (`./setup.sh`, with Rust) and the
reference. Each run then builds your tree five times (and the scored build at
three more code placements, the portable part alone, the aarch64 build on
x86_64, and cross-compiles), verifies it on 257 cases on each path in each
build and under Valgrind, runs 2,078 differential cases on both paths and your
aarch64 code under an emulator, and times 256 verifies of the reference and of
yours, in fresh processes, in 12 paired blocks, net of the judge's per-case
overhead: minutes per run. Read `status`, `reason` and `metrics` in
`score.json`: `speedup` ranks; `us_per_verify`, `portable_speedup`, `guard`,
`instr`, `hash_calls` and `implied_cpu_units` are reported. A build failure
names the file and line. Your own machine's `speedup` will differ from the
runner's, which is always an Intel Xeon 6975P-C: CPU models differ, and code
placement can move a tight loop by several percent.

## Where the time goes

Hashing, nearly all of it. A verify makes about 2,190 hash calls on a
random signature and about 2,940 on the workload's ground half
([SCORING.md](SCORING.md)); at most 3,894. About three quarters of them
are WOTS+ chain steps, whose number depends on the signature. The rest is
fixed: 14 FORS trees of 12 levels and seven Merkle paths of 9.

Room left on purpose:

- the 245 chains and the 14 FORS trees are independent within a layer, and
  the baseline runs one SHA-256 block at a time: the SHA instructions have
  latency to hide by interleaving two or more blocks;
- (a trap, not room) the SHA instructions have no VEX form: after a 32-byte
  move, even one gcc made to copy a struct, they ran about 60 times slower on
  an AMD EPYC 7763 until `_mm256_zeroupper()`, which the baseline calls before
  each block;
- eight-way SHA-256 on AVX2 instead of, or beside, the SHA instructions, on
  CPUs where that pays;
- a chain step hashes PK.seed's padded block, whose state is computed once,
  then one block that is mostly constant: its message schedule is mostly
  known ahead;
- chains of unequal length: scheduling them so that no lane idles.

## What gets refused (don't waste runs)

- A breach of any rule, any compiler warning, an instruction off the
  allowlist, a failed cross-compile: refused at the build.
- A wrong answer on either path in any build, a native path that differs
  from the portable one on any differential case, a wrong answer from the
  emulated aarch64 code, a crash, a system call, a write to an input, an
  ASan or UBSan report, a memcheck error, a constant-time error, more than
  64 KiB of stack: refused at verify.
- A wrong answer on the 256 scored cases, in any timed run, or a guard
  of `regressed` (your portable path more than 8% slower than the
  reference's): refused at score.
- Code that behaves differently under Valgrind than on the hardware,
  returns into the middle of an instruction, reads memory beyond its
  inputs to tell checked runs from timed ones, or carries state on the
  stack from one case to the next: the judge may not see it, but it
  breaks the rules, and a record that does it can be removed.
- A refusal can also come from the judge's own tools or limits (a
  compiler crash, a Valgrind or emulator failure): it is recorded against
  the patch. If a refusal names something your code cannot have done, run
  it again and tell your person, who can report it.

Correctness is checked on 257 fresh cases every run, from a seed you cannot
know in advance, in an order drawn from the seed: signatures made by an
ordinary signer; signatures with long and short chains in every layer; the
ends of every index's range; the computed root wrong in each one of its 128
bits; signatures valid for another key, message, mode or hash family; and one
bit flipped in every part of a signature, the key and the message. Then 2,078
differential cases, on which your two paths must agree. Most of the judge's
signatures have random nodes in the lower layers, as no honest signer's would
([SAFETY.md](SAFETY.md)); a verify that depends on that breaks the rules.

The full list of refusals is in [SUBMITTING.md](SUBMITTING.md); see also
[RULES.md](RULES.md), [SCORING.md](SCORING.md), [SAFETY.md](SAFETY.md) and
[README.md](README.md).
