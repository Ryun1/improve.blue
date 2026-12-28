// The export step of the site build (between `cb feed` and `web/build.ts`): for each listed
// challenge with a record, `cb export` writes baseline + the record's landed patch to a scratch
// dir, and this writes `<slug>/record.tar.gz`, `record.patch`, `record/<basename>` and
// `record.json`. cb is the only thing that applies a patch; nothing here builds or runs the tree.
// A failure for one challenge removes what it wrote for that challenge, warns and moves on.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { isId } from "./config.ts";
import { loadExportConfig } from "./export-config.ts";
import type { Json } from "./json.ts";
import { arr, get, strOf } from "./json.ts";
import { check } from "./site.ts";
import { pageSlugs } from "./slugs.ts";
import { tarGz, type TarEntry } from "./tar.ts";
import { escapeLine } from "./text.ts";

export type ExportOpts = { data: string; root: string; cb: string; base: string; commit: string };

/** Everything the step may write for a challenge, under `<data>/<slug>/`. */
export const OUTPUTS = ["record.tar.gz", "record.patch", "record.json", "record"];

const MAX_STDOUT = 64 * 1024;

const sha256 = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

/** Runs `cb export` into a fresh `out` and returns its checked `{id, patch_sha}`. */
function cbExport(o: ExportOpts, slug: string, out: string): { id: string; patchSha: string | null } {
  const r = spawnSync(o.cb, ["export", slug, "--root", o.root, "--from", "record", "--out", out], {
    encoding: "utf8",
    maxBuffer: MAX_STDOUT,
    timeout: 120_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (r.error) throw new Error(`cb export: ${r.error.message}`);
  if (r.signal) throw new Error(`cb export killed by ${r.signal}`);
  if (r.status !== 0) {
    const why = escapeLine(r.stderr.trim().slice(0, 300));
    throw new Error(`cb export exited ${r.status ?? r.signal}${why ? `: ${why}` : ""}`);
  }
  const lines = r.stdout.split("\n").filter((l) => l !== "");
  let v: Json = null;
  try {
    if (lines.length === 1) v = JSON.parse(lines[0]!) as Json;
  } catch {
    v = null;
  }
  const bad = (): Error => new Error(`cb export printed ${JSON.stringify(r.stdout.slice(0, 200))}, not one {slug, id, patch_sha} line`);
  if (v === null || typeof v !== "object" || Array.isArray(v)) throw bad();
  const id = get(v, "id");
  const patchSha = get(v, "patch_sha");
  if (typeof id !== "string" || !(patchSha === null || typeof patchSha === "string")) throw bad();
  if (get(v, "slug") !== slug) throw new Error(`cb export answered for slug ${JSON.stringify(get(v, "slug"))}`);
  if (!(id === "baseline" || isId(id))) throw new Error(`cb export id ${JSON.stringify(id)} is not a submission id`);
  if (patchSha !== null && !/^[0-9a-f]{40,64}$/.test(patchSha)) throw new Error(`cb export patch_sha ${JSON.stringify(patchSha)} is not a hex id`);
  return { id, patchSha };
}

/** The regular files under `dir`, by `/`-joined relative path, with their tar mode. Refuses anything else. */
function walk(dir: string): Map<string, { data: Uint8Array; mode: 0o644 | 0o755 }> {
  const out = new Map<string, { data: Uint8Array; mode: 0o644 | 0o755 }>();
  const go = (rel: string): void => {
    for (const n of readdirSync(rel ? join(dir, rel) : dir).sort()) {
      const r = rel ? `${rel}/${n}` : n;
      const s = lstatSync(join(dir, r));
      if (s.isDirectory()) go(r);
      else if (s.isFile()) out.set(r, { data: readFileSync(join(dir, r)), mode: s.mode & 0o111 ? 0o755 : 0o644 });
      else throw new Error(`${r}: not a regular file in the record's tree`);
    }
  };
  go("");
  return out;
}

/** A regular file under `--root`, read without following a symlink at its last segment. */
function readRegular(path: string, what: string): Uint8Array {
  let s;
  try {
    s = lstatSync(path);
  } catch {
    throw new Error(`${what}: missing`);
  }
  if (!s.isFile()) throw new Error(`${what}: not a regular file`);
  return readFileSync(path);
}

/** Builds one challenge's outputs in memory: `[path under <data>/<slug>/, bytes]`. */
function exportOne(o: ExportOpts, c: Json, slug: string): [string, Uint8Array][] {
  const record = get(c, "record");
  const at = strOf(get(record, "at"));
  const ms = Date.parse(at);
  if (at === "" || Number.isNaN(ms)) throw new Error(`record at ${JSON.stringify(get(record, "at"))} is not a time`);
  const dir = join(o.root, slug);
  let toml: string | null = null;
  try {
    toml = readFileSync(join(dir, "export.toml"), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`export.toml: ${(e as Error).message}`);
  }
  const cfg = loadExportConfig(toml);

  const scratch = mkdtempSync(join(tmpdir(), "web-export-"));
  let id: string;
  let patchSha: string | null;
  let tree: ReturnType<typeof walk>;
  try {
    const out = join(scratch, "tree");
    ({ id, patchSha } = cbExport(o, slug, out));
    tree = walk(out);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const want = strOf(get(record, "submission")) || "baseline";
  if (id !== want) throw new Error(`cb exported ${JSON.stringify(id)} but the record is ${JSON.stringify(want)}`);

  const url = (p: string): string => `${o.base}/${slug}/${p}`;
  const raw: [string, Uint8Array][] = cfg.files.map((f) => {
    const t = tree.get(f);
    if (t === undefined) throw new Error(`${f}: not a file in the record's tree`);
    return [`record/${basename(f)}`, t.data];
  });
  const patch = id === "baseline" ? null : readRegular(join(dir, "submissions", `${id}.patch`), `submissions/${id}.patch`);

  const promo = arr(get(c, "attempts"))
    .filter((a) => get(a, "stage") === "promotion" && get(a, "status") === "promoted" && get(a, "submission") === id)
    .sort((a, b) => {
      const [x, y] = [strOf(get(a, "at")), strOf(get(b, "at"))];
      return x < y ? -1 : x > y ? 1 : 0;
    })
    .at(-1);
  const fromPromo = (k: string): Json => (promo === undefined ? null : get(promo, k));
  const provenance = {
    slug,
    id,
    value: get(record, "value"),
    metric: get(c, "metric"),
    by: get(record, "by"),
    model: fromPromo("model"),
    harness: fromPromo("harness"),
    pr: fromPromo("pr"),
    summary: fromPromo("summary"),
    promoted_commit: fromPromo("commit"),
    promoted_at: at,
    patch_sha: patchSha,
    patch: patch === null ? null : { url: url("record.patch") },
  };

  const enc = new TextEncoder();
  const reserved = new Set(["PROVENANCE.json", ...cfg.notices.map((n) => basename(n))]);
  for (const p of tree.keys()) {
    if (reserved.has(p)) throw new Error(`${p} in the record's tree collides with an export file`);
  }
  const top = `${slug}-${id}`;
  const entries: TarEntry[] = [...tree].map(([p, t]) => ({ path: `${top}/${p}`, data: t.data, mode: t.mode }));
  for (const n of cfg.notices) {
    entries.push({ path: `${top}/${basename(n)}`, data: readRegular(join(dir, n), n), mode: 0o644 });
  }
  entries.push({ path: `${top}/PROVENANCE.json`, data: enc.encode(JSON.stringify(provenance, null, 2) + "\n"), mode: 0o644 });
  const tgz = tarGz(entries, Math.floor(ms / 1000));

  const json = {
    ...provenance,
    source_commit: o.commit,
    tarball: { url: url("record.tar.gz"), sha256: sha256(tgz), bytes: tgz.length },
    files: raw.map(([p, b]) => ({ name: basename(p), url: url(p), sha256: sha256(b) })),
  };
  return [
    ["record.tar.gz", tgz],
    ...(patch === null ? [] : [["record.patch", patch] as [string, Uint8Array]]),
    ...raw,
    ["record.json", enc.encode(JSON.stringify(json, null, 2) + "\n")],
  ];
}

function remove(dataDir: string, slug: string): void {
  for (const o of OUTPUTS) {
    rmSync(join(dataDir, slug, o), { recursive: true, force: true });
    rmSync(join(dataDir, slug, `.${o}.tmp`), { force: true });
  }
}

/** Writes each file under a temp name and renames it into place. */
function write(dataDir: string, slug: string, files: [string, Uint8Array][]): void {
  for (const [rel, body] of files) {
    const p = join(dataDir, slug, rel);
    mkdirSync(dirname(p), { recursive: true });
    const tmp = join(dirname(p), `.${basename(p)}.tmp`);
    writeFileSync(tmp, body);
    renameSync(tmp, p);
  }
}

/** Exports every listed open or closed challenge with a record. Throws only when challenges.json is unusable. */
export function exportAll(o: ExportOpts): { done: string[]; skipped: [string, string][] } {
  const data = check(o.data);
  const listed = new Set(pageSlugs(data));
  const done: string[] = [];
  const skipped: [string, string][] = [];
  for (const c of arr(get(data, "challenges"))) {
    const slug = strOf(get(c, "slug"));
    if (!listed.has(slug)) continue;
    const state = get(c, "state");
    if ((state !== "open" && state !== "closed") || get(c, "record") === null) continue;
    try {
      const files = exportOne(o, c, slug);
      remove(o.data, slug);
      write(o.data, slug, files);
      done.push(slug);
    } catch (e) {
      const msg = (e as Error).message;
      remove(o.data, slug);
      process.stderr.write(`web: warning: export ${slug}: ${msg}\n`);
      skipped.push([slug, msg]);
    }
  }
  return { done, skipped };
}
