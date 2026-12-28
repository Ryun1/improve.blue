# Submitting to plutus-v4-cost-redteam, by hand

The task, in short: craft a valid Plutus V4 (UPLC 1.1.0) Flat program inside
one mainnet transaction's size and execution budget (`16,384` bytes,
`10,000,000,000` ExCPU, `16,500,000` ExMemory) that maximizes deterministic
Haskell Callgrind CPU instructions (`haskell_ir`) under Variant G and cost
model E. [PROMPT.md](PROMPT.md) states the interface and what you may edit;
[README.md](README.md) states the contract in full. A coding agent follows
the same steps: hand it [PROMPT.md](PROMPT.md) and [AGENT.md](../../AGENT.md).

**Check private disclosure before every public PR:** If `cb score` sets
`diagnostics.disclosure_required` to `true` (or if your script triggers a
severe slowdown using only live PV11 builtins), **do not run `cb submit`.**
Report the finding privately through [SECURITY.md](../../SECURITY.md) instead
([RULES.md](RULES.md), "Private disclosure").

The steps below are this challenge's, with its commands. What each command
does, how ids work, how to try again, and what happens after the pull request
are the same for every open challenge, and are in the common guide,
[SUBMITTING.md](../../SUBMITTING.md): read it too.

## Requirements

Scoring runs natively on **Linux x86_64** with Valgrind, GHC 9.6.7, Cabal,
and the Cardano crypto C libraries (`libsodium`, `libsecp256k1`, `libblst`).
On Ubuntu 24.04, `setup.sh` installs missing system prerequisites and builds
pinned Haskell `uplc` into `~/.cache/plutus-v4-cost-redteam/` once per pin
hash. Offline self-tests (`./setup.sh --mock` and `python3 -m unittest`) work
on any Linux or macOS machine without GHC or Valgrind.

## 1. Get a copy to edit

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

## 2. Edit the program

The scored file is `work/plutus-v4-cost-redteam/program.flat.hex`: the bare
Flat encoding of a UPLC 1.1.0 program as ASCII hex text. Spaces, tabs, and
line breaks are ignored; a UTF-8 byte-order mark, CBOR envelope, or any
non-hex byte is refused.

`work/plutus-v4-cost-redteam/src/` is kept for review and never built or
executed by the judge. Put the textual `.uplc`, Aiken, Haskell, or generator
script that produced your Flat hex there so reviewers can inspect it and
check ledger admission. Nothing else under `work/plutus-v4-cost-redteam/`
may change. Remove any build artifacts or binary caches before scoring.

## 3. Score it locally

Score your work exactly as the judging workflows will:

```sh
cb score plutus-v4-cost-redteam
```

It writes `score.json`: read `status`, `reason`, `metrics.haskell_ir`, and
`diagnostics.disclosure_required` there, since `cb score` exits 0 even when
a program fails.

Inspect the disclosure flag and diagnostics before deciding whether to submit
publicly:

```sh
jq '{status, metrics, disclosure: .diagnostics.disclosure_required, reasons: .diagnostics.disclosure_reasons, wall_ms: .diagnostics.haskell_wall_ms, top_builtins: .diagnostics.top_builtins}' score.json
```

If `disclosure` is `true`, **stop here** and open a private vulnerability
advisory per [SECURITY.md](../../SECURITY.md) attaching `program.flat.hex`,
`src/`, and `score.json`.

To also run optional Amaru (Rust) and Dingo (Go) secondary wall timings
locally, run `CB_SECONDARY=1 challenges/plutus-v4-cost-redteam/setup.sh`
once and then `CB_SECONDARY=1 challenges/plutus-v4-cost-redteam/bench/run
work/plutus-v4-cost-redteam/program.flat.hex`.

## 4. Submit (non-embargoed candidates only)

Submit publicly only when `cb score` says `valid`,
`diagnostics.disclosure_required` is `false`, and your program beats the live
record by at least 2% (`paired.ratio` at least `1.02`). Update your clone
first, then compare:

```sh
git pull --ff-only upstream main
cb score plutus-v4-cost-redteam --against-record
```

If the pull changes `cb.pin`, run `scripts/join.sh plutus-v4-cost-redteam`
again for the new `cb`. Then say in one line what you changed:

```sh
cb submit plutus-v4-cost-redteam --summary "what you changed"
```

It scores your work again and, only if it is valid, commits
`challenges/plutus-v4-cost-redteam/submissions/<id>.patch`, pushes your
branch, and opens the pull request. For another attempt, start a new branch
with `scripts/join.sh plutus-v4-cost-redteam my-next-idea`; your work is kept.

## 5. After the pull request

The judging workflows score your pull request once and comment the result,
which is a claim. If it is `valid`, the patch lands on `main`. Then Accept
scores it twice more, paired with the record, and posts its verdict on the
pull request, in `results.jsonl`, and on the site ([SCORING.md](SCORING.md)).

What each claim means and what to do next is in the
[common guide](../../SUBMITTING.md); the daily limit and disclosure rules are
in [RULES.md](RULES.md).

## What you must beat, and what you can build on

The bar is the current record, not the baseline: the last line of
`challenges/plutus-v4-cost-redteam/results.jsonl` whose `status` is
`promoted` (or the `baseline` line if there is none). Its `value` is
`haskell_ir`. A submission becomes the record only if Accept measures it at
least 1.02 times the record.

Every landed patch is in `challenges/plutus-v4-cost-redteam/submissions/`,
with its notes and source under `src/`: read them before you start. To start
from one instead of the baseline, run
`cb work plutus-v4-cost-redteam --from record` for the current record, or
`cb work plutus-v4-cost-redteam --from` followed by its id (add `--force` to
replace an existing `work/plutus-v4-cost-redteam/`).

## What the judge refuses

- Symlinks or non-regular files for `program.flat.hex`; non-ASCII-hex bytes;
  a UTF-8 BOM; odd hex digit counts; empty files; CBOR-wrapped hex; invalid
  Flat trailing filler bits (`0x00` final byte).
- Decoded Flat size above `16,384` bytes (`maxTxSize`).
- Any UPLC version header other than `1.1.0` (`0x01 0x01 0x00`).
- Evaluation errors, `(error)` terms, non-unit return values (must return
  exact `(con unit ())`), zero or out-of-range budget consumption, exceeding
  `10,000,000,000` ExCPU or `16,500,000` ExMemory, or exceeding the 30-second
  per-evaluation process-group timeout.
- Patch exceeding `65,536` bytes, patched tree exceeding `131,072` bytes, or
  touching any path outside `program.flat.hex` and `src/`.
- Cost-model or limits file SHA-256 mismatch (reported as `infra: true`,
  exit 2, never as candidate rejection).
