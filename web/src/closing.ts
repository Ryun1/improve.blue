// What a closed challenge's page says of its result: `challenges/<slug>/closing.toml` (when and
// why it closed, what was measured, what is left to try), joined with the evidence in
// `outcomes/<slug>/results/`: `preview.json` for a demo's testnet transactions (`[demo]`), or
// `bench.json` for measurements (`[bench]`). The numbers come from the evidence, never from
// closing.toml. cb does not read any of these files: only web/build.ts with `--root`, which takes
// `outcomes/` as the sibling of that directory. All are the maintainer's own files, still checked
// here and escaped where they are rendered.
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isId } from "./config.ts";
import { isExternal } from "./config-rules.ts";
import { isCommit } from "./data.ts";
import { arr, finite, get, strOf, type Json } from "./json.ts";
import { charCount, isInvisible, rustTrim } from "./text.ts";
import { parseToml } from "./toml.ts";

/** One transaction of the demo that ran the verifier. */
export type DemoTx = {
  label: string;
  /** 64 lower-case hex characters. */
  hash: string;
  /** Lovelace (test ada). */
  fee: number;
  bytes: number;
  /** The units the transaction declared, over all its scripts. */
  mem: number;
  cpu: number;
};
export type Demo = {
  /** The submission whose program the demo ran. */
  ran: string;
  summary: string;
  /** What the refused transactions had wrong, as words. */
  refusedWords: string;
  refused: number;
  confirmed: number;
  txs: DemoTx[];
};
export type NextStep = { title: string; text: string; link: { url: string; label: string } | null };
export type BenchUnit = "bytes" | "mem" | "steps" | "lovelace";
export type BenchRow = { label: string; onchain: number; builtin: number; unit: BenchUnit };
export type Bench = {
  /** This challenge's own submission, the one compared with this challenge's final record (the
   * comparison may use another challenge's program too). */
  ran: string;
  summary: string;
  /** What the reader must know to read the numbers (that a price is a projection). */
  note: string;
  rows: BenchRow[];
  /** Saved cases that both versions accepted, and that both refused. */
  accept: number;
  refuse: number;
  /** The CI run that measured, and the commit it ran at. */
  run: string;
  commit: string;
};
export type Evidence = { kind: "demo"; demo: Demo } | { kind: "bench"; bench: Bench };
export type Closing = { closed: string; result: string; why: string; evidence: Evidence; next: NextStep[] };
/** By slug; a challenge without a closing.toml is absent. */
export type Closings = Map<string, Closing>;

const MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 8;
const UNITS: readonly string[] = ["bytes", "mem", "steps", "lovelace"] satisfies BenchUnit[];

/** Throws `Error(why)` for anything that does not check. Pure: no filesystem; `read` gives the
 * text of the one file of `outcomes/<slug>/results/` that the closing.toml calls for. */
export function parseClosing(toml: string, read: (file: "preview.json" | "bench.json") => string): Closing {
  const fail = (msg: string): never => {
    throw new Error(`closing.toml: ${msg}`);
  };
  let t: Json;
  try {
    t = parseToml(toml) as Json;
  } catch (e) {
    return fail((e as Error).message);
  }
  const keys = (v: Json, where: string, allowed: string[]): void => {
    if (v === null || typeof v !== "object" || Array.isArray(v)) return fail(`${where} is missing`);
    for (const k of Object.keys(v)) if (!allowed.includes(k)) fail(`${where}: unknown key \`${k}\``);
  };
  const str = (v: Json, k: string, where: string, max: number): string => {
    const s = get(v, k);
    if (typeof s !== "string" || rustTrim(s) === "") return fail(`${where}: \`${k}\` is missing, empty or not a string`);
    if (charCount(s) > max) fail(`${where}: \`${k}\` is over ${max} characters`);
    for (const ch of s) if (isInvisible(ch.codePointAt(0)!)) fail(`${where}: \`${k}\` has a newline or control character`);
    return s;
  };

  const json = (file: "preview.json" | "bench.json"): Json => {
    const s = read(file);
    try {
      return JSON.parse(s) as Json;
    } catch (e) {
      throw new Error(`${file}: ${(e as Error).message}`);
    }
  };

  keys(t, "the file", ["closed", "result", "why", "demo", "tx", "bench", "row", "next"]);
  const closed = str(t, "closed", "the file", 10);
  const day = new Date(`${closed}T00:00:00Z`);
  if (!/^\d{4}-\d\d-\d\d$/.test(closed) || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== closed) {
    fail("`closed` is not a date (YYYY-MM-DD)");
  }

  const demoEvidence = (): Demo => {
    const d = get(t, "demo");
    keys(d, "[demo]", ["ran", "summary", "refused"]);
    const ran = str(d, "ran", "[demo]", 63);
    if (!isId(ran)) fail("[demo]: `ran` is not a submission id");

    const ev = json("preview.json");
    const steps = arr(get(ev, "steps")).filter((s) => get(s, "status") === "confirmed");
    const txs = arr(get(t, "tx")).map((x): DemoTx => {
      keys(x, "[[tx]]", ["step", "label"]);
      const step = str(x, "step", "[[tx]]", 40);
      const s = steps.find((s) => get(s, "step") === step);
      if (s === undefined) return fail(`[[tx]]: no confirmed step ${JSON.stringify(step)} in preview.json`);
      const hash = strOf(get(s, "txHash"));
      const num = (v: Json, what: string): number => {
        // Lovelace amounts are digit strings in the evidence, the rest numbers.
        const n = typeof v === "string" && /^[0-9]{1,15}$/.test(v) ? Number(v) : finite(v);
        if (n === null || n <= 0) throw new Error(`preview.json: ${step}: ${what} is not a positive number`);
        return n;
      };
      if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error(`preview.json: ${step}: txHash is not 64 hex characters`);
      const units = (k: string): number => num(arr(get(s, "scripts")).reduce<number>((n, r) => n + num(get(r, "declared", k), k), 0), k);
      return { label: str(x, "label", "[[tx]]", 80), hash, fee: num(get(s, "fee"), "fee"), bytes: num(get(s, "bytes"), "bytes"), mem: units("mem"), cpu: units("cpu") };
    });
    if (txs.length === 0) fail("no [[tx]]");
    return {
      ran,
      summary: str(d, "summary", "[demo]", 700),
      refusedWords: str(d, "refused", "[demo]", 300),
      refused: arr(get(ev, "refusals")).length,
      confirmed: steps.length,
      txs,
    };
  };

  const benchEvidence = (): Bench => {
    const b = get(t, "bench");
    keys(b, "[bench]", ["ran", "summary", "note"]);
    const ran = str(b, "ran", "[bench]", 63);
    if (!isId(ran)) fail("[bench]: `ran` is not a submission id");
    const summary = str(b, "summary", "[bench]", 700);
    const note = str(b, "note", "[bench]", 700);

    const ev = json("bench.json");
    const bad = (msg: string): never => {
      throw new Error(`bench.json: ${msg}`);
    };
    if (get(ev, "ran") !== ran) fail(`[bench]: \`ran\` is ${JSON.stringify(ran)} but bench.json says ${JSON.stringify(get(ev, "ran"))}`);
    const measured = arr(get(ev, "rows"));
    const labels: string[] = [];
    const named = arr(get(t, "row"));
    if (named.length === 0) fail("no [[row]]");
    if (named.length > MAX_ROWS) fail(`over ${MAX_ROWS} [[row]]`);
    const rows = named.map((x): BenchRow => {
      keys(x, "[[row]]", ["label"]);
      const label = str(x, "label", "[[row]]", 80);
      if (labels.includes(label)) fail(`[[row]]: ${JSON.stringify(label)} is named twice`);
      labels.push(label);
      const [m, other] = measured.filter((m) => get(m, "label") === label);
      if (m === undefined) return fail(`[[row]]: no row ${JSON.stringify(label)} in bench.json`);
      if (other !== undefined) bad(`two rows ${JSON.stringify(label)}`);
      const unit = strOf(get(m, "unit"));
      if (!UNITS.includes(unit)) bad(`${label}: unknown unit ${JSON.stringify(unit)}`);
      const num = (k: "onchain" | "builtin"): number => {
        const n = finite(get(m, k));
        // A fee may be a fraction of a lovelace; bytes and units are whole.
        if (n === null || n <= 0 || (unit !== "lovelace" && !Number.isSafeInteger(n))) return bad(`${label}: ${k} is not a positive ${unit === "lovelace" ? "number" : "whole number"}`);
        return n;
      };
      return { label, onchain: num("onchain"), builtin: num("builtin"), unit: unit as BenchUnit };
    });

    const agreed = (k: "accept" | "refuse"): number => {
      const n = finite(get(ev, "agree", k));
      if (n === null || n <= 0 || !Number.isSafeInteger(n)) return bad(`agree: \`${k}\` is not a positive whole number`);
      return n;
    };
    const run = strOf(get(ev, "run"));
    if (!isExternal(run)) bad("`run` is not an https link");
    const commit = strOf(get(ev, "commit"));
    if (!isCommit(commit)) bad("`commit` is not 40 hex characters");
    return { ran, summary, note, rows, accept: agreed("accept"), refuse: agreed("refuse"), run, commit };
  };

  const has = (...ks: string[]): boolean => ks.some((k) => get(t, k) !== null);
  const isBench = has("bench", "row");
  if (isBench === has("demo", "tx")) fail("needs either [demo] with [[tx]] or [bench] with [[row]], and only one of the two");
  const evidence: Evidence = isBench ? { kind: "bench", bench: benchEvidence() } : { kind: "demo", demo: demoEvidence() };

  const next = arr(get(t, "next")).map((x): NextStep => {
    keys(x, "[[next]]", ["title", "text", "url", "link"]);
    let link: NextStep["link"] = null;
    if (get(x, "url") !== null || get(x, "link") !== null) {
      const url = str(x, "url", "[[next]]", 300);
      if (!isExternal(url)) fail("[[next]]: `url` is not an https link");
      link = { url, label: str(x, "link", "[[next]]", 80) };
    }
    return { title: str(x, "title", "[[next]]", 80), text: str(x, "text", "[[next]]", 700), link };
  });
  if (next.length === 0) fail("no [[next]]");

  return {
    closed,
    result: str(t, "result", "the file", 700),
    why: str(t, "why", "the file", 700),
    evidence,
    next,
  };
}

/** A regular file, read without following a symlink at its last segment. */
function readRegular(path: string, what: string): string {
  const s = lstatSync(path, { throwIfNoEntry: false });
  if (s === undefined) throw new Error(`${what}: missing`);
  if (!s.isFile()) throw new Error(`${what}: not a regular file`);
  if (s.size > MAX_BYTES) throw new Error(`${what}: over 1 MiB`);
  return new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path));
}

/** Reads each slug's closing.toml and its evidence; warns and skips one that fails, so
 * its page is the plain closed page. */
export function loadClosings(root: string, slugs: string[]): Closings {
  const out: Closings = new Map();
  for (const slug of slugs) {
    const file = join(root, slug, "closing.toml");
    if (lstatSync(file, { throwIfNoEntry: false }) === undefined) continue;
    try {
      const results = join(root, "..", "outcomes", slug, "results");
      out.set(slug, parseClosing(readRegular(file, "closing.toml"), (name) => readRegular(join(results, name), name)));
    } catch (e) {
      process.stderr.write(`web: warning: ${slug}: ${(e as Error).message}; the page shows no results\n`);
    }
  }
  return out;
}
