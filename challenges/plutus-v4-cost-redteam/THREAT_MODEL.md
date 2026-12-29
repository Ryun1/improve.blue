# Threat model

Required before launch; reviewed in the PR that opens the challenge.
Answer every question. "N/A" needs a reason.

## How could a wrong answer pass the verifier?

- Finite or reusable inputs (is the input set fresh per run? how many?): N/A. The program is the whole input, and it takes no arguments, so there are no cases to learn. `salted = false`.
- Caching or precomputation (can a table or memo pay off without knowing the seed?): N/A. A program is not asked for an answer: it must return `(con unit ())`, and what counts is the work it makes the evaluator do. Constants in the program are allowed and take part of its 16,384 bytes. Decoding them is not scored, but for what is left of layout effects (below): the score subtracts a control, which decodes the same program and never runs it, and the judge refuses a program for which that would not be exact.
- Reading the reference, oracle, seed or expected output: Not possible. There are none, and a Plutus program has no I/O. The judge never builds, runs or reads `src/`.
- Timing tricks (detecting the benchmark, doing less work when measured): Not possible. The score is counted by Callgrind with a simulated cache, not timed, and the program cannot tell which evaluation it is in.
- Writing the score file directly, or editing anything outside the editable paths: Not possible. A submission is one patch that may touch only `program.flat.hex` and `src/` in the baseline tree; the gate refuses anything else, and the patched tree is scored by the trusted `judge/`.

### What the judge defends against

- Programs the ledger would refuse. `judge/bin/admit` is the ledger's own `deserialiseScript` for Plutus V4 at protocol version 12, and it runs before the evaluation.
- Work on builtins other than the five new ones. At least 95% of the ExCPU must be in the new builtins, the only others that may run are the short list in `judge/judge.py`, and ExCPU spent on anything else counts against the score.
- A result that imitates the evaluator's output. The budget and the tally are read only from an output that matches whole, from a first line that is `(con unit ())`, and the tally must add up to the evaluation's budget.
- Work that is not the program's own, in the program's run and not in its control's. Garbage collection is such work, so both runs have 1 GiB for new memory, and the judge repeats each run without Callgrind and reads GHC's own count of its collections, from a file in the judge's scratch directory: one before the end of a run refuses the program, and a missing or unreadable count is the judge's failure. A control over 250,000,000 estimated cycles refuses it too ("How exact is the control?", below).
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

### How exact is the control?

The control takes off what decoding costs. Decoding also decides where the program's data lies, and what the simulated cache still holds when the program starts, and a subtraction cannot take that off. The dearer the decoding, the more it matters. Measured on arm64: one script of 850 calls of `multiIndexArray`, alone and with an argument that it never uses, of 32 random sizes for each row.

| Control's cost, in millions of cycles | Score against the script alone |
|---|---|
| 19 to 58 | -0.05% to +0.10% |
| 85 to 133 | 0.00% to +0.14% |
| 183 to 230 | -0.08% to +0.31% |
| 234 to 285 | -0.08% to +0.45% |

A second script, with over twice the data of its own and 82 sizes just under the limit, came to +0.17% to +0.55%.

So a script whose control costs over 250,000,000 cycles is refused: what is left is under a third of the bar of 2%. The limit is far above what a script needs. The baseline's control costs 34 million. x86_64 has no such table yet. The controls of the six scripts above cost 5% to 14% less there than on arm64, so the limit lets a little more through, up to about 290 million by arm64's count, which is why the last row goes that far.

No garbage may be collected in either run, so the area for new memory must be larger than anything a script makes the evaluator allocate. Over 45 shapes of program of 16,384 bytes, and a search over random ones, the most that decoding allocates is 428 MB. Over 80 ways to spend a whole transaction's budget, running allocates at most 31 MB on the new builtins, and 97 MB on another. 1 GiB is twice the 428 and 97 MB together. The judge counts the collections of every script all the same. A run uses only the memory that it fills: under Callgrind 0.2 GB for the baseline, and 0.5 GB for the script that allocates most, where a runner has 16 GB.

## Does the benchmark interface match real use?

Partly. A program is evaluated by `uplc` of IntersectMBO/plutus at a pinned commit, under semantics variant G, cost model E and one transaction's limits: 16,384 bytes, 10,000,000,000 ExCPU and 16,500,000 ExMemory. A real script takes a script context and shares those limits with the rest of its transaction. The limits are mainnet's at protocol version 11, carried forward (`judge/cost-model/limits.json`). Estimated cycles are not a node's time: the cache is simulated, and garbage collection is not counted.

## What is the known bound or headroom?

None is known. The baseline is a simple script that keeps a whole transaction busy on one new builtin, `multiIndexArray`.

## What does a large outlier (+100%) trigger?

Promoted automatically, with no human review: a patch that verifies and beats the record by `min_improvement_bips` becomes the record, however large the jump. It would mean that a new builtin does far more work than its price says, which is what the challenge looks for.

- Who reviews: nobody before promotion; the maintainer reads every record afterwards.

## When the challenge must close

The new builtins do not run on mainnet before protocol version 12, and the challenge must be closed before mainnet gets there. Nothing closes it by itself: the maintainer does. `judge/cost-model/check-koios.sh` fails once mainnet reports version 12, but only the Preflight workflow runs it, when the maintainer dispatches it, and by then it is late: the maintainer has to watch for the hard fork proposal ([MAINTAINING.md](../../MAINTAINING.md)).
