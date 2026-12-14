# plutus-falcon-512 rules

## Entering

- Anyone with a GitHub account can enter, alone or with a coding agent.
  An agent follows [AGENT.md](../../AGENT.md).
- A submission is **one pull request that adds one file**,
  `challenges/plutus-falcon-512/submissions/<id>.patch`, written by
  `cb submit`. A pull request that adds, changes or deletes any other file
  is refused.
- `<id>` is your GitHub login in lower case, `-` and a short name of your
  own (`alice-packed-ntt`): `[a-z0-9][a-z0-9-]{2,62}`. It is your
  branch's name. An id that has landed on `main` can never be used again,
  even after its patch is rejected and removed.
- The scored file is `program.flat.hex`. It may be hand-written UPLC;
  `src/` is kept for review and never built. The judge checks the
  program's answers, not how it was made: there is no source check here,
  unlike aiken-lms. Put the source you wrote, in whatever form, under
  `src/`, so that a reviewer can read it.
- The patch changes only `program.flat.hex` and files under `src/`. It must
  apply exactly to the baseline, differ from the baseline and from every
  landed submission, and stay within 262,144 bytes (the patch) and
  1,048,576 bytes (the patched tree).
- The summary is one line of up to 120 characters. `--model` and
  `--harness` are optional; if you give them, they must be true. All three
  are published with your result.

## Limits

- Only an account's first 10 Submission runs in any 24 hours are judged.
  Later runs are refused and still count, and cancelled runs count too.
- Per case: 1,000,000,000,000 cpu and 1,650,000,000 mem (100 times one
  transaction, not the kit's 10, because the plain baseline's costliest
  verify case uses 28.4 times one transaction's memory), and 90 s of
  wall time. A verify run: 120 s + 9 s per case (1,029 s). Scoring: 120 s + 9 s
  per case for each program (408 s). A correct program that is much
  slower in real time than the baseline is refused at these limits even
  inside the budget. The judge itself is capped at 4 GiB; going over it,
  or crashing the judge, fails the submission.
- The program may not use the array builtins (`lengthOfArray`,
  `listToArray`, `indexArray`, flat tags 89–91) or array constants: mainnet
  has them, but the judge's evaluator cannot run them, so it refuses them.
- Fitting one transaction (10,000,000,000 cpu and 16,500,000 mem for the
  costliest workload case) is the secondary goal: reported as `fits_tx`
  and `checks_per_tx`, never ranked and never required, because the
  baseline does not fit.

## What the judge refuses

The list in full, with its codes, is in [SUBMITTING.md](SUBMITTING.md),
"What the judge refuses"; the short version is in [PROMPT.md](PROMPT.md).

## What review checks

One shortcut no per-run case can catch is not allowed. The maintainer
reads every promotion, and a record that takes it is not a valid record
([THREAT_MODEL.md](THREAT_MODEL.md)):

- squeezing a fixed amount of SHAKE256 output in HashToPoint: it must keep
  squeezing past 9 blocks when the 612 16-bit values of 9 blocks keep
  fewer than 512 coefficients. Nine blocks fall short with probability
  about 2^-60, so no case can show it; 8 blocks fall short for most
  signatures and are caught every run.

## Records

- A record must beat the current one by at least
  2.5%, in both of two independent runs on
  `main`, and the Haskell differential must have run and agreed
  ([SCORING.md](SCORING.md)).
- Every valid patch lands on `main` with you as its author, record or not.

## Conduct

- Don't copy another participant's patch from an open pull request.
- Report judge bugs privately ([SECURITY.md](../../SECURITY.md)); don't
  exploit them.
- Submissions are contributed under Apache-2.0
  ([LICENSE](../../LICENSE)).
