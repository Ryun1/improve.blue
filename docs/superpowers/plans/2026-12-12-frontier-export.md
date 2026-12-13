# Frontier Export Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Anyone, inside or outside a clone, can get the current record of a live challenge as ready-to-use source in one step, with its provenance. That means stable URLs on improve.blue, `cb work <slug> --from record` and `cb export`, and a per-challenge list of deliverable files.

**Architecture:** `cb` stays the only thing that applies a patch (`patch::materialise`). A new `cb export` writes baseline plus a landed patch to a directory, and `cb work --from record` resolves the record through the same code. In the site build, a new Node step (`web/export.ts`) runs between `cb feed` and `web/build.ts`. It calls `cb export` for each listed challenge and writes `<slug>/record.tar.gz`, `record.patch`, `record.json` and the raw deliverable files. `web/build.ts` then writes `<slug>/frontier.json` and a "Get the record" box on the challenge page.

**Tech Stack:** Rust (`cb`, in `/Users/ryan/auto-research/auto-research-challenge-builder`), TypeScript on Node 24 with no npm at runtime (`web/`), bash (`scripts/ci/site.sh`), `node --test`.

**Spec:** Items 1, 2 and 4 of the conversation of 2026-12-12 (stable record URLs, one-command access in a clone, per-challenge deliverables). The decisions are recorded under Design decisions below.

## Design decisions

- Every `submissions/<id>.patch` is a full diff against `baseline/`. `Builds-on` is provenance only. So "the record's source" = baseline + the record's patch, built by `cb`'s own `patch::materialise`, never by `git apply` or a second applier.
- `record` becomes a reserved word for `--from`, like `baseline`. `work/<slug>.from` stores the resolved id (for example `lisicky-stride`), never the word `record`, because `cb patch` copies it into `Builds-on`, which must name a landed id.
- Each challenge declares its deliverables in a new file, `challenges/<slug>/export.toml`, read only by `web/`. It does not go in `challenge.toml`, which `cb` parses with `deny_unknown_fields`, and it does not go in `site.toml`, where an unknown key resets the site's identity.
- Tarballs are written by a small ustar writer in TypeScript plus `node:zlib`. That makes them byte-identical across macOS and Linux, needs no GNU tar flags, and refuses names that do not fit.
- The site serves submission-written bytes only as `.tar.gz`, `.patch` and raw files whose extension is on an allowlist. A patched tree is never published as loose files, because it would be served from the improve.blue origin.
- An export failure (for example, the record's patch no longer matches its promoted `patch_sha`) skips that challenge's export with a warning. The rest of the site still builds, and that page shows no download box.

## Global Constraints

- `cb` is pinned by `cb.pin` and bumped only with `scripts/dev/bump-cb.sh <version>`. This plan needs one `cb` release, `0.6.4`, made by the builder's `release.yml`.
- `web/` runs on Node 24.16.0 with no npm packages at runtime: only `node:` modules and `web/src/*`.
- `scripts/ci/site.sh` stays trusted: it never builds or runs submission code. Applying a patch and archiving files is allowed. Compiling is not.
- A commit message must not contain `[skip actions]`, `[skip ci]` or any other skip marker, even quoted.
- Don't push, open PRs or merge unless Ryan says so. Merges to `main` here need `--admin` by Ryan.
- Text that a submission wrote reaches a page only through `web/src/html.ts` escaping. Ids and slugs are checked with the existing `isId` / `isSlug` before they are used in a path or URL.

## Review Focus

1. **A submission-chosen file is served as HTML/JS/SVG from improve.blue.** For example, `export.toml` lists `src/x.html`, or a raw-file path escapes the tree with `..`. Expected: `loadExportConfig` refuses it, and nothing is written for that challenge (test in Task 4).
2. **The record is still `baseline`, or there is no record yet.** Expected: a baseline record yields a tarball and `record.json` with `"id": "baseline"` and no `record.patch`. No record yields nothing, and the page box is absent (tests in Tasks 1, 5 and 6).
3. **The record's patch has changed since promotion (`patch_sha` mismatch).** Expected: `cb export` exits 1 with its existing message. `web/export.ts` warns `web: warning: export <slug>: …`, skips that challenge, exits 0, and the site builds (test in Task 5).
4. **A submission id named `record`.** Expected: refused at the patch gate the same way `baseline` is (test in Task 1).
5. **The same record exported twice.** Expected: byte-identical `record.tar.gz`, so a CDN or agent can cache by sha256 (test in Task 3).

---

## Part A: `cb` 0.6.4 (repo `/Users/ryan/auto-research/auto-research-challenge-builder`)

### Task 1: `--from record` in `cb work`, and `record` reserved

**Files:**
- Modify: `crates/cb/src/workdir.rs` (`work`, line ~64; tests at the bottom)
- Modify: `crates/cb/src/pipeline.rs` (new `resolve_from`, next to `record_tree` at line ~406)
- Modify: `crates/cb/src/main.rs:193-203` (help text of `Work.from`)
- Modify: wherever `"baseline"` is refused as a submission id (`grep -n '"baseline"' crates/cb/src/patch.rs crates/cb/src/patchgate.rs`)

**Interfaces:**
- Produces: `pub fn resolve_from(root: &Path, slug: &str, from: &str) -> Result<Resolved, String>` in `pipeline.rs`, with `pub struct Resolved { pub id: String, pub tree: PathBuf, pub scratch: bool, pub patch_sha: Option<String> }`. `from` is `"record"`, `"baseline"` or a landed id. `scratch` is true when `tree` is a scratch directory that the caller must remove. `patch_sha` is the git blob id of the patch file (`patch_blob_id`), or `None` for baseline.

- [ ] **Step 1: Write the failing tests** (in `workdir.rs` tests, reusing the toy fixture that `--from` tests at line ~586 use):
  - `work_from_record_copies_the_record_and_records_its_id`: with a promoted `alice-fast` in `results.jsonl`, `work(root, "toy", Some("record"), false)`. Assert that the tree equals baseline + `alice-fast.patch`, and that `work/toy.from` reads `"alice-fast\n"`.
  - `work_from_record_when_the_record_is_baseline`: `.from` reads `"baseline\n"` and the tree equals baseline.
  - `work_from_record_without_a_record_is_refused`: `Err` containing `"no record yet"` and `"cb work toy"`.
  - In the patch gate tests: `a_patch_named_record_is_refused`, the same shape as the existing `baseline` refusal.
- [ ] **Step 2: Run them to check they fail.** Run `cargo test -p cb work_from_record a_patch_named_record`. Expected: FAIL.
- [ ] **Step 3: Implement `resolve_from`.** `"record"` goes through `record_tree`. Map `Ok(None)` to `Err(format!("{slug} has no record yet: start from the baseline with `cb work {slug}`"))`. `"baseline"` gives `c.dir.join(base)` with `scratch: false`. An id goes through `patched_tree` after the existing `no landed patch` check. Make `work` call it, write `resolved.id` to `.from`, and remove the scratch tree after copying. Reserve `record` next to `baseline`.
- [ ] **Step 4: Run all `cb` tests.** Run `cargo test -p cb`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "cb work: --from record starts from the current record"`

### Task 2: `cb export`

**Files:**
- Create: `crates/cb/src/export.rs`
- Modify: `crates/cb/src/main.rs` (new `Command::Export`, dispatch next to `Command::Work` at line ~588), `crates/cb/src/lib.rs` or `main.rs` module list
- Test: `crates/cb/tests/patch_flow.rs`

**Interfaces:**
- Consumes: `pipeline::resolve_from` (Task 1).
- Produces: the CLI `cb export <slug> [--root challenges] [--from record|baseline|<id>] --out <dir>`, where `--from` defaults to `record`. It writes the tree into `<dir>`, which must not exist or must be empty, and prints exactly one JSON line on stdout: `{"slug":"…","id":"…","patch_sha":"…"|null}`. Exit codes: 0 written, 1 refused (no record, unknown id, changed patch, non-empty out, an in-place challenge: `"cb export: patch-mode challenges only"`).

- [ ] **Step 1: Write the failing tests** in `patch_flow.rs`, running the built binary:
  - `export_writes_the_record_tree_and_one_json_line`: compare the out tree to `cb work --from record`'s tree, and parse stdout as JSON with `id == "alice-fast"` and `patch_sha` equal to `git hash-object` of the patch.
  - `export_baseline_prints_null_patch_sha`.
  - `export_refuses_a_non_empty_out`: exit 1, and the existing file is untouched.
  - `export_refuses_a_record_whose_patch_changed`: append a byte to the patch, then expect exit 1 with stderr containing `"has changed since it was promoted"`.
- [ ] **Step 2: Run them.** Run `cargo test -p cb --test patch_flow export_`. Expected: FAIL (no subcommand).
- [ ] **Step 3: Implement `pub fn export(root: &Path, slug: &str, from: &str, out: &Path) -> Result<Value, String>`** in `export.rs`. Copy with `patch::copy_tree` and remove the scratch tree. `main.rs` prints the returned `Value` compactly.
- [ ] **Step 4: Run all tests.** Run `cargo test -p cb`. Expected: PASS.
- [ ] **Step 5: Document it.** In `docs/pipeline.md`, beside `cb work`, document `cb export` and `--from record` in two short paragraphs: what is written, the JSON line, and the exit codes.
- [ ] **Step 6: Commit and release.** `git commit -m "cb export: write baseline plus a landed patch, record by default"`. Bump the workspace version to `0.6.4`, then cut the release with the builder's `release.yml` the usual way, once Ryan says so.

## Part B: improve.blue (this repo)

### Task 3: deterministic tar.gz writer

**Files:**
- Create: `web/src/tar.ts`
- Test: `web/test/tar.test.ts`

**Interfaces:**
- Produces: `export type TarEntry = { path: string; data: Uint8Array; mode: 0o644 | 0o755 }` and `export function tarGz(entries: TarEntry[], mtime: number): Uint8Array`. It writes ustar, sorted by `path`, with uid/gid 0, empty uname/gname, regular files only (directories are implied), the `prefix` field for paths up to 255 bytes, and gzip through `gzipSync` with the OS byte normalised and no filename or mtime in the gzip header. It throws `Error("tar: <path>: …")` for a path over 255 bytes, one that will not split on a `/`, a non-ASCII path, `..`, or a leading `/`.

- [ ] **Step 1: Write the failing tests.**
  - `round_trips_through_system_tar`: write 3 entries, including one nested 150-byte path. Run `tar -xzf` into a temp dir (`spawnSync`) and assert that the bytes and the executable bit match.
  - `is_byte_identical_for_the_same_input_in_any_order`: shuffle the entries and assert `deepEqual` of both outputs.
  - `refuses_paths_it_cannot_hold`: `"a/../b"`, `"/abs"`, `"é.c"` and a 300-byte path each throw with `/^tar: /`.
- [ ] **Step 2: Run.** `node --test web/test/tar.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `tarGz`.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "web: deterministic tar.gz writer for record exports"`

### Task 4: `export.toml` and the four challenges' deliverables

**Files:**
- Create: `web/src/export-config.ts`, `web/test/export-config.test.ts`
- Create: `challenges/aiken-lms/export.toml`, `challenges/plutus-ml-dsa-44/export.toml`, `challenges/plutus-slh-dsa/export.toml`, `challenges/mldsa44-verify/export.toml`
- Modify: `scripts/ci/check-challenges.sh` only if it rejects unknown files in a challenge directory

**Interfaces:**
- Consumes: `parseToml` from `web/src/toml.ts`.
- Produces: `export type ExportConfig = { files: string[]; notices: string[] }` and `export function loadExportConfig(src: string | null): ExportConfig`, where `null` (no file) gives `{files: [], notices: []}` and any problem throws.
  - `files`: paths into the exported tree, served raw at `<slug>/record/<basename>`. Each must be relative, contain no `..`, end in one of `RAW_EXTENSIONS = [".hex", ".flat", ".c", ".h", ".ak", ".txt"]`, and have a unique basename. At most 8.
  - `notices`: paths relative to `challenges/<slug>/`, copied into the tarball root. Same path rules, any extension, at most 4.
  - Format:
    ```toml
    # Files of the record anyone can fetch on their own, and notices shipped with it.
    files   = ["program.flat.hex"]
    notices = []
    ```

- [ ] **Step 1: Write the failing tests.** `missing_file_is_empty`, `accepts_the_four_shipped_files` (read each real `challenges/*/export.toml`), `refuses_an_html_file`, `refuses_dotdot`, `refuses_duplicate_basenames`, `refuses_unknown_keys`.
- [ ] **Step 2: Run.** `node --test web/test/export-config.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement it and write the four files.** The three Plutus/Aiken challenges get `files = ["program.flat.hex"]`. `mldsa44-verify` gets `files = []` and `notices = ["NOTICE"]`, because its deliverable is the whole tree: `src/` already carries `mldsa_native/LICENSE`.
- [ ] **Step 4: Run, together with `scripts/test/lint.sh`.** Expected: PASS. If `check-challenges.sh` refuses the new file, allow `export.toml` there.
- [ ] **Step 5: Commit.** `git commit -m "export.toml: each challenge's deliverable files"`

### Task 5: `web/export.ts`, the export step

**Files:**
- Create: `web/src/export.ts` (logic), `web/export.ts` (entry, the same shape as `web/build.ts`)
- Test: `web/test/export.test.ts` (with a stub `cb`: a script in a temp dir that copies a fixture tree to `--out` and prints a JSON line, chosen per slug so one slug can fail)

**Interfaces:**
- Consumes: `tarGz` (Task 3), `loadExportConfig` (Task 4), the `cb export` CLI (Task 2), and `site/challenges.json` (`challenges[].slug`, `.state`, `.record{value,by,at,submission}`, `.metric`, `.attempts[]`).
- Produces: `node web/export.ts --data site --root challenges --cb <path> --base-url URL --commit <sha>`. For each challenge with `pageSlugs` membership and a non-null `record`, it writes:
  - `site/<slug>/record.tar.gz`: the tree under the top directory `<slug>-<id>/`, plus `notices`, plus `<slug>-<id>/PROVENANCE.json` (the same object as `record.json` without `files` and `tarball`). Its mtime is the record's `at`.
  - `site/<slug>/record.patch`: a byte copy of `challenges/<slug>/submissions/<id>.patch`. It is absent when `id == "baseline"`.
  - `site/<slug>/record/<basename>` for each `files` entry.
  - `site/<slug>/record.json`: `{slug, id, value, metric, by, model, harness, pr, summary, promoted_at, patch_sha, source_commit, tarball: {url, sha256, bytes}, patch: {url} | null, files: [{name, url, sha256}]}`. `model`, `harness`, `pr` and `summary` come from the newest `attempts[]` entry with `stage == "promotion"`, `status == "promoted"` and `submission == id`, and are `null` when it has none.
  - `export function exportAll(opts: { data: string; root: string; cb: string; base: string; commit: string }): { done: string[]; skipped: [string, string][] }`
  - Per challenge, any failure (cb exit ≠ 0, a config error, a tar error, a listed file missing from the tree) prints `web: warning: export <slug>: <message>`, removes anything it wrote for that slug, and moves on. The process exits 0 unless `challenges.json` itself is unreadable.

- [ ] **Step 1: Write the failing tests.**
  - `exports_a_patch_record`: all four outputs exist, `record.json.id == "lisicky-stride"`, `tarball.sha256` matches the file, and the tar lists `mldsa44-verify-lisicky-stride/PROVENANCE.json` and `…/NOTICE`.
  - `baseline_record_has_no_patch`: `patch === null`, and no `record.patch`.
  - `no_record_writes_nothing`.
  - `a_failing_cb_skips_only_that_challenge`: the stub fails for slug A, so A has no `record.*` and gets a warning line on stderr, while slug B is exported and the exit status is 0.
  - `a_listed_file_missing_from_the_tree_skips_the_challenge`.
- [ ] **Step 2: Run.** `node --test web/test/export.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement it.** Use `spawnSync(cb, ["export", slug, "--root", root, "--from", "record", "--out", tmp])` and parse its single stdout line. Get the id from cb's JSON, not from `challenges.json` (cb checked `patch_sha`), and check it with `isId` or `=== "baseline"` before using it in any path.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "web: export each challenge's record as tarball, patch and files"`

### Task 6: `frontier.json` and the "Get the record" box

**Files:**
- Create: `web/src/frontier.ts`, `web/test/frontier.test.ts`
- Modify: `web/src/site.ts` (register the frontier page function in `pages`, add `${s}/frontier.json` to `owned`, and read `site/<slug>/record.json` when present, passing it to the challenge page)
- Modify: `web/src/challenge.ts` (the box, placed after the record and before `#enter`), `web/src/brief.ts` (one line in `agent.md`), `web/assets/style.css` / `aero.css` only if the box needs styling beyond existing classes
- Test: `web/test/challenge.test.ts`, `web/test/build.test.ts`, `web/test/brief.test.ts`

**Interfaces:**
- Consumes: `record.json` (Task 5), `challenges.json`.
- Produces:
  - `export function frontier(c: Json, base: string): Json`. Step 0 is the baseline (`{id: "baseline", value, at}` from `c.baseline`), followed by every attempt with `stage == "promotion" && status == "promoted"`, oldest first, each `{id: submission, value, at, by, model, harness, pr, summary, patch_url}`. `patch_url` is `base + "/" + diff` when `diff` is set, and `null` otherwise. Output shape: `{slug, metric, direction, steps: [...]}`. It is written to `<slug>/frontier.json`.
  - The box (`<section id="record-export">`) appears only when `record.json` exists. It contains links titled "Source (.tar.gz)", "Patch" (when present), each raw file by name, "Provenance (record.json)" and "History (frontier.json)". It also shows two commands, each with `copyButton`: ``curl -L <base>/<slug>/record.tar.gz | tar xz`` and ``cb work <slug> --from record``. A baseline record's box says "The record is still the baseline." above the links.
  - `agent.md` gets one line: "To start from the current record instead of the baseline: `cb work <slug> --from record --force`."

- [ ] **Step 1: Write the failing tests.**
  - `frontier_lists_baseline_then_promotions_oldest_first`: a fixture with two promotions, one `valid_not_promoted` and one PR-stage row. Expect three steps, in order.
  - `box_absent_without_record_json`.
  - `box_links_and_commands`: escaped, with `copyButton` present and no patch link for a baseline record.
  - `build_writes_frontier_json_and_deletes_a_stale_one` in `build.test.ts`.
  - `brief_mentions_from_record`.
- [ ] **Step 2: Run.** `node --test "web/test/*.test.*"`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement it.** Add any new `challenges.json` key read here to `SHAPE` in `web/src/shape.ts`. `direction` and `baseline` are already there.
- [ ] **Step 4: Run.** `node --test "web/test/*.test.*"` and `scripts/test/web-parity.sh`. Expected: PASS. If parity compares against cb's own pages, extend its allowlist for the new box.
- [ ] **Step 5: Commit.** `git commit -m "web: frontier.json and a Get the record box on each challenge"`

### Task 7: wire into Site, bump `cb`, update the docs

**Files:**
- Modify: `cb.pin` (via `scripts/dev/bump-cb.sh 0.6.4`)
- Modify: `scripts/ci/site.sh` (a step `1a` between `cb feed` and `web/build.ts`, plus its header comment)
- Modify: `scripts/test/ci-scripts.test.sh` (the stub `cb` answers `export`, and the site test asserts that `site/<slug>/record.json` exists)
- Modify: `AGENT.md` ("Set up"), `challenges/*/SUBMITTING.md` (the four paragraphs that today say ``cb work <slug> --from`` followed by its id), `README.md` (one line: where to download records)

**Interfaces:**
- Consumes: `web/export.ts` (Task 5), `cb export` 0.6.4 (Task 2).

- [ ] **Step 1: Bump the pin** after the 0.6.4 release exists: `scripts/dev/bump-cb.sh 0.6.4`. Expected: `cb.pin` shows `version=0.6.4` with two new hashes.
- [ ] **Step 2: Update the test stub and expectations** in `ci-scripts.test.sh`. Run `scripts/test/ci-scripts.test.sh`. Expected: the new assertion FAILS.
- [ ] **Step 3: Add step 1a to `site.sh`:** `node web/export.ts --data site --root challenges --cb "$(command -v cb)" --base-url "$SITE_URL" --commit "$(git rev-parse HEAD)" || die "web/export.ts failed"`. Document it in the header: what it writes, that it applies patches but compiles nothing, and that it skips per challenge on failure.
- [ ] **Step 4: Update the docs.** In each `SUBMITTING.md`, add `cb work <slug> --from record` before the "followed by its id" form. Add one line to `AGENT.md`, and add the URLs to the README. Run `scripts/test/docs.test.sh` and `scripts/test/lint.sh`. Expected: PASS.
- [ ] **Step 5: Rehearse the full site build locally.** Run `scripts/dev/web-fixture.sh` (or `cb feed` into a scratch dir, then `node web/export.ts …`, then `node web/build.ts …`). Expected: `site/mldsa44-verify/record.json` has `"id": "lisicky-stride"`, and `tar -tzf site/mldsa44-verify/record.tar.gz | head` shows `mldsa44-verify-lisicky-stride/src/pqverify.c`.
- [ ] **Step 6: Commit.** `git commit -m "site: publish each record's source, patch and history"`. No push until Ryan says so.

## Open questions (not in scope)

- Plutus deliverables as a `cardano-cli` text envelope (`PlutusScriptV3` with `cborHex`). This is only useful if the scored program is directly usable as a script. Confirm before adding.
- A single-file amalgamation of the mldsa44-verify C (`pqverify.c` with every include inlined), for drop-in use.
