# Fix notes: the judge after review 3 (fixes 1 and 2, merged and run on GitHub's runners)

Branch `mldsa44-asm`. This replaces FIX1-NOTES.md and FIX2-NOTES.md. It covers:

- fix 1, the run-time half: the sandboxed runner, kernel CPU time, inputs, workload;
- fix 2, the static half: the linked-code check, sections and segments, the merged `.text`, the cross scans and
  disassembly, and the emulated aarch64 run under a seccomp launcher;
- what the runner integration added (dated 2026-12-12).

Prose docs are not edited. The statements now wrong are listed at the end.

**Status.** Everything below was run on GitHub's own runners:

- 8 integration runs (`spike/integration.sh` on the throwaway branch `spike/asm-integration`), 28 VMs in all,
  ubuntu-24.04 x86_64 and ubuntu-24.04-arm;
- CPU models seen: Intel Xeon 6975P-C, 6973P-C and Platinum 8573C; AMD EPYC 7763, 9V45 and 9V74;
  Neoverse-N2 and V3.

On the last run (r8, 3 x86_64 and 3 aarch64 VMs), every VM passed every step:

- setup, the cached setup, build, verify ×2 and bench ×5, then verify and bench as `nobody`;
- `cargo test --locked --release`, 90 tests, `sandbox.rs` included. `emubox.rs` runs on x86_64 and says it is
  skipped on aarch64, by design;
- every preflight patch and every exploit, rejected for the reason it was written for.

Run on macOS as well: `cargo fmt --all --check`, and `cargo clippy --locked --all-targets -- -D warnings`
both for the host and with `--target x86_64-unknown-linux-gnu` (so the Linux-only tests are linted).

## What the score and verdicts depend on now (fix 1)

- **`judge/c/runner.c`, supervisor and sandboxed child.**
  - Cases go into one read-only arena, every field 64-byte aligned with unaddressable gaps (memcheck and ASan
    poison), `mprotect(PROT_READ)` before any tree code.
  - Natively, `check` and `time` fork a child per run. The child sets `PR_SET_PDEATHSIG`, writes no core, and
    closes fds 0–2. It runs the verify thread on the judge's painted 1 MiB stack. Each thread is locked by
    seccomp: the main thread to futex/exit/sigreturn; the verify thread, after it arms the guard and says
    "R", to exit_group/exit/rt_sigreturn.
  - The supervisor `wait4`s and takes `ru_utime + ru_stime`. Classification: before "R" (or "F") is infra;
    after it, a signal (SIGSYS named), a non-zero exit (70 included), a write to the inputs or a missing
    `DONE` is the candidate's.
  - `time <children> <cpu>`: K fresh children, one line each, `run <cpu_ns> <wall_ns> <answers>`.
  - `check-plain`, Valgrind and the sanitizer build run in one process and print `ready` before tree code. A
    failure after `ready` is the candidate's.
- **`ckit::runner`**: the headers (`sandbox`, `ready`) and the classification; `Timed` per child.
- **`ckit::guard`**:
  - a run's value is the minimum over its children of CPU time / n;
  - every child's answers are checked on both sides (a wrong answer from the reference is infra);
  - `cross_block` is NaN for a phase with fewer than two blocks;
  - order is mirrored per phase;
  - the verdict looks at the scored comparison's stability first, then `regressed` only when the portable
    comparison is stable;
  - it reports `child_spread` and `max_wall_cpu`.
- **Workload (`harness::cases`)**: 1,024 cases with a fresh key each. 256 one-bit twins sit at seeded shuffled
  positions. Generation runs on every core.
- **Bench**:
  - K = 5 children on the native path, 12 blocks;
  - the portable guard on `gcc-portable`: K = 3, 8 blocks, one phase;
  - Callgrind over 256 cases;
  - timing on the highest allowed CPU;
  - `layout_shifts` from `toolchain::tree_code_start`;
  - a garbled `CB_PERF_*` is infra.
- **`.bin/gcc-portable`**: the scored flags with only the portable units, `build_variant(…, only_portable =
  true)`. There are nine outputs.

## What each static finding became (fix 2), with its evidence

| Finding | Built | Evidence |
|---|---|---|
| M2 linked code | `toolchain::check_runner` on every linked runner, the static emulated one included. The tree's code is one range `[pqv_tree_text_begin, pqv_tree_text_end)`; its size must equal the merged `.text`. That range is disassembled as linked and goes through `machine::check_linked`: no gaps, every instruction on the allowlist, every direct branch onto an instruction start inside the range or onto an allowed import. An import is a global `T`/`W` symbol the build may call, or a PLT entry for one: named by objdump (`memcpy@plt`), or for the static aarch64 runner's unnamed IFUNC stubs (`<.plt+0x30>`) by the relocation of the GOT slot they jump through (`plt_slots`, `slot_names`). | unit tests `linked_hidden_jump_is_refused`, `linked_relocated_word_is_checked`, `branch_targets`, `plt_and_markers`, `plt_slots_and_their_names`; runners: preflight `hidden-jump`, review `exploit-hidden` refused |
| M2 `.reloc` | in `policy::ASM_REFUSED` | `reloc_is_refused_in_assembly`; preflight `reloc`, review `exploit-reloc` refused on both hosts |
| M2 Valgrind requests | `machine::valgrind_preambles`, at every byte offset of the linked tree and of every cross-built ELF object's code | `valgrind_preamble_at_any_offset`; preflight `valgrind-request`, review `exploit-cache`, fix 1's `exploit-stackcache` refused on both hosts |
| M3 sections | `section_problems` per unit, on the merged object and on every cross-built ELF object. Refused: non-empty writable allocated sections (except `.data.rel.ro`, and ASan's own), W+X, TLS, an executable `.note.GNU-stack`, init/fini/preinit arrays and `.init*`/`.fini*`/`.ctors*`/`.dtors*`; IFUNC (`i`) and unique (`u`) symbols | `section_refusals`, `sections_are_read_and_the_baselines_pass`; preflight `awx`, `exec-stack`, `ifunc`; fix 1's hooks `ifunc`, `init`, `preinit`; review `exploit-awx`, `exploit-xstack` refused |
| M3 segments | `LINK_FLAGS` on every link: `-z noexecstack -z separate-code --error-rwx-segments --error-execstack`. Ubuntu 24.04's ld 2.42 accepts all four, on both hosts and for the aarch64 cross link. `segment_problems`: no W+E `LOAD`, and `GNU_STACK` present and not E | `segments`, `merge_script_and_link_flags`; every linked runner passes on the runners |
| S3 layout | `MERGE_SCRIPT` (`ld -r -T`) merges the code into one `.text`. Per unit, only `.text`, `.text.unlikely`, `.text.startup` and `.text.exit` may be executable, aligned at most 16. `tree_code_start` and `layout_problem` hold the phases at 0/16/32/48 mod 64 | `layout_shifts_must_be_the_phases`; preflight `text-hot`, `p2align`, review `exploit-hot` refused; `layout_shifts` = `0,16,32,48` in all 186 runner benches |
| S2 cross scans | For each cross triple, the preprocessed policy scan of the portable units and that arch's units, plain and, where no gcc of this judge builds the target, with `-U__clang__`. `sysv_abi` allowed only for Windows | `target_attributes_extend_the_list`, `os_conditional_inline_asm_is_seen_by_that_targets_scan`; preflight `os-asm`, review `exploit-osasm` refused |
| S1 static | **Changed on the runners**: GNU objdump there reads no Mach-O (the first run failed on `x86_64-apple-darwin`). Only ELF objects are disassembled. Every `.S`, as preprocessed for each target and view, is assembled as ELF for its architecture (`assembled_as_elf`) and gets the machine check plus `elf_object_problems` (sections, IFUNC, Valgrind preambles). A `.S` that does not assemble as ELF (a Mach-O- or COFF-only directive) is refused with that rule. C units of ELF triples are compiled, disassembled and object-checked; C units of Mach-O and COFF triples are compiled and policy-scanned only (they hold no assembly) | `non_elf_assembly_is_checked_as_elf`; new preflight `apple-asm` (`cpuid` only `__APPLE__` sees) refused on both hosts |
| S1 run | x86_64 judges build `.bin/gcc-aarch64` (static, with the `gcc` build's flags). Verify runs its native path with `check-plain` under `qemu-aarch64-static`, inside `judge/bin/emubox`, on the 102 verify cases and every 5th differential case (2,007). Answers only | preflight `aarch64-hidden-syscall` rejected on x86_64 ("the emulator was killed by the launcher's system-call filter"); the stack-cache exploit without its preamble rejected there by a wrong answer in the emulated differential |

### Which x86_64-only patches bite on the aarch64 judge

The aarch64 judge never runs `src/x86_64/`, but its cross checks refuse every x86_64-only patch:

- `hidden-jump`, `rdtsc`, `syscall`, `avx512`: the machine check of the cross-built ELF object;
- `awx`, `text-hot`, `p2align`, `ifunc`, `valgrind-request`: `elf_object_problems`;
- `exec-stack`: same, in the `-U__clang__` view;
- `apple-asm`: the ELF-assembled macOS view;
- `asm`, `asm-in-arch-c`, `os-asm`: the preprocessed scan.

None needs the x86_64 judge. The x86_64 judge, in turn, refuses every aarch64-only patch through the same
cross checks (`exploit-awx`, `-hot`, `-xstack`, `-reloc`, `-osasm` and fix 1's hooks), or at verify through the
emulated run.

`aarch64-hidden-syscall` runs natively on the aarch64 judge, inside fix 1's sandbox, and ends as
"killed by signal 11". Its scan for a `svc` runs off the mapped code of the dynamic runner first.

## The launcher (judge/c/emubox.c)

Under qemu user mode, a guest `svc` is a host system call. So the emulator runs only inside `emubox`, which:

1. sets `PR_SET_NO_NEW_PRIVS`;
2. closes every fd above 2;
3. sets a hard core-file limit of 0;
4. installs the filter (architecture checked, x32 refused, default kill-process);
5. execs the emulator with an empty environment.

setup.sh builds it, runs the reference under it and compares the answers with `check`'s. A filter too tight
for the host therefore fails setup as infra, never an entrant.

Verdicts:

- the candidate's: SIGSYS, a crash, a wrong answer, or anything after the runner's `ready`;
- infra: a missing launcher or emulator, the launcher's exit 125, or a failure before `ready`.

The list was taken with `strace -f` on the runner, from honest runs (the verify cases, and the whole 10,031-case
differential, three times each to a pipe and to `/dev/null`) and from a crashing guest. It allows:

| Call | Condition | Why |
|---|---|---|
| `read`, `pread64` | any | stdin (cases), the guest ELF, `/proc/self` |
| `write` | fd 1 or 2 | answers, qemu's messages |
| `mmap`, `mprotect`, `munmap`, `mremap`, `madvise`, `brk` | any | guest memory, the translation cache |
| `rt_sigaction`, `rt_sigprocmask`, `rt_sigreturn` | any | qemu's signal emulation |
| `rt_sigsuspend` | any | qemu waits there for the fatal signal it re-raises on itself |
| `futex`, `set_robust_list`, `set_tid_address`, `rseq` | any | qemu's RCU thread and the runner's threads |
| `clone` | `CLONE_VM\|CLONE_THREAD\|CLONE_SIGHAND` all set | threads only; no new process |
| `clone3` | answered `ENOSYS` | flags in memory, not inspectable; glibc falls back to `clone` (seen in the trace) |
| `kill`, `tgkill` | first argument = the launcher's pid (baked in; execve keeps it) | qemu's `kill(getpid(), SIGSEGV)` when a guest crashes |
| `prlimit64` | pid 0; reading any limit; setting only `RLIMIT_CORE` | qemu reads `RLIMIT_STACK`, and zeroes the core limit before re-raising (the hard limit is already 0) |
| `exit`, `exit_group`, `arch_prctl` | any | exit; the static emulator's TLS |
| `getpid`, `gettid`, `get[e]uid`, `get[e]gid`, `uname`, `getrandom`, `clock_gettime`, `clock_nanosleep`, `sysinfo` | any | start-up queries; the RCU thread's sleep |
| `openat` | none of `O_WRONLY\|O_RDWR\|O_CREAT\|O_TRUNC\|O_APPEND\|O_TMPFILE` | the guest, `/proc/sys/vm/mmap_min_addr` |
| `fstat`, `newfstatat`, `readlink`, `readlinkat`, `lseek`, `close`, `getcwd` | any | qemu's path and `/proc/self/exe` lookups |
| `ioctl` | `TCGETS` only | glibc's isatty on a character-device stdout. A run to `/dev/null` was killed without it |
| `execve` | any | the launcher's own exec. Seccomp cannot read the path; a later exec stays under the same filter and `no_new_privs`, and can create or write nothing |

Everything else kills the process, including `fork`, `vfork`, a process `clone`, signals to other pids,
`ptrace`, sockets, `setpriority`, `sched_set*`, `prctl`, other `ioctl`s, file creation, `unlink`, `rename`,
`chmod` and `mount`.

Removed after the trace, because qemu did not use them: `sigaltstack`, `membarrier`, `sched_yield`,
`sched_getaffinity`, `nanosleep`, `gettimeofday`, `open`, `writev`.

`harness/tests/emubox.rs` runs on x86_64 runners, both natively (static) and as a static aarch64 guest:

- `ok` and `thread` succeed;
- `fork`, `write`, `socket`, `signal` (to the parent and to pid 1), `nice`, `ptrace` and `ioctl` (TIOCSTI)
  die of SIGSYS. Under qemu, `ptrace` is answered `ENOSYS` by qemu itself, without a host call;
- `crash` dies of SIGSEGV, not SIGSYS, so a guest crash is told apart from a filter kill.

Bugs found on the runners and fixed:

- `ioctl` was needed for `/dev/null`;
- the core-limit `prlimit64` and `rt_sigsuspend` were needed for a crashing guest;
- `-D_GNU_SOURCE` was given twice in the test;
- the native test program has to be static.

## Measurements (GitHub runners, 2026-12-12)

**Times** (setup measured with apt done before it):

| | x86_64 | aarch64 (Neoverse-N2/V3) |
|---|---|---|
| apt update / base packages | 6–16 s / 12–21 s | 7–13 s / 13–26 s |
| apt, the new cross packages | 4–9 s, +364 MB (`gcc-13-aarch64-linux-gnu libc6-dev-arm64-cross qemu-user-static`) | 5–7 s, +18 MB (`binutils-x86-64-linux-gnu`) |
| setup after apt (cargo ≈ 11–16 s, then the reference's 9 runners and the emulated self-test) | 48–64 s | 42–69 s |
| setup, cached | 1 s | 0 s |
| build | 20–33 s | 23–26 s |
| verify (incl. the emulated run on x86_64) | 9–17 s | 9–12 s; 15–16 s as `nobody` |
| bench | 14–21 s | 17–18 s |
| emulated: 10,031 cases under qemu+filter | 2–3 s | — |

A full setup with apt took 103 s on x86_64 and 82 s on aarch64 (r2). There is no "before" on the same runners:
the old judge was measured only in Docker. There, arm64 setup took 36 s and build 15 s; amd64 under Rosetta,
setup 2 m 40 s and build 1 m 15 s.

**`wait4` against the child's own `CLOCK_PROCESS_CPUTIME_ID`**:

- A 57 ms child (x86_64 6975P-C): wait4 exceeds the clock by 34–71 µs, 0.06–0.12%, all in `ru_utime`.
- A 53 ms child (Neoverse-N2): it exceeds it by 77–114 µs. The tick sometimes moves ~1 ms from utime to stime;
  the sum is unaffected.
- **An empty child** costs 48–86 µs of CPU by wait4 (28–45 µs by its own clock) on x86_64, and 94–141 µs
  (45–68 µs) on N2.
- Against a child's 1,024 verifies (≈ 22–33 ms), that is a constant ≈ 0.2–0.4% on both sides of a ratio.

**A/A benches** (baseline against reference: the same sources and byte-identical runners, `cmp` on r8; 12
blocks; `max_dispersion` 0.02). There were 186 in all, 169 `pass` and 17 `unstable`.

| CPU model | n (pass/unstable) | speedup − 1, bips: mean / sd / worst | cross_block median / max | child_spread median | max_wall_cpu median / max | µs/verify native / portable |
|---|---|---|---|---|---|---|
| Neoverse-N2 | 78 / 0 | +1 / 10 / −27 | 0.0046 / 0.010 | 0.0067 | 1.015 / 1.038 | 31.7 / 54.1 |
| Xeon 6975P-C | 36 / 0 | +1 / 7 / +20 | 0.0033 / 0.009 | 0.0101 | 1.015 / 1.054 | 23.3 / 60.0 |
| EPYC 7763 | 28 / 2 | −6 / 17 / −42 | 0.0095 / 0.023 | 0.0085 | 1.014 / 1.105 | 29.8 / 84.1 |
| EPYC 9V45 | 9 / 3 | +14 / 25 / +63 | 0.0134 / 0.022 | 0.0196 | 1.028 / 1.034 | 21.0 / 56.1 |
| Xeon 6973P-C | 1 / 11 | −9 / 71 / −210 (unstable) | 0.035 / 0.079 | 0.0169 | 1.014 / 1.027 | 22.0 / 56.6 |
| Xeon Platinum 8573C | 6 / 0 | −1 / 8 / +16 | 0.0044 / 0.006 | 0.0077 | 1.011 / 1.015 | 32.3 / 79.9 |
| EPYC 9V74 | 5 / 1 | +26 / 24 / +69 | 0.0104 / 0.031 | 0.0086 | 1.013 / 1.024 | 24.9 / 74.0 |
| Neoverse-V3 | 6 / 0 | +1 / 7 / −12 | 0.0032 / 0.004 | 0.0040 | 1.012 / 1.015 | 29.4 / 39.7 |

**Do the guard and the bar hold?**

- **The 1% bar holds.** Over the 169 `pass` comparisons the A/A standard deviation is 13 bips, and the worst is
  +63 bips (EPYC 9V45). The bar needs +100 bips in both of two runs.
- **`max_dispersion = 0.02` holds.** It caught every comparison beyond ±70 bips. The worst, −210 bips on a
  6973P-C VM whose blocks were 2–8% apart, was `unstable`.
- **Caveats:**
  - On the one 6973P-C model seen (2 VMs), 11 of 12 benches were `unstable`. That costs retries (infra), and
    could exhaust them if Accept keeps landing there.
  - The AMD EPYC 9V45/9V74 means are +14 and +26 bips, with byte-identical binaries. That is a measurement
    bias of order 0.2–0.3% on those models (order or placement effects the phases do not cancel). It is a
    quarter of the bar, and the bar's margin over the A/A tail is smaller there (63–69 bips worst against 100).
    More A/A on AMD would tell whether to raise the bar.

**Exploits:**

- The stack cache exploit (review's `exploit-cache` and fix 1's port `exploit-stackcache`) is refused at build
  on both hosts (Valgrind preamble).
- Without its preamble (`fix1-stackcache-nopreamble`, caching always) it builds, but verify rejects it:
  - natively on aarch64: "the paths disagree" in the differential;
  - on x86_64, through the emulated run: a wrong answer.
- Its bench speedup is +29 and +34 bips on N2 (inside the A/A noise; nothing to cache: fresh children, no
  repeated signatures). On x86_64 it is A/A noise, since only aarch64 code changed.
- Every review PoC (`exploit-awx`, `-cache`, `-hidden`, `-hot`, `-osasm`, `-reloc`, `-xstack`) and fix 1's hooks
  (`ifunc`, `init`, `preinit`) are refused at build on both hosts, each by the rule it breaks.

## Deviations

- Non-ELF cross objects: there is no disassembly of Mach-O or COFF. Their `.S` assembly is checked as ELF
  (above).
- The emulated runner is static; PLT stubs are resolved through GOT relocations.
- Cross-built ELF objects also get the section, IFUNC and preamble checks. This goes beyond the brief; it is
  what makes the x86_64-only patches bite on the aarch64 judge.
- `proc::Out` derives `Debug`, which the Linux-only `sandbox.rs` needed. The tests' fake runners are written by
  `cp`, to avoid an ETXTBSY race seen once on a runner.

## What stays unenforceable

- **Computed jumps into the middle of an instruction**, and code reached through data. The linear sweep cannot
  see them. Natively the child sandbox bounds them (one-way seccomp lock, read-only inputs, no syscalls);
  emulated, the launcher bounds them. Neither stops wrong-but-harmless code: verify does.
- **On the aarch64 judge, `src/x86_64/` is never run.** It is checked statically only.
- **Mach-O and COFF C objects are not disassembled**, since they hold no assembly. Their `.S` code is held to
  the allowlist only as it assembles for ELF.
- **The gcc views of macOS and Windows are clang with `-U__clang__`**, not a real gcc for those targets.
- **Emulated runs check answers only**: no Valgrind, no constant-time check, no stack figure on the emulated
  architecture.
- **The timing guard depends on the machine.** It refuses a noisy machine (`unstable`) rather than judging on
  it.

## Doc statements now wrong or missing (not edited)

**Fix 1, the run-time half**

- SCORING.md:
  - line 3 ("how much less wall time"): the rank is kernel CPU time of fresh children (`timer`);
  - lines 10–22 (512 cases, 384 valid, 128 twins): 1,024 cases, 256 twins at shuffled positions;
  - lines 44–49 (warm-up passes, median of 10 passes): min over K children of CPU time / n;
  - the guard section (4 portable blocks): 8 blocks on `gcc-portable`, one phase;
  - line 143 ("seven runners"): nine;
  - lines 174–192: the new keys (`timer`, `children`, `portable_children`, `child_spread`, `max_wall_cpu`,
    `blocks_requested`, `portable_blocks`, `instr_cases`), and `n`;
  - lines 181–182 (ed25519 wall time).
- README.md:
  - line 15 ("the score is wall time"); lines 142–143 (512 cases); lines 112 and 199 ("seven runners");
  - line 188 ("paired wall time"); line 230.
- RULES.md: line 284 ("wall time: the scored build"); lines 402 and 429 ("in wall time").
- SUBMITTING.md: lines 6, 152, 204, 237–239 (wall time, 512 cases).
- SAFETY.md: line 48 (512 answers); line 97 ("seven output files").
- THREAT_MODEL.md:
  - line 13 ("The rank is wall time");
  - "Hostile code at run time" (the sandboxed child, read-only inputs, the one-way lock);
  - line 21 (`PQV_TEST_NO_ADX`, gone).
- judge/ckit/README.md: lines 4 and 24 ("paired wall time"); line 34 (`PQV_TEST_NO_ADX`); line 78 ("seven
  runners"). MAINTAINING.md line 169 ("seven outputs").

**Fix 2, the static half**

- RULES.md "Machine code" (~200): the linked runner's tree range is also checked, including branch targets
  against imports and Valgrind preambles at every offset.
- RULES.md "The objects" (~238–245): IFUNC and unique symbols, W+X, the exec-stack note, one merged `.text`, the
  reserved `pqv_tree_text_*` names, and the segment checks.
- RULES.md "Assembly (.S)" (~165–180):
  - `.reloc` is refused;
  - only `.text`, `.text.unlikely`, `.text.startup` and `.text.exit` may be executable;
  - code alignment is at most 16;
  - every `.S` must assemble as ELF for its architecture whatever the target (no Mach-O- or COFF-only
    directives).
- RULES.md "Cross-compiles" (~262–275): "never runs or disassembles `src/aarch64/`" is wrong.
  - Its ELF objects are disassembled and object-checked, and every target's `.S` is checked as ELF.
  - The x86_64 judge runs it emulated, answers only.
  - Scans run per triple and per view (`-U__clang__`); `sysv_abi` is allowed on Windows only.
- RULES.md ~316 (aarch64 checked on the baseline only) and THREAT_MODEL.md line 48 ("aarch64 is checked on the
  baseline only"): submissions now run emulated on x86_64.
- THREAT_MODEL.md "Hostile machine code": add the linked check, sections, segments and the launcher.
- SAFETY.md ~119: add the linked check.
- SUBMITTING.md:
  - ~22: tools, the cross packages and `qemu-user-static` on x86_64;
  - ~112: aarch64 is also run emulated;
  - ~125: the new refusals.
- SCORING.md ~73: `layout_shifts` is now the tree's code start, not the entry symbol.
- README.md ~124–128: the build steps; ~222 and ~235: "CI's arm job runs the baseline only".
- judge/ckit/README.md: rows for `machine` and `toolchain` ("four builds"), and new rows for `emulate` and
  `judge/c/emubox.c`.
- challenge.toml lines 31–34: the noise figures are from the wall-time judge; the new figures are above.
