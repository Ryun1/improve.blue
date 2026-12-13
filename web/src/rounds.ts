// A challenge's earlier rounds: `challenges/<slug>/history/<id>/`, where a round's `results.jsonl`
// and `submissions/*.patch` are moved when the challenge starts a new round, beside a `round.toml`
// that names it. `cb feed` reads only the live `results.jsonl`, so the site reads these itself and
// turns each into a closed challenge in challenges.json's shape for the page helpers. Only when
// web/build.ts is given `--root`. The rows' `by`, `model`, `harness` and `summary` are submitters'
// text: kept as they are here, and checked and escaped where they are rendered, like the same
// fields of challenges.json.
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isId } from "./config.ts";
import type { Json } from "./json.ts";
import { asU64, finite, get } from "./json.ts";
import { charCount, isInvisible, rustTrim } from "./text.ts";
import { parseToml } from "./toml.ts";

export type Round = {
  /** The directory name, `v1`. */
  id: string;
  /** round.toml: `Round 1`. */
  title: string;
  /** round.toml: what set this round apart, one phrase. */
  name: string;
  /** round.toml: one paragraph. */
  summary: string;
  /** The round as a closed challenge in challenges.json's shape, for helpers that take one:
   * `{slug, state: "closed", direction, metric, min_improvement_bips, baseline, record, attempts}`. */
  c: Json;
  /** Submission ids with a regular file `history/<id>/submissions/<sub>.patch`, sorted. */
  patches: string[];
};
/** A challenge's rounds by slug, newest first. A slug with none is absent. */
export type Rounds = Map<string, Round[]>;

/** `v1` to `v999`. */
export const isRoundId = (s: string): boolean => /^v[1-9][0-9]{0,2}$/.test(s);

/** round.toml's keys and their limits in characters (code points). */
const LIMITS = { title: 40, name: 80, summary: 600, metric: 40, direction: 40 } as const;
type Key = keyof typeof LIMITS;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_LINES = 2000;
/** The keys of a row an attempt keeps; the rest (`runs`, `commit`, ...) are dropped. */
const ATTEMPT_KEYS = ["at", "stage", "status", "by", "model", "harness", "summary", "submission", "pr", "value", "builds_on"];

function roundToml(src: string): Record<Key, string> {
  const fail = (msg: string): never => {
    throw new Error(`round.toml: ${msg}`);
  };
  let t: Record<string, unknown>;
  try {
    t = parseToml(src);
  } catch (e) {
    return fail((e as Error).message);
  }
  for (const k of Object.keys(t)) if (!Object.hasOwn(LIMITS, k)) fail(`unknown key \`${k}\``);
  const out = {} as Record<Key, string>;
  for (const [k, max] of Object.entries(LIMITS) as [Key, number][]) {
    const v = t[k];
    if (typeof v !== "string") return fail(`\`${k}\` is missing or not a string`);
    if (rustTrim(v) === "") fail(`\`${k}\` is empty`);
    if (charCount(v) > max) fail(`\`${k}\` is over ${max} characters`);
    for (const ch of v) if (isInvisible(ch.codePointAt(0)!)) fail(`\`${k}\` has a newline or control character`);
    out[k] = v;
  }
  if (out.direction !== "maximise" && out.direction !== "minimise") fail('`direction` must be "maximise" or "minimise"');
  return out;
}

function rows(slug: string, src: string): { [k: string]: Json }[] {
  const fail = (msg: string): never => {
    throw new Error(`results.jsonl: ${msg}`);
  };
  if (Buffer.byteLength(src, "utf8") > MAX_BYTES) fail("over 4 MiB");
  const lines = src.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines.length > MAX_LINES) fail(`over ${MAX_LINES} lines`);
  const out: { [k: string]: Json }[] = [];
  lines.forEach((l, i) => {
    if (l === "") return;
    let v: Json;
    try {
      v = JSON.parse(l) as Json;
    } catch {
      v = null;
    }
    if (v === null || typeof v !== "object" || Array.isArray(v)) return fail(`line ${i + 1} is not a JSON object`);
    if (v.slug !== slug) fail(`line ${i + 1}: slug ${JSON.stringify(get(v, "slug"))} is not ${JSON.stringify(slug)}`);
    for (const k of ["at", "stage", "status"]) if (typeof get(v, k) !== "string") fail(`line ${i + 1}: \`${k}\` is not a string`);
    out.push(v);
  });
  if (out.length === 0) fail("no rows");
  return out;
}

/** Throws `Error(why)` for anything that does not check. Pure: no filesystem. */
export function parseRound(slug: string, id: string, toml: string, jsonl: string, patches: string[]): Round {
  const t = roundToml(toml);
  const rs = rows(slug, jsonl);
  for (const p of patches) if (!isId(p)) throw new Error(`patch ${JSON.stringify(p)} is not a submission id`);

  const base = rs.find((r) => r.stage === "baseline" && finite(get(r, "value")) !== null);
  const rec = rs.findLast((r) => r.stage === "promotion" && r.status === "promoted" && finite(get(r, "value")) !== null);
  const record: Json =
    rec === undefined
      ? null
      : { value: rec.value!, by: get(rec, "by"), at: rec.at!, status: "promoted", ...(typeof rec.submission === "string" ? { submission: rec.submission } : {}) };
  const attempts: Json[] = rs.toReversed().map((r) => {
    const a: { [k: string]: Json } = {};
    for (const k of ATTEMPT_KEYS) if (Object.hasOwn(r, k)) a[k] = r[k]!;
    return a;
  });
  return {
    id,
    title: t.title,
    name: t.name,
    summary: t.summary,
    c: {
      slug,
      state: "closed",
      direction: t.direction,
      metric: t.metric,
      min_improvement_bips: asU64(get(rs.at(-1)!, "min_improvement_bips")) ?? 0,
      baseline: base === undefined ? null : { value: base.value!, at: base.at! },
      record,
      attempts,
    },
    patches: [...new Set(patches)].sort(),
  };
}

/** `challenges/<slug>/history/<id>/submissions/<sub>.patch`, the repository path of a round's patch. */
export function patchPath(slug: string, id: string, sub: string): string {
  return `challenges/${slug}/history/${id}/submissions/${sub}.patch`;
}

/** A regular file, read without following a symlink at its last segment (export.ts `readRegular`). */
function readRegular(path: string, what: string): string {
  let s;
  try {
    s = lstatSync(path);
  } catch {
    throw new Error(`${what}: missing`);
  }
  if (!s.isFile()) throw new Error(`${what}: not a regular file`);
  if (s.size > MAX_BYTES) throw new Error(`${what}: over 4 MiB`);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path));
  } catch (e) {
    throw new Error(`${what}: ${(e as Error).message}`);
  }
}

/** The ids `<sub>` of the regular files `<sub>.patch` in `dir`; none when `dir` is absent. */
function patchIds(dir: string): string[] {
  let names: string[];
  try {
    if (!lstatSync(dir).isDirectory()) throw new Error("submissions: not a directory");
    names = readdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  return names.filter((n) => n.endsWith(".patch") && isId(n.slice(0, -6)) && lstatSync(join(dir, n)).isFile()).map((n) => n.slice(0, -6));
}

function loadRound(dir: string, slug: string, id: string): Round {
  if (!lstatSync(dir).isDirectory()) throw new Error("not a directory");
  const toml = readRegular(join(dir, "round.toml"), "round.toml");
  const jsonl = readRegular(join(dir, "results.jsonl"), "results.jsonl");
  return parseRound(slug, id, toml, jsonl, patchIds(join(dir, "submissions")));
}

/** Reads `<root>/<slug>/history/<id>/` for each slug; warns and skips a round that fails. */
export function loadRounds(root: string, slugs: string[]): Rounds {
  const out: Rounds = new Map();
  const warn = (where: string, why: string): void => void process.stderr.write(`web: warning: ${where}: ${why}\n`);
  for (const slug of slugs) {
    const hist = join(root, slug, "history");
    let names: string[];
    try {
      if (!lstatSync(hist).isDirectory()) throw new Error("not a directory");
      names = readdirSync(hist);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") warn(`${slug}/history`, (e as Error).message);
      continue;
    }
    const rounds: Round[] = [];
    for (const n of names) {
      if (!isRoundId(n)) {
        if (lstatSync(join(hist, n)).isDirectory()) warn(`${slug}/history`, `${JSON.stringify(n)} is not a round id (v1, v2, ...)`);
        continue;
      }
      try {
        rounds.push(loadRound(join(hist, n), slug, n));
      } catch (e) {
        warn(`${slug}/history/${n}`, (e as Error).message);
      }
    }
    rounds.sort((a, b) => Number(b.id.slice(1)) - Number(a.id.slice(1)));
    if (rounds.length > 0) out.set(slug, rounds);
  }
  return out;
}
