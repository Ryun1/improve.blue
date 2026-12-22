import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { exportAll } from "../src/export.ts";

const EXPORT = new URL("../export.ts", import.meta.url).pathname;
const BASE = "https://improve.blue";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const AT = "2026-12-12T17:03:10Z";

/** A challenge with the shape `checkShape` wants; `record` and `attempts` set per test. */
function challenge(slug: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    slug, title: null, summary: null, state: "open", family: "resource", direction: "maximise", metric: "speedup",
    min_improvement_bips: 100, submission_mode: "patch", editable: [], max_bytes: 1, max_patch_bytes: 1, rules_file: false,
    page: `${slug}/index.html`, agent: `${slug}/agent.md`, feed: null, prompt: null, submit_steps: [],
    baseline: { value: 1, at: "2026-12-01T00:00:00Z" }, record: null, to_beat: null, to_beat_strict: null,
    judging: { statistic: "s", runner: "r", salted_inputs: true }, targets: [], context: null,
    display: { name: slug, title: slug }, cost: null, budget: [], attempts: [], board: [], patches: [],
    ...over,
  };
}

function promotion(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { at: AT, stage: "promotion", status: "promoted", by: "lisicky", model: "m1", commit: "c", value: 3.7, diff: null, runs: [], submission: id, harness: "h1", summary: "faster", pr: 115, ...extra };
}

type Fix = { site: string; root: string; cb: string; stub: string };

/** `site/challenges.json`, `challenges/<slug>/…` and a stub `cb` that, per slug, copies `<stub>/<slug>.tree/`
 * to `--out` and prints `<stub>/<slug>.json`, or prints `<stub>/<slug>.fail` to stderr and exits 1. */
function fixture(challenges: Record<string, unknown>[]): Fix {
  const dir = mkdtempSync(join(tmpdir(), "web-export-"));
  const site = join(dir, "site");
  const root = join(dir, "challenges");
  const stub = join(dir, "stub");
  for (const d of [site, root, stub]) mkdirSync(d);
  writeFileSync(join(site, "challenges.json"), JSON.stringify({ site_schema_version: 2, generated_at: AT, upcoming: [], challenges }));
  const cb = join(stub, "cb");
  writeFileSync(
    cb,
    `#!/bin/bash
set -eu
here=$(dirname "$0")
[ "$1" = export ] && [ "$3" = --root ] && [ "$5" = --from ] && [ "$6" = record ] && [ "$7" = --out ] || { echo "stub: bad args $*" >&2; exit 2; }
slug=$2; out=$8
if [ -f "$here/$slug.fail" ]; then cat "$here/$slug.fail" >&2; exit 1; fi
mkdir -p "$out"; cp -Rp "$here/$slug.tree/." "$out/"
cat "$here/$slug.json"
`,
  );
  chmodSync(cb, 0o755);
  return { site, root, cb, stub };
}

function put(path: string, body: string | Uint8Array, mode = 0o644): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  chmodSync(path, mode);
}

/** What `cb export` resolves for `slug`: a tree and its stdout line. */
function cbAnswers(f: Fix, slug: string, id: string, tree: Record<string, string>, patchSha: string | null = id === "baseline" ? null : "3f51e0752058631ba26611bfa8ed2ed45f934c98"): void {
  for (const [p, body] of Object.entries(tree)) put(join(f.stub, `${slug}.tree`, p), body, p.endsWith(".sh") ? 0o755 : 0o644);
  mkdirSync(join(f.stub, `${slug}.tree`), { recursive: true });
  writeFileSync(join(f.stub, `${slug}.json`), JSON.stringify({ slug, id, patch_sha: patchSha }) + "\n");
}

function opts(f: Fix) {
  return { data: f.site, root: f.root, cb: f.cb, base: BASE, commit: COMMIT };
}

function run(f: Fix, args: string[] = []) {
  const r = spawnSync("node", [EXPORT, "--data", f.site, "--root", f.root, "--cb", f.cb, "--base-url", BASE, "--commit", COMMIT, ...args], { encoding: "utf8" });
  return { code: r.status, err: r.stderr, out: r.stdout };
}

/** `[path, mode, mtime, body]` for each entry of a ustar.gz. */
function untar(gz: Uint8Array): [string, number, number, string][] {
  const t = gunzipSync(gz);
  const out: [string, number, number, string][] = [];
  const str = (a: number, b: number): string => t.subarray(a, b).toString("latin1").replace(/\0.*$/s, "");
  for (let off = 0; off + 512 <= t.length; ) {
    const name = str(off, off + 100);
    if (name === "") break;
    const prefix = str(off + 345, off + 500);
    const size = parseInt(str(off + 124, off + 136), 8);
    const mode = parseInt(str(off + 100, off + 108), 8);
    const mtime = parseInt(str(off + 136, off + 148), 8);
    out.push([prefix ? `${prefix}/${name}` : name, mode, mtime, t.subarray(off + 512, off + 512 + size).toString("utf8")]);
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

const sha256 = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");
const OUTPUTS = ["record.tar.gz", "record.patch", "record.json", "record"];

function mldsa(): Fix {
  const f = fixture([
    challenge("mldsa44-verify", {
      record: { value: 3.7, by: "lisicky", at: AT, status: "promoted", submission: "lisicky-stride" },
      attempts: [promotion("older-one", { summary: "old" }), promotion("lisicky-stride"), promotion("lisicky-stride", { stage: "pr", summary: "pr row" })],
    }),
  ]);
  put(join(f.root, "mldsa44-verify/export.toml"), 'files = ["src/pqverify.c"]\nnotices = ["NOTICE"]\n');
  put(join(f.root, "mldsa44-verify/NOTICE"), "notice text\n");
  put(join(f.root, "mldsa44-verify/submissions/lisicky-stride.patch"), "--- a\n+++ b\n");
  cbAnswers(f, "mldsa44-verify", "lisicky-stride", { "src/pqverify.c": "int main;\n", "build.sh": "#!/bin/sh\n" });
  return f;
}

test("exports_a_patch_record", () => {
  const f = mldsa();
  const r = exportAll(opts(f));
  assert.deepEqual(r, { done: ["mldsa44-verify"], skipped: [] });
  const d = join(f.site, "mldsa44-verify");
  for (const o of OUTPUTS) assert.ok(existsSync(join(d, o)), o);
  const rec = JSON.parse(readFileSync(join(d, "record.json"), "utf8"));
  const tgz = readFileSync(join(d, "record.tar.gz"));
  assert.equal(rec.id, "lisicky-stride");
  assert.deepEqual(rec.tarball, { url: `${BASE}/mldsa44-verify/record.tar.gz`, sha256: sha256(tgz), bytes: tgz.length });
  assert.deepEqual(rec.patch, { url: `${BASE}/mldsa44-verify/record.patch` });
  const c = readFileSync(join(d, "record/pqverify.c"));
  assert.deepEqual(rec.files, [{ name: "pqverify.c", url: `${BASE}/mldsa44-verify/record/pqverify.c`, sha256: sha256(c) }]);
  assert.equal(c.toString(), "int main;\n");
  assert.equal(readFileSync(join(d, "record.patch"), "utf8"), "--- a\n+++ b\n");
  const { files, tarball, source_commit, ...prov } = rec;
  void files, void tarball;
  assert.equal(source_commit, COMMIT);
  assert.deepEqual(prov, {
    slug: "mldsa44-verify", id: "lisicky-stride", value: 3.7, metric: "speedup", by: "lisicky", model: "m1", harness: "h1", pr: 115,
    summary: "faster", promoted_commit: "c", promoted_at: AT, patch_sha: "3f51e0752058631ba26611bfa8ed2ed45f934c98",
    patch: { url: `${BASE}/mldsa44-verify/record.patch` },
  });
  const entries = untar(tgz);
  const top = "mldsa44-verify-lisicky-stride";
  assert.deepEqual(entries.map((e) => e[0]), [`${top}/NOTICE`, `${top}/PROVENANCE.json`, `${top}/build.sh`, `${top}/src/pqverify.c`]);
  const byPath = new Map(entries.map((e) => [e[0], e]));
  assert.equal(byPath.get(`${top}/build.sh`)![1], 0o755);
  assert.equal(byPath.get(`${top}/src/pqverify.c`)![1], 0o644);
  assert.equal(byPath.get(`${top}/NOTICE`)![3], "notice text\n");
  assert.deepEqual(JSON.parse(byPath.get(`${top}/PROVENANCE.json`)![3]), prov);
  for (const e of entries) assert.equal(e[2], Date.parse(AT) / 1000);
  // Deterministic: a second export gives the same bytes.
  exportAll(opts(f));
  assert.deepEqual(readFileSync(join(d, "record.tar.gz")), tgz);
});

test("tarball_bytes_do_not_depend_on_the_build_commit", () => {
  const f = mldsa();
  const d = join(f.site, "mldsa44-verify");
  exportAll(opts(f));
  const a = readFileSync(join(d, "record.tar.gz"));
  const ra = JSON.parse(readFileSync(join(d, "record.json"), "utf8"));
  const other = "f".repeat(40);
  exportAll({ ...opts(f), commit: other });
  const rb = JSON.parse(readFileSync(join(d, "record.json"), "utf8"));
  assert.deepEqual(readFileSync(join(d, "record.tar.gz")), a);
  assert.equal(ra.source_commit, COMMIT);
  assert.equal(rb.source_commit, other);
  assert.deepEqual(rb.tarball, ra.tarball);
});

test("baseline_record_has_no_patch", () => {
  const f = fixture([challenge("aiken-lms", { record: { value: 1, by: "baseline", at: AT, status: "baseline" } })]);
  put(join(f.root, "aiken-lms/export.toml"), 'files = ["program.flat.hex"]\nnotices = []\n');
  cbAnswers(f, "aiken-lms", "baseline", { "program.flat.hex": "abcd\n" });
  assert.deepEqual(exportAll(opts(f)), { done: ["aiken-lms"], skipped: [] });
  const d = join(f.site, "aiken-lms");
  const rec = JSON.parse(readFileSync(join(d, "record.json"), "utf8"));
  assert.equal(rec.id, "baseline");
  assert.equal(rec.patch, null);
  assert.equal(rec.patch_sha, null);
  assert.equal(rec.model, null);
  assert.equal(rec.pr, null);
  assert.ok(!existsSync(join(d, "record.patch")));
  assert.equal(readFileSync(join(d, "record/program.flat.hex"), "utf8"), "abcd\n");
  assert.deepEqual(untar(readFileSync(join(d, "record.tar.gz"))).map((e) => e[0]), ["aiken-lms-baseline/PROVENANCE.json", "aiken-lms-baseline/program.flat.hex"]);
});

test("no_record_writes_nothing", () => {
  const f = fixture([challenge("demo-one"), challenge("pending-one", { state: "pending", record: { value: 1, by: "x", at: AT, status: "promoted", submission: "abc-def" } })]);
  cbAnswers(f, "demo-one", "baseline", { "a.txt": "a" });
  cbAnswers(f, "pending-one", "abc-def", { "a.txt": "a" });
  const r = run(f);
  assert.equal(r.code, 0);
  assert.equal(r.err, "");
  assert.deepEqual(readdirSync(f.site), ["challenges.json"]);
});

test("a_failing_cb_skips_only_that_challenge", () => {
  const f = fixture([
    challenge("slug-a", { record: { value: 2, by: "x", at: AT, status: "promoted", submission: "x-fast" } }),
    challenge("slug-b", { record: { value: 1, by: "baseline", at: AT, status: "baseline" } }),
  ]);
  writeFileSync(join(f.stub, "slug-a.fail"), "  cb: slug-a: x-fast.patch does not match its promoted patch_sha\n");
  cbAnswers(f, "slug-b", "baseline", { "a.txt": "a" });
  // A stale output from an earlier run is removed too.
  put(join(f.site, "slug-a/record.json"), "{}");
  const r = run(f);
  assert.equal(r.code, 0);
  assert.equal(r.err, "web: warning: export slug-a: cb export exited 1: cb: slug-a: x-fast.patch does not match its promoted patch_sha\n");
  for (const o of OUTPUTS) assert.ok(!existsSync(join(f.site, "slug-a", o)), o);
  assert.ok(existsSync(join(f.site, "slug-b/record.tar.gz")));
  assert.ok(existsSync(join(f.site, "slug-b/record.json")));
});

test("cb_stderr_is_logged_on_one_line_escaped", () => {
  const f = fixture([challenge("slug-a", { record: { value: 2, by: "x", at: AT, status: "promoted", submission: "x-fast" } })]);
  writeFileSync(join(f.stub, "slug-a.fail"), "cb: first\n::error::second\r\n\u001b[31mred \u202e back\\slash é\n");
  const r = run(f);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, "web: warning: export slug-a: cb export exited 1: cb: first\\n::error::second\\r\\n\\u{1b}[31mred \\u{202e} back\\\\slash é\n");
});

test("a_listed_file_missing_from_the_tree_skips_the_challenge", () => {
  const f = fixture([challenge("demo-one", { record: { value: 1, by: "baseline", at: AT, status: "baseline" } })]);
  put(join(f.root, "demo-one/export.toml"), 'files = ["gone.hex"]\n');
  cbAnswers(f, "demo-one", "baseline", { "a.txt": "a" });
  const r = exportAll(opts(f));
  assert.deepEqual(r.done, []);
  assert.deepEqual(r.skipped, [["demo-one", "gone.hex: not a file in the record's tree"]]);
  assert.deepEqual(readdirSync(f.site), ["challenges.json"]);
});

test("refuses_what_it_should_not_trust", () => {
  const cases: [string, (f: Fix) => void, RegExp][] = [
    ["bad id", (f) => cbAnswers(f, "demo-one", "../x", { "a.txt": "a" }), /id "\.\.\/x" is not a submission id/],
    ["other slug", (f) => { cbAnswers(f, "demo-one", "baseline", { "a.txt": "a" }); writeFileSync(join(f.stub, "demo-one.json"), JSON.stringify({ slug: "other", id: "baseline", patch_sha: null })); }, /slug "other"/],
    ["not json", (f) => { cbAnswers(f, "demo-one", "baseline", { "a.txt": "a" }); writeFileSync(join(f.stub, "demo-one.json"), "hello\n"); }, /cb export printed/],
    ["id mismatch", (f) => cbAnswers(f, "demo-one", "abc-def", { "a.txt": "a" }), /cb exported "abc-def" but the record is "baseline"/],
    ["symlink", (f) => { cbAnswers(f, "demo-one", "baseline", { "a.txt": "a" }); symlinkSync("/etc/passwd", join(f.stub, "demo-one.tree/link")); }, /link: not a regular file/],
    ["missing notice", (f) => { cbAnswers(f, "demo-one", "baseline", { "a.txt": "a" }); put(join(f.root, "demo-one/export.toml"), 'notices = ["NOTICE"]\n'); }, /NOTICE: /],
    ["tree collides", (f) => { cbAnswers(f, "demo-one", "baseline", { "a.txt": "a", "NOTICE": "x" }); put(join(f.root, "demo-one/export.toml"), 'notices = ["NOTICE"]\n'); put(join(f.root, "demo-one/NOTICE"), "n"); }, /NOTICE in the record's tree collides with an export file/],
    ["tree PROVENANCE", (f) => cbAnswers(f, "demo-one", "baseline", { "PROVENANCE.json": "{}" }), /PROVENANCE\.json in the record's tree collides/],
    ["bad export.toml", (f) => { cbAnswers(f, "demo-one", "baseline", { "a.txt": "a" }); put(join(f.root, "demo-one/export.toml"), 'files = ["x.html"]\n'); }, /^export\.toml: /],
  ];
  for (const [name, setup, msg] of cases) {
    const f = fixture([challenge("demo-one", { record: { value: 1, by: "baseline", at: AT, status: "baseline" } })]);
    setup(f);
    const r = exportAll(opts(f));
    assert.deepEqual(r.done, [], name);
    assert.equal(r.skipped.length, 1, name);
    assert.match(r.skipped[0]![1], msg, name);
    assert.deepEqual(readdirSync(f.site), ["challenges.json"], name);
  }
  // An unparsable `at` skips too.
  const f = fixture([challenge("demo-one", { record: { value: 1, by: "baseline", at: "soon", status: "baseline" } })]);
  cbAnswers(f, "demo-one", "baseline", { "a.txt": "a" });
  assert.match(exportAll(opts(f)).skipped[0]![1], /at "soon"/);
});

test("entry_refuses_bad_flags_and_data", () => {
  const f = mldsa();
  let r = run(f, ["--commit", "abc"]);
  assert.equal(r.code, 1);
  assert.equal(r.err.trim(), "web: --commit must be 40 lowercase hex digits");
  const missing = spawnSync("node", [EXPORT, "--data", f.site], { encoding: "utf8" });
  assert.equal(missing.status, 1);
  assert.equal(missing.stderr.trim(), "web: missing --root");
  writeFileSync(join(f.site, "challenges.json"), "{");
  r = run(f);
  assert.equal(r.code, 1);
  assert.match(r.err, /^web: .*challenges\.json: /);
  assert.ok(!existsSync(join(f.site, "mldsa44-verify")));
});
