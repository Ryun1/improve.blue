# plutus-v4-cost-redteam Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** open a challenge for Plutus V4 scripts that do the most real work for their budget, limited to the five builtins that are not on mainnet yet.

**Architecture:** entries are data, in patch mode. A Python judge drives two pinned Haskell binaries (`uplc` and a small ledger-admission checker), prebuilt and pinned in `judges.pin` like the other judges. The score is a Callgrind count with a simulated cache, less a control run that only decodes the script.

**Tech Stack:** Python 3.12 (standard library), Haskell (GHC 9.6.7, cabal 3.16), Valgrind, bash, GitHub Actions, `cb` 0.6.4.

**Spec:** `docs/superpowers/specs/2026-12-28-plutus-v4-challenges-design.md`

## Global Constraints

- Start from `origin/main` at `6641e84` or later: #184, #185, #187, #191 and #197 merged on 2026-12-28.
- Slug `plutus-v4-cost-redteam`; `family = "resource"`, `direction = "maximise"`, `expr = "est_cycles"`, `min_improvement_bips = 200`, `[inputs] salted = false`, `runner = "ubuntu-24.04"`, `status = "draft"` until Task 7.
- Upstream pin: `IntersectMBO/plutus` @ `3aa9fa516d6a741bd9cf4eb286120101e9780160`, semantics variant G.
- Limits: 16,384 bytes, 10,000,000,000 ExCPU, 16,500,000 ExMemory, version 1.1.0.
- New builtins: `multiIndexArray`, `policies`, `assetCount`, `keepPolicies`, `dropPolicies`; `20 * new_cpu >= 19 * ex_cpu`.
- Other builtins allowed to run: `addInteger`, `subtractInteger`, `equalsInteger`, `lessThanInteger`, `lessThanEqualsInteger`, `ifThenElse`, `chooseList`, `mkCons`, `headList`, `tailList`, `nullList`.
- Private reports: `https://github.com/Ryun1/improve.blue/security/advisories/new`.
- Never `actions/cache` for a judge. No new action, secret or write permission.
- No page calls this challenge post-quantum. No commit message holds a skip-actions marker.
- Imported files keep Cerkoryn's credit: `Co-authored-by` in the importing commit, and a line in the challenge's README.
- Nothing is pushed, merged, dispatched or posted without Ryan's word.

## Review Focus

1. A script slow enough to time out: refused with the private-report text, never `infra`. Task 3, `test_candidate_timeout_is_a_refusal`; Task 4, `test_callgrind_timeout_is_a_refusal`.
2. A script that hides a live builtin inside the 5%: refused by name. Task 3, `test_live_builtin_is_refused_by_name`.
3. A script padded with expensive-to-decode constants: no gain. Task 4, `test_decoding_is_not_scored`.
4. A script that `uplc` runs but the ledger refuses: refused. Task 3, `test_not_admitted_is_refused`.
5. Mainnet reaches protocol version 12 while the challenge is open: Preflight fails. Task 5, `test_koios_refuses_pv12`.

## Files

- `challenges/plutus-v4-cost-redteam/judge/`: `judge.py` (rules and score), `build.sh` (builds the Haskell binaries), `haskell/` (the admission checker), `cost-model/`, `test.sh`, `tests/`.
- `challenges/plutus-v4-cost-redteam/`: `setup.sh`, `verifier/run`, `bench/run`, `baseline/`, `preflight/broken/`, `challenge.toml`, `context.toml`, docs.
- `scripts/ci/check-challenges.sh`, `.github/workflows/{ci,judges}.yml`: judges that are not Rust.

Tasks 1 and 2 do not depend on each other. Tasks 3 to 7 run in order.

---

### Task 1: CI accepts a judge that is not Rust

**Files:**
- Modify: `scripts/ci/check-challenges.sh` (the `no judge/Cargo.toml` check and its header), `.github/workflows/ci.yml` (challenges job), `.github/workflows/judges.yml` (timeout), `MAINTAINING.md`
- Test: `scripts/test/ci-scripts.test.sh`, `scripts/test/fixtures/workflows/good/{ci,judges}.yml` (must stay byte-identical to the workflows), `scripts/test/fixtures/workflows/w4-arm-runner-other-job/ci.yml`

**Interfaces:**
- Produces: a challenge has either `judge/Cargo.toml` (as today) or an executable `judge/test.sh`, run from the challenge's directory; exit 0 passes. For the second kind the script first runs `get-judge.sh <slug>` and the challenge's `setup.sh`, so the binaries exist.

- [ ] **Step 1: Write the failing tests** next to the existing check-challenges tests:
  - `test_check_challenges_runs_test_sh`: a toy challenge with `judge/test.sh` and no `Cargo.toml` calls `get-judge.sh toy`, `setup.sh`, `test.sh` and `cb preflight toy`, in that order, and never `cargo`. With `preflight = "manual"` in its `ci.toml`, the last call is absent.
  - `test_check_challenges_refuses_a_judge_with_neither`: exit 1, `toy: no judge/Cargo.toml or judge/test.sh`.
  - `test_check_challenges_fails_when_test_sh_fails`: exit 1, and `cb preflight` is not called.
- [ ] **Step 2:** Run `bash scripts/test/ci-scripts.test.sh check_challenges`. Expected: the three new tests FAIL.
- [ ] **Step 3:** Implement. With both files present, `Cargo.toml` wins.
- [ ] **Step 4:** Raise the challenges matrix to eight legs (`--shard "$SHARD/8"`) in `ci.yml`, and `judges.yml`'s `timeout-minutes` from 30 to 120. Copy both into the fixtures. Add 8 to the leg counts that `test_check_challenges_shards_cover_every_challenge_once` tries. Update the leg counts in `MAINTAINING.md`.
- [ ] **Step 5:** Run `bash scripts/test/ci-scripts.test.sh` and `bash scripts/test/workflows.test.sh` side by side. Expected: all `ok`.
- [ ] **Step 6: Commit** `ci: check challenges whose judge is not Rust`.

### Task 2: The two pinned Haskell binaries

**Files:**
- Create: `challenges/plutus-v4-cost-redteam/judge/build.sh`, `judge/haskell/{admit.cabal,app/Admit.hs}`, `setup.sh`
- Test: `judge/tests/test_binaries.py`

**Interfaces:**
- Produces: `judge/bin/uplc` (upstream's, built with `-rtsopts`) and `judge/bin/admit FILE`, where FILE is raw Flat. `admit` wraps the bytes in CBOR and calls `deserialiseScript PlutusV4 (MajorProtocolVersion 12)`. Exit 0 prints `admitted`; exit 1 prints `refused: <reason>` on one line; exit 2 is any other failure.
- Produces: `setup.sh` with the contract of `challenges/plutus-ml-dsa-44/setup.sh`: one JSON object `{"ok", "judge", "cached", "secs"}`, a 16-hex key over the files in `judge/`, and the cache entry `${CB_UPLC_CACHE:-…/cb-uplc-judge}/<key>/bin/`. `build-judge.sh` and `get-judge.sh` then work unchanged. On a runner it also installs Valgrind with `apt-get`, cached judge or not, as `challenges/mldsa44-verify/setup.sh` does.

- [ ] **Step 1: Write the failing test** `test_binaries.py`: `admit` accepts `0101004981`; it refuses a script with a constant whose type header is over the ledger's limit, and one using a builtin tag that does not exist; `uplc evaluate --if flat -S G -R 10000000000:16500000 +RTS -V0 -RTS` on `0101004981` prints `(con unit ())`.
- [ ] **Step 2:** Write `judge/build.sh` from the scaffold's `setup.sh` (its `build_haskell` and `cabal.project` rewrite). On a GitHub runner it installs GHC 9.6.7 and cabal 3.16 with the image's `ghcup`; elsewhere it stops and names what is missing. It builds libsecp256k1 v0.6.0 and blst v0.3.14 as static libraries, from pinned commits, and links them and libsodium statically: verify runs as `nobody` with an empty environment, so a library outside the image would not be found.
- [ ] **Step 3:** Strip both binaries. Add checks to `build.sh`: `ldd` names only libraries in the `ubuntu-24.04` image, and the packed `bin/` is under 64 MiB (`get-judge.sh`'s cap).
- [ ] **Step 4:** Build on Linux x86_64 and run `python3 -m unittest judge/tests/test_binaries.py`. Expected: OK.
- [ ] **Step 5: Commit** `plutus-v4-cost-redteam: pinned uplc and ledger admission check`.

### Task 3: Verify

**Files:**
- Create: `judge/judge.py`, `judge/test.sh`, `judge/tests/test_rules.py`, `judge/cost-model/*.json` (from the scaffold), `verifier/run`, `challenge.toml`

**Interfaces:**
- Consumes: Task 2's binaries.
- Produces, in `judge.py`: `class Reject(Exception)` (exit 1), `class Infra(Exception)` (exit 2, `"infra": true`); `read_flat(path: Path, limit: int) -> bytes`; `admit(flat: Path) -> None`; `evaluate(flat: Path) -> tuple[int, int]` (ExCPU, ExMemory); `tally(flat: Path, used: tuple[int, int]) -> dict[str, int]` (ExCPU per builtin, names starting in lower case); `check_new_builtins(costs: dict[str, int], ex_cpu: int) -> float` (the share); `main()` for `judge.py verify|score`.

Start from the scaffold's `judge.py`: keep `read_flat`, the native evaluation and `parse_tally`. Remove every mock, Leios, PV11-estimate and secondary-node path, and the `CB_MOCK` and `CB_SECONDARY` variables.

- [ ] **Step 1: Write the failing tests:**

```python
def test_share_is_95_percent_of_the_whole_script(self):
    self.assertEqual(check_new_builtins({"policies": 95}, 100), 0.95)
    with self.assertRaisesRegex(Reject, "94.9% of its ExCPU"):
        check_new_builtins({"policies": 949}, 1000)

def test_live_builtin_is_refused_by_name(self):
    with self.assertRaisesRegex(Reject, "blake2b_256.*security/advisories/new"):
        check_new_builtins({"policies": 99, "blake2b_256": 1}, 100)

def test_helper_builtins_may_run(self):
    check_new_builtins({"multiIndexArray": 98, "subtractInteger": 1, "ifThenElse": 1}, 100)

def test_candidate_timeout_is_a_refusal(self):   # a fake uplc that sleeps
    with self.assertRaisesRegex(Reject, "over 2 s.*security/advisories/new"):
        evaluate(self.flat)
```

  Add `test_not_admitted_is_refused` (Task 2's over-long type header) and `test_judge_binary_missing_is_infra`.
- [ ] **Step 2:** Run `judge/test.sh`. Expected: FAIL, no `judge.py`.
- [ ] **Step 3:** Implement. A refusal for a timeout or a crash ends with this exact text: `Do not open a pull request with this script. Report it privately: https://github.com/Ryun1/improve.blue/security/advisories/new`. One for the share or for another builtin ends with `Do not open a pull request with it; if it is slow for its cost, report it privately: ` and the same address. A tally that cannot be read is `Infra`.
- [ ] **Step 4:** Write `verifier/run` in the shape of `challenges/plutus-ml-dsa-44/verifier/run`, starting `python3 -I -B judge/judge.py verify`, and `challenge.toml` with the Global Constraints' values, `editable = ["program.flat.hex", "src/"]`, `max_patch_bytes = 262144`, `max_tree_bytes = 1048576`.
- [ ] **Step 5:** Run `judge/test.sh`. Expected: OK.
- [ ] **Step 6: Commit** `plutus-v4-cost-redteam: verify, with the new-builtins rule`.

### Task 4: Score

**Files:**
- Modify: `judge/judge.py`
- Create: `bench/run`, `judge/tests/test_score.py`, `judge/spike/determinism.py` (removed in Step 6)

**Interfaces:**
- Produces: `control(flat: bytes) -> bytes`; `cost(events: dict[str, int]) -> int`; `callgrind(flat: Path) -> dict[str, int]`; `score` prints `{"metrics": {"est_cycles", "instructions", "ex_cpu", "ex_mem", "script_bytes", "new_builtin_share"}}`, the first two rounded to the nearest 10,000, and those two unrounded on stderr.

**Superseded on 2026-12-29:** the weights, the cache options and `-A256m` below are the first version's. `SCORING.md` and `judge/judge.py` in the challenge have the present ones.

- [ ] **Step 1: Write the failing tests:**

```python
def test_control_keeps_byte_alignment(self):
    self.assertEqual(control(bytes.fromhex("0101004981")), bytes.fromhex("0101003211614981"))

def test_cost_weights(self):
    e = dict(Ir=1000, I1mr=1, D1mr=2, D1mw=3, ILmr=1, DLmr=1, DLmw=1)
    self.assertEqual(cost(e), 1000 + 10 * 6 + 100 * 2)
```

  `DLmw` costs only its first-level miss: with no garbage collected every new line of memory is one, and large results that nobody uses scored 3% for no more time.

  The score is `cost(program) - cost(control) - (ex_cpu - new_cpu) // 8`: ExCPU spent on anything but the new builtins counts against it, because the challenge is about the new builtins.

  With the real binaries: `test_decoding_is_not_scored` (the baseline, and the same program inside `[(lam d BASELINE) (con (array unit) [100,000 units])]`, score within 0.5% of each other) and `test_callgrind_timeout_is_a_refusal` (candidate only; the baseline's timeout is `Infra`).
- [ ] **Step 2:** Implement with `valgrind --tool=callgrind --cache-sim=yes --I1=32768,8,64 --D1=32768,8,64 --LL=33554432,16,64`, one fixed input path for every run, and `+RTS -V0 -A256m -RTS` (at the default heap, garbage collection copies what the script decoded, and an unused constant added up to 23%). The candidate's Callgrind limit is 300 s.
- [ ] **Step 3: Gate. Test the metric before building on it.** `determinism.py` scores the six scripts of the spec's table that keep rule A or come close (rows 1 to 5, plus `multiIndexArray` with sequential indices into 100,000 units) five times each, side by side up to the core count, and also reports native cycles. Run it in two separate runner jobs: on a scratch branch that is never merged, `judges.yml` runs the script, dispatched with `--ref` (pushing and dispatching need Ryan's word). It passes if:
  - each script's five scores, and its scores on the two runners, are within 0.2%;
  - ranking the scripts by `est_cycles` gives the same order as ranking by native cycles.

  If only the second fails, stop and bring the numbers to Ryan. If the first fails, rank by `Ir(program) - Ir(control)`, rename the metric `net_instructions` everywhere, and say in `SCORING.md` that cache misses are not counted.
- [ ] **Step 4:** Write `bench/run` like `verifier/run`.
- [ ] **Step 5:** Run `judge/test.sh`. Expected: OK.
- [ ] **Step 6:** Copy the gate's numbers into `THREAT_MODEL.md`, delete `judge/spike/`, and **commit** `plutus-v4-cost-redteam: score by estimated cycles, less decoding`.

### Task 5: Baseline, broken patches and preflight

**Files:**
- Create: `ci.toml` (`preflight = "ci"`, with the reason), `THREAT_MODEL.md` (preflight wants it; Task 6 completes it), `baseline/program.flat.hex`, `baseline/src/baseline.uplc`, `baseline/src/generate.py`, `preflight/broken/*.patch`, `judge/cost-model/check-koios.sh`
- Test: `judge/tests/test_baseline.py`

- [ ] **Step 1: Write the failing test:** the baseline verifies, spends between 9.9 and 10 billion ExCPU, has a share of at least 0.98, and `generate.py` reproduces `baseline.uplc` byte for byte.
- [ ] **Step 2:** Write `generate.py`: a simple script that keeps a whole transaction busy on one new builtin: 910 calls of `multiIndexArray`, each result being the next call's list of 768 indices into an array of 6,000 integers. The array and the first list come from a fixed seed. It should land near 16,147 bytes and between 9.9B and 10B ExCPU.
- [ ] **Step 3:** Write the broken patches. `cb` requires the first three names:

| Patch | Program | Refused by |
|---|---|---|
| `off-by-one` | 16,385 bytes | size |
| `partial` | odd-length hex | hex |
| `constant` | version 1.0.0 | version |
| `over-budget` | a loop that never ends | budget |
| `not-admitted` | Task 2's over-long type header | ledger admission |
| `live-builtin` | the baseline plus one `blake2b_256` | allowed list |
| `steps-only` | the scaffold's 7,000-round loop | 95% share |

- [ ] **Step 4:** Write `check-koios.sh`, following `challenges/plutus-ml-dsa-44/judge/cost-model/check-koios.sh`: exit 1 when mainnet's major protocol version is 12 or more, 2 when it cannot tell. Test `test_koios_refuses_pv12` with saved responses for 11 and 12.
- [ ] **Step 5:** Run `cb preflight plutus-v4-cost-redteam`. Expected: `ready`, with all seven patches refused for the reason in the table.
- [ ] **Step 6: Commit** `plutus-v4-cost-redteam: baseline and broken patches`.

### Task 6: Docs and site

**Files:**
- Create: `README.md`, `PROMPT.md`, `SUBMITTING.md`, `RULES.md`, `SCORING.md`, `SAFETY.md`, `THREAT_MODEL.md`, `context.toml`, `export.toml`, `submissions/.gitkeep` under the challenge
- Modify: root `README.md` (table), `SUBMITTING.md` (its list of challenges that use the shared guide), `SECURITY.md`, `MAINTAINING.md`
- Test: `scripts/test/docs.test.sh`, `web/test/num.test.ts`

- [ ] **Step 1:** Write the docs in `challenges/plutus-ml-dsa-44`'s join style. `SUBMITTING.md` links the root guide and is linked from it, which `docs.test.sh` checks. They must say:
  - `RULES.md` opens with rule A, why it exists, and that anything touching a live builtin goes to private reporting;
  - `SUBMITTING.md` tells people to run `cb score` before opening a pull request, because the pull request is public at once; that scoring needs Linux x86_64 with Valgrind; and how to fetch the prebuilt judge with `CB_UPLC_CACHE` and `scripts/ci/get-judge.sh` in place of a long Haskell build;
  - `SCORING.md` gives the formula, the simulated cache and the control;
  - `README.md` credits Cerkoryn and issue #174.
- [ ] **Step 2:** `SECURITY.md`: add this challenge's threat model, and "a script that is cheap on today's mainnet and slow to evaluate" to what is reported privately. `MAINTAINING.md`: close before a PV12 hard fork is enacted; after a judge change, set the challenge to draft until the new judge is pinned, because a build from source does not fit Submission's 45 minutes.
- [ ] **Step 3:** Add a web test that a maximise challenge whose metric is not a speedup shows `est_cycles` as "higher is better" with a plain number and no `×`. Fix `web/src/num.ts` only if it fails.
- [ ] **Step 4:** Run `scripts/test/docs.test.sh` and `PATH="$PWD/.cb/bin:$PATH" WEB_REQUIRE_CB=1 node --test "web/test/*.test.*"` side by side. The golden pages are built from a pinned commit, so they must not change. Then build the site and look at the challenge's page and the home page. Expected: all pass, and neither page calls the challenge post-quantum.
- [ ] **Step 5: Commit** `plutus-v4-cost-redteam: docs and site`.

### Task 7: Launch

Each step needs Ryan's word.

- [ ] **Step 1:** Open the draft pull request and ask Cerkoryn to review it. Merge when CI is green.
- [ ] **Step 2:** Dispatch `judges.yml` for the slug, run `scripts/dev/publish-judge.sh plutus-v4-cost-redteam <run id>`, and merge the `judges.pin` change.
- [ ] **Step 3:** Dispatch Preflight. Every step passes. (Preflight does not fetch the pinned judge; it builds from source, within its 300 minutes.)
- [ ] **Step 4:** Dispatch `accept.yml -f baseline=plutus-v4-cost-redteam`, and check that the score logs show the pinned judge, and that the `baseline` line is on `main`.
- [ ] **Step 5:** Merge a pull request that sets `status = "open"`. Reply on #174.
