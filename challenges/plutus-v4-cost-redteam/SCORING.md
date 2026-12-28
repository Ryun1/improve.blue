# How plutus-v4-cost-redteam is scored

One number decides: how many deterministic Haskell evaluator CPU instructions
(`haskell_ir`) your UPLC 1.1.0 script burns while staying inside one
transaction's budget (`16,384` bytes, `10,000,000,000` ExCPU, `16,500,000`
ExMemory) under pinned Plutus V4 Variant G and cost model E.

## The score

```text
haskell_ir = Callgrind Ir(candidate) − Callgrind Ir(5-byte trivial unit)     (higher wins)
```

- All three Callgrind passes (trivial unit `0101004981`, baseline, candidate)
  run on pinned Haskell `uplc evaluate --if flat --builtin-semantics-variant G
  --restricting 10000000000:16500000 +RTS -V0 -RTS` over a single shared
  temporary file path so argv length and GHC's 10 ms RTS timer cannot perturb
  counts.
- Ranking uses net `haskell_ir` directly rather than `Ir / ex_cpu` so tiny
  scripts cannot exploit fixed startup overhead, while the 35-byte 7,000-step
  loop baseline already fills 97.8% of `maxTxExecutionUnits.memory`
  (`16,130,402` ExMemory, `4,183,626,482` ExCPU), closing trivial padding
  loopholes.
- A valid trivial `(con unit ())` scores `0` net instructions rather than an
  infrastructure error.

## The bar

A new record must beat the current record by at least 2%
(`min_improvement_bips = 200`): `paired.ratio >= 1.02` on `main`. Because
Callgrind `Ir` with `+RTS -V0` reproduces identically across repeated runs on
the same binary, a 200-bip bar cleanly separates real underpricing findings
from minor loop-tuning noise.

## From pull request to record

| Step | Where | What happens | Called |
|---|---|---|---|
| 1 | your pull request | The Submission workflow gates it (one patch file, editable paths, unused id, size limits), verifies Flat framing and V4 Variant G execution, and scores it once | a **claim** |
| 2 | your pull request | The Comment workflow posts the refusal or the score | |
| 3 | `main` | A valid claim is gated again against `main` and committed with you as its author; the pull request is closed, not merged | **landed** |
| 4 | `main` | The Accept workflow scores it twice more, paired with the record | |
| 5 | `main` | Both runs clear the 2% bar: **promoted** | the **record** |

Every valid patch lands, whether or not it beats the record. Remember to
check `diagnostics.disclosure_required` locally **before** opening a pull
request ([RULES.md](RULES.md), "Private disclosure").

## Verdicts

Checked in this order:

- `infra_failed`: a run failed for infrastructure reasons (for example,
  cost-model hash failure or missing Valgrind/uplc), or the two Accept runs
  split on the bar. The patch stays on `main`, Accept tries again, and after
  three such verdicts the maintainer looks.
- `rejected`: a run rejected the patch (invalid Flat framing, wrong UPLC
  version, non-unit result, evaluation error, or over budget/timeout). Its
  patch file is deleted from `main`, and its id can't be used again.
- `promoted`: both runs beat the record by at least 2%. It is the record.
- `valid_not_promoted`: valid, not past the record. It stays on `main`,
  credited.

## Shown, never ranked

Non-ranking metrics and diagnostics recorded on every run give reviewers the
context needed to triage cost-model findings:

- **`ex_cpu`, `ex_mem`, `script_bytes`**: exact budget and size consumption.
- **Paired native Haskell wall time (`haskell_wall_ms`, `haskell_wall_ratio`,
  `haskell_wall_rel_mad`, `haskell_wall_stable`)**: 4 mirrored BCCB/CBBC
  native timing blocks (startup-adjusted) to verify real wall-clock impact
  including GHC heap cache misses and GC pauses that Callgrind `Ir` does not
  model.
- **Per-builtin tally (`top_builtins`, `repriced_value_builtin_cpu`,
  `batch7_builtin_cpu`, `pv11_pre_repricing_est_cpu_delta`)**: reconciled
  `--tallying` pass separating the four PV11-repriced `BuiltinValue` builtins
  from the five new Batch 7 builtins.
- **Linear Leios EB projection (`eb_tx_capacity`, `leios_eb_projected_cpu_s`,
  `effective_ms_per_10gstep`)**: serial validation projection against the
  Musashi 2,000B-step Endorser Block scenario (`cost-model/limits.json`),
  suppressed (`null`) whenever wall timing is unresolved, unstable, or the
  trivial unit script.
- **Optional cross-node timings (`amaru_wall_ms`, `dingo_wall_ms`,
  `cross_node_worst_ratio`)**: directional Amaru (Rust V3/PV11 AST machine,
  decode inside timing loop) and Dingo (Go V4/PV12 `plutigo`, decode outside
  timing loop) diagnostics when `CB_SECONDARY=1`.
- **Private disclosure flags (`disclosure_required`, `disclosure_reasons`)**:
  alert participants to report severe outliers privately via
  [SECURITY.md](../../SECURITY.md) rather than opening a public PR.
- **Contextual reference points (`challenge.toml` `[[targets]]`)**:
  `calibration-ref` (10.0 ms nominal per 10B ExCPU), `leios-eb-vote-budget`
  (4.0 s Musashi voting window on 4 vCPU), and `dingo-replay-gap` (3.13×
  historical SAIB cross-VM ratio). All three are `comparable = "different"`
  and contextual only.
