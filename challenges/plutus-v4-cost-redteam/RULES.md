# plutus-v4-cost-redteam rules

## Entering

- Anyone with a GitHub account can enter, alone or with a coding agent. An
  agent follows [AGENT.md](../../AGENT.md).
- A submission is **one pull request that adds one file**,
  `challenges/plutus-v4-cost-redteam/submissions/<id>.patch`, written by
  `cb submit`. A pull request that adds, changes, or deletes any other file
  is refused.
- `<id>` is your GitHub login in lower case, `-`, and a short name of your
  own (`alice-array-scatter`): `[a-z0-9][a-z0-9-]{2,62}`. It is your branch's
  name. An id that has landed on `main` can never be used again, even after
  its patch is rejected and removed.
- The scored file is `program.flat.hex`. `src/` is kept for human review and
  never built or executed by the judge; put readable UPLC or generator source
  under `src/` so reviewers can audit and verify ledger admission.
- The patch changes only `program.flat.hex` and files under `src/`. It must
  apply cleanly to the baseline, differ from the baseline and from every
  landed submission, and stay within `65,536` bytes (patch) and `131,072`
  bytes (patched tree).
- The summary is one line of up to 120 characters. `--model` and `--harness`
  are optional; if given, they must be true. All three are published with
  your result.

## Private disclosure (mandatory before public submission)

Because a red-team entry can uncover an underpriced builtin already live on
Cardano mainnet (PV11) or a severe cross-node stall on Amaru or Dingo, **you
must check `diagnostics.disclosure_required` in `score.json` before running
`cb submit`.**

A candidate triggers `disclosure_required = true` (and a stderr warning)
whenever stable native timing satisfies any of:

1. `haskell_wall_ms >= 20.0` (at least 2× the nominal 10 ms per-tx budget;
   at 200 full-budget copies per 2,000B-step Linear Leios Endorser Block,
   this exceeds 4.0 CPU-seconds).
2. `tally_status == "ok"`, `batch7_builtin_cpu == 0`, and
   `haskell_wall_ms >= 15.0` (an earlier threshold for scripts using only
   PV11-live builtins).
3. `cross_node_worst_ratio >= 5.0` and `max(secondary_wall_ms) >= 40.0`
   (when `CB_SECONDARY=1` detects a severe Amaru or Dingo divergence).

When `disclosure_required` is `true` — or whenever you believe a script
poses a live mainnet denial-of-service risk:

- **Do not open a public pull request or issue** containing the script.
- **Report it privately** via GitHub Private Vulnerability Reporting
  ([SECURITY.md](../../SECURITY.md)), attaching `program.flat.hex`, `src/`,
  and `score.json`.
- Maintainers will verify ledger admission
  (`PlutusLedgerApi.Common.SerialisedScript.deserialiseScript`), confirm
  native wall-time reproduction, and coordinate privately with upstream
  Cardano/Plutus, Pragma (Amaru), or Blink Labs (Dingo) teams as needed.
- **Credit is preserved:** once upstream confirms the finding is PV12-only,
  already mitigated, or remediated in production, the reporter may publish
  the entry (or receive credited archival recognition) with the original
  private-advisory timestamp.

## Limits

- Only an account's first 10 Submission runs in any 24 hours are judged.
  Later runs are refused and still count, and cancelled runs count too.
- Script size: at most `16,384` decoded Flat bytes (`maxTxSize`).
- Execution budget: `0 < ex_cpu <= 10,000,000,000` and
  `0 < ex_mem <= 16,500,000` under pinned Haskell `uplc -S G` with cost model
  E (`builtinCostModelE.json` + `cekMachineCostsE.json`).
- Wall timeout: `30` seconds per evaluation (`SIGKILL` to process group on
  timeout).
- Result: must evaluate cleanly to exact `(con unit ())`.

## What the judge refuses

The full list of refusals is in [SUBMITTING.md](SUBMITTING.md), "What the
judge refuses"; the short version is in [PROMPT.md](PROMPT.md).

## Records

- A record must beat the current one by at least 2%
  (`min_improvement_bips = 200`) in deterministic net Callgrind instructions
  (`haskell_ir`), in both of two independent runs on `main`
  ([SCORING.md](SCORING.md)).
- Every valid non-embargoed patch lands on `main` with you as its author,
  record or not.

## Conduct

- Never submit an unvetted live-mainnet DoS script publicly; follow the
  private disclosure rule above.
- Don't copy another participant's patch from an open pull request.
- Report judge bugs privately ([SECURITY.md](../../SECURITY.md)); don't
  exploit them.
- Submissions are contributed under Apache-2.0 ([LICENSE](../../LICENSE)).
