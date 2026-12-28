# plutus-v4-value-builtins: faster Plutus V4 BuiltinValue and Batch 7 builtins (Haskell)

**Goal:** make `PlutusCore.Value` and `PlutusCore.Arrays` execute in fewer CPU
instructions (Valgrind Callgrind `Ir`) than the current record while keeping
exact output parity, all five `Value` bookkeeping invariants, CBOR/Flat/Hash
parity, canonicality and bounds rejections, zero excess GHC heap thunks, and
asymptotic complexity bounds. The score is `speedup`: reference net Callgrind
`Ir` divided by yours, so higher wins. A new record must beat the current one by
1%. The rules in `AGENT.md` at the root of the repository apply too.

**The judge needs Linux on x86_64** with GHC 9.6.7, Cabal, Valgrind, libsodium,
libsecp256k1 (0.6.0 with Schnorr), and libblst (0.3.14). On macOS, `cb score`
cannot run Valgrind: work on a Linux x86_64 machine or container (see
[SUBMITTING.md](SUBMITTING.md)).

## What you may edit

Only two files inside `work/plutus-v4-value-builtins/`:

- `work/plutus-v4-value-builtins/plutus-core/src/PlutusCore/Value.hs`
- `work/plutus-v4-value-builtins/plutus-core/src/PlutusCore/Arrays.hs`

A patch touching any other path, adding or deleting files, or using symlinks is
refused. Never edit `challenges/plutus-v4-value-builtins/`, `harness/`, or
`verifier/`.

The baseline is verbatim `IntersectMBO/plutus` at commit
`3aa9fa516d6a741bd9cf4eb286120101e9780160` (Apache-2.0). Because `Value`'s data
constructor is not exported, you may optimize existing functions or redesign
`Value`'s internal representation as long as the full exported API of
`PlutusCore.Value` and `PlutusCore.Arrays` stays unchanged.

## The Haskell rules (checked before compilation)

`build.sh` runs `verifier/policy_check.py` before GHC compiles your files. The
full list is in [RULES.md](RULES.md). In short:

- Safe pragmas only (`LANGUAGE`, `INLINE`, `INLINABLE`, `NOINLINE`, `SPECIALIZE`,
  `UNPACK`, `NOUNPACK`, `STRICT`, `BANG`, `SCC`, `COMPLETE`, `MINIMAL`); no
  `OPTIONS_GHC`, `ANN`, or `RULES`.
- Safe extensions (or extensions already in `baseline/`); never
  `TemplateHaskell`, `QuasiQuotes`, `ForeignFunctionInterface`,
  `PackageImports`, `Unsafe`, `Trustworthy`, `CPP`, or new `MagicHash` /
  `UnboxedTuples`.
- No tabs in code layout, no new CPP directives, no `foreign` declarations, no
  `System.IO`, `GHC.Exts`, `GHC.Prim`, `GHC.IO`, `Data.IORef`, `Debug.Trace`, or
  widened `PlutusPrelude` imports.
- Per-identifier `unsafe*` counts must not exceed baseline counts (`UnsafeK`,
  `UnsafeQuantity`, `unsafeIndex`, and similar).
- Every `OutValue` result must be strict at WHNF (verified by `HeapWalk.hs`
  against `.bin/reference`) and every timed mutation demands all five O(1)
  accessors (`totalSize`, `maxInnerSize`, `negativeAmounts`,
  `negativesByPolicy`, `unpack` outer size).
- Worst-case asymptotic bounds must be preserved: O(log max(m, k)) for
  `insertCoin`/`lookupCoin`, O(p log m) for `keepPolicies`/`dropPolicies`,
  O(n1 + n2) for `unionValue`, O(n) for `unValueData`/`scaleValue`/`valueData`.

## What you must beat, and what you can build on

The bar is the current record, not the baseline. It is on the site and in
`challenges/plutus-v4-value-builtins/results.jsonl`: the last line whose
`status` is `promoted` (or the `baseline` line if there is none). `cb score`
reports `speedup` against the reference;
`cb score plutus-v4-value-builtins --against-record` also writes `paired.ratio`
to `score.json`, your binary against the record's on the same salted workload,
which must be at least 1.01. Pull first so your clone has the live record. Below
the bar a valid entry lands as `valid_not_promoted` and still counts toward the
day's 10 judged runs.

Every landed patch is in `challenges/plutus-v4-value-builtins/submissions/`,
with its notes: read them before starting. To start from one, run
`cb work plutus-v4-value-builtins --from` followed by its id (or `record`; add
`--force` to replace an existing `work/plutus-v4-value-builtins/`, after asking
your person).

## The loop

Once, from the root of the clone (skip `scripts/join.sh` if it has run; run
`source .cb/env` in every new shell):

```sh
scripts/join.sh plutus-v4-value-builtins
source .cb/env
```

Then, after each change:

```sh
cb score plutus-v4-value-builtins
```

Before you suggest submitting, bring the record up to date and compare with it
(`upstream` is this repository; in a clone of it, use `origin`). Tell your
person `paired.ratio` from `score.json`, and say plainly if it is under 1.01:

```sh
git pull --ff-only upstream main
cb score plutus-v4-value-builtins --against-record
```

When your person asks you to submit:

```sh
cb submit plutus-v4-value-builtins --summary "what you changed"
```

The pull request gets a claim from one run (`valid claim better` or
`valid not promoted`). After a valid patch lands, Accept scores it twice more on
fresh seeds paired with the record and posts the verdict on the pull request, in
`results.jsonl`, and on the site.

## High-value optimization ideas

1. **`unValueData` / `buildValueWith`:** eliminate intermediate lists and
   `Maybe` wrappers while accumulating `sizes` and `negativesByPolicy` directly
   in a single strict fold (keeping exact canonical ordering, non-empty inner
   map, non-zero quantity, 32-byte key, and signed 128-bit range checks).
2. **`unionValue`:** replace multi-pass `pack'` after merging with a single
   fused merge that computes `sizes`, `total`, `neg`, and `negs` on the fly
   while preserving O(n1 + n2) worst-case complexity.
3. **`insertCoin` / `deleteCoin` / `lookupCoin`:** avoid redundant outer-map
   lookups (`Map.alterF` + separate `bumpNegative`/`dropNegative`) and simplify
   `IntMap` bucket updates and strict lookup fast paths.
4. **`keepPolicies` / `dropPolicies`:** fuse the four separate traversals in
   `keepPolicies` into one direct pass over the policy set, preserving
   O(p log m).
5. **`scaleValue`:** replace monadic `traverse (traverse ...)` plus a second
   `flipNegatives` pass with a direct strict recursive worker handling positive
   and negative scalars cleanly.
6. **CIP-0168 lovelace representation:** consider storing lovelace (`""`, `""`)
   outside the outer map in a dedicated strict field so lovelace lookups and
   `dropPolicies [""]` stay O(1) while preserving every exported accessor.
7. **`multiIndexArray` (`Arrays.hs`):** check index count, bounds, and `Integer`
   to `Int` conversion cleanly (still rejecting indices outside machine `Int`
   range) and build the result without non-tail monadic cons overhead.

## What gets refused (don't waste runs)

- Any policy violation (forbidden pragma, extension, import, tab, `foreign`, or
  increased `unsafe*` count) or compilation error: refused at build.
- Any mismatch against `.bin/reference` on outputs, `toList`, `totalSize`,
  `maxInnerSize`, `negativeAmounts`, `negativesByPolicy`, `CBOR`, `Flat`,
  `Hashable`, or adversarial/boundary rejections: refused at verify.
- Any excess unevaluated thunks or function closures reported by `HeapWalk.hs`:
  refused at verify.
- Native wall-time guard `regressed` (`wall_speedup < 0.92`): refused at score.

The full list of refusals is in [SUBMITTING.md](SUBMITTING.md); see also
[RULES.md](RULES.md), [SCORING.md](SCORING.md), [SAFETY.md](SAFETY.md), and
[README.md](README.md).
