# Faster submission scoring: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** roughly halve the time a submission spends being scored, without changing any score, verdict or rule.

**Architecture:** (A) scoring jobs start from a prebuilt judge, published as a release asset of this repository and pinned by sha256 in `judges.pin`; any mismatch falls back to building from source, as today. (B) the UPLC bench runs the *reference's* workload cases on up to four threads; the candidate stays sequential. (C) the C kit builds its runners, scans and cross-checks on up to four threads.

**Tech Stack:** bash (3.2 and 5), GitHub Actions, Rust 1.97.1 (std threads only).

**Spec:** this section. Measured on 2026-12-21 from run logs (the PR score step):

| Challenge | Judge build | Verify | Bench | Total |
|---|---|---|---|---|
| plutus-ml-dsa-44 | ~60 s | 40 s | 207 s | 308 s |
| plutus-falcon-512 | ~60 s | 10 s | 107 s | 177 s |
| mldsa44-verify | ~155 s (setup, reference and candidate builds) | 15 s | 22 s | 193 s |

The reference is about 87% of plutus-ml-dsa-44's bench CPU (one case), peaks at 12 MB, and scores are counted units, not time. A fat-LTO judge was measured at 2% faster: not worth it. aiken-lms and plutus-slh-dsa are being closed (branch `close-lms-slh`): their judges are not touched.

## Global Constraints

- No score, metric, verdict, case, contract or message changes. `bench` prints byte-identical JSON for the same program and seed before and after.
- The candidate's evaluation stays sequential, on one thread, under the same watchdog limits and memory cap. mldsa44-verify's `verify` and `bench` stay as they are: its score is CPU time.
- Never `actions/cache` for a judge. A downloaded judge is used only if its sha256 is the one pinned on `main`. Every failure to get one (no pin, download error, wrong hash, bad archive) warns and falls back to building from source; it never fails the job and never leaves a partial cache entry.
- No new dependency, no new pinned action, no new write permission or secret in any workflow. No existing workflow rule (W0-W15) is weakened.
- Do not edit `scripts/ci/accept-record.sh`, `accept-next.sh`, `accept-plan.sh`, `differential.sh` or `judge/kit/src/differential.rs`: another session is changing them.
- Never touch `challenges/<slug>/baseline/`, `reference/`, or anything under `challenges/aiken-lms` and `challenges/plutus-slh-dsa`.
- Shell scripts run on macOS bash 3.2 and Ubuntu bash 5, source `scripts/ci/lib.sh` when under `scripts/ci/`, and validate every value from a file or the environment with `valid`/`need`.
- Commit messages never contain a skip-actions marker.
- `rust-toolchain.toml` pins 1.97.1; `cargo fmt --all --check` and `cargo clippy --locked --all-targets -- -D warnings` pass.

## Review Focus

1. A pin left behind by a later judge change: `setup.sh` computes a different key, so the seeded entry is ignored and the judge is built. Pinned by `test_get_judge_stale_pin_is_harmless` (Task 1).
2. A hostile or damaged archive (wrong hash, a symlink, `../`, an absolute path, a member outside `bin/`): refused, nothing left in the cache. `test_get_judge_refuses_bad_archives` (Task 1).
3. One of several parallel reference cases hangs: the watchdog names the case that is over its limit, not the last to start. `tripped_names_the_longest_running_case` (Task 3).
4. A build in one C variant fails while others succeed: the reported problem is the one a serial build would have reported first, on every run. `par_map_keeps_order` and the ordered error handling (Task 4).
5. A panic on a worker thread (a judge bug): still the judge's infra failure, never a candidate's failure or a hang. `par_map_propagates_a_panic` (Task 4) and `a_worker_panic_is_a_fault` (Task 3).

## Files

- `judges.pin` (new, root): one line per pinned judge, `<slug> <key> <sha256>`; `#` comments. Ships with comments only.
- `scripts/ci/get-judge.sh` (new): seeds the judge cache from the pin.
- `scripts/ci/build-judge.sh` (new): builds one judge and packs it.
- `scripts/dev/publish-judge.sh` (new): publishes a packed judge from a Judges run and rewrites its pin line.
- `.github/workflows/judges.yml` (new): dispatch-only, read-only; runs build-judge.sh and uploads the archive.
- `scripts/ci/lib.sh`, `score.sh`, `accept-differential.sh`: cache location, and the call to get-judge.sh.
- `challenges/{plutus-ml-dsa-44,plutus-falcon-512}/judge/kit/src/{watchdog,eval}.rs`, `judge/harness/src/lib.rs`: parallel reference.
- `challenges/mldsa44-verify/judge/ckit/src/{par,toolchain,lib}.rs`: parallel builds.

Tasks 1-2 are branch `ci-prebuilt-judges` (worktree `../cardano-pq-ci-prebuilt`), Task 3 is `judge-parallel` (`../cardano-pq-judge-parallel`), Task 4 is `cbuild-parallel` (`../cardano-pq-cbuild-parallel`): three pull requests that share no file.

---

### Task 1: Seed the judge cache from a pinned archive

**Files:**
- Create: `judges.pin`, `scripts/ci/get-judge.sh`
- Modify: `scripts/ci/lib.sh` (`runner_hygiene`), `scripts/ci/score.sh`, `scripts/ci/accept-differential.sh`
- Test: `scripts/test/ci-scripts.test.sh`

**Interfaces:**
- Produces: `scripts/ci/get-judge.sh SLUG`; `judges.pin` lines matching `^<RE_SLUG> [0-9a-f]{16} [0-9a-f]{64}$`; asset URL `https://github.com/Ryun1/improve.blue/releases/download/judge-<slug>-<key>/judge-<slug>-<key>.tar.gz`; archive layout: `bin/` and what a judge's cache entry `<key>/bin/` holds, regular files and directories only.
- Test-only overrides: `JUDGES_PIN` (pin file), `JUDGES_URL_BASE` (replaces everything before `/judge-<slug>-<key>.tar.gz`; `file://` allowed), `JUDGES_PLATFORM` (default `$(uname -s) $(uname -m)`).

Behaviour of `get-judge.sh SLUG`:
1. A malformed SLUG or wrong argument count dies. Everything after this exits 0.
2. Platform is not `Linux x86_64`, no pin file, or no line for SLUG: a `note`, exit 0. A pin file with any malformed line or two lines for SLUG: `warn`, exit 0.
3. Cache root: `$CB_PQV_CACHE` if `challenges/SLUG/judge/ckit` is a directory, else `$CB_UPLC_CACHE`. Unset or empty: `note`, exit 0 (off a runner nothing is seeded into a home cache). `<root>/<key>` already exists: exit 0.
4. Download with get-cb.sh's curl flags (`--proto '=https,file' --proto-redir '=https' --retry 3 --max-time 120 --max-filesize 67108864`) into a fresh `mktemp -d` directory inside the cache root.
5. Compare sha256 **before** anything reads the archive. Then list it: every member must be `bin/` or below, match `^bin/([A-Za-z0-9._-]+/?)*$` with no `.` or `..` segment, and be a regular file or a directory (`tar -tvzf`'s first character `-` or `d`).
6. Extract with `--no-same-owner --no-same-permissions` (skip a flag bsdtar lacks), then `chmod` directories and files to 755, and rename the directory that holds `bin/` to `<root>/<key>`. `<root>` is created mode 755 (setup.sh's `trusted_dir` refuses group/other-writable ones).
7. On any failure: `warn` with a fixed text, remove the temporary directory, exit 0.

- [ ] **Step 1: Write failing tests** in `ci-scripts.test.sh`, in a new `# --- get-judge.sh` section after score.sh's, each building its own small archive and pin and using `JUDGES_URL_BASE=file://...` and `JUDGES_PLATFORM='Linux x86_64'`:
  - `test_get_judge_seeds_the_uplc_cache`: `$CB_UPLC_CACHE/<key>/bin/verify` exists, is executable, holds the archive's bytes; no other entry is left in the root.
  - `test_get_judge_seeds_the_pqv_cache_for_the_c_kit`: with `challenges/toy/judge/ckit/`, it lands in `$CB_PQV_CACHE`, including `bin/ref/gcc`, and no directory is group- or other-writable.
  - `test_get_judge_refuses_bad_archives`: for each of wrong sha256, a symlink member, `bin/../x`, an absolute path, a member `other/x`, and a truncated file whose hash is pinned: exit 0, a `::warning::` line, cache root empty.
  - `test_get_judge_without_a_pin_does_nothing`: no file, comments only, another slug's line, other platform: exit 0, no warning, cache root empty.
  - `test_get_judge_warns_on_a_malformed_pin`: a bad line, a duplicate slug: exit 0, warning, nothing seeded.
  - `test_get_judge_stale_pin_is_harmless`: an entry seeded under key K1 leaves a run that looks for key K2 to find nothing at `<root>/K2`, and a second call with an existing `<root>/K1` leaves its bytes unchanged.
  - `test_score_seeds_the_judge_first` and an assertion in `test_accept_differential_runs_the_chain`: with a pin, the entry exists by the time the fake `cb score` / `setup.sh` runs.
  - Extend `test_score_cache_is_under_runner_temp_on_a_runner`: `CB_PQV_CACHE` is under `$RUNNER_TEMP` too (add it to `fake-cb`'s `score-env` line set and to the test file's `unset` list).
- [ ] **Step 2:** Run `bash scripts/test/ci-scripts.test.sh get_judge`. Expected: FAIL, no such script.
- [ ] **Step 3:** Implement. `runner_hygiene` also exports `CB_PQV_CACHE=$RUNNER_TEMP/cb-pqv-judge` on a runner. `score.sh` calls `"$here/get-judge.sh" "$slug"` once, after the timeline starts and before the first `score`; `accept-differential.sh` calls it before `setup.sh`, after the no-differential early exit.
- [ ] **Step 4:** Run `bash scripts/test/ci-scripts.test.sh` and `shellcheck -S warning scripts/ci/*.sh`. Expected: every line `ok`, no shellcheck output.
- [ ] **Step 5: Commit** `ci: start scoring jobs from a pinned prebuilt judge when there is one`.

### Task 2: Build, publish and pin a judge

**Files:**
- Create: `.github/workflows/judges.yml`, `scripts/ci/build-judge.sh`, `scripts/dev/publish-judge.sh`, `scripts/test/fixtures/workflows/good/judges.yml`
- Modify: `scripts/test/workflows.test.sh` (`FILES`, and its "six" comments), `scripts/dev/stub-gh/gh`, `MAINTAINING.md`, the cache-trust paragraph of `challenges/{plutus-ml-dsa-44,plutus-falcon-512,mldsa44-verify}/README.md`
- Test: `scripts/test/ci-scripts.test.sh`

**Interfaces:**
- Consumes: Task 1's archive layout, pin format and tag/asset name.
- Produces: `build-judge.sh` (env `SLUG`), writing `judge-out/judge-<slug>-<key>.tar.gz`; `publish-judge.sh SLUG RUN_ID`.

`judges.yml`: name `Judges`; `on: workflow_dispatch` with one required input `slug`, description `challenges/<slug>`; `permissions: contents: read`; one job `build` on `ubuntu-24.04`, `timeout-minutes: 30`; steps: the pinned checkout with `ref: main` and `persist-credentials: false`; `run: scripts/ci/build-judge.sh` with `SLUG` from the input through `env`; the pinned upload-artifact with name `judge`, path `judge-out/`, `if-no-files-found: error`.

`build-judge.sh`: `need SLUG`; `runner_hygiene`; points `CB_UPLC_CACHE` and `CB_PQV_CACHE` at an empty directory of its own; runs `challenges/$SLUG/setup.sh`; reads `.judge` from its JSON (`^[0-9a-f]{16}$`) and requires `.ok == true` and `.cached == false`; packs `<cache>/<key>/bin` with GNU tar's `--sort=name --owner=0 --group=0 --numeric-owner --mtime=@0` piped to `gzip -n`; prints the key and sha256.

`publish-judge.sh SLUG RUN_ID` (a maintainer runs it): through `gh api repos/Ryun1/improve.blue/actions/runs/RUN_ID`, requires path `.github/workflows/judges.yml`, `head_branch` `main`, `event` `workflow_dispatch`, `conclusion` `success`, and a 40-hex `head_sha`; downloads artifact `judge` with `gh run download`; requires exactly one file named `judge-SLUG-<16 hex>.tar.gz`; computes its sha256; `gh release create judge-SLUG-KEY FILE --repo Ryun1/improve.blue --target HEAD_SHA --latest=false --title ... --notes ...`; then replaces SLUG's line in `judges.pin` (or appends one), keeping other lines and comments, by write-then-rename. If the release exists it stops before touching the pin.

- [ ] **Step 1: Failing tests**: `workflows.test.sh` with the new good fixture (fails: unknown file `judges.yml`); `test_build_judge_packs_the_cache_entry` (a fake `setup.sh` that writes a cache entry; asserts the archive's member list, that two runs give the same sha256 when tar is GNU, and that `cached: true` or `ok: false` dies); `test_built_judge_round_trips` (build-judge's archive, pinned, is accepted by get-judge.sh); `test_publish_judge_pins_after_the_release` (stub gh: release created with tag `judge-toy-<key>` and `--target`, pin line replaced, others kept); `test_publish_judge_refuses_other_runs` (wrong branch, event, workflow path, conclusion: exit 1, no release call, pin unchanged).
- [ ] **Step 2:** Run `bash scripts/test/workflows.test.sh; bash scripts/test/ci-scripts.test.sh judge`. Expected: FAIL on the new ones only.
- [ ] **Step 3:** Implement. The stub gh learns exactly the calls publish-judge.sh makes, documented in its header.
- [ ] **Step 4: Docs.** `MAINTAINING.md`: a section "Prebuilt judges" (what the pin is, that a stale or missing pin only costs time, and the three commands: `gh workflow run judges.yml -f slug=<slug>`, `scripts/dev/publish-judge.sh <slug> <run id>`, then a PR with the `judges.pin` diff), one line in "Changing a judge file after results exist" pointing to it, and that mldsa44-verify's key also moves with the runner image's compilers. The three READMEs: the sentence saying each scoring job builds its own judge now says it uses the archive pinned by sha256 in `judges.pin` when that matches the source's key, and builds from source otherwise; the `actions/cache` warning stays.
- [ ] **Step 5:** Run `scripts/test/lint.sh` and `scripts/test/docs.test.sh` side by side. Expected: both pass (docs.test.sh needs the pinned cb from `scripts/get-cb.sh`).
- [ ] **Step 6: Commit** `ci: build, publish and pin prebuilt judges`.

### Task 3: Run the UPLC reference's cases in parallel

**Files** (the same change in `challenges/plutus-ml-dsa-44` and `challenges/plutus-falcon-512`):
- Modify: `judge/kit/src/watchdog.rs`, `judge/kit/src/eval.rs`, `judge/harness/src/lib.rs`, the comment in `judge/harness/src/bin/bench.rs`, `KIT_VERSION`
- Test: the `tests` modules of `watchdog.rs` and `eval.rs`, `judge/harness/tests/judge_bounds.rs`

**Interfaces:**
- `Progress::begin(&self, i: usize)` unchanged; `Progress::end(&self, i: usize)` now names the case that ended. `State.running: Vec<(usize, Instant)>`. `tripped`: if any running case is over the case limit, the one that began first; else the total, naming the last case to begin.
- `pub fn evaluate_cases_parallel(program: &Checked, cases: &[Vec<PlutusData>], costs: &Costs, cap: ExUnits, progress: Option<Arc<Progress>>, workers: usize) -> Result<Vec<Evaluation>, Fault>` in `eval.rs`: contiguous chunks of `cases`, one per worker (`workers` clamped to `1..=cases.len()`), each evaluated by the existing loop on its own guarded thread; every case runs (no early stop); results in case order; the fault of the lowest chunk wins; progress indices are the cases' own. The loop shared with `evaluate_cases_watched` is one private function taking the index of its first case.
- `harness`: `const REFERENCE_WORKERS: usize = 4`; `bench_watched` runs the reference with `min(available_parallelism (1 if unknown), REFERENCE_WORKERS)` workers. The candidate's call is unchanged.

- [ ] **Step 1: Failing tests:**
  - `watchdog.rs`: `tripped_names_the_longest_running_case` (begin 3 then 5; past the limit of both, `Some(3)`; after `end(3)`, past the limit, `Some(5)`; after `end(5)`, `None` until the total, which names 5). Update existing tests to `end(i)`.
  - `eval.rs`: `parallel_evaluation_equals_sequential` (a toy program, 10 cases with distinct arguments and at least one that errors; `workers` 1, 3, 4, 10, 64: equal outcomes and `used`, in order); `parallel_evaluation_reports_the_cases_own_indices` (through `Progress`); `no_cases_in_parallel_is_empty`; `a_worker_panic_is_a_fault` (a hand-built `Checked` that does not pass gives `Err(Fault::Panicked(_))`).
  - `judge_bounds.rs`: `a_wrong_reference_is_infra_whatever_the_worker` (the reference is wrong only on the last workload case: `Failure::Infra` naming that case).
- [ ] **Step 2:** `cargo test --locked --release -p uplc-kit watchdog` and `... parallel`. Expected: does not compile / FAIL.
- [ ] **Step 3:** Implement with `std::thread::scope`.
- [ ] **Step 4:** In each `judge/`: `cargo fmt --all --check`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo test --locked --release -p uplc-kit`, `cargo test --locked --release -p harness --test judge_bounds --test time_limits`. The full suites run in CI.
- [ ] **Step 5:** `diff -r` of the two `judge/kit` directories is empty, as before. Append `; the reference's workload cases run on up to 4 threads (eval.rs evaluate_cases_parallel, watchdog.rs)` to both `KIT_VERSION`s.
- [ ] **Step 6: Commit** `judge: run the UPLC reference's workload cases in parallel`.

### Task 4: Build the C kit's runners in parallel

**Files:**
- Create: `challenges/mldsa44-verify/judge/ckit/src/par.rs`
- Modify: `challenges/mldsa44-verify/judge/ckit/src/lib.rs`, `toolchain.rs`, `challenges/mldsa44-verify/KIT_VERSION`

**Interfaces:**
- `pub fn par_map<T: Sync, R: Send>(items: &[T], f: impl Fn(&T) -> R + Sync) -> Vec<R>` in `par.rs`: up to `min(available_parallelism, 4, items.len())` scoped threads taking the next item from an `AtomicUsize`; results in item order; a panic in `f` resumes on the caller after the other threads finish.
- `build_runners`, `cross_check`, `scan_build` keep their signatures and results.

What runs in parallel, in this order, each stage complete before the next: `cross_check` over `CROSS_TARGETS` (per target its own `problems`, `tokens` and `cache`, joined in target order; `xs{k}-{n}` names keep `k`); `scan_build` over `RUNNERS` plus the emulated scan; then all variants (`RUNNERS` in order, the emulated one, the portable one) through one `par_map` over a small spec struct. After each stage results are examined in the serial order, so the first error reported is the one the serial build reported. `install` runs only after every check has passed that preceded it before.

- [ ] **Step 1: Failing tests** in `par.rs`: `par_map_keeps_order` (100 items, later ones finishing first), `par_map_of_nothing_is_empty`, `par_map_propagates_a_panic`, `par_map_runs_side_by_side` (two items that each wait on a `std::sync::Barrier(2)`; skipped when `available_parallelism` is 1).
- [ ] **Step 2:** `cargo test --locked --release -p ckit par`. Expected: FAIL to compile.
- [ ] **Step 3:** Implement. Children are killed when the *thread* that started them ends (`PR_SET_PDEATHSIG`, `proc.rs`): each worker waits for its own children, which `proc::run` already does; say so in `par.rs`.
- [ ] **Step 4:** `cargo fmt --all --check`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo test --locked --release -p ckit` (tests that need Linux tools skip or fail on macOS exactly as on `main`: record both lists). CI's challenges leg and `arm` job are the proof on Linux.
- [ ] **Step 5:** Append `; cbuild runs its cross-checks, scans and variants on up to 4 threads (par.rs)` to `KIT_VERSION`. Commit `judge: build the C kit's runners in parallel`.

### Task 5: Prove it, merge, publish (controller)

- [ ] Same-seed check: `bench` built from `main` and from `judge-parallel`, `CB_SEED=1000`, each record program, both UPLC challenges: `cmp` says identical.
- [ ] PR `ci-prebuilt-judges`; merge when CI is green.
- [ ] PR `cbuild-parallel`; merge when CI is green.
- [ ] PR `judge-parallel`; besides CI, dispatch Preflight on the branch for plutus-ml-dsa-44 and plutus-falcon-512 (no pull request runs theirs); merge when all are green.
- [ ] Dispatch Judges on `main` for the three open challenges, run `publish-judge.sh` for each, open the `judges.pin` PR, merge when green.
- [ ] Measure: the next score job of each challenge against the table above, and report the difference as measured.
