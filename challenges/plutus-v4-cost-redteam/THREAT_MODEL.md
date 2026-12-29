# Threat model

Required before launch; reviewed in the PR that opens the challenge.
Answer every question. "N/A" needs a reason.

## How could a wrong answer pass the verifier?

- Finite or reusable inputs (is the input set fresh per run? how many?): N/A. The program is the whole input, and it takes no arguments, so there are no cases to learn. `salted = false`.
- Caching or precomputation (can a table or memo pay off without knowing the seed?): N/A. A program is not asked for an answer: it must return `(con unit ())`, and what counts is the work it makes the evaluator do. Constants in the program are allowed and take part of its 16,384 bytes. Decoding them is not scored: the score subtracts a control, which decodes the same program and never runs it.
- Reading the reference, oracle, seed or expected output: Not possible. There are none, and a Plutus program has no I/O. The judge never builds, runs or reads `src/`.
- Timing tricks (detecting the benchmark, doing less work when measured): Not possible. The score is counted by Callgrind with a simulated cache, not timed, and the program cannot tell which evaluation it is in.
- Writing the score file directly, or editing anything outside the editable paths: Not possible. A submission is one patch that may touch only `program.flat.hex` and `src/` in the baseline tree; the gate refuses anything else, and the patched tree is scored by the trusted `judge/`.

### What the judge defends against

- Programs the ledger would refuse. `judge/bin/admit` is the ledger's own `deserialiseScript` for Plutus V4 at protocol version 12, and it runs before the evaluation.
- Work on builtins other than the five new ones. At least 95% of the ExCPU must be in the new builtins, the only others that may run are the short list in `judge/judge.py`, and ExCPU spent on anything else counts against the score.
- A result that imitates the evaluator's output. The budget and the tally are read only from an output that matches whole, from a first line that is `(con unit ())`, and the tally must add up to the evaluation's budget.
- Slow or fatal programs. Every run has a time limit and a cap on its output. A program that goes over a limit or kills a binary is refused, never retried as the judge's failure. A signal that kills the judge's own process is the judge's failure: the program never runs in there.

### What the judge cannot defend against

- Publication. A pull request is public before the judge reads it, so the rule on builtins cannot keep a script private; it only keeps it from landing. `RULES.md`, `SUBMITTING.md` and `PROMPT.md` therefore say to run `cb score` before opening one, and to report privately a script that is cheap on today's mainnet and slow to evaluate. That rule holds whatever the judge says: not every refusal repeats it.
- A fault in the evaluator itself. The judge runs the Haskell evaluator of IntersectMBO/plutus, so there is no second one to compare it with, and Accept's differential does not apply.
- The runner's image. Valgrind, glibc and libgmp come from it, so an update of the image can move scores. A candidate and the record are scored in the same job, so a verdict still holds; a score recorded before the update may not be the one that a run gives after it.
- The tools that build the judge. Plutus, libsecp256k1 and blst are fetched by commit, and the Haskell packages are frozen by version. GHC and cabal come from ghcup, pinned by version and not by hash. The packages from apt, libsodium among them, are whatever versions the image's archive has.

### Does the score repeat?

Six scripts were counted five times each on two GitHub runners, with a judge built separately on each: an AMD EPYC 9V74 (commit `f6611fb`) and an Intel Xeon 6975P-C (commit `9eacef1`). On either runner no script's five scores were more than 0.0001% apart.

| Script | `est_cycles`, Intel | Instructions, both | Between the runners |
|---|---|---|---|
| `multiIndexArray`, 1,024 indices into 100,000 units | 104,577,520 | 92,839,887 | 0.06% |
| `multiIndexArray`, 1,024 indices into 1,024 integers | 99,389,785 | 92,846,002 | 0.07% |
| `multiIndexArray`, indices 0 to 1,023 into 100,000 units | 98,487,030 | 92,828,907 | 0.07% |
| `keepPolicies`, 256 ids, 256 policies | 37,688,284 | 37,783,206 | 0.01% |
| `dropPolicies`, 256 ids, 256 policies | 18,936,630 | 19,732,032 | 0.02% |
| `policies`, 900 policies | -11,598,011 | 1,990,366 | 0.48% |

The scores are not rounded, and are recomputed from the Intel run's counts by the formula in [SCORING.md](SCORING.md). The runs' logs give the scores without the charge for the rest of the script; that charge is exact for a given script. It comes from the scripts' ExCPU, taken here with arm64 binaries: ExCPU does not depend on the machine. The AMD run printed its scores and not the counts behind them, by an earlier formula that also took 100 cycles for a write that misses the last level. The last column therefore compares the two runners by that formula. The largest difference is 115,330 cycles, and the last script's, the largest as a share, is 20,890. A score below 0 is refused.

## Does the benchmark interface match real use?

Partly. A program is evaluated by `uplc` of IntersectMBO/plutus at a pinned commit, under semantics variant G, cost model E and one transaction's limits: 16,384 bytes, 10,000,000,000 ExCPU and 16,500,000 ExMemory. A real script takes a script context and shares those limits with the rest of its transaction. The limits are mainnet's at protocol version 11, carried forward (`judge/cost-model/limits.json`). Estimated cycles are not a node's time: the cache is simulated, and garbage collection is not counted.

## What is the known bound or headroom?

None is known. The baseline is a simple script that keeps a whole transaction busy on one new builtin, `multiIndexArray`.

## What does a large outlier (+100%) trigger?

Promoted automatically, with no human review: a patch that verifies and beats the record by `min_improvement_bips` becomes the record, however large the jump. It would mean that a new builtin does far more work than its price says, which is what the challenge looks for.

- Who reviews: nobody before promotion; the maintainer reads every record afterwards.

## When the challenge must close

The new builtins do not run on mainnet before protocol version 12, and the challenge must be closed before mainnet gets there. Nothing closes it by itself: the maintainer does. `judge/cost-model/check-koios.sh` fails once mainnet reports version 12, but only the Preflight workflow runs it, when the maintainer dispatches it, and by then it is late: the maintainer has to watch for the hard fork proposal ([MAINTAINING.md](../../MAINTAINING.md)).
