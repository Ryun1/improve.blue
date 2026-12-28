# Why plutus-v4-value-builtins is safe

Two promises: **a wrong or lazy implementation can't take the record**, and
**nothing from your pull request runs in a job that holds a secret or can
push.** This page is the plain-language front of
[THREAT_MODEL.md](THREAT_MODEL.md) and [SECURITY.md](../../SECURITY.md). Like
`mldsa44-verify`, a submission is compiled source code (Haskell), so the second
promise rests on the source policy, `[build_sandbox]`, and unprivileged
execution.

## Can a wrong or lazy implementation win?

Not by hardcoding inputs or skipping invariants. Every run draws a fresh
`CB_SEED` after compilation and synthesizes 229 verification operations against
the frozen upstream `.bin/reference` binary:

| Class | Ops | Catches |
|---|---|---|
| Core parity & codecs | 182 | wrong values across all 12 Value/Array builtins, or divergent `toList`, `CBOR`, `Flat`, or `Hashable` outputs |
| Bookkeeping invariants | 18 | stale or mismatched `totalSize`, `maxInnerSize`, `negativeAmounts`, `negativesByPolicy`, empty inner maps, zero quantities, or passing/failing `chainNegFilter` sequences |
| Adversarial & boundary checks | 29 | accepting unsorted/duplicate `unValueData` maps, >32-byte keys, signed 128-bit overflow, >256 policy filter IDs, >1,024 or out-of-range array indices (including `±2^64`), or >40,000-asset `valueData` |
| GHC `HeapWalk.hs` | 198 | lazy thunks or unevaluated function closures left behind at WHNF without trusting candidate `NFData` |

Four broken patches in `preflight/broken/` (`off-by-one.patch`, `partial.patch`,
`constant.patch`, `lazy-thunk.patch`) pass the Haskell source policy and are
each rejected natively by `verifier/run` in every `cb preflight`.

To prevent deferred-cache representations that stay strict (passing `HeapWalk`)
while shifting work out of the timed loop, `bench` demands all five O(1)
exported `Value` accessors on every timed mutation.

## Can a pull request attack CI?

The gate reads your pull request only as a patch file and executes nothing from
it. Before GHC compiles submission bytes, trusted `build.sh` runs
`verifier/policy_check.py`, blocking FFI, Template Haskell, `QuasiQuotes`,
`System.IO`, `GHC.Exts`/`GHC.Prim`, `OPTIONS_GHC`, `RULES`, new CPP, tab-layout
smuggling, widened `PlutusPrelude` imports, and any increase in `unsafe*`
counts.

In CI, `build.sh` runs inside `cb`'s `[build_sandbox]` with no network, no
`sudo`, its own PID namespace, read-only `$HOME` and workspace, throwaway Cabal
overlays, and `.bin/candidate` as the sole persisted output. Verify and score
then run `.bin/candidate` as `nobody` with no network, no write access, and no
secrets. Only Comment and Accept's `record` job can push to `main`, and neither
runs submission code.

## Known open issues

- **No human review before promotion:** large jumps promote automatically if
  they pass verify, `HeapWalk`, and the wall guard; the maintainer reviews
  promotions for asymptotic complexity preservation and runs upstream
  `plutus-core-test` (`CB_UPSTREAM_TESTS=1`).
- **Callgrind vs. upstream `budgeting-bench`:** Callgrind `Ir` plus the
  paired native wall guard are strong proxies, not a replacement for upstream
  Criterion `budgeting-bench` and `models.R` refitting.
- **No Haskell differential:** this challenge is a native Haskell library
  benchmark (`plutus-core`), not a UPLC script challenge; Accept marks the UPLC
  differential as not applicable and compares directly against `.bin/reference`.

## Report a problem

If you find a wrong implementation that passes, a policy bypass, or a judge bug
that could change a verdict, report it privately
([SECURITY.md](../../SECURITY.md)). For anything else, open an issue.
