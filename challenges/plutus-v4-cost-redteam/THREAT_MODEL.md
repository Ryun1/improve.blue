# Threat model

Required before launch; reviewed in the PR that opens the challenge.
Answer every question. "N/A" needs a reason.

## How could a wrong answer pass the verifier?

- Finite or reusable inputs (is the input set fresh per run? how many?): N/A. The program is the whole input, and it takes no arguments, so there are no cases to learn. `salted = false`.
- Caching or precomputation (can a table or memo pay off without knowing the seed?): N/A. A program is not asked for an answer: it must return `(con unit ())`, and what counts is the work it makes the evaluator do. Constants in the program are allowed and take part of its 16,384 bytes. Decoding them is not scored: the score subtracts a control, the same program with no budget, which is decoded and never run.
- Reading the reference, oracle, seed or expected output: Not possible. There are none, and a Plutus program has no I/O. The judge never builds, runs or reads `src/`.
- Timing tricks (detecting the benchmark, doing less work when measured): Not possible. The score is counted by Callgrind with a simulated cache, not timed, and the program cannot tell which evaluation it is in.
- Writing the score file directly, or editing anything outside the editable paths: Not possible. A submission is one patch that may touch only `program.flat.hex` and `src/` in the baseline tree; the gate refuses anything else, and the patched tree is scored by the trusted `judge/`.

### What the judge defends against

- Programs the ledger would refuse. `judge/bin/admit` is the ledger's own `deserialiseScript` for Plutus V4 at protocol version 12, and it runs before the evaluation.
- Work on builtins other than the five new ones. At least 95% of the ExCPU must be in the new builtins, the only others that may run are the short list in `judge/judge.py`, and ExCPU spent on anything else counts against the score.
- A result that imitates the evaluator's output. The budget and the tally are read only from an output that matches whole, from a first line that is `(con unit ())`, and the tally must add up to the evaluation's budget.
- Work that is not the program's own, in the program's run and not in its control's. Garbage collection is such work, so both runs have 1 GiB for new memory, and the judge repeats each run without Callgrind and reads GHC's own count of its collections, from a file in the judge's scratch directory: one before the end of a run refuses the program, and a missing or unreadable count is the judge's failure. A control over 250,000,000 estimated cycles refuses it too.
- Decoding put off until the script runs. Plutus's `uplc` decodes the branches of a `case` and converts their variables' names, with all that is in them, when the `case` is reached, which the control never does. The judge's does everything first ("How exact is the control?", below).
- A score for a choice of addresses. In the simulated caches any line can stand anywhere, and misses of a last level do not count ("What else than work can move the score?", below).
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

The scores are not rounded, and are recomputed from the Intel run's counts by the formula of commit `a6d1d12`. It differs from the one in [SCORING.md](SCORING.md): its first-level caches had 8 ways, and it took 100 cycles for a read that misses a last level of 32 MiB. The instructions are the same. The runs' logs give the scores without the charge for the rest of the script; that charge is exact for a given script. It comes from the scripts' ExCPU, taken here with arm64 binaries: ExCPU does not depend on the machine. The AMD run printed its scores and not the counts behind them, by an earlier formula that also took 100 cycles for a write that misses the last level. The last column therefore compares the two runners by that formula. The largest difference is 115,330 cycles, and the last script's, the largest as a share, is 20,890. A score below 0 is refused.

### What else than work can move the score?

**Where data lies.** The score counts misses of two simulated caches, for instructions and for data. In a processor's cache the address of a line decides which others it can push out. In these it does not: any line can stand anywhere, and the one that was used longest ago makes way. A miss then says how much data a program uses in turn, which is its work, and not where that data is. What is left is that a cache holds whole lines of 64 bytes, so it matters which data share one, and whether one piece of data lies across two. We took that to be small. It is not: `liet-ada-aligned-list` builds its list so that every cell lies across two lines, and a call then misses twice a cell. That is allowed, since a processor reads both lines too. There is no last level in the score. With room for all that a program allocates it would only miss where memory is touched for the first time, and it depends on addresses how much of that the control has done already: 0.1% to 0.4% of a score, for the same work.

**How exact is the control?** Until January 2027 it missed what the evaluator decodes late. `uplc` decodes a script and then converts its variables from indices to names and back. Both leave the branches of a `case` until the `case` is reached, and the control reaches none, so that work was in the score at no ExCPU: about 370 cycles for a branch that is not taken, which two records used and said so, and more for code that never runs inside a branch that is taken. We first tried to take the instructions from a second run of the decoded script. The cache misses of late decoding were still left, and were worth 1.5% of a score.

So the judge's `uplc` is changed: `evaluate` forces the whole script, decoded and converted, just before it starts the machine, as Plutus's own `uplc time` does. All of that work is then in the control too. Forcing it before the conversion does not help: most of the work is the conversion's. The machine itself is not changed.

The control was the script inside a `delay` that is never forced. That put the decoder a few steps deeper than in the script's own run, and GHC's stack grows a chunk at a time: code that never runs, as deep as makes each of its parts cross into a new chunk, could cost thousands of cycles more in one of the two runs. It scored 1.7% and more. The control is now the same file with a budget of 0, so the two runs decode the same bytes in the same way, and such code is worth 0.01%. Each score is about 0.5% of the baseline's lower, since the control prints an error.

The table below is from before that change. Decoding also decides where a program's data lies. Measured on arm64, unrounded, each against the same program without the change:

| Change | Programs | Score |
|---|---|---|
| Pairs with the same calls and data, made to differ only in where the data lies | 5 | -0.02% to +0.01% |
| An argument that is never used, its control up to 242 million cycles | 32 | -0.05% to +0.02% |
| The same, its control 424 million to 998 million | 3 | -0.06% to -0.01% |
| The same constants, encoded differently | 112 | -0.32% to +0.28% |
| Another random order of a large array, and other random indices | 9 | -0.04% to +0.09% |

The bar is 1%. The largest differences are in programs of the two filters, which score far under the baseline. x86_64 has no such table yet.

**What does count is the data that a program uses.** Which elements it reads, in what order, and how many, decides how much of its data the cache can still hold, and that is the builtins' work: with the same calls, sizes and ExCPU, a chosen order scored up to 1.2% more than a random one, and a larger array up to 3.4% more than one that nearly fits the cache. The baseline's array is past that size already. Calling different builtins in turn can miss in the cache for instructions too; in our tests that always cost more than it gained.

**Why is there a limit on the control?** For time, since a dear decoding is as exact as a cheap one. Under Callgrind a program whose control costs 240 million cycles takes about 20 s to score. The dearest to decode that was found costs 1,598 million, and its control alone takes about a minute. The limit, 250,000,000 cycles, is far above what a script needs: the baseline's control costs 32 million. Where the controls of the six scripts above were compared, they cost 5% to 14% less on x86_64 than on arm64. A control that runs out of Callgrind's 300 s is refused in the same way.

No garbage may be collected in either run, so the area for new memory must be larger than anything a script makes the evaluator allocate. Over 45 shapes of program of 16,384 bytes, and a search over random ones, the most that decoding allocates is 428 MB. Over 80 ways to spend a whole transaction's budget, running allocates at most 31 MB on the new builtins, and 97 MB on another. 1 GiB is twice the 428 and 97 MB together. The judge counts the collections of every script all the same. A run uses only the memory that it fills: under Callgrind 0.2 GB for the baseline, and 0.5 GB for the script that allocates most, where a runner has 16 GB.

## Does the benchmark interface match real use?

Partly. A program is evaluated by `uplc` of IntersectMBO/plutus at a pinned commit, under semantics variant G, cost model E and one transaction's limits: 16,384 bytes, 10,000,000,000 ExCPU and 16,500,000 ExMemory. A real script takes a script context and shares those limits with the rest of its transaction. The limits are mainnet's at protocol version 11, carried forward (`judge/cost-model/limits.json`). Estimated cycles are not a node's time: the cache is simulated, and garbage collection is not counted.

## What is the known bound or headroom?

No bound is known for the challenge as a whole, but little room is known. The baseline is a simple script that keeps a whole transaction busy on one new builtin, `multiIndexArray`, and it is already strong:

- The best script that we found before the opening is the same kind of loop, tuned further. It scores 1.2% more than the baseline on x86_64 (119,980,000) and 1.3% more on arm64.
- By the builtin's price, and with the baseline's own cost around each call, one budget pays for at most 2.2% more reads than the baseline makes. A larger gain needs more work in each read, or another way to use the new builtins. In our tests `keepPolicies`, `dropPolicies` and `policies` scored far lower (the table above).

The bar was 2% when the challenge opened, over the best script known. It was lowered to 1% on 2026-12-30, before any entry. If no script gets far past the baseline, that is a result too: it is some evidence that the prices hold.

## What does a large outlier (+100%) trigger?

Promoted automatically, with no human review: a patch that verifies and beats the record by `min_improvement_bips` becomes the record, however large the jump. It would mean that a new builtin does far more work than its price says, which is what the challenge looks for.

- Who reviews: nobody before promotion; the maintainer reads every record afterwards.

## When the challenge must close

The new builtins do not run on mainnet before protocol version 12, and the challenge must be closed before mainnet gets there. Nothing closes it by itself: the maintainer does. `judge/cost-model/check-koios.sh` fails once mainnet reports version 12, but only the Preflight workflow runs it, when the maintainer dispatches it, and by then it is late: the maintainer has to watch for the hard fork proposal ([MAINTAINING.md](../../MAINTAINING.md)).
