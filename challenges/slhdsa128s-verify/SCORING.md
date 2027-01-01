# How slhdsa128s-verify is scored

One number decides: how much less CPU time your verify takes than the
reference (the baseline's own native path) on one core of the runner, on
signatures nobody has seen before. The time is what the kernel accounts to a
sandboxed process that runs nothing but the verifies, from the moment it has
locked itself down, less the judge's own per-case cost. The native path is
ranked; the portable path is guarded.

## The workload

SLH-DSA is not like the other schemes here: **what a verify costs depends on
the signature.** Each of its 245 WOTS+ chains is completed from a base-16
digit to 15, so it takes 0 to 15 hash calls, and whoever makes the signature
can search for long chains. A verify of a random signature makes about
2,190 hash calls; the most any input can ask for is 3,894. A
builtin's price must cover the inputs an attacker picks, so the workload
leans that way.

Each scoring run draws a fresh seed and makes 256 cases from it, every
message 32 bytes, every case under its own fresh key:

- 128 **random** signatures: chain lengths as they fall;
- 128 **ground** signatures: in each of the seven layers the judge tries
  2^14 one-time keys and keeps the one with the longest chains, about
  2,940 hash calls a verify. That is a cheap search for an attacker,
  and each further step costs them many times more.

A quarter of each half are invalid by one bit, at positions drawn from the
seed. Every string of the right length decodes and the only rejection is the
last comparison, so an invalid case costs a full verify as well: there is no
early reject to win by. No input repeats, so nothing a verify remembers from
one call can answer another.

`hash_calls` reports the workload's mean for a straightforward verify,
`hash_calls_seen` its largest and `hash_calls_max` the bound.

The reference must answer all 256 as expected on both of its paths, or the
run is an infrastructure failure; then your verify must answer every one
correctly on both paths, or it is not scored. Before that, verify has checked
it on 257 cases and 2,078 differential cases ([SAFETY.md](SAFETY.md)).

## The paths

- **native**: `slhdsa_sha2_128s_verify_x86_64` when your tree defines it (and
  the CPU has AVX2, POPCNT, BMI1, BMI2, ADX and SHA: every GitHub x86_64 runner
  seen does), else `slhdsa_sha2_128s_verify`. This is the ranked path, timed on
  the scored `gcc` build and its layout phases.
- **portable**: `slhdsa_sha2_128s_verify`, timed on `gcc-portable`: the scored
  compiler and flags on the portable part alone, with no architecture
  directory linked, so the portable path cannot reach your native code.
  This is the guarded path.

The reference has both (its native entry hashes with the x86 SHA
instructions), so a tree
without a native entry is timed portable against it: legal, and slow.

## The timing

Everything below runs with nothing else of the judge running, pinned to
one CPU: the highest-numbered in the process's `Cpus_allowed_list` (the
first is where interrupts and stray work most often land).

**One run** is one process of the judge's driver,
`run <path> time <children> <cpu>`. The driver's supervisor reads the
cases into a memory file it never maps, pins itself to the CPU
(`sched_setaffinity`) and never calls your code itself. It starts
`<children>` children one after another, each a fresh process: K = 5 on
the native path, K = 3 on the portable path. Each child is the runner's own
file exec'd afresh with a fixed argument and environment, holding nothing
of the supervisor; before the first call into your code it unmaps the vDSO,
makes the time stamp counter fault (x86_64), and locks itself down with
seccomp filters that let it make no system call but `read` on its token
pipe, `write` on its answer pipe, and exit. It then writes `L`. From there
the supervisor hands it the cases one at a time: it copies case i into the
child's read-only slot and sends a token; the child calls your verify once
and writes the answer; only then does case i + 1 exist. The child is pinned
to the same CPU, so the two alternate strictly. When `L` arrives the
supervisor reads the child's CPU clock (`clock_getcpuclockid`); after the
last case it reaps the child with `wait4` and takes `ru_utime + ru_stime`
less that reading: the CPU time the kernel accounted to the child from `L`
to its end. The exec, the dynamic loader and the child's set-up are not in
it. Every child's answers are checked against the expected ones: a wrong
answer in a timed run is your failure (the reference's: the judge's).

Each case costs the child some time that is not your verify's: the token
read, the answer write and two context switches. The judge measures that
cost in every comparison and takes it off both sides. Its runner has an
`empty` path, a judge-owned function that returns 0 at once, called through
the same protocol. Before every second block (block 0 included) and after
the last, the comparison runs the reference's runner of layout phase 0
(`gcc`; `gcc-portable` for the guard) on `empty` with 6 groups of K
children (30 children on the native path, 18 on the
portable); each group's least child per case is one estimate (the same
estimator a timed run uses), and the overhead is the median of all the
groups' estimates: 42 groups on the native path (7 calibration runs), 30 on
the portable path (5). Every run value of both sides is net of it.

```text
child time  = the child's CPU time from 'L' to its end (wait4's ru_utime + ru_stime,
              less its CPU clock at 'L'), 256 verifies
run value   = min over the run's K children of (child time / 256) - overhead   ns per verify
overhead    = median over the comparison's calibration groups of
              (min over a group's K children of (empty child time / 256))
block k     = four runs at layout phase k mod 4, BCCB or CBBC (below),
              B the reference, C yours, the same phase on both sides
ratio(k)    = median(B's run values in block k) / median(C's run values in block k)
speedup     = geometric mean of ratio(k) over the 12 blocks                    (higher wins)
```

The order of a block alternates every block (BCCB, CBBC, ...), and the
pattern flips every four blocks as well, so each layout phase sees both
orders. Mirrored blocks put the reference and the candidate on the same
footing against slow drift (a block starts and ends with the same side).
`CB_PERF_BLOCKS` (`[perf] blocks = 12` in `challenge.toml`) sets the
number of blocks; fewer than two per phase (8) are raised to 8.

The baseline scores about 1.0 by definition (an A/A comparison).

A run's value is the least of its K children, not their mean: the least
disturbed child stands for the run, and `child_spread` reports how far a
run's children differed. Bench checks the candidate's answers on the
workload on every runner a timed run uses (each layout phase's, and
`gcc-portable`) before it times anything.

### Why CPU time of a child, and not a timer

A timer read in the same process as your code would share an address space
with code the static checks can miss ([THREAT_MODEL.md](THREAT_MODEL.md)),
and inputs that outlive a call could be answered from a cache. So:

- the process that prints the times never runs your code, and the time is
  the kernel's account of the child, which nothing the child does can
  rewrite;
- the child can make no system call but the protocol's `read` and `write`
  on its two pipes, and exit (no thread, no process, no file, no clock),
  so it cannot hand work to anything whose time is not counted, and is
  killed (SIGSYS) if it tries;
- the inputs are read-only (a write faults), only the current case is in
  the child's memory, every case is called once per child, every child is
  a fresh process, and every case has its own key, so there is nothing to
  cache;
- CPU time leaves out the time a child spends preempted by another tenant
  of the same CPU, which an interval timer counts;
- counting from `L` leaves out the exec, the loader and the set-up, whose
  cost differs between your binary and the reference's for reasons that
  are not your verify's speed.

What the child can still observe: on aarch64 the virtual counter
`cntvct_el0` is readable at run time (the kernel offers no per-process
trap; only the machine-code check's refusal of `mrs` stands), and on an
x86_64 CPU without CPUID faulting `cpuid` answers (likewise refused only
statically). A checked child and a timed child are started, fed and paced
the same way (only after the tree's last call has returned does a checked
child get one more request, for its stack figure), and every timed child's
answers are checked.

### Layout phases

The scored runner is linked four times (`.bin/gcc`, `gcc-16`, `gcc-32`,
`gcc-48`): the same object, after 0, 16, 32 or 48 bytes of the judge's padding,
so all of your code moves by that much against 64-byte boundaries. The build
merges every executable section of your tree into one `.text` between two judge
symbols, aligned to at most 16 bytes, and checks that each phase moved it by
exactly its offset, so no part of your code can stay put ([RULES.md](RULES.md),
"The objects"). Block k uses phase k mod 4, three blocks each. In
`mldsa44-verify`, whose kit this is, code placement alone moved the same code
by up to 9% on some runners. Averaging the four placements keeps a submission
from winning or losing on where its code happened to fall. `layout_shifts`
reports how far the start of your tree's code moved in each phase's runner
(`0,16,32,48` when the link is as intended), and `phase_speedups` the geometric
mean of each phase's blocks.

### Why a ratio, and not µs

Runner CPUs differ. The baseline's time per verify on GitHub's runners
(2026-12-22), net of the per-case overhead, in µs:

| CPU | Benches | Native path | Portable path | A/A `speedup` | `unstable` |
|---|---|---|---|---|---|
| AMD EPYC 7763 | 12 | 189 to 190 | 669 to 673 | 0.9995 to 1.0005 | 0 |
| AMD EPYC 9V45 | 9 | 160 to 170 | 410 to 437 | 0.9954 to 1.0053 | 2 |
| AMD EPYC 9V74 | 6 | 179 to 180 | 559 to 561 | 0.9998 to 1.0004 | 0 |
| Intel Xeon 6975P-C | 12 | 172 to 174 | 520 to 527 | 0.9990 to 1.0011 | 0 |
| Intel Xeon Platinum 8370C | 3 | 213 | 681 to 682 | 0.9998 to 1.0001 | 0 |

A ratio against the reference, timed on the same CPU in the same run, is
steadier than a time, so `us_per_verify` is shown and never ranked. But it
still depends on the CPU model: one entry's `speedup` has differed by up to
68% between two of them.

### One CPU model

So every entry is scored on one model, the **Intel Xeon 6975P-C**, in the pull
request's score and in both of Accept's runs. Values logged before 2027
came from whatever CPU a run landed on, and do not compare with later ones. A promotion always times the record again beside the entry, so they do
not affect it.

### Noise

Measured on GitHub's x86_64 runners with this judge (2026-12-22): 42 A/A
benches (the baseline against itself) in 14 jobs. Of the 40 that passed,
`speedup` was off 1 by 6 bips on average and 53 at most (on the AMD EPYC 9V45).
2 ended `unstable` and would have been run again: 2 of 9 on the AMD EPYC 9V45.

`mldsa44-verify`, whose timing method this is, saw lasting offsets of a few
tens of bips on some AMD EPYC machines whose cause was not found. A busy
sibling hyperthread slows a verify a lot; the judge cannot control the
runner's other tenants, but both sides share the same moments, and a run that
sees disturbance within a phase is refused as `unstable` (below) and run
again.

The AMD EPYC 9V45 and the Intel Xeon 6973P-C are the noisiest. No entry is
scored on either.

## The guard

The portable path is timed the same way on `gcc-portable`, in 8 blocks at
one layout phase, K = 3 children a run: `portable_speedup` is the
reference's portable time over yours.

Its spread, `portable_cross_block`, is the largest deviation of one of its
blocks' ratios from the geometric mean of all 8. The scored comparison's,
`cross_block`, is the largest deviation of a block's ratio from the
geometric mean of its own phase's blocks: the differences between phases
are layout, not noise, and are reported (`cross_block_all`) but not counted.
A comparison is **stable** when its spread is at most `max_dispersion`
(0.02, `[perf]` in `challenge.toml`) and its speedup is a number; a phase
with fewer than two blocks has no spread and is never stable.

`guard` is, checked in this order:

- `unstable` if the scored comparison is not stable. The machine was too
  noisy to judge: an infrastructure failure, retried.
- `regressed` if the portable comparison is stable and your portable path
  is more than 8% slower than the reference's, that is `portable_speedup`
  under 1 / 1.08 (about 0.926). It rejects the submission, however fast
  its native path: the portable C is what every other platform runs, and a
  builtin's fallback cannot be traded away for one CPU.
- `unstable` if the portable comparison is not stable and
  `portable_speedup` is not clear of the bar by more than its own spread
  (at most 0.926 × (1 + `portable_cross_block`)): too noisy to say either
  way, so an infrastructure failure, never a rejection.
- `pass` otherwise.

## The bar

A new record must beat the current one by at least 1%
(`min_improvement_bips = 100`): on `main`, Accept scores your verify, then
builds the record's tree and scores it, in the same job on the same
machine with the same seed, and your speedup over the record's must be at
least 1.01, in both of its two runs. The two speedups are each against the
reference timed in their own run, so their ratio has √2 times the A/A spread
above. A claim that clears the bar by a few bips can miss it on `main`.

## From pull request to record

| Step | Where | What happens | Called |
|---|---|---|---|
| 1 | your pull request | The Submission workflow gates it (one patch file, editable paths, an unused id, within the limits), then builds, verifies and scores it once | a **claim** |
| 2 | your pull request | The Comment workflow posts the refusal or the score | |
| 3 | `main` | A valid claim is gated again against `main` and committed with you as its author; the pull request is closed, not merged | **landed** |
| 4 | `main` | The Accept workflow scores it twice more with fresh seeds, each time against the record on the same machine | |
| 5 | `main` | Both runs clear the bar: **promoted** | the **record** |

Every valid patch lands, whether or not it beats the record. A claim that
barely clears the bar on the pull request can miss it on `main`, because
the cases and the machine differ: aim comfortably past it. The build runs
in CI in a sandbox: no network, the home directory and the checkout
read-only, only the ten output files writable.

## Verdicts

Checked in this order:

- `infra_failed`: a run failed for infrastructure reasons (the reference
  disagreed with the cases or failed, a tool was missing, the CPU lacked
  the native instruction set, the sandbox could not be set up, the judge
  or its driver failed on its own before the first case was handed to
  your code, the overhead calibration failed or measured an overhead not
  under a run's raw time, `CB_SEED` or a `CB_PERF_*` value was not a
  number, the guard was `unstable`), or the two runs split on the bar.
  The patch stays on `main`, Accept tries again, and after three such
  verdicts the maintainer looks.
- `rejected`: a run rejected the patch (it failed to build, failed verify
  on a new seed, answered a workload case wrongly, failed in a timed
  child, or the guard said `regressed`). Two kinds of failure are counted
  here even when the judge caused them: a build failure from the judge's
  own tools or limits (cb reads only the build's exit status), and a
  Valgrind, emulator or sanitizer-runtime failure after the driver's
  `ready` line ([RULES.md](RULES.md), "Limits"). If a rejection names
  something your code cannot have done, run it again and report it. Its
  patch file is deleted from `main`, and its id
  can't be used again.
- `promoted`: both runs beat the record by at least 1%. It is the record.
- `valid_not_promoted`: valid, not past the record. It stays on `main`,
  credited.

## Shown, never ranked

- `wall_speedup`: the same number as `speedup` (the key the pull-request
  comment prints; despite its name, a ratio of CPU times).
- `timer` (`child CPU time (wait4), net of the protocol's per-case
  overhead`), `children` (5) and `portable_children` (3): how a run was
  timed.
- `overhead_us`, `portable_overhead_us`: the per-case overhead taken off
  every run value of the scored and the portable comparison, µs;
  `overhead_se_us`: the scored overhead's standard error (1.2533 × 1.4826
  × the median absolute deviation of its groups' estimates ÷ √groups);
  `overhead_groups`: how many groups it is the median of (42).
- `us_per_verify`, `reference_us_per_verify`: µs of CPU time per verify on
  the native path, yours and the reference's: the median of each side's
  run values over all scored blocks. `portable_us_per_verify`,
  `reference_portable_us_per_verify`: the same on the portable path.
  `portable_speedup`: the guard's ratio.
- `cross_block`, `cross_block_all`, `portable_cross_block`,
  `rel_mad_candidate`, `rel_mad_reference` (each side's run values,
  median(|x − median|) ÷ median), `child_spread` (over every run, the
  median of slowest child ÷ fastest child − 1; the larger of the two
  comparisons'), `max_wall_cpu` (the largest wall time ÷ CPU time of any
  child: near 1 when nothing preempted it; reported only),
  `phase_speedups`, `layout_shifts`, `blocks` (12), `blocks_requested`
  (what `CB_PERF_BLOCKS` asked for), `portable_blocks` (8), `cpu` (the CPU
  the runs were pinned to).
- `instr`, `reference_instr`: Callgrind's mean instructions per verify on
  `instr_path`, over all 256 workload cases (`instr_cases`), yours and the
  reference's. That path is the portable one here: Callgrind cannot
  execute the SHA instructions the native path is made of. The
  reference is counted first (its failure is the judge's); a run of yours
  that fails or does not give exactly one total is then your failure, like
  any other failed run of your code.
- `native_entry`: the native symbol your tree defines, or `null`.
- `implied_cpu_units`: Ed25519's CPU intercept, 53,384,111 units, times
  your native-path CPU time per verify (`us_per_verify`) over libsodium's
  `crypto_sign_ed25519_verify_detached` (`ed25519_us_per_verify`: the
  judge's `ed25519-time` tool, which `setup.sh` builds against libsodium,
  pinned to the same CPU in the same run; the median of 21 passes of its
  process CPU time per verify over 64 fixed signatures). Where that tool is
  missing or fails, both are `null` and `implied_cpu_units_note` says why;
  otherwise the note restates that the figure is a projection. Plutus CPU
  units are picoseconds on the Plutus benchmark machine, so this projects
  the builtin's intercept from the one verify builtin already calibrated.
  It is a projection, not a cost: the real constant comes from Plutus's
  `budgeting-bench` on that machine, with the FFI call and CIP-0206's
  header parsing included.
- `implied_cpu_units_max`: the same, scaled from the workload's mean hash
  calls to the 3,894 an input can ask for at most: nearer to what a
  constant price would have to cover.
- `hash_calls`, `hash_calls_seen`, `hash_calls_max`: above, "The workload".
- `cpu_model`, `n` (256) and `tools`: the CPU's model name, the number
  of workload cases, and the version lines of gcc-13, clang-18 and Valgrind
  that judged the run.
