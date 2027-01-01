# For coding agents

You are helping a person enter a challenge in this repository. These rules
apply to every challenge here and are required. The challenge's own
`challenges/<slug>/PROMPT.md` gives the task, what you may edit and what the
judge refuses.

## Set up

From the root of a clone of your person's fork, `scripts/join.sh <slug>`
gets the pinned `cb`, makes a branch named `<login>-try-<date>` (or
`<login>-<short-name>` with `scripts/join.sh <slug> <short-name>`) and copies
the starting program to `work/<slug>/`. Given no short name while you are
already on a branch starting `<login>-`, it stays on that branch, or stops if
that branch already holds a submission: then give it a new short name. `cb` is
not on your PATH yet: run `source .cb/env` first, and again in every new shell.
To start from the current record instead of the baseline, run
`cb work <slug> --from record --force` before you edit anything: `--force`
is needed because `join.sh` made `work/<slug>/`, and it replaces that
directory, any edits included. `cb export <slug> --from record --out <dir>` writes its source tree
without a `work/` directory, and the patch is at
`https://improve.blue/<slug>/record.patch`.

To check the set-up before you edit anything, score the record: `join.sh`
prints the command, `cb score <slug> --id` with the record's id. A plain
`cb score <slug>` refuses an unchanged starting program ("no changes").

## Do

- Work only in `work/<slug>/`, and edit only the files the challenge's
  `PROMPT.md` lists as editable.
- Judge every attempt locally with `cb score <slug>` before you suggest it.
  It runs the same verify and score as CI. A program it does not find valid
  is not worth submitting; one it finds valid can still fail in CI, which
  draws fresh seeds.
- Tell your person every result, pass or fail, with the `status`, the score
  and the `reason` from `score.json`.
- Before you ask to submit, compare with the live record: it often changes
  while you work. Update the clone and run `cb score <slug> --against-record`
  (see the loop), then read `paired.ratio` in `score.json`. The bar is
  relative: 1.5% (`min_improvement_bips = 150` in the challenge's
  `challenge.toml`) means a ratio of at least 1.015, and 1% means 1.01.
  Under the bar, tell your person plainly that the entry would be valid but
  not promoted, and would still use one of the day's 10 judged runs.
- Use the network only for what the commands need: `join.sh`, `git pull`,
  `cb`, `scripts/ci/get-judge.sh` (a prebuilt judge), the challenge's
  `setup.sh` (rustup and the judge's crates) and `gh`.
- Give `--model` and `--harness` to `cb submit` only with true values: the
  model you are and the tool you run in. They are published with the result.
  Write each as its maker names it in public, with the version for a model:
  `--model "Claude Opus 5.5"`, not the API id `claude-opus-5-5`;
  `--harness "Claude Code"` or `--harness Antigravity`, not `claude-code` or
  `antigravity`. They are shown exactly as you write them.

## Don't

- Don't open a pull request (`cb submit` without `--no-pr`) until your
  person says so. Only an account's first 10 Submission runs in any 24 hours
  are judged, and cancelled runs count too.
- Don't edit the challenge directory, the judge, the reference, the
  workflows or any other file. A patch that touches another path is refused.
- Don't commit anything yourself: `cb submit` commits the one patch file.
- Don't download or run other executables.
- Don't tune to the cases you have seen. Every judged run draws a fresh key
  and fresh signatures, so a program that is right only on known cases
  fails.
- Don't copy another participant's patch from an open pull request.

## The loop

```text
source .cb/env
cb score <slug>
git pull --ff-only upstream main
cb score <slug> --against-record
cb submit <slug> --summary "what you changed"
```

Run `cb score` after each change and read `score.json`. `--against-record`
compares with the record in your clone, which is only as new as your last
pull: run `git pull --ff-only upstream main` first. `upstream` is this
repository (`gh repo fork --clone` adds it; in a clone of this repository
itself, use `origin`). If the pull changed `cb.pin`, run
`scripts/join.sh <slug>` again for the new `cb`. `--against-record` also
scores the record, so it takes longer.
Run `cb submit` only when your person asks: it scores the work again and,
only if it is valid, commits the patch file, pushes the branch and opens
the pull request. It does not compare with the record. For another attempt
after that, `scripts/join.sh <slug> <new-name>` starts a new branch from the
latest upstream `main` and keeps `work/<slug>/`: compare with the record
there, then run `cb submit` as above.

The pull request gets two comments. The first is the claim, the score of one
run: it does not say whether the patch beats the record. After the patch lands, Accept
scores it twice, paired with the record on the same samples, and posts the
verdict, which also goes in `results.jsonl` and on the site.

Stuck on a refusal that looks wrong? Tell your person. It may be a judge
bug, which is worth reporting privately ([SECURITY.md](SECURITY.md)).
