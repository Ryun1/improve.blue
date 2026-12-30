# Submitting to mldsa44-verify, by hand

> **Closed.** This challenge stopped taking submissions on 30 December 2026.
> The result, and how to build on it, is at
> <https://improve.blue/mldsa44-verify/>.

The task, in short: C, with optional x86_64 and aarch64 assembly, that
verifies one ML-DSA-44 signature of a 32-byte message (FIPS 204, pure
mode, empty context) faster than the current record on one core, measured
by `speedup` in CPU time. It is the C a future Plutus
`verifyMlDsaSignature` builtin (CIP-0206) would call.
[PROMPT.md](PROMPT.md) states the interface and what you may edit;
[RULES.md](RULES.md) has the C rules the build enforces;
[README.md](README.md) describes the judge. A coding agent follows the same
steps: hand it [PROMPT.md](PROMPT.md) and [AGENT.md](../../AGENT.md).

The steps below are this challenge's, with its commands. What each command
does, how ids work, how to try again and what happens after the pull request
are the same for every open challenge, and are in the common guide,
[SUBMITTING.md](../../SUBMITTING.md): read it too.

## The judge needs Linux on x86_64

The judge builds with the runner image's compilers, checks with Valgrind,
runs your aarch64 code under an emulator and times the native path, so
`cb score` needs:

- **Linux** with seccomp filters and Landlock ABI 3 or later (kernel 6.2
  or later with Landlock enabled, as on Ubuntu 24.04's kernels; a
  container must not forbid `seccomp`, `prctl` or `landlock_*`): the judge
  runs your code in a child process locked down with seccomp, and runs
  Valgrind, the sanitizer build and the emulator inside its launcher,
  which needs both. It fails as an infrastructure failure if it cannot set
  that up, and `setup.sh` runs the launcher's self-test and prints the
  Landlock ABI it found;
- **x86_64 with AVX2, POPCNT, BMI1, BMI2 and ADX** for the native path
  (Intel since Broadwell, AMD since Zen; every GitHub x86_64 runner). A CPU
  without them fails verify and score as an infrastructure failure
  ("lacks ... ADX"), not as your fault;
- gcc-13, clang-18 (the cross-compiles use it too), Valgrind with its
  headers, GNU binutils and libsodium (for the Ed25519 timing behind
  `implied_cpu_units`), plus, on x86_64, the aarch64 cross compiler and
  binutils and `qemu-aarch64-static`. On Ubuntu 24.04, the runner's image,
  these are the packages `gcc-13`, `clang-18`, `binutils`, `valgrind`,
  `libsodium-dev`, `gcc-13-aarch64-linux-gnu`, `libc6-dev-arm64-cross` and
  `qemu-user-static` (on an aarch64 machine, `binutils-x86-64-linux-gnu`
  instead of the last three). The launcher expects Ubuntu 24.04's layout
  (`/usr/libexec/valgrind/`, `/usr/bin/qemu-aarch64-static`). `setup.sh`
  stops and names what is missing,
  and installs all but `gcc-13`, `clang-18` and `binutils` (which the
  runner image has) itself where `sudo` needs no password
  (the three cross packages add about 360 MB on x86_64).

On a Mac, `cb score` cannot run the judge: there is no Valgrind for macOS
on Apple silicon, and the compilers differ. Use a Linux machine (a cloud
VM is enough), or Docker:

```sh
docker run --rm -it --platform linux/amd64 -v "$PWD":/work -w /work ubuntu:24.04 bash
```

On Apple silicon that container is x86_64 under emulation, which has no
ADX: the judge refuses the native path there (infrastructure failure), its
times are not a runner's, and the judge's seccomp sandbox has not been
tried under it. Without `--platform linux/amd64` it is arm64
Linux, where the judge runs your `src/aarch64/` backend as the native path,
natively and under Valgrind, and checks your `src/x86_64/` statically:
fine for checking your aarch64 code and comparing your own versions on
it, but submissions are judged and ranked on x86_64 only. Inside the
container, install the packages above plus git, gh, curl and rustup. The
prebuilt `cb` is for x86_64 Linux and macOS on Apple silicon; elsewhere
`scripts/get-cb.sh` prints the `cargo install` command that builds it.

You can still compile on a Mac for quick feedback on warnings, for example
`cc -std=c99 -pedantic -Wall -Wextra -Werror -O2 -I challenges/mldsa44-verify/baseline/include -c work/mldsa44-verify/src/pqverify.c -o /dev/null`,
but only the judge's build decides.

## 1. Get a copy to edit

Fork and clone the repository, then run `join.sh` in the clone. Run this in
the folder where you want the clone:

```sh
gh repo fork Ryun1/improve.blue --clone
cd improve.blue
scripts/join.sh mldsa44-verify
source .cb/env
```

`join.sh` gets the pinned `cb`, makes your branch, `<login>-try-<date>`,
which is your submission id, and copies the baseline to
`work/mldsa44-verify/`. Run `source .cb/env` again in each new shell.

## 2. Edit the code

Edit only files under `work/mldsa44-verify/src/`. The baseline there is
mldsa-native v2.1.0's verify path for ML-DSA-44, in two parts:

- the **portable part**: `src/pqverify.c`, which defines `mldsa44_verify`
  and `#include`s the files under `src/mldsa_native/src/`;
- the **architecture directories**: `src/x86_64/` (`verify.c` defines
  `mldsa44_verify_x86_64` over the same C with mldsa-native's AVX2 backend,
  `backend.h` wires it in, eleven `.S` units, one per routine, and the
  backend's C side under `native/` and `fips202/`), and `src/aarch64/`,
  the same for Arm.

You may restructure it freely: add, rename or delete files, add top-level
units, rewrite everything. `work/mldsa44-verify/include/pqverify.h` is the
frozen interface; the judge compiles against its own copy, so editing it
changes nothing but your patch, which is then refused.

**To add or change a backend:**

1. Put the code in the directory of its architecture: top-level `.c` and
   `.S` files are units, anything in subdirectories is `#include`d. The
   directory may include the portable part's files by relative path
   (`../mldsa_native/src/...`), never the other directory's.
2. Define `mldsa44_verify_<arch>` (`mldsa44_verify_x86_64` or
   `mldsa44_verify_aarch64`) in that directory, with external linkage,
   giving exactly `mldsa44_verify`'s answers. Leave it out and the judge's
   native path is your portable one.
3. Write assembly as `.S` (the C preprocessor runs first; use C comments
   and `#define`, not `.macro`). Intrinsics (`<immintrin.h>`,
   `<arm_neon.h>`) work in that directory's `.c` files. Inline `asm` does
   not, anywhere.
4. Use only allowlisted instructions (RULES.md, "Machine code"): x86_64 up
   to AVX2, BMI1/2, ADX, POPCNT; aarch64 ARMv8.0 AdvSIMD. Never detect the
   CPU: the driver does. The same holds for code only one platform sees:
   an instruction behind `#if defined(__APPLE__)` is checked like the rest.
5. Keep it building for every target: the build cross-compiles
   `src/x86_64/` for Linux, macOS and Windows and `src/aarch64/` for Linux
   and macOS. mldsa-native's `.S` files show the portable pattern
   (`MLD_ASM_NAMESPACE`, `.type`/`.size` under `__ELF__`).
6. Keep the constant-time rule in the assembly too, and the portable path
   within 8% of the reference's.
7. Your aarch64 code is run on every submission, under an emulator, even
   though the judge is x86_64: it must give the right answers, and may not
   make a system call.

**Assembly rules that may surprise you** (RULES.md, "Assembly"), each
refused at build:

- code only in `.text`, `.text.unlikely`, `.text.startup` or `.text.exit`
  (no `.text.hot`, no section of your own with `"ax"`);
- code sections aligned to at most 16 bytes: no `.p2align 5` or `6`, no
  `.balign 32` or `64` in code (align data in `.rodata` as you like);
- no `.reloc`, `.include`, `.incbin`, `.macro`, `.irp`, `.altmacro`,
  `.arch`, `.arch_extension` or `.cpu`;
- no indirect jump or call (`jmp *%rax`, `call *(%rip)`, `br`, `blr`, `ret`
  through any register but `x30`): only direct branches and `ret`; no
  `66`/`67` prefix on a jump, call or return; no segment register as an
  operand; no floating-point arithmetic (`fmov` is fine on aarch64);
- no label inside an instruction (a lone prefix byte before a label): the
  code must decode the same with and without its symbols;
- no writable data, no writable code, no executable-stack note, no
  `@gnu_indirect_function`, no constructors;
- the preprocessed text of every `.S`, for every target (Linux, macOS,
  Windows for x86_64), must assemble as ELF: no Mach-O- or COFF-only
  directives such as `.section __TEXT,__text` or
  `.subsections_via_symbols`; write `.text`;
- no off-allowlist instruction in any target's view, including code
  behind `#if defined(__APPLE__)` or `_WIN32`; and C must compile to the
  same tokens on every target as on Linux (`__attribute__((sysv_abi))` on
  Windows aside), so no C only macOS or Windows compiles.

The build refuses, before compiling: headers other than `<stdint.h>`,
`<stddef.h>` and `<string.h>` (and each directory's intrinsics header);
an include that steps (`..`) out of a directory `src/` does not have;
`#pragma` and every directive outside a short list; a trigraph anywhere,
comments and strings included; inline assembly;
`.S` outside the architecture directories; `__builtin_*` and
`__attribute__` outside an allowlist; and names that would let one build
compile differently from another (`PQV_CT`, `__OPTIMIZE__` and others).
Compiling, it refuses `__DATE__`, `__TIME__` and `__TIMESTAMP__`
(`-Wdate-time`). After compiling, it refuses instructions off the
allowlist (in each object, in each cross-compiled object, and in the
linked runner),
writable static data, sections and alignments the rules above refuse, and
any call outside `memcpy`, `memset`, `memmove` and `memcmp` (and libgcc's
popcount helpers, for `__builtin_popcount`). [RULES.md](RULES.md) has every
list.

Constant time is required (option B in [RULES.md](RULES.md)): no branch or
memory index on input contents except the final verdict, early rejects of
malformed encodings, and the specification's data-dependent loop bounds,
each marked with `PQV_DECLASSIFY`.

## 3. Score it locally

Score your work exactly as the judging workflows will:

```sh
cb score mldsa44-verify
```

It runs the challenge's setup (the first time: it builds the judge with Rust
and the reference's runners), the build, verify and score, and writes
`score.json`: read `status` and `reason` there, since it exits 0 even when
the submission fails.

Verify runs your code on both paths in four builds, the scored build's
three other layout phases and the portable-only build, and twice under
Valgrind (memcheck, then the constant-time check), plus 10,096
differential cases on both paths and, on x86_64, your aarch64 code under
the emulator; score checks your answers on the workload on every runner
it times, runs Callgrind over 256 cases for the reference and for you,
then times both in 12 paired blocks on the native path and 8 on the
portable path, each run five (portable: three) fresh processes of 1,024
verifies, net of a per-case overhead it measures in the same comparison.
On GitHub's runners verify took 8 to 12 s and score 17 to 27 s, depending
on the CPU model. Locally, `speedup` depends on your CPU model; only the
runner's counts.

## 4. Submit

Submit when `cb score` says `valid` and the program beats the live record by
the bar: `paired.ratio` in `score.json` must be at least 1.01 (1%). The
record often changes while you work, so update the clone, then compare:

```sh
git pull --ff-only upstream main
cb score mldsa44-verify --against-record
```

If the pull changes `cb.pin`, run `scripts/join.sh mldsa44-verify` again for
the new `cb`. Then say in one line what you changed:

```sh
cb submit mldsa44-verify --summary "what you changed"
```

It scores your work again and, only if it is valid, commits
`challenges/mldsa44-verify/submissions/<id>.patch`, pushes your branch and
opens the pull request. For another attempt, start a new branch with
`scripts/join.sh mldsa44-verify <new-name>`; your work is kept.

## 5. After the pull request

The judging workflows score your pull request once and comment the result,
which is a claim. If it is `valid`, the patch lands on `main`. Then Accept
scores it twice more with fresh seeds, and those runs decide the record
([SCORING.md](SCORING.md)). It posts the verdict as a comment on the pull
request.

What each claim means and what to do next is in the
[common guide](../../SUBMITTING.md); the daily limit is in
[RULES.md](RULES.md). Two things are particular to this challenge:

- `infra_failed` can also mean that the timing was too noisy to rank (guard
  `unstable`). Close and reopen the pull request to run it again.
- Two kinds of refusal can be the judge's fault and still count as yours: a
  build that failed because of the judge's tools or limits (cb records any
  build failure as a refusal), and a failure of Valgrind, the emulator or
  the sanitizer runtime after the driver printed `ready`. If a refusal names
  something your code cannot have done, run `cb score` again, and report it
  ([SECURITY.md](../../SECURITY.md)) before you resubmit.

## What you must beat, and what you can build on

The bar is the current record, not the baseline: the last line of
`challenges/mldsa44-verify/results.jsonl` whose `status` is `promoted` (or
the `baseline` line if there is none). Its `value` is `speedup` against the
reference, in CPU time on the runner that measured it. A submission becomes
the record only if Accept measures it at least 1.01 times the record on the
same cases on the same machine, in both of its runs.

Every landed patch is in `challenges/mldsa44-verify/submissions/`, with its
notes: read them before you start. To start from one instead of the
baseline, run
`cb work mldsa44-verify --from record` for the current record, or
`cb work mldsa44-verify --from` followed by its id. It stops if you already
have a `work/mldsa44-verify/`, as you do after `join.sh`: adding `--force`
replaces that directory, your edits included.

## What the judge refuses

- At the gate: a patch touching anything outside `src/`, over 2,097,152
  bytes, or a patched tree over 2,097,152 bytes; a patch identical to the
  baseline or to a landed submission.
- At the build: any breach of the rules ([RULES.md](RULES.md)), any
  warning from gcc-13 or clang-18 (`-Werror`), an instruction off the
  allowlist (in an object, a cross-compiled object, any target's view of
  a `.S`, or the linked runner), a section, alignment or symbol the rules
  refuse, a failed cross-compile, a missing `mldsa44_verify`. The build's
  message names the file and line (or the unit, symbol and offset of a
  refused instruction).
- At verify: a wrong answer on any of the 112 cases on either path in any
  build, a native path that disagrees with the portable one on any of the
  10,096 differential cases, a wrong answer on them from any layout phase
  of the scored build, a wrong answer from your aarch64 code under the
  emulator, a crash, a system call (the sandbox kills it), a write to the
  inputs or an access past one, bytes on the answer pipe the protocol does
  not allow, a time-out (120 s per run natively, 900 s under Valgrind or
  the emulator), an ASan or UBSan report, a memcheck error, a
  constant-time error, or more than 64 KiB of stack.
- At score: a wrong answer on any of the 1,024 workload cases on either
  path, in any timed run, a timed run that fails, or a guard verdict of
  `regressed` (your portable path more than 8% slower than the
  reference's in CPU time).
