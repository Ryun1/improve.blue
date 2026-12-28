# plutus-v4-value-builtins

Make [`PlutusCore.Value`](baseline/plutus-core/src/PlutusCore/Value.hs) and
[`PlutusCore.Arrays`](baseline/plutus-core/src/PlutusCore/Arrays.hs) (pinned to
`IntersectMBO/plutus` @ `3aa9fa516d6a741bd9cf4eb286120101e9780160`) execute in
fewer Valgrind Callgrind CPU instructions without weakening any invariant,
changing canonicality or bounds rejections, regressing asymptotic complexity, or
regressing native wall time.

**Status: draft.** Tracking issue: Ryun1/improve.blue#173.

This README explains what is judged and how. To enter, follow
[SUBMITTING.md](SUBMITTING.md); a coding agent is handed
[PROMPT.md](PROMPT.md). [RULES.md](RULES.md), [SCORING.md](SCORING.md),
[SAFETY.md](SAFETY.md), and [THREAT_MODEL.md](THREAT_MODEL.md) hold the full
rules and security model.

## Background

Comparing live Conway mainnet (PV11) protocol parameters against upstream
`IntersectMBO/plutus` `builtinCostModelE.json` (used by
`DefaultFunSemanticsVariantG` for Plutus V3 and V4 at Dijkstra PV12), 14 of 15
re-priced parameters across four existing `BuiltinValue` operations increased:
`insertCoin` CPU slope +64%, `scaleValue` +38%, `unValueData` +34% (memory
intercept `1 -> 14`), and `unionValue` +33%/+25%, alongside 19 new parameters
for Batch 7 (`multiIndexArray`, `assetCount`, `policies`, `keepPolicies`,
`dropPolicies`).

Upstream PRs `#7926` and `#7954` added `negativesByPolicy :: !(Map K Int)` to
`Value` so `keepPolicies` and `dropPolicies` run in O(p log m). Maintaining that
fifth cached field plus multi-pass traversals (`pack'`, `keepPolicies`,
`scaleValue`, `buildValueWith`) slowed down the core mutators. Because on-chain
costs are refitted from Haskell `budgeting-bench` timings (`1 ExCPU = 1 ps`),
making `PlutusCore.Value` and `PlutusCore.Arrays` faster directly creates the
headroom for lower refitted PV12/V4 costs.

## Editable surface and patch mode

Submissions use `cb` patch mode (`[submissions]` in `challenge.toml`) and may
edit only two files:

- `plutus-core/src/PlutusCore/Value.hs`
- `plutus-core/src/PlutusCore/Arrays.hs`

`PlutusCore.Default.Builtins`, costing wrappers, `ExMemoryUsage`, `.cabal`
files, `harness/`, and `verifier/` are frozen. Because `Value`'s data
constructor is not exported, candidates may both optimize existing algorithms
and redesign `Value`'s internal representation (for example, CIP-0168's note on
storing lovelace separately from the outer map) as long as the full exported API
and all invariants are preserved.

`cb 0.6.4` fails closed when `[haskell]` is combined with `[submissions]`. Like
`mldsa44-verify`, `build.sh` enforces the Haskell source allowlist
(`verifier/policy_check.py`) inside the trusted build step before GHC compiles
submission bytes.

## Layout

```text
challenge.toml  context.toml  ci.toml  export.toml  NOTICE  results.jsonl
README.md PROMPT.md RULES.md SCORING.md SAFETY.md SUBMITTING.md THREAT_MODEL.md
setup.sh        installs/checks GHC 9.6.7 + Cabal + Valgrind + clibs, builds .bin/reference
build.sh        runs verifier/policy_check.py and compiles .bin/candidate offline
verifier/run    salted parity, bookkeeping invariants, boundary checks, GHC HeapWalk
bench/run       Callgrind Ir scorer + 4-block mirrored BCCB/CBBC native wall guard
baseline/       frozen upstream Value.hs and Arrays.hs (IntersectMBO/plutus @ 3aa9fa51)
cost-model/     pinned builtinCostModelE.json and cekMachineCostsE.json
harness/        judge-owned Haskell harness (Main.hs, Workload.hs, HeapWalk.hs)
preflight/broken/  four broken patches cb preflight must see rejected by verify
submissions/    landed patches
tests/          offline Python unit tests (no GHC/Valgrind needed)
```
