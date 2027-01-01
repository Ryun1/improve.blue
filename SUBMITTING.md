# Submitting, step by step

How to make a submission by hand: what is the same for every open challenge.
Five challenges leave it to this file:
[dijkstra-wallet](challenges/dijkstra-wallet/SUBMITTING.md),
[mldsa44-verify](challenges/mldsa44-verify/SUBMITTING.md) (closed now),
[plutus-falcon-512](challenges/plutus-falcon-512/SUBMITTING.md),
[plutus-ml-dsa-44](challenges/plutus-ml-dsa-44/SUBMITTING.md) (closed now) and
[plutus-v4-cost-redteam](challenges/plutus-v4-cost-redteam/SUBMITTING.md).
Each of the five's own `SUBMITTING.md` has the same five steps with its
commands ready to paste, and what only it has: its interface, how to build, its limits and
what its judge refuses. Work from that file, and come here for what a
command does and what happens next. (slhdsa128s-verify and
slhdsa-shake128s-verify, also open, and aiken-lms and plutus-slh-dsa, which
are closed, have complete guides of their own.)

A coding agent follows the same steps: hand it the challenge's `PROMPT.md`
and [AGENT.md](AGENT.md).

Below, `<slug>` is the challenge's name and `<login>` your GitHub login in
lower case. The **bar** is the least improvement that makes a record,
`min_improvement_bips` in `challenges/<slug>/challenge.toml`. It is
relative: 150 is 1.5%, a ratio of at least 1.015, and 100 is 1%, a ratio of
at least 1.01.

## What you need

You need git (with your name and e-mail set), the GitHub CLI (`gh`, logged
in) and Rust installed with rustup. A challenge may need more: the
judges of the C challenges (mldsa44-verify, slhdsa128s-verify and
slhdsa-shake128s-verify) and of plutus-v4-cost-redteam run only on Linux.
(plutus-v4-cost-redteam is the one that needs no Rust.)

`cb`, the tool that scores and submits, comes prebuilt. Where no prebuilt
`cb` exists (macOS on Intel, Linux on arm64, or a glibc older than 2.39),
`scripts/get-cb.sh` exits 3 and prints the `cargo install` command that
builds the same version; build it, set `CB_BIN` to it and run `join.sh`
again.

## 1. Get a copy to edit

Fork and clone the repository, then run `scripts/join.sh <slug>` in the
clone and `source .cb/env` after it.

`join.sh` checks your tools, downloads the `cb` pinned in `cb.pin` (it
checks its sha256 before running it), makes your branch and runs
`cb work <slug>`, which copies the starting program to `work/<slug>/` and
records where it started in `work/<slug>.from`. `source .cb/env` puts that
`cb` on your PATH; run it again in each new shell.

Your branch is your submission id: your GitHub login in lower case, `-` and
a short name, `<login>-try-<date>` unless you give one
(`scripts/join.sh <slug> my-idea` makes `<login>-my-idea`). Running
`join.sh` again is safe: it keeps an existing `work/<slug>/`.

To check your set-up before you edit anything, score the current record:
`join.sh` prints the command, `cb score <slug> --id` followed by the
record's id. A plain `cb score <slug>` refuses an unchanged starting program
("no changes").

## 2. Edit

Change only what the challenge's own file lists as editable, under
`work/<slug>/`. A patch carries text only, and cannot add or delete an
empty file.

## 3. Score it locally

`cb score <slug>` scores your work exactly as the judging workflows will. It
builds the patch your work makes, applies it to the baseline in a scratch
copy, runs the judge's verify and score, and writes `score.json`. The first
run builds the judge with Rust; later runs reuse the build.
(plutus-v4-cost-redteam's judge is Haskell and slow to build: its own file
says how to fetch it prebuilt.) `cb score` exits
0 even when the submission fails: read `status` and `reason` in
`score.json`. A submission it does not find `valid` will not be valid in CI.

## 4. Submit

A pull request is public as soon as it is opened. For plutus-v4-cost-redteam
that decides what may be submitted at all: read its
[rules](challenges/plutus-v4-cost-redteam/RULES.md) first.

Submit when `cb score` says `valid` and the program beats the live record by
the bar. The record often changes while you work, and `--against-record`
reads it from your clone, so update the clone first, with
`git pull --ff-only upstream main`. `upstream` is this repository
(`gh repo fork --clone` adds it; in a clone of this repository itself, use
`origin`); if the pull changes `cb.pin`, run `scripts/join.sh <slug>` again
for the new `cb`. Then run `cb score <slug> --against-record` and read
`paired.ratio` in `score.json`. Below the bar, the patch would be valid but
not promoted, and it would still use one of your 10 judged runs of the day.

Then run `cb submit <slug> --summary "what you changed"`: one line, up to 120
characters. `cb submit` refuses on `main` and when tracked files have
uncommitted changes (it lists them). It writes
`challenges/<slug>/submissions/<id>.patch` from your work, scores it again,
and only if it is valid commits that one file, pushes your branch and opens
the pull request. It does not compare with the record. It prints `✓` for
each step. If it stops before the commit, nothing is committed or pushed; if
it stops after, its message names what is left to run. `--no-pr` stops after
scoring.

`--model` and `--harness` are optional and published with your result: give
them only with true values. Write them as their makers name them in public:
`--model "Claude Opus 5.5"` (not the API id `claude-opus-5-5`),
`--harness "Claude Code"` (not `claude-code`).

**For another attempt**, run
`cb submit <slug> --id <login>-<new-name> --summary "…"`: a new id starts a
new branch from upstream `main`, and your edits in `work/<slug>/` carry
over. To compare with the record before you submit, start the new branch
with `scripts/join.sh <slug> <new-name>` instead: it starts from the latest
upstream `main` and keeps `work/<slug>/`. Then run
`cb score <slug> --against-record` and `cb submit <slug> --summary "…"`. An
id that has landed can never be used again.

## 5. After the pull request

The judging workflows gate and score your pull request once and comment the
result: that score is a claim. It is one run, so it does not say whether
you beat the record: the record's score comes from other samples, and
perhaps from another machine.

- If the claim is `valid`, the patch lands on `main` with you as its author,
  whether or not it beats the record, and the pull request is closed (not
  merged).
- If the claim is `infra_failed` (the runner failed, or the timing was too
  noisy to rank; not your program), it has usually been scored twice
  already. Close and reopen the pull request to run it again, which counts
  as another of your 10 runs.
- Otherwise the pull request stays open: close it and submit your fix under
  a new id.

After it lands, Accept scores it twice more with fresh seeds, each run
paired with the record on the same cases, and those runs decide the record.
Accept posts the verdict as a comment on the pull request, and it is in
`results.jsonl` and on the site. Only an account's first 10 Submission runs
in any 24 hours are judged (the challenge's `RULES.md`; its `SCORING.md`
has how a record is decided).

## What you must beat, and what you can build on

The bar is set by the current record, not the baseline. The record and who
holds it are on the challenge's page of the site and in
`challenges/<slug>/results.jsonl`: the last line whose `status` is
`promoted` (or the `baseline` line if there is none), with its `submission`
id, `by` and `value` (the score).
`jq -c 'select(.status == "promoted" or .status == "baseline") | {submission, by, value}' challenges/<slug>/results.jsonl | tail -n 1`
prints it.

A submission becomes the record only if Accept measures it above the record
by the bar, on the same cases. `cb score <slug>` reports your score;
`cb score <slug> --against-record` also writes `paired.ratio` to
`score.json`, your program against the record's on the same cases (this
needs the clone's history, which an ordinary clone has). A valid patch below
the bar still lands, as `valid_not_promoted`.

Every landed patch is in `challenges/<slug>/submissions/`, with its notes:
read them before you start. To start from one instead of the baseline, run
`cb work <slug> --from record` for the current record, or
`cb work <slug> --from` followed by its id. It stops if you already have a
`work/<slug>/`, as you do after `join.sh`: adding `--force` replaces that
directory, your edits included. Your patch still applies to the baseline,
and carries that submission's changes as well as yours.
