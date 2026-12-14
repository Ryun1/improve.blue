# plutus-falcon-512 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `challenges/plutus-falcon-512/` as a draft challenge: verify an original Falcon-512 (round 3) signature in a Plutus V3 program for the lowest fee, judged by the UPLC kit, ready for Preflight.

**Architecture:** A copy of `challenges/plutus-ml-dsa-44/` (judge kit at the 100× cap, cost model, runners, wrapper, differential) with the ML-DSA parts swapped for Falcon-512: a generator over `fn-dsa` 0.2.0 plus the spike's from-spec module, eleven case classes in `iface.rs`, the spike's plain Aiken baseline as baseline and reference, a Python reference and mutant model, broken patches, and docs in plutus-ml-dsa-44's style. Submissions are raw UPLC: `program.flat.hex` is scored, `src/` is kept for review and never built.

**Tech Stack:** Rust (judge, `uplc =1.1.24`, `fn-dsa =0.2.0`, ChaCha20), Aiken v1.1.21 (baseline only), Python 3 stdlib (cross-check), bash.

**Spec:** `docs/superpowers/specs/2026-12-14-plutus-falcon-512-design.md` (its "Spike results" section wins over the text above it), with the spike's unpublished write-ups: `RESULTS-A.md` (signer, reference code, vectors, classes) and `RESULTS-B.md` (baseline, cost, spread). The model for every file is `challenges/plutus-ml-dsa-44/` and the plan that built it, `docs/superpowers/plans/2026-12-09-plutus-ml-dsa-44.md`.

## Decisions

1. **Contract.** Original Falcon-512, round 3. Where the specification's pseudo-code and the round-3 reference C verifier differ, the reference verifier wins: the 2,047 magnitude cap, a key value ≥ 12,289, the header bytes (`0x09`, `0x39`) and running out of bits inside a value are all rejections.
2. **Interface.** `λpk. λmsg. λsig. bool` on three Data bytestrings. 897-byte key, 666-byte signature: valid → `True`; anything else of those lengths → `False` (never an error, including a value that runs past the end); other lengths → `False` or an evaluation error.
3. **Cap 100×.** The kit is plutus-ml-dsa-44's, byte-identical (`EVAL_CAP_FACTOR = 100`, the 100× twin budget). The baseline's worst case is 28.4× one transaction's memory.
4. **Classes**, in this order: `official` 4, `salted` 16, `length` 6, `edge` 9, `shape` 6, `header` 6, `norm` 3, `encoding` 7, `key` 4, `foreign` 3, `mutation` 35 (32 twins + 3 message flips) = **99** verify cases. The case names are the spike's (`data/cases1000.jsonl`).
5. **Workload 32** valid signatures, even index 32-byte messages, odd index 0 to 1,024 bytes (plutus-ml-dsa-44's mix).
6. **Signer.** `fn-dsa`, `fn-dsa-comm`, `fn-dsa-kgen`, `fn-dsa-sign`, `fn-dsa-vrfy`, all `=0.2.0`, all with the `no_avx2` feature, `HASH_ID_ORIGINAL_FALCON`.
7. **Bar 250.** `min_improvement_bips = 250`, with RESULTS-B's numbers in the comment.
8. **No array builtins**, as the kit.

## Global Constraints

- Work in a sibling worktree on branch `plutus-falcon-512`. Commit per task. Never push, open a pull request, comment on GitHub or dispatch a workflow: the coordinator does those.
- Never write `[skip ci]`, `[skip actions]` or any skip marker in a commit message, even quoted.
- `rm` is blocked by a hook: use `git rm`, `git mv`, `mv` to the session scratch folder, or overwrite.
- Pins: Aiken v1.1.21; `uplc =1.1.24`; the five `fn-dsa` crates `=0.2.0`; the cost model files are byte copies of plutus-ml-dsa-44's; `runs-on: ubuntu-24.04`.
- `challenge.toml`: `slug = "plutus-falcon-512"`, `family = "resource"`, `direction = "maximise"`, `status = "draft"`, `kit = "uplc"`, `runner = "ubuntu-24.04"`, `mode = "patch"`, `base = "baseline"`, `editable = ["program.flat.hex", "src/"]`, `max_patch_bytes = 262144`, `max_tree_bytes = 1048576`, `expr = "fee_ratio"`, `[inputs] salted = true`.
- Fee per run = 0.0577 × mem + 0.0000721 × cpu + 15 × script bytes (lovelace), the kit's formula, unchanged.
- Falcon-512 sizes: pk 897 B (`0x09 ‖ 512 × 14 bits`), sig 666 B (`0x39 ‖ r (40 B) ‖ compressed s2 (625 B, zero padded)`), q = 12,289, bound 34,034,726, HashToPoint threshold 61,445.
- `judge/kit/`, `judge/cost-model/`, `judge/wrapper/`, `judge/differential/{divergence,probes,uplc.pin,fetch-uplc.sh,report.pl,run-ci.sh}` stay byte-identical to plutus-ml-dsa-44's.
- Spike sources to copy from (the maker's unpublished prototype): (`eval/falcon/src/{spec.rs,lib.rs,cases.rs,bin/gen.rs}`, `py/falcon_ref.py`, `refs/provenance.txt`, `aiken/lib/{keccak,util,ntt,encode,falcon,keccak_tests,ntt_tests,shake_long_tests}.ak`, `py/b_gen_aiken.py`, `py/b_ntt.ak.in`; not the `*_v1*` or `*_bench*` files). Do not copy the downloaded specification, reference C code or the full known-answer file into the repository.
- The machine is shared and often heavily loaded: time limits come from CPU time (`/usr/bin/time -l`, user + sys), not wall time, and no task runs more than one heavy job at once.
- Wording in docs: plain sentences in the style of plutus-ml-dsa-44's docs. Credit: the README says the challenge was proposed by Minhcardanian in issue #106.

## Review Focus

1. **A candidate that runs to the 100× cap on every case** must finish verify and bench inside the watchdog limits and the workflow timeouts, and be refused as out-of-budget, not as an infra failure. Test: Task 4 `time_limits` measures `t_cap` with a loop-to-cap program and asserts `99 × t_cap × 2.5 ≤` the verify total limit.
2. **A right-length signature whose last value runs past the end** must give `False` from the baseline, not an evaluation error, and the judge must refuse a program that errors there. Test: Task 3 `baseline_passes_verify` covers `encoding.terminator_past_end`; Task 5's broken patch `eof-error` is refused at that case.
3. **The same seed must give the same cases on the Linux runner as on the Mac** (the signer uses floating point). Test: Task 2 `workload_bytes_are_pinned` compares the sha256 of the seed-1 workload and of the seed-1 verify cases with committed values; CI runs it on ubuntu-24.04.
4. **Messages of 0, 1, 95, 96, 97 and 4,096 bytes** (one to 31 absorb blocks, and both sides of a block boundary) must verify. Covered by `length`; Task 3 asserts the baseline accepts all six.
5. **A program that squeezes a fixed nine SHAKE256 blocks** cannot be caught by a case (7.8 × 10^-19). Task 5's mutant model includes the switch and records it as not caught; Task 8's `THREAT_MODEL.md` and `RULES.md` treat it as plutus-ml-dsa-44 treats its fixed-squeeze verifier.

---

### Task 1: Scaffold from plutus-ml-dsa-44

**Files:**
- Create: `challenges/plutus-falcon-512/` by copying `challenges/plutus-ml-dsa-44/` minus `judge/target/`, `submissions/*.patch`, `results.jsonl` content, `baseline/`, `reference/`, `vectors/`, `preflight/broken/*`, `judge/crosscheck/*`, `judge/harness/src/mldsa.rs`, `judge/harness/src/mldsa/`, `judge/harness/tests/mldsa_*.rs`, `judge/differential/{programs,sample}`, and the docs (`README.md`, `PROMPT.md`, `SUBMITTING.md`, `RULES.md`, `SCORING.md`, `SAFETY.md`, `THREAT_MODEL.md`, `context.toml`, `export.toml`: these come back in Task 8).
- Modify: `challenge.toml` (Global Constraints values; no `[[targets]]` yet; `min_improvement_bips = 250` with a comment "measured in Task 7"), `KIT_VERSION` (unchanged text: it already says cap 100 and the twin budget), `judge/harness/Cargo.toml` (drop `ml-dsa` and its helpers).
- Create: `results.jsonl` empty, `submissions/.gitkeep`, `judge/harness/src/falcon.rs` as a stub.

**Interfaces:**
- Produces: a judge workspace at `challenges/plutus-falcon-512/judge` that builds, with `harness::falcon::{PK_LEN, SIG_LEN}` = `897`, `666` and ML-DSA-specific `iface.rs` code replaced by `todo!()` until Task 3.

- [ ] **Step 1:** Copy the tree (`rsync -a` with the excludes above), then list what the copy still contains that names ML-DSA: `grep -rIl -i -e mldsa -e ml-dsa -e 'ML-DSA' challenges/plutus-falcon-512 | sort`. Every hit outside `judge/kit/` must be gone by the end of Task 9; write the list into the commit message body.
- [ ] **Step 2:** `diff -r challenges/plutus-ml-dsa-44/judge/kit challenges/plutus-falcon-512/judge/kit` and the same for `cost-model` and `wrapper` → no output.
- [ ] **Step 3:** Stub `falcon.rs` and point `lib.rs` and `iface.rs` at it so the workspace compiles. `cargo test --release -p uplc-kit` in `judge/` → all pass.
- [ ] **Step 4: Commit** `plutus-falcon-512: scaffold from plutus-ml-dsa-44's judge`.

### Task 2: Generator, vectors and cross-check

**Files:**
- Create: `judge/harness/src/falcon.rs` (signer wrapper, from the spike's `lib.rs`), `judge/harness/src/falcon/spec.rs` (from the spike's `spec.rs`), `judge/harness/tests/falcon_gen.rs`, `vectors/{official.json,SOURCE.md,extract.py}`, `judge/crosscheck/falcon_ref.py`.
- Modify: `judge/harness/Cargo.toml` (the five `fn-dsa` crates `=0.2.0` with `features = ["no_avx2"]`, plus what the spike's crate needs), `judge/Cargo.lock`.

**Interfaces:**
- Produces (in `falcon.rs`):
  - `pub const PK_LEN: usize = 897; pub const SIG_LEN: usize = 666; pub const NONCE_LEN: usize = 40; pub const BOUND: u64 = 34_034_726;`
  - `pub mod sig_off { pub const HEADER: usize = 0; pub const NONCE: usize = 1; pub const BODY: usize = 41; }`
  - `pub struct Key { pub pk: [u8; PK_LEN], .. }` with `generate(&mut ChaCha20Rng) -> Key`, `sign(&self, rng, msg) -> Vec<u8>` (666 bytes, original Falcon), `sign_with_nonce(&self, rng, nonce: &[u8; 40], msg) -> Vec<u8>`, `sign_fndsa_raw(&self, rng, msg) -> Vec<u8>`.
  - `pub fn verify(pk, msg, sig) -> bool` (the crate) and `pub fn verify_spec(pk, msg, sig) -> bool` (`spec.rs`, reference-code behaviour).
  - Constructors on `spec.rs`: `construct(c: &Poly, s1: &Poly, s2: &Poly) -> Option<(Vec<u8> /*pk*/, Vec<u8> /*body*/)>` (solves `h = (c − s1)·s2⁻¹`), `hash_to_point(nonce, msg) -> H2P` with `rejections()` and `squeeze_blocks()`, `compress`, `decompress`, `decode_pk`, `encode_pk_raw`, `sig_bytes(head, nonce, body)`.
  - `pub fn vectors() -> Vec<Vector>` (the official cases, from `vectors/official.json` via `include_str!`).
- `vectors/official.json` holds known-answer vectors 0 and 1 of the round-3 Falcon-512 file, re-wrapped to the 666-byte form, and nothing else from that file. `SOURCE.md` gives the package URL, its sha256, the file's sha256 (RESULTS-A, `refs/provenance.txt`), the wrapping and the re-wrapping rule; `extract.py <falcon512-KAT.rsp>` regenerates `official.json` byte-identically.

- [ ] **Step 1: Failing tests** in `falcon_gen.rs`:
  - `official_vectors`: both vectors verify under `verify` and `verify_spec`; a message bit flip and a signature bit flip of vector 0 do not.
  - `deterministic`: `Key::generate` + `sign` from `ChaCha20Rng::seed_from_u64(7)` twice give identical bytes.
  - `spec_and_crate_agree`: 50 fresh signatures and one random bit flip of each: `verify == verify_spec` on all 100.
  - `constructed_cases_hit_their_shapes`: `construct` with norm exactly 34,034,726 verifies under both; 34,034,727 does not; an `s2` value of +2,047 verifies and +2,048 does not though its norm is in bound; an `s1` value of 5,833 verifies.
  - `reference_code_checks`: a key value re-encoded as itself + 12,289, a zero with its sign bit set, a non-zero padding bit, header `0x29`: each is refused by both verifiers.
  - `workload_bytes_are_pinned` (added in Task 3 once `iface::workload` exists; leave a `// Task 3` marker).
  Run `cargo test --release -p harness --test falcon_gen` → FAIL (not implemented).
- [ ] **Step 2:** Port the spike code. Keep `spec.rs`'s `Lax` switches: Task 5 uses them.
- [ ] **Step 3:** `judge/crosscheck/falcon_ref.py` from the spike's, with `--check <cases.jsonl>`, `--lax <switches>` and `--matrix`.
- [ ] **Step 4:** Run the test → PASS. `python3 -I judge/crosscheck/falcon_ref.py --check` on a JSONL of the two official vectors → 2/2.
- [ ] **Step 5: Commit** `plutus-falcon-512: Falcon-512 generator over fn-dsa 0.2.0 and a from-spec module, official vectors, Python cross-check`.

### Task 3: Baseline, reference, interface and classes

**Files:**
- Create: `baseline/src/{aiken.toml,README.md,lib/keccak.ak,lib/util.ak,lib/ntt.ak,lib/encode.ak,lib/falcon.ak,lib/keccak_tests.ak,lib/ntt_tests.ak,lib/shake_long_tests.ak,gen/gen_ntt.py,gen/ntt.ak.in}` (the spike's `aiken/`, baseline modules only), `baseline/program.flat.hex`, `reference/program.flat.hex` (identical bytes), `judge/harness/tests/falcon_iface.rs`.
- Modify: `judge/harness/src/iface.rs`, `judge/harness/src/bin/cases.rs`, `judge/harness/tests/falcon_gen.rs` (the pinned-bytes test).

**Interfaces:**
- Consumes: Task 2's `falcon` API.
- Produces (in `iface.rs`): `CONTRACT: &str` = "a valid Falcon-512 signature (round 3, the 666-byte padded form) of msg under the 897-byte pk returns True; anything else of the right lengths returns False; a pk that is not 897 bytes or a sig that is not 666 bytes returns False or fails with an evaluation error"; `CLASSES: [(&str, usize); 11]` = Decision 4; `WORKLOAD_CASES = 32`; `struct FalconCase { class, what, pk, msg, sig, expect }` with `to_case()`; `verify_falcon_cases(seed) -> Vec<FalconCase>`; `workload_falcon_cases(seed)`; `verify_cases(seed) -> Vec<Case>`; `workload(seed) -> Vec<Case>`; `TIME_LIMITS` (copied from plutus-ml-dsa-44; set in Task 4).
- Expected results: every class is exact `True` or `False` except `shape`, which accepts `False` or an evaluation error, as plutus-ml-dsa-44's `shape` does.
- Seeding: one ChaCha20 stream per seed, seeded with the seed xor `0x4641_4c43_4f4e` ("FALCON"), drawn in a fixed order documented in a comment; the workload has its own key and stream, as in plutus-ml-dsa-44.
- Baseline export: build with `scripts/dev/build-program.sh challenges/plutus-falcon-512/baseline/src <out> plutus-falcon-512 falcon verify` (read the script for the exact argument meaning; the spike's `py/b_build-program.sh` shows what worked).

- [ ] **Step 1: Failing tests** in `falcon_iface.rs`:
  - `class_counts`: for seeds 1..=3, `verify_falcon_cases(s)` has exactly Decision 4's counts in order, total 99.
  - `every_expectation_agrees`: for seeds 1..=3, every case's `expect` equals `falcon::verify` and `falcon::verify_spec` (shape cases: both false) and `falcon_ref.py --check` (one subprocess per seed).
  - `edge_cases_have_their_shapes`: `edge` contains a norm of exactly 34,034,726, `s2` values of ±2,047, `s1` values of ±5,833, a compression of exactly 5,000 bits, a hash containing 61,444 and one containing 61,445; `norm` contains 34,034,727 and a norm ≥ 2^32 whose low 32 bits are ≤ the bound.
  - `workload_is_32_valid_mixed_lengths`: 32 cases, all valid, even i 32-byte messages, odd i 0..=1024.
  - `twins_cover_the_regions`: the 32 twins are the workload's signatures with one bit flipped, cycling header, nonce, body, padding, and each is refused.
  - `seed_determinism`: two calls equal; seeds 1 and 2 differ.
  - `baseline_passes_verify` (`#[ignore]`, slow): the baseline returns the expected value on every case of seed 1, including the six `length` messages and `encoding.terminator_past_end` → `False` (Review Focus 2 and 4).
  - In `falcon_gen.rs`, `workload_bytes_are_pinned`: sha256 over the concatenated `pk ‖ msg ‖ sig` of `workload(1)` and of `verify_falcon_cases(1)` equal two committed hex constants (Review Focus 3).
  Run → FAIL.
- [ ] **Step 2:** Write the classes in `iface.rs` from the spike's `cases.rs`, keeping its case names as `what`.
- [ ] **Step 3:** Copy the baseline. `gen/gen_ntt.py gen/ntt.ak.in` regenerates `lib/ntt.ak` byte-identically (say so in `baseline/src/README.md`). `aiken check` in `baseline/src` → 51 tests pass. Build `program.flat.hex` twice → identical; copy to `reference/`. Record its sha256 and size (spike: 10,771 B) in `baseline/src/README.md`, which also lists the modules and what follows the reference code (Decision 1). Leave no `build/` or `aiken.lock` behind.
- [ ] **Step 4:** `cargo test --release -p harness --test falcon_iface` → PASS; `-- --ignored` → PASS; `--test falcon_gen` → PASS.
- [ ] **Step 5: Commit** `plutus-falcon-512: the spike's Aiken baseline as baseline and reference; eleven verify classes; 32-case workload`.

### Task 4: Time limits, cap bounds and the wrapper

**Files:**
- Modify: `iface.rs` (`TIME_LIMITS`, `WRAPPER_CASES`, `lock_spends`, `wrapper_cases`), `judge/harness/tests/{time_limits.rs,judge_bounds.rs}`.
- Create: `judge/harness/tests/falcon_wrapper.rs`. Keep `judge/wrapper/wrapper.{uplc,flat.hex}` unchanged (datum `B pk`, redeemer `B sig`, message = blake2b_256 of `serialiseData(List [ownRef, List outputs])`); an 897-byte key fits a datum.

**Interfaces:**
- Consumes: Task 3's `verify_cases`, `workload`, baseline.
- Produces: `TIME_LIMITS` such that the verify total ≥ 2.5 × (99 × t_cap) and each bench phase ≥ 2.5 × (32 × t_cap), where t_cap is the CPU time (user + sys) of one case run to the cap on this Mac.

- [ ] **Step 1:** Run the `time_limits` measurement (`-- --ignored --nocapture`) with the baseline and with a loop-to-cap program; record t (a valid case) and t_cap as CPU time.
- [ ] **Step 2: Failing tests:** `time_limits` asserts `99 * t_cap * 2.5 <= TIME_LIMITS.for_cases(99).total` and the per-case limit ≥ 3 × t_cap (Review Focus 1); `judge_bounds::fee_sum_of_32_cap_runs` as in plutus-ml-dsa-44; `falcon_wrapper::baseline_in_wrapper` asserts all `wrapper_cases(1)` accept and pins the mean `fidelity_wrapper_fee`. Run → FAIL.
- [ ] **Step 3:** Set `TIME_LIMITS` from the measurement (comment the numbers); adapt `lock_spends` to Falcon keys; pin the measured wrapper numbers.
- [ ] **Step 4:** Run the three tests → PASS. After `./setup.sh` in the challenge folder, run `CB_SEED=1 ./verifier/run` and `CB_SEED=1000 ./bench/run` under `/usr/bin/time -l`; record CPU and wall times in the commit message body.
- [ ] **Step 5: Commit** `plutus-falcon-512: time limits for the 100x cap, stateless-lock wrapper, measured run times`.

### Task 5: Mutant model and broken patches

**Files:**
- Create: `judge/crosscheck/falcon_mutants.py`, `judge/harness/tests/{falcon_mutants.rs,falcon_broken.rs}`, `preflight/broken/{no-key-range,lax-neg-zero,lax-padding,no-magnitude-cap,norm-off-by-one,header-ignored,eof-error,constant}.patch`.

**Interfaces:**
- Consumes: Task 3's cases; the baseline source.
- Produces: each broken patch applies to `baseline/` and changes `program.flat.hex` and `src/`; `falcon_broken.rs` pins the class and case where each is first refused on seed 1.

- [ ] **Step 1:** `falcon_mutants.py`: a second verifier, stdlib only, sharing no code with `falcon_ref.py`, with one switch per cheaper wrong verifier: no key range check; no negative-zero check; no padding check; no magnitude cap; norm kept in 32 bits; bound + 1; `<` for `≤`; header ignored; reading past the end as zeros; HashToPoint threshold 61,446 and 61,444; HashToPoint over the first 32 message bytes; nonce ignored; norm of `s2` only; fixed 8-block squeeze; fixed 9-block squeeze; `skip_if_*` early-`True` on a cheap byte test. `--workload FILE` reports which workload cases each skip answers without verifying.
- [ ] **Step 2: Failing test** `falcon_mutants.rs`: on seeds 1..=8 the unmutated model passes every case; every switch except the documented not-caught list (fixed 9-block squeeze) fails some case on every seed; each of the nine `spec.rs` `Lax` switches is caught only in the class RESULTS-A names for it. If a switch is not caught on some seed, add the case that catches it to `iface.rs` (and update Decision 4's count everywhere it is asserted) before adding it to the not-caught list. Run → FAIL until the model exists, then PASS.
- [ ] **Step 3:** Build each broken variant in Aiken (a copy of the baseline with one shortcut), export, and write the patch as a diff of `program.flat.hex` and `src/` against `baseline/`. **Failing test** `falcon_broken.rs`: each patch applies and verify refuses it at the pinned case (`no-key-range` → `key.plus_q`, `lax-neg-zero` → `encoding.neg_zero`, `lax-padding` → the first padding case, `no-magnitude-cap` → `encoding.mag_pos2048`, `norm-off-by-one` → `norm.exact_plus1`, `header-ignored` → the first `header` case, `eof-error` → `encoding.terminator_past_end` (an evaluation error where `False` is required), `constant` → the first `False` case).
- [ ] **Step 4:** Run both tests → PASS (`--ignored` where slow).
- [ ] **Step 5: Commit** `plutus-falcon-512: mutant model; eight broken patches, each refused where the classes say`.

### Task 6: Differential programs and cases

**Files:**
- Create: `judge/differential/{programs,sample}/` for this challenge (read plutus-ml-dsa-44's `run-ci.sh` and `harness/tests/differential_files.rs` for which files are challenge-owned and how they were made).
- Modify: `judge/harness/tests/differential_files.rs` expectations.

- [ ] **Step 1:** List the challenge-owned files; regenerate them from the baseline and seed-1 cases.
- [ ] **Step 2:** `cargo test --release -p harness --test differential_files` → PASS; the kit's `run-ci.sh` dry-run test → PASS. Do not download or run Haskell `uplc`.
- [ ] **Step 3: Commit** `plutus-falcon-512: differential programs and cases are the challenge's`.

### Task 7: Noise threshold, targets and the checks-per-transaction metric

**Files:**
- Modify: `challenge.toml` (`min_improvement_bips` comment, `[[targets]]`), `judge/harness/src/lib.rs` and its tests (the metric).

**Interfaces:**
- Produces: bench reports `checks_per_tx` (integer, never ranked) = `min(10_000_000_000 / cpu_max, 16_500_000 / mem_max)` rounded down, beside `fits_tx`; `fits_tx` is true exactly when `checks_per_tx ≥ 1`.

- [ ] **Step 1: Failing test** in the harness's bench-metric tests: with `cpu_max = 4_000_000_000, mem_max = 3_000_000` → `checks_per_tx = 2`; with `mem_max = 17_000_000` → 0 and `fits_tx = false`. Implement it in `lib.rs` only; the kit is untouched. If `cb` refuses an extra metric (run `cb preflight plutus-falcon-512` after `source .cb/env`), drop the metric and say so in the commit message.
- [ ] **Step 2:** Using the judge's `bench` with the spike's `out/v1.flat.hex` as candidate, score seeds 1000 to 1009; record min, max and mean of `fee_ratio`. Keep `min_improvement_bips = 250`; its comment gives this measured range, five times it, and RESULTS-B's modelled figure for two cheap-hash programs (15 basis points).
- [ ] **Step 3:** Targets, from the reference's mean fee `R` on the seed-1000 workload (exact, from bench output), in plutus-ml-dsa-44's entry style (`id`, `label`, `source`, `status`, `comparable`, `value`, `note`):
  - `fits-one-tx` (derived, comparable): `R / (1,673,050 + 15 × 10,771)`, note as plutus-ml-dsa-44's.
  - `two-checks-per-tx`, `four-checks-per-tx`, `eight-checks-per-tx` (derived, comparable): `R / (1,673,050 / k + 15 × 10,771)` for k = 2, 4, 8; the note says necessary, not sufficient, and that `checks_per_tx` says.
  - `all-in-vs-ml-dsa-44` (composite, different): the score at which `fee + 44 × 1,563` equals plutus-ml-dsa-44's record fee `+ 44 × 3,732`. The record fee is the mean fee per check implied by the last `promoted` line of `challenges/plutus-ml-dsa-44/results.jsonl` (its reference's mean fee, 114,225,659 lovelace per that challenge's `fits-one-tx` note, divided by the record's `fee_ratio`); the note gives that line's date and value, says 44 lovelace a byte is mainnet's per-byte fee, and that a key held in a datum is not paid for in each transaction.
- [ ] **Step 4:** `cb preflight plutus-falcon-512` parses the toml; fix any field it refuses.
- [ ] **Step 5: Commit** `plutus-falcon-512: checks_per_tx; noise threshold from ten seeds; five targets`.

### Task 8: Challenge docs and context

**Files:**
- Create: `challenges/plutus-falcon-512/{README.md,PROMPT.md,SUBMITTING.md,RULES.md,SCORING.md,SAFETY.md,THREAT_MODEL.md,context.toml,export.toml}`.

**Interfaces:**
- Consumes: `iface::CONTRACT` (quoted verbatim), the class table, targets, time and cost numbers from Tasks 3 to 7.

- [ ] **Step 1:** Rewrite each of plutus-ml-dsa-44's files for Falcon, section for section; the kit's own sections of the README stay as they are there. The README's challenge section has: the interface; the reference-code rule (Decision 1) with the four checks named; the cases table with all eleven classes and what each `edge`, `norm`, `encoding` and `key` case is and why; the baseline and its costs (RESULTS-B's split); fitting one transaction and `checks_per_tx`; "proposed by Minhcardanian in issue #106".
- [ ] **Step 2:** `context.toml`: every field of plutus-ml-dsa-44's, rewritten. `cautions` include: no array builtins; the 100× cap and why; original Falcon, not FN-DSA (FIPS 206 is unpublished; a second round is planned when it is final); the reference-code checks; signature and key size fees (666 B and 897 B at 44 lovelace a byte), never ranked; the fixed-squeeze review item. `sources`: the Falcon round-3 specification and submission package, `fn-dsa`, CIP-0206, issue #106, plutus-ml-dsa-44.
- [ ] **Step 3:** `THREAT_MODEL.md`: what the cases catch (the mutant model's matrix), the not-caught list, and what review looks for.
- [ ] **Step 4:** `scripts/test/docs.test.sh` → PASS.
- [ ] **Step 5: Commit** `plutus-falcon-512: challenge docs, threat model and context`.

### Task 9: Repository wiring and full checks

**Files:**
- Modify: `README.md` (challenge table row and section), `MAINTAINING.md` (the list of challenges; Accept order; the CI shard note), `SECURITY.md`, `site.toml` (an `[[upcoming]]` entry for the slug, removed at open), `scripts/ci/check-challenges.sh`, `scripts/test/ci-scripts.test.sh`, `scripts/dev/*` and `web/test/*` where they enumerate challenges, `.github/workflows/ci.yml` (shard count and `--skip-preflight`, by the rule in Step 2) and other workflow `timeout-minutes` only if Step 2 requires.

- [ ] **Step 1:** `git grep -n plutus-ml-dsa-44 -- ':!challenges' ':!docs/superpowers'` and add plutus-falcon-512 wherever the list is of all challenges.
- [ ] **Step 2:** Time `cb preflight plutus-falcon-512` (CPU time). If it is over 10 minutes of CPU on this Mac, CI's challenges job skips it with `--skip-preflight plutus-falcon-512`, as it does plutus-ml-dsa-44, and the comment beside it says how long it takes. Follow MAINTAINING.md's rule for adding a shard leg. From Task 4's times, estimate a runner as 2×: if verify + bench exceeds 0.6 × the Submission or Accept job limits, or the challenges job would exceed 0.6 × its limit, raise those `timeout-minutes` and say so in MAINTAINING.md.
- [ ] **Step 3:** Run `scripts/ci/check-challenges.sh` for this challenge's shard, `cb preflight plutus-falcon-512` (every check passes, not blocked), `scripts/test/lint.sh`, `scripts/test/ci-scripts.test.sh`, `scripts/test/workflows.test.sh`, `scripts/test/docs.test.sh`, and the web tests (`cd web && npm test`) → PASS. `grep -rIl -i -e mldsa -e 'ML-DSA' challenges/plutus-falcon-512` lists only files where ML-DSA is named on purpose (the kit, comparisons in docs and targets); name them in the commit message.
- [ ] **Step 4: Commit** `docs: plutus-falcon-512 in the README, SECURITY, MAINTAINING and site; CI wiring`.

### After the tasks (coordinator)

Whole-branch review; push and open the draft-challenge pull request; merge when CI passes; dispatch Preflight; dispatch Accept to record the baseline; open the activation pull request (`status = "open"`, the `[[upcoming]]` entry removed) and stop there for Ryan. The reply on issue #106 waits for Ryan.

## Amendments during execution

Where this plan and the committed challenge differ, the challenge is right:

- Broken patches: nine, not eight. `norm-off-by-one` is named `off-by-one`, and `partial` (the norm of s2 only) was added, because `cb preflight` requires `constant`, `off-by-one` and `partial`.
- Time limits: plutus-ml-dsa-44's values (90 s a case; 120 s + 9 s a case in total). The rule "verify total ≥ 2.5 × (99 × t_cap)" in Review Focus 1 and Task 4 was dropped: a program that spends its budget slowly is refused with a time-limit verdict before it reaches the cap (README, "Time limits"; `tests/time_limits.rs`).
- Targets: the notes use the 10,774 bytes the judge charges (10,771 of flat plus a 3-byte CBOR header), so they read 15 × 10,774, not 15 × 10,771. The targets are set from the reference's mean fee on the seed-1000 workload; the pull request that opens the challenge does not change them.
- `judge/wrapper/`: `wrapper.flat.hex` is byte-identical to plutus-ml-dsa-44's; `wrapper.uplc`'s comments are reworded for Falcon.
- The root README has a table row for the challenge, not a section of its own.
- The spike's sources and write-ups (`RESULTS-A.md`, `RESULTS-B.md`) are the maker's unpublished prototype and are not in the repository.
- The fee targets are rounded up to two decimals (exactly 16.919, 31.099, 53.531, 83.728 and 16.475); each note, the README, SCORING and THREAT_MODEL say so.
- The verify set is 101 cases, not 99: `encoding` 8 and `key` 5. A whole-branch review found two gaps: on about one seed in eight `workload[0]`'s s2 ends on a byte boundary, so `pad_first_bit` set the first bit of a free byte and no case set an unused bit of a partly used byte; and no case ran out of bits inside a value's sign or low bits. So `pad_first_bit` is taken from the first workload signature whose s2 does not end on a byte boundary, `encoding.value_past_end` was added (an s2 of 5,005 bits cut to 5,000, its last value 0), and so were `key.plus_q_last` (value 511 re-encoded as itself + q, under a fresh key drawn until its value 511 allows it) and the key header `0x19` in place of `0x00` (the right low nibble). The new draws come after all the others, so no other case changed; the workload did not change. Verify's limit is 1,029 s, and verify plus bench 2,001 s.
- `all-in-vs-ml-dsa-44` was recomputed before the pull request, because plutus-ml-dsa-44's record moved on 2026-12-14 (to 65.07): 16.48 became 16.78 (exactly 16.772), and 16.64 with both keys in a datum became 16.94. Its source names the dated line. It is checked again when the challenge opens; the other four targets do not change then.
