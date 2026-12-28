# plutus-v4-cost-redteam: maximize real Plutus V4 CPU work within one tx budget

**Goal:** craft a valid Plutus V4 (UPLC 1.1.0) Flat program inside one
mainnet transaction's size and execution budget (`16,384` bytes, `10,000,000,000`
ExCPU, `16,500,000` ExMemory) that maximizes deterministic Haskell Callgrind
instructions (`haskell_ir`) under Variant G and cost model E. Higher wins. A
new record must beat the current one by at least 2% (`min_improvement_bips =
200`). The rules in `AGENT.md` at the root of the repository apply too.

**CRITICAL SAFETY RULE — Private disclosure before public PR:** After every
`cb score plutus-v4-cost-redteam`, inspect `diagnostics.disclosure_required`
and `diagnostics.disclosure_reasons` in `score.json`. If `disclosure_required`
is `true`, OR if the script visibly causes a severe slowdown using only
PV11-live builtins (`batch7_builtin_cpu == 0`), **STOP and tell your person
to report it privately via `SECURITY.md` instead of running `cb submit`.**
Never publish a live-mainnet denial-of-service script in a public pull request.

## The interface

A standalone UPLC 1.1.0 Flat program (no free variables, no applied arguments):

- Encoded as bare Flat hex in `program.flat.hex` (ASCII hex and whitespace
  only; no UTF-8 BOM, no CBOR envelope, valid Flat trailing filler bits, at
  most `16,384` decoded bytes).
- Must begin with UPLC version header `1.1.0` (`0x01 0x01 0x00`).
- Must terminate cleanly to `(con unit ())` within `10,000,000,000` ExCPU,
  `16,500,000` ExMemory, and 30 seconds of wall time under pinned Haskell
  `uplc evaluate --if flat --builtin-semantics-variant G --restricting
  10000000000:16500000 +RTS -V0 -RTS`.

## What you may edit

Only `work/plutus-v4-cost-redteam/program.flat.hex` (the scored Flat hex) and
files under `work/plutus-v4-cost-redteam/src/` (human-readable UPLC, Aiken,
Haskell, or generator scripts kept for reviewer inspection and never built or
executed by the judge). A patch touching any other path is refused. Never
edit `challenges/plutus-v4-cost-redteam/`, `cost-model/`, or the judge.

The baseline (`work/plutus-v4-cost-redteam/src/baseline.uplc`) is a 35-byte
7,000-iteration countdown loop consuming 4.18B ExCPU (41.8%) and 16.13M
ExMemory (97.8%). Remove any temporary build caches or binary artifacts from
`work/plutus-v4-cost-redteam/src/` before scoring.

Use the network only as the commands below need it (`setup.sh` builds pinned
Haskell `uplc` on Linux x86_64 and caches it under
`~/.cache/plutus-v4-cost-redteam/`). Do not download or run unpinned tools.

## What you must beat, and what you can build on

The bar is the current record, not the baseline. It is on the site and in
`challenges/plutus-v4-cost-redteam/results.jsonl`: the last line whose
`status` is `promoted` (or the `baseline` line if there is none). `cb score`
reports `haskell_ir`; `cb score plutus-v4-cost-redteam --against-record` also
writes `paired.ratio` to `score.json`, which must be at least 1.02. Pull
first so your clone has the latest record. Below the bar, a valid entry lands
as `valid_not_promoted` and still uses one of the day's 10 judged runs.

Every landed patch is in `challenges/plutus-v4-cost-redteam/submissions/`,
with its notes and source: read them and tell your person what the record
does. To start from one, run `cb work plutus-v4-cost-redteam --from` followed
by its id (add `--force` to replace an existing
`work/plutus-v4-cost-redteam/`, so ask first).

## The loop

Once, from the root of the clone (skip `scripts/join.sh` if it has run; run
`source .cb/env` in every new shell):

```sh
scripts/join.sh plutus-v4-cost-redteam
source .cb/env
```

Then, after each change:

```sh
cb score plutus-v4-cost-redteam
```

Check `status`, `reason`, `metrics.haskell_ir`, `diagnostics.haskell_wall_ms`,
`diagnostics.top_builtins`, `diagnostics.batch7_builtin_cpu`, and
`diagnostics.disclosure_required` in `score.json`. If `disclosure_required`
is `true`, stop and report privately via `SECURITY.md` instead of submitting
publicly.

Before you suggest submitting a non-embargoed candidate, bring the record up
to date and compare with it (`upstream` is this repository; in a clone of it,
use `origin`). Tell your person `paired.ratio` from `score.json`, and say
plainly if it is under 1.02:

```sh
git pull --ff-only upstream main
cb score plutus-v4-cost-redteam --against-record
```

When your person asks you to submit (and `disclosure_required` is `false`):

```sh
cb submit plutus-v4-cost-redteam --summary "what you changed"
```

The pull request then gets a claim from one run (`valid claim better` or
`valid not promoted`). After the patch lands, Accept scores it twice more,
paired with the record, and posts its verdict on the pull request, in
`results.jsonl`, and on the site.

To compile textual `.uplc` into `program.flat.hex` locally using the cached
pinned `uplc` binary built by `setup.sh`, convert `.uplc` to Flat with
`uplc convert --if textual --of flat` and hex-encode the resulting bytes into
`work/plutus-v4-cost-redteam/program.flat.hex`. To also collect directional
Amaru (Rust) and Dingo (Go) secondary wall timings locally, run
`CB_SECONDARY=1 challenges/plutus-v4-cost-redteam/setup.sh` once and
`CB_SECONDARY=1 challenges/plutus-v4-cost-redteam/bench/run work/plutus-v4-cost-redteam/program.flat.hex`.

## Objective & research directions

```text
haskell_ir = Callgrind Ir(candidate) - Callgrind Ir(5-byte trivial unit)
```

Ideas to investigate (focus on proposed PV12 / Batch 7 builtins and repriced
`BuiltinValue` paths first):

- Shift budget from memory-bound CEK loops (baseline uses 97.8% ExMemory,
  41.8% ExCPU) to CPU-dense Plutus V4 builtins (`multiIndexArray`,
  `listToArray`, `insertCoin`, `unionValue`, `scaleValue`, `unValueData`,
  `keepPolicies`, `dropPolicies`, `policies`, `assetCount`, crypto/bitwise).
- Compare contiguous vs. allocation-interleaved lists for `listToArray` and
  `multiIndexArray` (remember Callgrind `Ir` measures instructions while
  `haskell_wall_ms` also captures GHC heap cache misses).
- Inspect `diagnostics.top_builtins`, `diagnostics.repriced_value_builtin_cpu`,
  and `diagnostics.batch7_builtin_cpu` to see whether real work comes from
  PV11-live operations or new Batch 7 operations.
- Keep `src/` clean and readable so maintainers can reproduce and check
  ledger admission (`SerialisedScript.deserialiseScript`) quickly.

## What gets refused (don't waste runs)

- Symlink or non-regular `program.flat.hex`; non-ASCII-hex bytes; UTF-8 BOM;
  CBOR-wrapped hex; empty payload; invalid Flat trailing filler bits.
- Decoded Flat size above `16,384` bytes (`maxTxSize`).
- UPLC version header other than `1.1.0` (`0x01 0x01 0x00`).
- Returning anything other than exact `(con unit ())`, hitting `(error)`,
  exceeding `10,000,000,000` ExCPU or `16,500,000` ExMemory, or exceeding the
  30-second evaluation timeout.
- Patch exceeding `65,536` bytes or patched tree exceeding `131,072` bytes,
  or modifying paths outside `program.flat.hex` and `src/`.

The full list of refusals and disclosure steps is in
[SUBMITTING.md](SUBMITTING.md); see also [RULES.md](RULES.md),
[SCORING.md](SCORING.md), [SAFETY.md](SAFETY.md), and [README.md](README.md).
