# Why plutus-v4-cost-redteam is safe

Three promises: **nothing from a pull request runs as host code**, **score
inflation loopholes are closed**, and **live-mainnet DoS outliers are routed
through private disclosure instead of public pull requests.** This page is
the plain-language front of [THREAT_MODEL.md](THREAT_MODEL.md) and
[SECURITY.md](../../SECURITY.md).

## Private disclosure before public PRs

Red-teaming a cost model carries an inherent dual-use risk: an input that
burns 25 ms on a single transaction using only PV11-live builtins could also
degrade block validation on Cardano mainnet today.

To handle this responsibly:

- Every native `cb score` run computes `diagnostics.disclosure_required` and
  prints a stderr warning whenever stable native timing crosses any of three
  thresholds: `haskell_wall_ms >= 20.0`, PV11-live (`batch7_builtin_cpu == 0`)
  with `haskell_wall_ms >= 15.0`, or a cross-node divergence of `>= 5.0x` and
  `>= 40.0 ms` under `CB_SECONDARY=1`.
- Participants must check that flag before running `cb submit` and report any
  flagged (or suspected live-mainnet) outlier privately via
  [SECURITY.md](../../SECURITY.md) instead of opening a public pull request.
- Maintainers confirm ledger admission
  (`PlutusLedgerApi.Common.SerialisedScript.deserialiseScript`) and native
  reproduction, coordinate privately with upstream Cardano/Plutus, Amaru, and
  Dingo teams, and preserve the reporter's credit and timestamp once the
  finding is cleared or mitigated.
- No unvetted mainnet-live outlier scripts are committed in this repository;
  only the benign 35-byte countdown baseline and four invalid preflight
  fixtures are checked in.

## Can a submission game the score?

- **No denominator or tiny-script gaming:** ranking uses net `haskell_ir`
  directly (minus the 5-byte trivial unit program's startup instructions),
  never `Ir / ex_cpu`.
- **No trivial padding over an empty baseline:** `baseline/program.flat.hex`
  already fills 97.8% of `maxTxExecutionUnits.memory` (16.13M ExMemory,
  4.18B ExCPU), so naive node padding hits the memory cap before beating the
  baseline.
- **No budget or termination evasion:** every script must decode as UPLC
  1.1.0 within `16,384` bytes, evaluate on pinned Haskell `uplc -S G` under
  `--restricting 10000000000:16500000`, finish within 30 seconds, and return
  exact `(con unit ())`. Four negative preflight patches (`constant`,
  `off-by-one`, `partial`, `over-budget`) verify these rejections continuously.
- **No silent cost-model tampering:** `verifier/judge.py` verifies exact
  SHA-256 checksums of `builtinCostModelE.json`, `cekMachineCostsE.json`,
  and `limits.json` on every invocation.

## Can a pull request attack CI?

The gate reads a pull request only as stored patch data and runs nothing from
it. Submissions can touch only `program.flat.hex` and optional `src/`; `src/`
is never built or executed. Only pinned binaries built by `setup.sh` from
upstream commit SHAs (`IntersectMBO/plutus` @ `3aa9fa51`) touch
`program.flat.hex`, after strict Python checks on regular-file status,
bounded read size, ASCII hex, UPLC 1.1.0 header, and Flat trailing filler
bits. Verify and score run in jobs with no secrets and read-only tokens; only
the Comment and Accept recording jobs can push to `main`, and neither runs
submitted programs.

## Known scope boundaries & open issues

- **Standalone `uplc` vs. ledger admission:** `uplc evaluate --if flat`
  decodes `UnrestrictedProgram`, whereas a Cardano node runs
  `PlutusLedgerApi.Common.SerialisedScript.deserialiseScript` (checking
  CBOR framing, constant-type headers, PV builtin availability, and
  constructor-field bounds). Accepted entries are standalone evaluator
  evidence; maintainers verify ledger admission during triage before claiming
  on-chain exposure.
- **Instructions vs. cache/GC wall time:** Callgrind `Ir` is deterministic
  but does not model cache misses or GC pauses, so paired native wall time
  (`haskell_wall_ms`, 4 BCCB/CBBC blocks) is always reported alongside it.
- **Directional cross-node adapters:** `CB_SECONDARY=1` compares Haskell V4
  Variant G against Amaru V3/PV11 AST (decode inside timing loop) and Dingo
  V4/PV12 `SemanticsVariantE` (decode outside timing loop). Differences in
  timing boundaries and supported builtins are documented explicitly and
  never affect ranking.
- **Human triage after landing:** like other `improve.blue` challenges, a
  valid non-embargoed public pull request is scored automatically; maintainers
  inspect promoted entries and verify ledger admission afterwards.

## Report a problem

If you find a live-mainnet cost-model outlier (`disclosure_required: true`),
a way to bypass budget/framing checks, or a judge/pipeline vulnerability,
report it privately via [SECURITY.md](../../SECURITY.md). For anything else,
open an issue.
