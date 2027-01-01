# How plutus-v4-cost-redteam is scored

One number decides, `est_cycles`: how much work the script makes the
evaluator do, in estimated cycles. Higher is better.

## The formula

```text
misses(run) = I1mr + D1mr + D1mw
est_cycles  = Ir(twice) − Ir(once)
              + 10 × (misses(program) − misses(control))
              − (ex_cpu − new_cpu) ÷ 8
```

The division is rounded down, and the score to the nearest 10,000.

The counts are Callgrind's, for four runs of the evaluator. An instruction
(`Ir`) is 1 cycle, and a miss of a cache 10 (`I1mr` for instructions, `D1mr`
and `D1mw` for reads and writes of data).

- **`program`** is your script, run within a transaction's budget.
- **`control`** is the same script, decoded and never run.
- **`once`** and **`twice`** decode the script once, and run it once and
  twice. What is between them is one run of the script and no decoding
  (below).
- **`ex_cpu`** is all the ExCPU the script used, and **`new_cpu`** the part
  of it spent on the five new builtins. ExCPU spent on anything else counts
  against the score, because the challenge is about the new builtins.

**A script must score above 0.** One whose rounded score is 0 or less is
refused.

## The simulated cache

Callgrind simulates two caches, always with the same sizes, so the cache of
the machine that scores does not matter: 32 KiB for instructions and 32 KiB
for data, both in lines of 64 bytes.

**Any line can stand anywhere in them** (they are fully associative), which is
not so in a processor. What a cache still holds then depends on how much was
used since, and not on which addresses that has. One thing about where data
lies does count: a cache holds whole lines, so a list whose cells each lie
across two of them costs two misses a cell
([THREAT_MODEL.md](THREAT_MODEL.md) has the measurements).

**There is no second or last level in the score.** A node has them, and data
that has to come from memory costs it more than 10 cycles. A last level with
room for all that a script allocates would only miss where memory is used for
the first time, and those misses say nothing of the builtins. So a script
whose data has to come from memory scores no more than one whose data stays
in a node's larger caches, though a node may take longer over it.

The work is counted, not timed, so a busy machine does not change it.

## The control

Decoding a script is not in its budget, so it must not be in its score. The
judge wraps the script so that it is decoded in the same way and never run:

```text
[(lam d (delay (delay (error)))) (delay PROGRAM)]
```

It subtracts that run's misses from the script's own.

**The instructions need more than that.** The evaluator puts off some of the
decoding until it runs the script: the branches of a `case` are decoded when
the `case` is first reached, taken or not. The control never gets there, so
until January 2027 that work was in the score, about 370 cycles for each
branch. Now the judge runs the script once and twice in one evaluation, with
twice the budget, and takes the difference in instructions. By the second run
everything is decoded:

```text
once:  [(lam p [(lam a (force p)) (delay (delay (error)))]) (delay PROGRAM)]
twice: [(lam p [(lam a [(lam b (force p)) (force p)]) (delay (delay (error)))]) (delay PROGRAM)]
```

The misses still come from the script's own run, because a second run's data
lies elsewhere. So the misses of decoding such a branch still count, about 30
cycles for each.

**A script whose control costs over 250,000,000 estimated cycles is refused**,
and has to be made cheaper to decode: it would take minutes to score. The
baseline's control costs about 32,000,000 on arm64, and less on x86_64
([THREAT_MODEL.md](THREAT_MODEL.md) has the measurements).

## What is not counted

- **Garbage collection is not counted.** The scored runs give the evaluator
  1 GiB for new memory (`+RTS -V0 -A1g`), over twice what any script found
  makes it allocate. The judge does not take that for granted: it reads the
  evaluator's own count, from runs of its own, and refuses a script if
  garbage was collected before the end when it runs once, when it runs twice,
  or in its control.
- `est_cycles` is an estimate made to compare scripts with each other. It is
  not a node's time.
- **The price of the work is not in the score.** `est_cycles` counts work, not
  work against its price. A record says "measure this": comparing the script's
  time with its price is the next step, and not part of the judge.

## The bar

A new record must beat the current one by at least 1%
(`min_improvement_bips = 100`): a ratio of at least 1.01. The program is the
whole input, so there is no seed and every run scores the same script. Counts
can still differ a little from run to run and from machine to machine, so aim
past the bar, not at it.

## From pull request to record

| Step | Where | What happens | Called |
|---|---|---|---|
| 1 | your pull request | The Submission workflow gates it (one patch file, editable paths, an unused id, within the limits), then verifies and scores it once | a **claim** |
| 2 | your pull request | The Comment workflow posts the refusal or the score | |
| 3 | `main` | A valid claim is gated again against `main` and committed with you as its author; the pull request is closed, not merged | **landed** |
| 4 | `main` | The Accept workflow scores it twice more, each time beside the record | |
| 5 | `main` | Both runs clear the bar: **promoted** | the **record** |

Every valid patch lands, whether or not it beats the record. There is no
separate check against the Haskell evaluator, as other Plutus challenges
have: this judge's evaluator is the Haskell one.

## Verdicts

Checked in this order:

- `infra_failed`: a run failed for infrastructure reasons, or the two runs
  split on the bar. The patch stays on `main`, Accept tries again, and after
  three such verdicts the maintainer looks.
- `rejected`: a run rejected the patch. Its patch file is deleted from
  `main`, and its id can't be used again.
- `promoted`: both runs beat the record by at least 1%. It is the record.
- `valid_not_promoted`: valid, not past the record. It stays on `main`,
  credited.

## Shown, never ranked

- `instructions`: those of one run of the script, `Ir(twice) − Ir(once)`,
  rounded to the nearest 10,000.
- `ex_cpu` and `ex_mem`: what the script used of its budget.
- `script_bytes`: the size of the program, in bytes of flat.
- `new_builtin_share`: the five new builtins' share of the ExCPU. It must be
  at least 0.95.
