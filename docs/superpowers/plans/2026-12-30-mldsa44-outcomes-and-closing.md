# ML-DSA-44 Outcomes and Closing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give `plutus-ml-dsa-44` and `mldsa44-verify` outcomes other people can build on, then close both.

**Architecture:** The on-chain demo moves to the final record, saves the script contexts it evaluates, and runs again on preview. A C library made from the C record gets a Haskell binding, which a patched `uplc` calls as `verifyMlDsaSignature`; the saved contexts are evaluated with both verifiers and compared. The site learns to show measured results, and the two challenges close.

**Tech Stack:** TypeScript on Node 24 (no build step), UPLC, C and assembly (gcc-13, clang-18), Haskell (GHC 9.6.7, cabal 3.16.0.0), Plutus at `3aa9fa516d6a741bd9cf4eb286120101e9780160`, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-30-mldsa44-outcomes-and-closing-design.md`

## Global Constraints

- The final records: `colll78-v8-20261218` (on chain; sha256 of its hex digits `486802f069b4997fb59f54a355c519c37b44ca5fa61808d3559cec0b0a638322`) and `lisicky-seamless` (C).
- Nothing in `challenges/*/judge`, `baseline`, `reference`, `submissions` or `results.jsonl` changes.
- Every page that gives a price for the builtin says it is a projection and how it was made, and that no Cardano network has the builtin.
- Never claim the judge vouches for our any-length patch, or that a record is near its floor.
- No claim that a check fits in one transaction without "for a 32-byte message".
- Nothing is posted outside this repository: no upstream pull request, issue or comment.
- Only the controller submits to preview (Task 2), pushes, opens and merges pull requests.
- Writing: plain words, short sentences, no hype, in the voice of the existing outcomes READMEs.
- Commit messages never contain a literal skip marker for Actions or CI, and end with `Claude-Session: https://claude.ai/code/session_019WZ78jKPeUR39F2LJiqSCB`.
- No recursive deletes in shell commands; move things aside instead. Stop only processes and containers you started.
- Tests that need long runs are split and run side by side, never dropped. Docker on this Mac has 4 CPUs and 7 GB; the disk has about 20 GB free.

## Review Focus

- A message whose length puts the padding at a SHAKE256 block edge (69 to 71, 205 to 207, and each 136 after) gives the same answer on every path: Task 3.
- An empty message, and a NULL pointer with length 0, verify normally: Task 3.
- A CPU without AVX2 or ADX, or an OS that does not save YMM state, falls back to portable code and never crashes: Task 3.
- A versioned object that is too short, or has the wrong kind, fails evaluation and is not reported as False: Tasks 4 and 5.
- A demo rerun with an old results file or old script hashes stops before anything is signed: Task 1.

## Order

Tasks 1, 3, 5 (its first two steps) and 7 start together, each in its own worktree. Task 2 follows 1; 4 follows 3; the rest of 5 follows 4; 6 follows 2 and 5; 8 follows all. Pull requests: PR 1 = Tasks 1 and 2; PR 2 = Tasks 3 and 4; PR 3 = Tasks 5 and 6; PR 4 = Tasks 7 and 8.

---

### Task 1: the demo on the final record, saving its contexts

**Files:**
- Modify: `outcomes/plutus-ml-dsa-44/verifier/{program.flat.hex,PROVENANCE.md,check.sh}`, `src/entry.ts`, `contracts/build/*`, `results/headroom.json`, tests that pin the old record
- Create: `outcomes/lib/src/contexts.ts`, `outcomes/lib/test/contexts.test.ts`
- Modify: `outcomes/lib/src/steps/common.ts`, `outcomes/lib/README.md`

**Interfaces:**
- Produces: `results/contexts.json`, an array of
  `{ id: string; kind: 'accept' | 'refuse'; contract: string; purpose: string; context: string; outcome: 'unit' | 'error' | 'other'; mem: number; cpu: number }`.
  `id` is `<step>/<purpose>` or `refusal/<contract>/<case>/<purpose>`; `context` is the lower-case hex of the CBOR of the `ScriptContext` Data exactly as evaluated locally.
- `contexts.ts` exports `ContextRecord`, `contextsFile(entry: Entry): string` (beside the results file; follows `PQ_DEMO_RESULTS`), `recordContexts(entry: Entry, rows: ContextRecord[]): void` (replaces rows of the same `id`, writes atomically), `loadContexts(entry: Entry): ContextRecord[]`.

- [ ] **Step 1:** Write failing tests: a round trip through `recordContexts` and `loadContexts`; the same `id` twice leaves one row; a context that is not decodable Data is refused; a submitted step and a refusal in the existing simulated chain (`outcomes/lib/test/sim.ts`) each leave rows for every script they ran, and a dry run leaves none.
- [ ] **Step 2:** Run them; they fail because `contexts.ts` is missing.
- [ ] **Step 3:** Implement. The final signed plan's contexts are saved, not a draft's. Refusals are saved in the same place as `recordRefusal`.
- [ ] **Step 4:** Move `verifier/` to `colll78-v8-20261218`, rebuild `contracts/build/`, and update the pins. `verifier/check.sh` prints a match. Expected sizes: vault 11,142 bytes, account-verify 11,164.
- [ ] **Step 5:** Test that a results file from the old run is refused when its script hashes differ from the built ones, before signing. Add the check if it is missing.
- [ ] **Step 6:** Make a new, empty results path for the rerun, and list for the controller the exact commands of the full run in order, dry run first.
- [ ] **Step 7:** Run the headroom study with `--n 1000`. It takes about 14 minutes on 6 workers, so run it in the background while the tests run.
- [ ] **Step 8:** `npm run typecheck` and `npm test` in `outcomes/`. Only tests that compare the README or fixtures with the new run may fail; list them. Commit.

### Task 2: the preview run and its write-up

**Files:** `outcomes/plutus-ml-dsa-44/{README.md,results/preview.json,results/contexts.json,test/fixtures/transcript.json,src/report.ts}`, `outcomes/README.md`

- [ ] **Step 1 (controller):** Dry-run every step, then run each with `--submit`; check each transaction on Koios.
- [ ] **Step 2:** `results/contexts.json` holds every script run of the ten transactions and all nine refusals; evaluating each row again with `uplc-judge` gives its recorded outcome and units. Make this a test.
- [ ] **Step 3:** Update the README: the final record and its authors, the new numbers, a link to the commit with the 13 December run, and headroom of about 13% where it said about 3%. Keep the limits, and say that messages of up to 1,024 bytes do not all fit.
- [ ] **Step 4:** Regenerate the report blocks and the comparison. All of `outcomes/` passes. Commit.

### Task 3: the C library

**Files:**
- Create under `outcomes/mldsa44-verify/`: `README.md` (this part), `NOTICE`, `c/include/mldsa44_verify.h`, `c/src/` (record plus patch), `c/patches/any-length.patch`, `c/dispatch.c`, `c/Makefile`, `c/check.sh`, `c/test/`
- Modify: `scripts/ci/check-outcomes.sh`, `scripts/ci/check-arm.sh`

**Interfaces:**
- Produces:

```c
/* 1 if sig is a valid ML-DSA-44 signature (FIPS 204, pure, empty context) of msg under pk, else 0. */
int pq_mldsa44_verify(const uint8_t pk[1312], const uint8_t *msg, size_t msglen, const uint8_t sig[2420]);
enum pq_mldsa44_path { PQ_MLDSA44_AUTO, PQ_MLDSA44_PORTABLE, PQ_MLDSA44_X86_64, PQ_MLDSA44_AARCH64 };
/* As above on one path; -1 if this machine cannot run it. */
int pq_mldsa44_verify_path(enum pq_mldsa44_path path, const uint8_t pk[1312], const uint8_t *msg, size_t msglen, const uint8_t sig[2420]);
/* The path AUTO takes here. */
enum pq_mldsa44_path pq_mldsa44_chosen_path(void);
```

- `make` builds `build/libmldsa44verify.a`; `make test` runs every test; `make bench` prints JSON (Task 6 reads it): `{"cpu": str, "arch": str, "rows": [{"path": str, "msglen": int, "us": float}], "ed25519_us": {"32": float, "1024": float, "16384": float}}`.

- [ ] **Step 1:** `c/check.sh`: baseline + record patch + `any-length.patch` equals `c/src/`, byte for byte.
- [ ] **Step 2:** Failing tests: the CIP-0206 ML-DSA-44 verification vectors (true, changed message, changed signature); the challenge's Wycheproof vectors; a differential against RustCrypto `ml-dsa =0.1.2` for every length 0 to 1,024, then 4,096, 16,383 and 16,384, half of the cases with one bit flipped; NULL with length 0; each path the machine has.
- [ ] **Step 3:** Write the patch: messages that fit the first SHAKE256 block keep the record's route, longer ones are absorbed first. The three frozen entry points stay.
- [ ] **Step 4:** Write `dispatch.c`. x86_64 needs AVX2, POPCNT, BMI1, BMI2, ADX and OS-saved YMM state. A test hook that masks each feature proves the fallback.
- [ ] **Step 5:** Tests pass on aarch64 and x86_64 Linux (Docker `pqv-dev`, `pqv-dev-amd64`), and under ASan and UBSan. If the emulated x86_64 has no AVX2 or ADX, say so and leave that path to CI.
- [ ] **Step 6:** Make the patched tree a patch in the challenge's format and run the challenge's build and verify on it (`cb score` where the machine allows). Report the verdict. Do not submit it.
- [ ] **Step 7:** Add the library to the `outcomes` job and to the `arm` job's script. Commit.

### Task 4: the Haskell package

**Files:** Create `outcomes/mldsa44-verify/haskell/{mldsa44-verify.cabal,src/PQ/MLDSA44.hs,test/Main.hs,README.md}`, `outcomes/mldsa44-verify/vectors/{cip-0206.json,SOURCE.md}`

**Interfaces:**
- Consumes: Task 3's header and sources.
- Produces, in `PQ.MLDSA44`, depending only on `base` and `bytestring`:

```haskell
data Malformed = TooShort | BadVersion | UnsupportedAlgorithm | WrongKind | AlgorithmMismatch | BadLength
  deriving (Eq, Show)
verifyRaw :: ByteString -> ByteString -> ByteString -> Either Malformed Bool            -- raw key, message, raw signature
verifyMlDsaSignature :: ByteString -> ByteString -> ByteString -> Either Malformed Bool -- CIP-0206 objects
```

- [ ] **Step 1:** Failing tests from `cip-0206.json`: each ML-DSA-44 verification vector gives `Right expected`; each `failure` vector whose builtin is `verifyMlDsaSignature`, and each rejection vector in either position, gives `Left _`. ML-DSA-65 and -87 vectors that expect a Bool give `Left UnsupportedAlgorithm` and are counted as "not supported", by name. The test prints the three counts.
- [ ] **Step 2:** Implement with an `unsafe` foreign import. The cabal file compiles the C and assembly of the host's architecture.
- [ ] **Step 3:** Tests pass on Linux with GHC 9.6.7. Commit.

### Task 5: `uplc` with the builtin

**Files:** Create `outcomes/mldsa44-verify/plutus/{verifyMlDsaSignature.patch,build.sh,Dockerfile,cabal.project.freeze,README.md,test.sh}`

**Interfaces:**
- Consumes: Task 4's `verifyMlDsaSignature`.
- Produces: `plutus/build.sh BIN WORK`, which writes `BIN/uplc`; UPLC name `verifyMlDsaSignature`, tag 106, type `bytestring -> bytestring -> bytestring -> bool`; a `Left` fails evaluation.

- [ ] **Step 1:** Build the unpatched `uplc` at the pinned commit in Docker on this Mac, with the V4 judge's `build.sh` as the model. Keep the work directory for reuse. Watch the disk: stop below 6 GB free.
- [ ] **Step 2:** Add the builtin with a stub that always returns True, to find every file that must change, `plutus-metatheory` included. Report the list. If it needs more than `plutus-core`, its cost model and small edits in `plutus-metatheory`, stop and tell the controller.
- [ ] **Step 3:** Failing `test.sh`: through `uplc evaluate`, every vector of Task 4 with the same outcome; tag 106 round trips through flat; an existing builtin still evaluates to the same result and budget as in the unpatched build.
- [ ] **Step 4:** Replace the stub with the package. The cost is constant plus linear in the message's size in words for CPU, constant for memory, from two named constants that Task 6 sets.
- [ ] **Step 5:** `test.sh` passes; `docker build` from a clean checkout works. The README says what a real change also needs. Commit.

### Task 6: the comparison

**Files:** Create `outcomes/mldsa44-verify/{contracts/native-verifier.uplc,src/compare.ts,src/report.ts,test/*.test.ts,results/timings/*.json,results/bench.json}`, `.github/workflows/evaluator.yml` and its fixture copy; modify `scripts/test/workflows.test.sh`, `outcomes/README.md`, `outcomes/package.json`

**Interfaces:**
- Consumes: `results/contexts.json` (Task 1), `make bench` (Task 3), `BIN/uplc` (Task 5).
- Produces: `results/bench.json`:
  `{ "ran": str, "rows": [{ "label": str, "onchain": number, "builtin": number, "unit": "bytes" | "mem" | "steps" | "lovelace" }], "timings": [...], "agree": { "accept": n, "refuse": n }, "run": url, "commit": sha }`.

- [ ] **Step 1:** `native-verifier.uplc`: `λpk. λmsg. λsig.` unwraps the three Data byte strings, prepends `01000101` to the key and `01000102` to the signature, and calls the builtin. Apply it to the same wrappers as the record. `account-spend` and `pq-mint` keep the on-chain `account-verify` hash.
- [ ] **Step 2:** Failing test: for every row of `contexts.json`, the native version's outcome equals the recorded one.
- [ ] **Step 3:** `evaluator.yml`: `pull_request` limited to `outcomes/mldsa44-verify/**`, and `workflow_dispatch`; `permissions: contents: read`; no secrets; builds, runs `test.sh`, the comparison and the x86_64 timings, and uploads them. Add its row to `FILES` in the policy test and its good fixture. The aarch64 timings are printed by the `arm` job.
- [ ] **Step 4:** Take timings on the runners, at least three x86_64 runs. The CPU constant is `53,384,111 × (portable µs / Ed25519 µs)` at 32 bytes, the highest over all runs, rounded up to the next million; the slope comes from the 1,024 and 16,384-byte rows the same way.
- [ ] **Step 5:** `report.ts` writes the README's tables from the evidence, with `--check`; CI checks them on every pull request. The README opens with the result and the warning that the price is a projection. Commit.

### Task 7: results pages without testnet transactions

**Files:** `web/src/closing.ts`, `web/src/challenge.ts`, `web/src/brief.ts`, `web/test/closing.test.ts`, `MAINTAINING.md`, `scripts/dev/web-fixture.sh` and goldens if they change

**Interfaces:**
- Consumes: `bench.json` of Task 6 (`rows`, `agree`, `ran`).
- Produces: `closing.toml` may hold `[bench]` with `ran`, `summary`, `note` and up to 8 `[[row]]` (`label`, matched to `rows[].label`) instead of `[demo]` and `[[tx]]`. Exactly one of the two. `Closing` becomes `{ closed, result, why, next, evidence: { kind: 'demo', demo } | { kind: 'bench', bench } }`.

- [ ] **Step 1:** Failing tests: a `[bench]` file renders a table with its numbers taken from the evidence; both or neither of `[demo]` and `[bench]` is refused; an unknown label is refused; the `note` is always shown; HTML in any field is escaped; the pages of `aiken-lms` and `plutus-slh-dsa` are byte-identical to before.
- [ ] **Step 2:** Implement, run the web tests and `scripts/dev/web-fixture.sh` on committed HEAD. Update MAINTAINING.md. Commit.

### Task 8: closing both

**Files:** `challenges/{plutus-ml-dsa-44,mldsa44-verify}/{challenge.toml,closing.toml,README.md,PROMPT.md,SUBMITTING.md,context.toml}`, `README.md`, `scripts/test/docs.test.sh`, other places that send newcomers to either challenge

- [ ] **Step 1 (controller):** `cb pending` is empty for both and no submission is open.
- [ ] **Step 2:** Follow MAINTAINING.md, "Closing a challenge". The reasons and next steps are in the spec, Part 3. `README_SLUG` becomes `plutus-falcon-512`.
- [ ] **Step 3:** `docs.test.sh`, the web tests, `web-fixture.sh` and `rehearse.sh` pass; build the site and look at both pages. Commit.

### Finish

- [ ] A fresh reviewer reads each pull request before it is merged; the controller checks each claim against evidence. CI is green. After the last merge, check the live pages.
