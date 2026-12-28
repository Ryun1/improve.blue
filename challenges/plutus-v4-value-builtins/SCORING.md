# How plutus-v4-value-builtins is scored

One number decides: how many fewer CPU instructions your patched
`PlutusCore.Value` and `PlutusCore.Arrays` execute than the pinned upstream
reference on a freshly salted workload covering all 12 Value and Batch 7
builtins.

## The score

```text
net_ir  = Ir(reps = 20) - Ir(reps = 0)     (Valgrind Callgrind, GHC +RTS -V0 -RTS)
speedup = reference net_ir ÷ candidate net_ir     (higher wins)
```

- `Main.hs` runs `System.Mem.performMajorGC` right after loading the workload
  and before starting `runBench` so workload-loader heap layout cannot alias
  into GC phase differences.
- Subtracting `reps = 0` removes fixed Haskell startup and workload-loading
  instructions.
- On every timed `OutValue` result, `forceBenchOut` forces WHNF and demands all
  five O(1) exported `Value` accessors (`totalSize`, `maxInnerSize`,
  `negativeAmounts`, `Map.size (negativesByPolicy v)`, `Map.size (unpack v)`),
  preventing deferred-cache representations from hiding reconstruction work.
- Measured A/A noise floor in local `cb preflight` (cb 0.6.4): `0.01%`
  (`max |A/A - 1| = 0.0001` across 3 sessions `[1.000033, 0.999897, 0.999976]`,
  well below the 1% improvement bar).

## The workload

Each scoring run generates 182 operations deterministically from post-build
`CB_SEED` across all 12 builtins (`insertCoin`, `unionValue`, `unValueData`,
`scaleValue`, `keepPolicies`, `dropPolicies`, `policies`, `assetCount`,
`lookupCoin`, `valueContains`, `valueData`, `multiIndexArray`), plus standalone
`OpAccessors` probes:

- Weighted toward the four PV11→PV12 regressed Value mutators (`insertCoin`,
  `unionValue`, `unValueData`, `scaleValue`) and Batch 7 additions
  (`keepPolicies`, `dropPolicies`, `policies`, `assetCount`, `multiIndexArray`).
- Includes dedicated nonnegative lovelace-bearing UTxOs (`{b"": lovelace}` with
  guaranteed protocol-policy hits) exercising CIP-0168 lovelace paths.
- Includes `GHC.Compact` scattered index lists for `multiIndexArray` mirroring
  upstream `Benchmarks/Arrays.hs` (`Note [Scattered index lists]`).
- Includes `DEFVAL_GEN` scaling grids (`m = 8, 32, 128, 256` policies with small
  filter sets) so super-logarithmic regressions visibly degrade the score.

Before scoring, the candidate must pass all 229 verification operations and
`HeapWalk.hs` on the same seed ([SAFETY.md](SAFETY.md)).

## The paired native wall-time guard

Callgrind `Ir` does not model cache misses or branch mispredictions, so
`bench/run` also runs 4 mirrored BCCB/CBBC native wall-time blocks (40 reps per
call, after 2 warmups) comparing `.bin/candidate` against `.bin/reference`:

- `guard = "regressed"` if stable `wall_speedup < 0.92` (more than 8% slower in
  wall time): **rejects** the submission without retrying away a real
  regression.
- `guard = "unstable"` if candidate rel-MAD, reference rel-MAD, or cross-block
  spread exceeds `0.08` (`[perf] max_dispersion`) across up to 3 attempts:
  recorded as `infra_failed`, never a rejection.
- `guard = "pass"` otherwise.

## The bar and verdicts

A new record must beat the current record by at least 1%
(`min_improvement_bips = 100`) in both of two independent Accept runs on `main`,
paired on the same seeds.

| Step | Where | What happens | Called |
|---|---|---|---|
| 1 | your pull request | The Submission workflow gates it, builds in `[build_sandbox]`, verifies, and scores once | a **claim** |
| 2 | your pull request | The Comment workflow posts the refusal or the score | |
| 3 | `main` | A valid claim is gated again and committed with you as its author; the PR is closed | **landed** |
| 4 | `main` | The Accept workflow scores it twice more with fresh seeds against the record | |
| 5 | `main` | Both runs clear the 1% bar: **promoted** | the **record** |

Verdicts: `infra_failed` (environment failure, unstable wall guard, or split
across the two Accept runs), `rejected` (policy/build/verify/HeapWalk failure or
`guard = "regressed"`), `promoted` (both runs beat the record by >= 1%), and
`valid_not_promoted` (valid, below the bar; stays landed and credited).

## Shown, never ranked

- `instructions`, `reference_instructions`: net Callgrind `Ir` counts.
- `wall_speedup`, `wall_rel_mad_candidate`, `wall_rel_mad_reference`,
  `wall_cross_block`, `wall_attempts`, `guard`: paired native wall-time guard
  diagnostics.
- `n_ops`: number of scored operations (182).
- `per_builtin`: optional aggregate per-builtin instruction ratios when
  `CB_PER_BUILTIN=1` is set during triage.
