# plutus-v4-cost-redteam and plutus-v4-value-builtins: design

2026-12-28. Issues #174 and #173, both by Cerkoryn, whose scaffolds are at
`Cerkoryn/plutus-v4-challenges` @ `555b1a5` (Apache-2.0). Ryan decided to host both here, and
picked option A for what #174 may publish. Two independent projects, two plans:

1. `docs/superpowers/plans/2026-12-28-plutus-v4-cost-redteam.md` (#174, first: entries are data,
   so it needs no `cb` release).
2. `docs/superpowers/plans/2026-12-28-plutus-v4-value-builtins.md` (#173: needs `cb` 0.6.5).

## Why

Protocol version 12 adds five builtins (`multiIndexArray`, `policies`, `assetCount`,
`keepPolicies`, `dropPolicies`) with prices nobody outside the Plutus team has attacked. #174 looks
for scripts that do more work than they pay for while the prices can still change. #173 makes the
Haskell behind the Value and Array builtins faster, which is what lets a price come down.

## Goals, non-goals, anti-goals

- Goal: both run in the existing pipeline (patch gate, Submission, Comment, Accept, site).
- Non-goal: Amaru and Dingo timings, Leios projections, estimates of PV11 prices. They ranked
  nothing in the scaffold; they can return later as a separate tool.
- Anti-goal: a public, ranked list of scripts that are cheap on mainnet and slow on its nodes.
- Anti-goal: a record won by something other than what the page says is measured.

Both are exceptions to "challenges are post-quantum". No page may call them post-quantum.

## #174: what may be public

| Option | Trade-off |
|---|---|
| **A. New builtins only (picked)** | Enforced by the judge. Loses the four live, repriced builtins |
| B. Anything, with a warning | Nothing enforces it, and a pull request is public when opened |
| C. Private intake by hand | Safest, but no pipeline and no live record |

**Rule A.** From a tally of the run:

- the five new builtins account for at least 95% of the script's **total** ExCPU, evaluator steps
  included (`20 * new_cpu >= 19 * ex_cpu`);
- the only other builtins that run are `addInteger`, `subtractInteger`, `equalsInteger`,
  `lessThanInteger`, `lessThanEqualsInteger`, `ifThenElse`, `chooseList`, `mkCons`, `headList`,
  `tailList`, `nullList`.

A refusal says not to open a pull request with the script, and to report it privately if it is slow
for its cost; one for a timeout or a crash says to report it privately. Up to 5% of the
charge can still be live builtins or steps; the short list is what keeps that part uninteresting.
That part also counts against the score (below).

**Expiry.** The rule is safe only while mainnet is below protocol version 12. The challenge closes
before a PV12 hard fork is enacted, and Preflight fails once mainnet reports 12.

### Measured on 2026-12-28

Official `uplc` 1.73.0.0 for macOS arm64, variant G, startup removed. Good for comparing scripts
with each other, not for the scores a runner will give.

| Script | Size | ExCPU | New builtins' share | Instructions | Cycles |
|---|---|---|---|---|---|
| `multiIndexArray`, 1,024 of 1,024 | 3,356 B | 9.99B | 98.7% | 135.8M | 29.7M |
| `multiIndexArray`, 1,024 of 100,000 | 15,705 B | 9.99B | not tallied | 170.4M | 36.8M |
| `keepPolicies`, 256 × 256 | 4,916 B | 7.94B | 99.7% | 51.0M | 17.8M |
| `dropPolicies`, 256 × 256 | 4,916 B | 8.05B | 99.7% | 26.5M | 9.7M |
| `policies`, 900 | 9,973 B | 9.35B | 98.8% | 7.7M | 6.5M |
| `assetCount` | 3,285 B | 7.17B | 57.6% | - | - |
| Scaffold's baseline loop | 35 B | 4.18B | 0% | 72.4M | 20.0M |

What follows from it:

1. **Rule A leaves room.** Four of the five can fill a transaction at 95% or more, using constants
   alone. `assetCount` cannot; it reads one stored number. A script must also score above 0.
2. **The scaffold's baseline breaks rule A.** The new baseline is a simple script that keeps a whole
   transaction busy on one new builtin: 910 calls of `multiIndexArray`, each result being the next
   call's list of 768 indices into an array of 6,000 integers.
3. **Instructions alone mislead.** `multiIndexArray` runs 4.6 instructions a cycle, `policies` 1.2.
   Cache misses are what the scaffold's own README suspects, and an instruction count ignores them.
4. **Decoding is free work.** Unpacking the script is not in its budget, and was up to 13% of the
   instructions of a large `multiIndexArray` script and over half of `policies`'.

## #174: the judge

A submission is `program.flat.hex` plus `src/` for reading. Verify, in order:

1. hex, 4 to 16,384 bytes, version 1.1.0;
2. the ledger admits it: `deserialiseScript PlutusV4 (MajorProtocolVersion 12)`. The scaffold left
   this to manual triage;
3. it returns `(con unit ())` within 10,000,000,000 ExCPU and 16,500,000 ExMemory, in at most 2 s;
4. rule A.

**Score:** `est_cycles`, higher is better, bar 2%:

    cost(p)    = Ir + 10 * (I1mr + D1mr + D1mw) + 100 * (ILmr + DLmr)
    est_cycles = cost(program) - cost(control) - (ex_cpu - new_cpu) // 8

Callgrind counts these with a fixed simulated cache (32 KiB 8-way L1s, 32 MiB 16-way last level,
64-byte lines), so the runner's own cache does not matter. The weights are KCachegrind's usual
estimate, but for `DLmw`, which costs only its first-level miss: with no garbage collected every new line of
memory is such a miss, and at 100 cycles large results that nobody uses scored 3% for no more time.
The scored runs use `+RTS -V0 -A1g`, so that no garbage is collected: at GHC's default each
collection copies what the script decoded, and an unused constant added up to 23% to the score. The
judge reads GHC's own count of collections, and refuses a script if either run had one before its end.

`new_cpu` is the new builtins' part of `ex_cpu`: ExCPU spent on anything else counts against the score,
because the challenge is about the new builtins.

The control decodes the same script and never runs it: insert bytes `32 11 61` after the
3-byte version, giving `[(lam d (delay (delay (error)))) (delay PROGRAM)]`. Those are 24 bits, so
byte-aligned constants stay aligned. Tested on five scripts: it runs, is charged 64,100 ExCPU and
removes the decoding. A script whose control costs over 250,000,000 cycles is refused: the dearer the
decoding, the less exact the subtraction.

`instructions`, `ex_cpu`, `ex_mem`, `script_bytes` and `new_builtin_share` are shown and rank nothing.
`est_cycles` and `instructions` are rounded to the nearest 10,000, because `cb preflight` needs
identical metrics from two runs; `score` prints them unrounded on stderr. The simulated-cache score is
unproven on a runner, so the plan tests it before anything is built on it, with a fallback.

**A slow program is a finding, not a fault.** The scaffold reports a Callgrind timeout as the
judge's own failure; three of those leave a patch stuck. Here the candidate's timeouts are refusals.

**Dropped from the scaffold:** the 300-line mock evaluator (a second evaluator inside a judge can
only be wrong) and the secondary nodes.

## #173: changes to the scaffold

- **Patch mode.** `cb` refuses `[haskell]` with `[submissions]` today. Every path from a patch to a
  tree goes through `patch::materialise`, so the policy check goes there, once.
- **One policy.** The scaffold's 600-line Python copy of `haskellpolicy.rs` goes.
- **The score stays**: Callgrind speedup with the wall-time guard at 0.92, which already covers
  finding 3 above.
- **Candidate failures are refusals**, as in #174: a candidate that crashes or hangs under Callgrind
  is reported as the judge's failure today.
- **Toolchain.** Each entry compiles Haskell, which needs GHC 9.6.7 and built dependencies. They are
  published as a release asset pinned by sha256 on `main`, never through `actions/cache`.

## Who does what

Cerkoryn wrote both scaffolds and offered to open the draft pull requests. We build on them, credit
them in the commits and READMEs, and ask them to review. The `cb` and pipeline work is ours.

## Left to the builder

Names of internal functions, test layout, wording of the docs beyond what the plans fix.
