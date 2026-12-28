# plutus-v4-value-builtins rules

## Entering

- Anyone with a GitHub account can enter, alone or with a coding agent. An agent
  follows [AGENT.md](../../AGENT.md).
- A submission is **one pull request that adds one file**,
  `challenges/plutus-v4-value-builtins/submissions/<id>.patch`, written by
  `cb submit`. A pull request that adds, changes, or deletes any other file is
  refused.
- `<id>` is your GitHub login in lower case, `-`, and a short name of your own
  (`alice-fuse-union`): `[a-z0-9][a-z0-9-]{2,62}`. It is your branch's name. An
  id that has landed on `main` can never be used again, even after its patch is
  rejected and removed.
- The patch may change only `plutus-core/src/PlutusCore/Value.hs` and
  `plutus-core/src/PlutusCore/Arrays.hs`. It must apply cleanly to `baseline/`,
  differ from the baseline and from every landed submission, and stay within
  262,144 bytes (both patch and patched tree; baseline is 31,277 bytes).
- The summary is one line of up to 120 characters. `--model` and `--harness` are
  optional; if given, they must be true. All three are published with your
  result.

## Haskell source policy

Before GHC compiles submission bytes, trusted `build.sh` runs
`verifier/policy_check.py` diffing every editable file against `baseline/`:

- **File set:** exact 2-file set (`Value.hs` and `Arrays.hs`), no added/deleted
  files, no symlinks, no tabs in layout indentation.
- **Pragmas:** only safe pragmas (`LANGUAGE`, `INLINE`, `INLINABLE`, `NOINLINE`,
  `SPECIALIZE`, `UNPACK`, `NOUNPACK`, `STRICT`, `BANG`, `SCC`, `COMPLETE`,
  `MINIMAL`). No `OPTIONS_GHC`, `ANN`, `RULES`, or `WARNING`.
- **Extensions:** only safe extensions or extensions already enabled in
  `baseline/`. Never `TemplateHaskell`, `QuasiQuotes`,
  `ForeignFunctionInterface`, `PackageImports`, `Unsafe`, `Trustworthy`, `CPP`,
  or new `MagicHash` / `UnboxedTuples`.
- **Imports and declarations:** no `foreign` declarations, no new CPP
  directives, no `System.IO`, `GHC.Exts`, `GHC.Prim`, `GHC.IO`, `Data.IORef`,
  `Debug.Trace`, or widened `PlutusPrelude` re-exports.
- **`unsafe*` budget:** per-identifier counts of any identifier starting with
  `unsafe` or `Unsafe` (such as `UnsafeK`, `UnsafeQuantity`, `unsafeIndex`) may
  not increase above baseline counts in either file.

## Build sandbox and runtime

- In CI, `build.sh` runs inside `cb`'s `[build_sandbox]`: offline
  (`cabal build --offline`), no network, its own PID namespace, read-only
  workspace and `$HOME` except throwaway overlays for Cabal caches and
  `.bin/candidate` as the sole persisted output.
- Verify and score run as an unprivileged user (`nobody`) with no network and a
  read-only workspace.
- Every `OutValue` result is checked for strictness at WHNF by `HeapWalk.hs`
  without trusting candidate `NFData` instances, and every timed `OutValue`
  mutation demands all five O(1) exported accessors (`totalSize`,
  `maxInnerSize`, `negativeAmounts`, `negativesByPolicy`, `unpack` outer size).

## Limits

- Only an account's first 10 Submission runs in any 24 hours are judged. Later
  runs are refused and still count, and cancelled runs count too.
- A native wall-time guard (`wall_speedup < 0.92` across 4 mirrored BCCB/CBBC
  blocks) rejects instruction-count tricks that hurt wall-clock speed.

## What review checks

The maintainer reads every promotion. A record that breaks any of these is not a
valid record ([THREAT_MODEL.md](THREAT_MODEL.md)):

- **Asymptotic bounds preserved:** O(log max(m, k)) for `insertCoin` and
  `lookupCoin`, O(p log m) for `keepPolicies` and `dropPolicies`, O(n1 + n2) for
  `unionValue`, and O(n) for `unValueData`, `scaleValue`, and `valueData`.
- **Upstream test compatibility:** `plutus-core:test:plutus-core-test` (enabled
  when `CB_UPSTREAM_TESTS=1`) passes cleanly, and the exported API of
  `PlutusCore.Value` and `PlutusCore.Arrays` remains compatible with upstream
  `plutus-core`.
- **No semantic shortcuts:** exact error-case accept/reject parity on all
  canonicality, key-length, signed 128-bit overflow, policy-filter cap, and
  array-index cap checks.

## Records and conduct

- A record must beat the current one by at least 1% (`min_improvement_bips = 100`)
  in both of two independent Accept runs on `main` ([SCORING.md](SCORING.md)).
- Every valid patch lands on `main` with you as its author, record or not.
- Don't copy another participant's patch from an open pull request.
- Report judge bugs privately ([SECURITY.md](../../SECURITY.md)); don't exploit
  them.
- Submissions are contributed under Apache-2.0 ([LICENSE](../../LICENSE)).
