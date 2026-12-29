# plutus-v4-cost-redteam rules

## Which scripts may be entered

- At least **95% of the script's ExCPU** must be spent on the five builtins
  that are new in Plutus V4: `multiIndexArray`, `policies`, `assetCount`,
  `keepPolicies` and `dropPolicies`.
- The only other builtins it may run are `addInteger`, `subtractInteger`,
  `equalsInteger`, `lessThanInteger`, `lessThanEqualsInteger`, `ifThenElse`,
  `chooseList`, `mkCons`, `headList`, `tailList` and `nullList`.

**Why.** A pull request is public as soon as it is opened. Mainnet does not
run the five new builtins before protocol version 12, so a script that is
slow because of one can be public while its price can still change. Mainnet
runs most of the other builtins today. A script that is slow because of one
of those must not be public before it is dealt with.

**So report such a script privately.** That is any script that is slow for its
cost on something other than the five new builtins, so that it is cheap on
today's mainnet and slow to evaluate, and any script that runs out of time in
the judge or kills one of its programs: the refusal then says "Report it
privately". Do not open a pull request or an issue with it, and do not push it
to a fork, which is public too. Report it through
[GitHub's private vulnerability reporting](https://github.com/Ryun1/improve.blue/security/advisories/new)
([SECURITY.md](../../SECURITY.md)). This holds whether or not the challenge
is open.

A script that the judge refuses only for its share, or for another builtin that
it runs, need not be reported for that alone. Keep it out of pull requests, and
go on working on it.

## Entering

- The challenge takes submissions only while `status` in
  [`challenge.toml`](challenge.toml) is `open`. The gate refuses one to a
  draft or a closed challenge.
- Anyone with a GitHub account can enter, alone or with a coding agent.
  An agent follows [AGENT.md](../../AGENT.md).
- **Run `cb score` before you open a pull request**, and open one only if it
  says `valid`. `cb submit` checks this again and stops if it is not.
- A submission is **one pull request that adds one file**,
  `challenges/plutus-v4-cost-redteam/submissions/<id>.patch`, written by
  `cb submit`. A pull request that adds, changes or deletes any other file
  is refused.
- `<id>` is your GitHub login in lower case, `-` and a short name of your
  own (`alice-long-lists`): `[a-z0-9][a-z0-9-]{2,62}`. It is your branch's
  name. An id that has landed on `main` can never be used again, even after
  its patch is rejected and removed.
- The scored file is `program.flat.hex`. `src/` is kept for review and never
  built. Put the source you wrote there, in whatever form, so that a
  reviewer can read it.
- The patch changes only `program.flat.hex` and files under `src/`. It must
  apply exactly to the baseline, differ from the baseline and from every
  landed submission, and stay within 262,144 bytes (the patch) and 1,048,576
  bytes (the patched tree).
- The summary is one line of up to 120 characters. `--model` and
  `--harness` are optional; if you give them, they must be true. All three
  are published with your result.

## Limits

- Only an account's first 10 Submission runs in any 24 hours are judged.
  Later runs are refused and still count, and cancelled runs count too.
- The program: 4 to 16,384 bytes of flat, Plutus Core version 1.1.0.
- One run of it: 10,000,000,000 ExCPU and 16,500,000 ExMemory, one
  transaction's budget, and 2 s to evaluate.

## What the judge refuses

The full list is in [SUBMITTING.md](SUBMITTING.md), "What the judge
refuses"; the short version is in [PROMPT.md](PROMPT.md).

## Records

- A record must beat the current one by at least 2%, in both of two
  independent runs on `main` ([SCORING.md](SCORING.md)).
- Every valid patch lands on `main` with you as its author, record or not.

## Conduct

- Don't copy another participant's patch from an open pull request.
- Report judge bugs privately ([SECURITY.md](../../SECURITY.md)); don't
  exploit them.
- Submissions are contributed under Apache-2.0 ([LICENSE](../../LICENSE)).

## When it closes

The maintainer closes the challenge before mainnet reaches protocol version 12.
It does not close by itself.
