// How far apart the runs of one Accept attempt land, by the CPU models they ran on.
//
//   node scripts/dev/pair-spread.ts challenges/mldsa44-verify/results.jsonl
//
// Accept scores a landed patch in independent runs, each on whatever machine GitHub gives it, and
// each run records candidate/record measured on that machine (`paired.ratio`). This prints, for
// every pair of runs of one attempt, the gap between their ratios in bips (1/10,000 of the ratio),
// grouped by the pair's CPU models; how many attempts split on the bar; and how many promotions
// came right after a split. The numbers in challenges/mldsa44-verify/SCORING.md, "The bar", are
// from here.
//
// An attempt counts when all of its runs are valid and paired. A run that ended infra_failed may
// carry a ratio too, but the judge refused that measurement, so its attempt is left out (and
// counted as such). Only a challenge that measures time has a spread worth reading: a program's
// fee differs between runs only by their cases.
import { readFileSync } from "node:fs";
import { arr, finite, get, strOf, type Json } from "../../web/src/json.ts";

export type Attempt = {
  submission: string;
  promoted: boolean;
  split: boolean;
  runs: { cpu: string; ratio: number }[];
};
export type Pair = { cpus: [string, string]; gap: number };

const ID = /^[a-z0-9][a-z0-9-]{2,62}$/; // scripts/ci/lib.sh, RE_ID
const CPU = /^[\x20-\x7e]{1,100}$/;
// cb's words for a split (crates/cb/src/pipeline.rs, `record`).
const SPLIT = "independent runs disagree on clearing the bar";

/** The promotion attempts of a results.jsonl whose runs can be compared, and how many cannot. */
export function attempts(text: string): { compared: Attempt[]; left: number } {
  const compared: Attempt[] = [];
  let left = 0;
  text.split("\n").forEach((line, i) => {
    if (line === "") return;
    const bad = (what: string): Error => new Error(`line ${i + 1}: ${what}`);
    let e: Json;
    try {
      e = JSON.parse(line) as Json;
    } catch {
      throw bad("not JSON");
    }
    if (get(e, "stage") !== "promotion") return;
    const runs = arr(get(e, "runs"));
    if (runs.length < 2 || !runs.every((r) => get(r, "status") === "valid" && get(r, "paired", "ratio") !== null)) {
      left++;
      return;
    }
    const submission = strOf(get(e, "submission"));
    if (!ID.test(submission)) throw bad("the submission is not an id");
    compared.push({
      submission,
      promoted: get(e, "status") === "promoted",
      split: strOf(get(e, "reason")).startsWith(SPLIT),
      runs: runs.map((r) => {
        const cpu = strOf(get(r, "host_policy", "cpu_model"));
        const ratio = finite(get(r, "paired", "ratio"));
        if (!CPU.test(cpu)) throw bad("a run's cpu_model is not a plain name");
        if (ratio === null || ratio <= 0) throw bad("a run's paired.ratio is not a positive number");
        return { cpu, ratio };
      }),
    });
  });
  return { compared, left };
}

/** Every pair of runs within an attempt: the two CPU models, sorted, and the gap in bips. */
export function pairs(list: Attempt[]): Pair[] {
  return list.flatMap(({ runs }) =>
    runs.flatMap((a, i) =>
      runs.slice(i + 1).map((b): Pair => ({
        cpus: a.cpu <= b.cpu ? [a.cpu, b.cpu] : [b.cpu, a.cpu],
        gap: Math.abs(a.ratio - b.ratio) * 1e4,
      })),
    ),
  );
}

export function median(values: number[]): number {
  const v = [...values].sort((a, b) => a - b);
  const hi = v[v.length >> 1];
  const lo = v[(v.length - 1) >> 1];
  if (lo === undefined || hi === undefined) throw new Error("median: no values");
  return (lo + hi) / 2;
}

/** The standard deviation of one run that such gaps imply, two ways. Two independent runs of
 * standard deviation s differ by one of s√2: `rms` inverts the root mean square of the gaps (a few
 * large gaps decide it); `typical` inverts their median, 0.6745 · s√2 for a normal spread. */
export function perRun(gaps: number[]): { rms: number; typical: number } {
  const square = gaps.reduce((sum, g) => sum + g * g, 0) / gaps.length;
  return { rms: Math.sqrt(square / 2), typical: median(gaps) / (0.6745 * Math.SQRT2) };
}

export function report(text: string): string {
  const { compared, left } = attempts(text);
  const lines = [`${compared.length} attempts compared, ${left} left out (a run was not valid or not paired)`];
  if (compared.length > 0) {
    const all = pairs(compared);
    const groups = new Map<string, number[]>();
    for (const p of all) {
      const name = p.cpus.join(" | ");
      groups.set(name, [...(groups.get(name) ?? []), p.gap]);
    }
    const same = all.filter((p) => p.cpus[0] === p.cpus[1]).map((p) => p.gap);
    const different = all.filter((p) => p.cpus[0] !== p.cpus[1]).map((p) => p.gap);
    const rows: [string, number[]][] = [
      ...[...groups].sort(([a], [b]) => (a < b ? -1 : 1)),
      ["same CPU model", same],
      ["different CPU models", different],
      ["all", all.map((p) => p.gap)],
    ];
    const width = Math.max(...rows.map(([name]) => name.length));
    const row = (...c: string[]): string => c.map((x, i) => (i === 0 ? x.padEnd(width) : x.padStart(8))).join("  ");
    lines.push("", "gap between two runs' candidate/record, in bips; and the spread of one run it implies", "");
    lines.push(row("CPU models", "pairs", "median", "largest", "sd typ.", "sd rms"));
    for (const [name, gaps] of rows) {
      if (gaps.length === 0) continue;
      const s = perRun(gaps);
      lines.push(row(name, String(gaps.length), ...[median(gaps), Math.max(...gaps), s.typical, s.rms].map((x) => x.toFixed(0))));
    }
    const promoted = compared.filter((a) => a.promoted);
    const afterSplit = compared.filter(
      (a, i) => a.promoted && (compared.slice(0, i).findLast((b) => b.submission === a.submission)?.split ?? false),
    );
    lines.push(
      "",
      `${compared.filter((a) => a.split).length} of ${compared.length} attempts split on the bar`,
      `${afterSplit.length} of ${promoted.length} promotions came on the attempt after a split`,
    );
  }
  return `${lines.join("\n")}\n`;
}

if (import.meta.main) {
  const [path, ...rest] = process.argv.slice(2);
  if (path === undefined || rest.length > 0) {
    console.error("usage: node scripts/dev/pair-spread.ts <results.jsonl>");
    process.exit(2);
  }
  try {
    process.stdout.write(report(readFileSync(path, "utf8")));
  } catch (e) {
    console.error(`pair-spread.ts: ${path}: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
