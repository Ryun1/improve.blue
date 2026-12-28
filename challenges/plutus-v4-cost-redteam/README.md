# plutus-v4-cost-redteam

Find valid Plutus V4 (UPLC 1.1.0) scripts within mainnet transaction budgets
that consume the most real Haskell evaluator CPU work, exposing cost-model
underpricing before Dijkstra (PV12) enactment and Ouroboros Linear Leios.

A submission is a UPLC 1.1.0 Flat program, as hex text in `program.flat.hex`,
with optional human-readable source under `src/` kept for review and never
built. The judge validates framing and cost-model hashes, evaluates the
program on pinned Haskell `uplc evaluate --if flat -S G` under
`maxTxExecutionUnits` (10 billion ExCPU and 16.5 million ExMemory), and ranks
by deterministic net Valgrind Callgrind instruction count (`haskell_ir`).

This README is for anyone who wants to know exactly what is judged and how:
participants, their coding agents, and reviewers. To take part, follow
[SUBMITTING.md](SUBMITTING.md); a coding agent is handed [PROMPT.md](PROMPT.md).
[RULES.md](RULES.md), [SCORING.md](SCORING.md), and [SAFETY.md](SAFETY.md)
are the short versions. **Read the private disclosure policy in
[RULES.md](RULES.md) and [SAFETY.md](SAFETY.md) before opening any public
pull request.**

## The interface

A submission is a standalone UPLC 1.1.0 Flat program (up to 16,384 bytes)
with no free variables and no arguments applied by the judge:

- `program.flat.hex` must be a regular, non-symlink ASCII hex file
  (whitespace ignored, no UTF-8 BOM, no CBOR wrapper) decoding to a UPLC
  `1.1.0` Flat program with valid Flat trailing filler bits and byte length
  at most `16,384` bytes (`maxTxSize`).
- Under pinned Haskell `uplc evaluate --if flat --builtin-semantics-variant G
  --restricting 10000000000:16500000 +RTS -V0 -RTS`, it must exit 0, finish
  within 30 seconds, return exact `(con unit ())`, and consume
  `0 < ex_cpu <= 10,000,000,000` and `0 < ex_mem <= 16,500,000`.
- `src/` holds whatever human-readable UPLC, Aiken, Haskell, or generator
  code produced `program.flat.hex`, kept for reviewer inspection and never
  executed by the judge.

The judge uses standalone `uplc evaluate --if flat`, which decodes an
`UnrestrictedProgram`. During triage, maintainers confirm ledger admission via
`PlutusLedgerApi.Common.SerialisedScript.deserialiseScript` (which adds CBOR
framing, constant-type header checks, protocol-version builtin gating, and
constructor-field limits) before asserting on-chain transaction exposure.

## Private disclosure before public submission

Because this challenge actively looks for underpriced builtins, a strong
submission could expose a denial-of-service vector on **live PV11 mainnet**
(or a severe cross-node stall on Amaru or Dingo). Every native `cb score` run
computes `diagnostics.disclosure_required` and `diagnostics.disclosure_reasons`
and prints a warning on stderr whenever any threshold is crossed:

- `haskell_wall_ms >= 20.0` (at least 2× the nominal 10 ms per-tx budget; at
  200 full-budget copies per 2,000B-step Linear Leios Endorser Block, this
  exceeds 4.0 CPU-seconds).
- `batch7_builtin_cpu == 0` (reconciled tally) and `haskell_wall_ms >= 15.0`
  (an earlier threshold for scripts touching only PV11-live builtins).
- `cross_node_worst_ratio >= 5.0` and `max(secondary_wall_ms) >= 40.0` when
  `CB_SECONDARY=1`.

**Do not run `cb submit` publicly if `disclosure_required` is `true` or if
you suspect your script exploits an active mainnet builtin.** Report it
privately through [SECURITY.md](../../SECURITY.md) instead so maintainers can
verify ledger admission and coordinate with upstream Cardano, Plutus, Amaru,
and Dingo teams while preserving your original credit timestamp.

## Plutus V4 semantics & cost-model alignment

A key open sequencing question for Dijkstra (PV12) is whether repricing four
already available `BuiltinValue` operations (`insertCoin`, `scaleValue`,
`unValueData`, `unionValue`) must precede the hard fork or can follow it. To
separate those concerns cleanly, the judge reports their CPU charges
separately from the five new Batch 7 operations.

### Which model is being tested?

Upstream `PlutusLedgerApi/{V1,V2,V3,V4}/ParamName.hs` and
`builtinCostModelE.json` propose **351 parameters each for V1 and V2, 369
each for V3 and V4** (compared with live PV11 mainnet's 332/332/350). The
update changes 15 parameters across four `BuiltinValue` operations and appends
19 for Batch 7 to each existing language. V4 shares the proposed V3 values
and requires PV12.

| Haskell builtin semantics | Default costs | Relevance |
|---|---|---|
| C | C | Legacy default alias in `PlutusCore/DataFilePaths.hs`. All seven Value and five Batch 7 entries agree with E. |
| E | E | Applies the `ensurableInteger` check on affected integer operations, with `CInteger` range −2²⁶²¹⁴³ through 2²⁶²¹⁴³ − 1. |
| **G** | **E** | The sole V4 ledger variant. It disables that integer check. The judge explicitly passes `--builtin-semantics-variant G`. |

Pinned upstream commit:
`IntersectMBO/plutus` @ `3aa9fa516d6a741bd9cf4eb286120101e9780160`. The
Haskell executable embeds the default cost model E; the judge verifies local
copies of `cost-model/builtinCostModelE.json`, `cost-model/cekMachineCostsE.json`,
and `cost-model/limits.json` by SHA-256 on every run.

### What the upstream benchmark data show

The [Plutus cost-model plots](https://plutus.cardano.intersectmbo.org/cost-models/)
pair `benching-conway.csv` with `builtinCostModelE.json` (subtracting
`Nop1o/1` = 0.66975 µs before dividing by the 1 ps/ExCPU model prediction):

- **`listToArray`** uses `linear_in_x` (`1,000 + 24,838 × len`). On
  contiguous `replicateM` lists, 11 of 100 samples exceed 1.20× predicted
  time, peaking at **1.348×** at 4,678 elements (156.6 µs vs 116.2 µs).
- **`multiIndexArray`** uses `quadratic_in_y` up to 1,024 indices. Scattered
  index lists can raise GHC heap cache misses without raising Callgrind `Ir`;
  check native wall time (`haskell_wall_ms`) alongside `haskell_ir`.
- **`unValueData`** uses `quadratic_in_x` in Data nodes. Its `models.R` fit
  omits `discard.overhead()`; nontrivial samples run roughly 23–44% below the
  predicted curve, while the 1-node sample exceeds prediction by ~0.12 µs.
- **`keepPolicies` and `dropPolicies`** use `multiplied_sizes` with a
  [CIP-0168](https://cips.cardano.org/cip/CIP-0168) cap of 256 policy IDs.

## Baseline

`baseline/program.flat.hex` (source in `baseline/src/baseline.uplc`) is a
35-byte self-applying tail-recursive countdown loop from 7,000 to 0 returning
`(con unit ())`. Under Variant G and cost model E it consumes:

- **4,183,626,482 ExCPU** (41.8% of `maxTxExecutionUnits.steps`)
- **16,130,402 ExMemory** (97.8% of `maxTxExecutionUnits.memory`)
- **35 bytes** of Flat (0.2% of `maxTxSize`)

Because the baseline already saturates 97.8% of the memory ceiling on pure
CEK steps, trivial AST padding cannot inflate the score.

## Scoring & diagnostics

Primary ranking uses `haskell_ir` (higher wins, `min_improvement_bips = 200`,
i.e. +2%):

```text
haskell_ir = Callgrind Ir(candidate) − Callgrind Ir(5-byte trivial unit)
```

Using a single common temporary file path across all three Callgrind runs and
`+RTS -V0` eliminates argv-length and timer drift. Dividing by `ex_cpu` is
deliberately avoided because it rewards tiny scripts on startup overhead.

Non-ranking diagnostics written to `score.json` include:

| Diagnostic | Interpretation |
|---|---|
| `haskell_wall_ms`, `haskell_wall_ratio`, `haskell_wall_rel_mad`, `haskell_wall_stable` | 4-block mirrored BCCB/CBBC native Haskell wall time (startup-adjusted) and stability flag (rel-MAD ≤ 0.08, no clamped samples, ≥ 0.05 ms). |
| `top_builtins` | Up to ten builtins mapped to charged ExCPU from a separate reconciled `--tallying` pass (CEK steps excluded). |
| `repriced_value_builtin_cpu` | ExCPU charged to `insertCoin`, `scaleValue`, `unValueData`, and `unionValue`. |
| `batch7_builtin_cpu` | ExCPU charged to `multiIndexArray`, `policies`, `assetCount`, `keepPolicies`, and `dropPolicies`. Zero alone does not prove PV11 compatibility. |
| `pv11_pre_repricing_est_cpu_delta` | Rough slope-scaled estimate of additional ExCPU under the four PV11 Value repricings (indicative only; cannot simulate PV11). |
| `eb_tx_capacity`, `leios_eb_projected_cpu_s`, `effective_ms_per_10gstep` | Serial Linear Leios Endorser Block packing projection against `cost-model/limits.json` (set to `null` when wall timing is unresolved, unstable, or trivial unit). |
| `amaru_wall_ms`, `dingo_wall_ms`, `cross_node_worst_ratio` | Optional cross-node native diagnostics when `CB_SECONDARY=1`. Dingo (`plutigo` @ `391dc486`) runs V4/PV12 (`SemanticsVariantE`, decode outside timing loop, `GOMAXPROCS=1 GODEBUG=asyncpreemptoff=1`). Amaru (`amaru-uplc` @ `39c82af`) runs the V3/PV11 AST machine (decode inside timing loop; lacks Batch 7). |
| `disclosure_required`, `disclosure_reasons` | Private-disclosure trigger flags (`true` means report via `SECURITY.md`, do not open a public PR). |

## Layout

| Path | What it is | Who edits it |
|---|---|---|
| `challenge.toml` | `cb` spec (`family = "resource"`, `direction = "maximise"`, `status = "draft"`, patch mode, `salted = false`, `min_improvement_bips = 200`) | the maker |
| `ci.toml` | `preflight = "manual"` (native GHC + Valgrind preflight runs via the Preflight workflow or locally) | the maker |
| `export.toml`, `NOTICE` | Exported record files (`program.flat.hex`) and Apache-2.0 attribution notice | the maker |
| `context.toml` | Public site context, diagram, rules, metrics, and value levers | the maker |
| `README.md`, `SUBMITTING.md`, `PROMPT.md`, `RULES.md`, `SCORING.md`, `SAFETY.md`, `THREAT_MODEL.md` | Documentation, agent instructions, disclosure policy, and threat model | the maker |
| `cost-model/` | Pinned `builtinCostModelE.json`, `cekMachineCostsE.json`, and `limits.json` (SHA-256 verified) | the maker |
| `baseline/program.flat.hex`, `baseline/src/baseline.uplc` | 35-byte 7,000-step loop baseline and its readable UPLC source | the maker |
| `setup.sh` | Builds pinned Haskell `uplc` (GHC 9.6.7, `-rtsopts`) and optional Amaru/Dingo binaries into `~/.cache/plutus-v4-cost-redteam/` | nobody |
| `verifier/run`, `bench/run`, `verifier/judge.py` | `cb` wrappers and judge implementation (including `CB_MOCK=1` offline mini-CEK for unit tests) | nobody |
| `preflight/broken/*.patch` | Four negative preflight patches (`constant`, `off-by-one`, `partial`, `over-budget`) | the maker |
| `tests/test_harness.py` | 17 offline Python unit tests runnable with `python3 -m unittest discover -s tests -v` | the maker |
| `results.jsonl`, `submissions/` | Append-only results log and landed patches | pipeline only |

## Quick local self-test

```sh
cd challenges/plutus-v4-cost-redteam
./setup.sh --mock
./verifier/run --mock baseline/program.flat.hex
./bench/run --mock baseline/program.flat.hex
python3 -m unittest discover -s tests -v
```
