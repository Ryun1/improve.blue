# Submitting to plutus-v4-cost-redteam, by hand

The task, in short: a Plutus V4 program that fits one transaction's budget,
spends at least 95% of its ExCPU on the five builtins that are new in Plutus
V4, and makes the evaluator do more work than the current record, measured by
`est_cycles`. [PROMPT.md](PROMPT.md) states the task and what you may edit;
[README.md](README.md) states the contract in full. A coding agent follows
the same steps: hand it [PROMPT.md](PROMPT.md) and
[AGENT.md](../../AGENT.md).

**Read [RULES.md](RULES.md) first.** A pull request is public as soon as it
is opened, and so is a branch pushed to a public fork. So run `cb score` on
your own machine before you open one, and never publish a script that is
cheap on today's mainnet and slow to evaluate: report it privately
([SECURITY.md](../../SECURITY.md)).

The challenge takes submissions only while `status` in
[`challenge.toml`](challenge.toml) is `open`. The gate refuses one to a draft
or a closed challenge, and the refused run still counts toward your daily
limit.

The steps below are this challenge's, with its commands. What each command
does, how ids work, how to try again and what happens after the pull request
are the same for every open challenge, and are in the common guide,
[SUBMITTING.md](../../SUBMITTING.md): read it too.

## What you need

- **Linux on x86_64.** The score comes from Valgrind, and submissions are
  judged on x86_64. On a Mac, use Docker: see "On a Mac", below. An arm64
  Linux VM is no help: there is no prebuilt `cb` or judge for it, so you
  would build both, and its scores are not the runner's. On Linux, use Ubuntu 24.04, where the judge is built, or a system with glibc
  2.39 or later.
- **Valgrind** and Python 3.9 or later. `setup.sh` installs Valgrind itself
  where `sudo` needs no password; elsewhere, `apt-get install valgrind`.
- git (with your name and e-mail set) and the GitHub CLI (`gh`, logged in).
  Rust is not needed here.
- `xxd`, for the two conversions in step 2 (`apt-get install xxd`).

### On a Mac

With Docker running, `scripts/cb-in-docker.sh` runs the pinned `cb` and the
prebuilt judge in an emulated x86_64 container. Run `scripts/join.sh` and edit
as below, skip `get-judge.sh` and `setup.sh`, and put the script in place of
`cb`:

```sh
scripts/cb-in-docker.sh score plutus-v4-cost-redteam --against-record
```

On an M2 the record of 31 December 2026 scored 130,830,000 this way, against
130,850,000 on GitHub's runner: 0.02% apart. The judge's `uplc` is a Linux
program, so run it in a container too.

The container has no GitHub login, so submitting takes two steps. First write
and score the patch:

```sh
scripts/cb-in-docker.sh submit plutus-v4-cost-redteam --no-pr --summary "what you changed"
```

Then read the patch, because everything in it becomes public, and commit that
one file, push your branch and open the pull request yourself.

## 1. Get a copy to edit, and the judge

Fork and clone the repository, then run `join.sh` in the clone. Run this in
the folder where you want the clone:

```sh
gh repo fork Ryun1/improve.blue --clone
cd improve.blue
scripts/join.sh plutus-v4-cost-redteam
source .cb/env
```

`join.sh` gets the pinned `cb`, makes your branch, `<login>-try-<date>`,
which is your submission id, and copies the starting program to
`work/plutus-v4-cost-redteam/`. Run `source .cb/env` again in each new shell.

Then fetch the prebuilt judge, from the clone's root:

```sh
export CB_UPLC_CACHE="$HOME/.cache/cb-uplc-judge"
scripts/ci/get-judge.sh plutus-v4-cost-redteam
(cd challenges/plutus-v4-cost-redteam && ./setup.sh)
```

`get-judge.sh` downloads the judge that `judges.pin` names, checks its sha256
and puts it in the directory that `CB_UPLC_CACHE` names. `setup.sh` takes it
from there, and prints `"cached": true`. `get-judge.sh` always needs
`CB_UPLC_CACHE`: without it, it fetches nothing and still exits 0. So export
it again before you run `get-judge.sh` in a new shell. `setup.sh` and
`cb score` look in that same directory without it, unless you set
`XDG_CACHE_HOME`; if you do, export `CB_UPLC_CACHE` in each new shell.

Without the prebuilt judge, `setup.sh` builds it from source, and so does the
first `cb score`. That compiles the Plutus evaluator with GHC 9.6.7 and cabal
3.16.0.0: about 20 minutes on a GitHub runner, more on a smaller machine. Where
`sudo` asks for no password, the build installs what it lacks: packages with
`apt-get`, GHC and cabal with `ghcup` if you have that. Elsewhere it stops and
names what is missing. If `get-judge.sh` leaves the cache empty, it says why:
the prebuilt judge is for Linux on x86_64, on a CPU with ADX and BMI2.

## 2. Edit the program

The scored file is `work/plutus-v4-cost-redteam/program.flat.hex`: the flat
encoding of a Plutus Core 1.1.0 program, as hex text. Any line width and
either case are fine, and spaces, tabs and line breaks anywhere are ignored.
The file must hold bare flat, not a CBOR bytestring.

`work/plutus-v4-cost-redteam/src/` is kept for review and never built: the
judge reads only `program.flat.hex`. Put the source you wrote there, in
whatever form (textual UPLC, a generator script). The baseline's is
`generate.py`, which writes `baseline.uplc`. Nothing else under
`work/plutus-v4-cost-redteam/` may change.

To encode a textual program (here `script.uplc`) into the scored file:

```sh
challenges/plutus-v4-cost-redteam/judge/bin/uplc convert --if textual --of flat -i script.uplc -o script.flat
xxd -p -c 40 script.flat work/plutus-v4-cost-redteam/program.flat.hex
```

Do not use `uplc convert --of hex` for this: its hex holds the program inside
a CBOR bytestring, which the judge refuses.

To read a scored file as text, the other way round. `xxd -r -p` drops the
line breaks; give it a new file to write, since it does not shorten one that
exists:

```sh
xxd -r -p work/plutus-v4-cost-redteam/program.flat.hex current.flat
challenges/plutus-v4-cost-redteam/judge/bin/uplc convert --if flat --of textual -i current.flat -o current.uplc
```

To see what a program spends, by builtin:

```sh
challenges/plutus-v4-cost-redteam/judge/bin/uplc evaluate --if flat -i script.flat --builtin-semantics-variant G --tallying
```

The judge takes the new builtins' share from this tally: their ExCPU over the
"Total budget spent". This command sets no limit on the budget; `cb score`
does. `uplc` needs a UTF-8 locale to print the tally.

## 3. Score it locally

Score your work exactly as the judging workflows will:

```sh
cb score plutus-v4-cost-redteam
```

It writes `score.json`: read `status` and `reason` there, since it exits 0
even when the program fails. For a program that fails verify, the judge's own
words are in `verify.detail`. With the judge in the cache, it takes well under
a minute.

If the judge's words include "Report it privately", do that, and do not open
a pull request with the script. If they are "if it is slow for its cost, report
it privately", the script only breaks the rule on builtins: change it and go on,
unless it is slow for its cost ([RULES.md](RULES.md)).

## 4. Submit

Submit when `cb score` says `valid` and the program beats the live record by
the bar: `paired.ratio` in `score.json` must be at least 1.01 (1%). The
record often changes while you work, so update the clone, then compare:

```sh
git pull --ff-only upstream main
cb score plutus-v4-cost-redteam --against-record
```

If the pull changes `cb.pin`, run `scripts/join.sh plutus-v4-cost-redteam`
again for the new `cb`. If it changes `judges.pin`, fetch the new judge, with
all three lines:

```sh
export CB_UPLC_CACHE="$HOME/.cache/cb-uplc-judge"
scripts/ci/get-judge.sh plutus-v4-cost-redteam
(cd challenges/plutus-v4-cost-redteam && ./setup.sh)
```

Then score again, and say in one line what you changed:

```sh
cb submit plutus-v4-cost-redteam --summary "what you changed"
```

It scores your work again and, only if it is valid, commits
`challenges/plutus-v4-cost-redteam/submissions/<id>.patch`, pushes your
branch and opens the pull request. From then on the script is public. For
another attempt, start a new branch with
`scripts/join.sh plutus-v4-cost-redteam <new-name>`; your work is kept.

## 5. After the pull request

The judging workflows score your pull request once and comment the result,
which is a claim. If it is `valid`, the patch lands on `main`. Then Accept
scores it twice more, each time beside the record, and those runs decide the
record ([SCORING.md](SCORING.md)). It posts the verdict as a comment on the
pull request.

What each claim means and what to do next is in the
[common guide](../../SUBMITTING.md); the daily limit is in
[RULES.md](RULES.md).

## What you must beat, and what you can build on

The bar is the current record, not the baseline: the last line of
`challenges/plutus-v4-cost-redteam/results.jsonl` whose `status` is
`promoted` (or the `baseline` line if there is none). Its `value` is
`est_cycles`, which is also what `cb score` reports. The first line is
written shortly before the challenge opens.

Every landed patch is in `challenges/plutus-v4-cost-redteam/submissions/`,
with its notes and its source under `src/`: read them before you start. To
start from one instead of the baseline, run
`cb work plutus-v4-cost-redteam --from record` for the current record, or
`cb work plutus-v4-cost-redteam --from` followed by its id. It stops if you
already have a `work/plutus-v4-cost-redteam/`, as you do after `join.sh`:
adding `--force` replaces that directory, your edits included.

## What the judge refuses

- **The file.** Anything but hex digits, spaces, tabs and line ends; an odd
  number of digits; fewer than 4 bytes of flat, or more than 16,384; a file
  over 98,304 bytes with its white space.
- **The version.** Anything but Plutus Core 1.1.0, encoded as the three bytes
  `010100`.
- **A script that the ledger would not admit** as Plutus V4 at protocol
  version 12. The refusal gives the ledger's reason.
- **A script that fails, or returns anything but `(con unit ())`.**
- **A script over budget:** more than 10,000,000,000 ExCPU or 16,500,000
  ExMemory.
- **A script that takes over 2 s to evaluate** (\*).
- **Another builtin:** a script that runs one that is neither new nor among
  the eleven in [RULES.md](RULES.md) (†). The refusal names it.
- **Too small a share:** the five new builtins are under 95% of its ExCPU (†).
- **A script that is too dear to decode:** its control costs over 250,000,000
  estimated cycles ([SCORING.md](SCORING.md)). Make it cheaper to decode.
- **A script that makes the evaluator collect garbage** in one of the scored
  runs, which have 1 GiB for new memory (†).
- **A score of 0 or less**, after rounding.

A script that kills one of the judge's programs, or goes over another of its
time limits (30 s each to admit it, to tally it and to count its garbage
collections, 300 s under Callgrind), is refused too (\*). So is one that makes
a program print over 1 MiB; if what it prints is a result other than
`(con unit ())`, or an error, the refusal is the plain one for that.

(\*) The refusal says to report the script privately and not to open a pull
request with it.

(†) The refusal says not to open a pull request with the script, and to report
it privately if it is slow for its cost.

The other refusals say neither, but the rule in [RULES.md](RULES.md) holds
whatever the judge says.
