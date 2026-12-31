// The page-side helpers of cb 0.6.3 pages/data.rs: names, costs and submission ids. (The
// build-side half of data.rs reads results.jsonl and candidates, which web/ never does.)
import { isId } from "./config.ts";
import { arr, get, set, strOf, type Json } from "./json.ts";
import { targetText, valueByBar } from "./num.ts";
import { rustExp, rustFixed } from "./rustfmt.ts";
import { rustTrim } from "./text.ts";

/** A positive finite number, else null. */
function positive(v: Json): number | null {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

/** A challenge's cost `[now, was]` from its `cost`, when it has one with both. */
export function costOf(c: Json): [number, number] | null {
  const now = positive(get(c, "cost", "now"));
  const was = positive(get(c, "cost", "was"));
  return now !== null && was !== null ? [now, was] : null;
}

/** `costOf` for a `[cost]` in lovelace, the only unit the site shows in ada. */
export function adaCost(c: Json): [number, number] | null {
  return get(c, "cost", "unit") === "lovelace" ? costOf(c) : null;
}

/** What a score of `v` costs in ada, by `c`'s `[cost]` in lovelace; else null. */
export function adaAt(c: Json, v: Json): number | null {
  const one = get(c, "cost", "unit") === "lovelace" ? positive(get(c, "cost", "was")) : null;
  const s = positive(v);
  return one === null || s === null ? null : one / s / 1e6;
}

/** `c` as its pages show it. When its `[cost]` is in lovelace and `per` starts with a number ("1,000
 * payments"), the score says little by itself, so every value becomes ada: the cost at a score of 1
 * (`cost.was`) divided by the score, where lower is better. `in_ada` marks it, `per` is the unit,
 * `what` says which cost it is, `score_to_beat` and each attempt's `score` keep the score's own text, and the metric is named by
 * the label of the metric `cost`. Any other challenge is returned as it is. The feeds, the briefs
 * and the judge use the score: give them `c`, never this. */
export function adaView(c: Json): Json {
  const per = set(get(c, "cost", "per"));
  if (per === null || adaAt(c, 1) === null || !/^[0-9]/.test(per) || get(c, "direction") !== "maximise") return c;
  const fields = (v: Json): { [k: string]: Json } => (typeof v === "object" && v !== null && !Array.isArray(v) ? v : {});
  const inAda = (v: Json): Json => adaAt(c, v);
  const valued = (v: Json): Json => (v === null ? null : { ...fields(v), value: inAda(get(v, "value")) });
  const metrics = arr(get(c, "context", "metrics"));
  const what = set(get(metrics.find((m) => get(m, "key") === "cost") ?? null, "label")) ?? "Cost";
  return {
    ...fields(c),
    in_ada: true,
    per,
    what,
    cost: null,
    direction: "minimise",
    score_to_beat: targetText(c),
    to_beat: inAda(get(c, "to_beat")),
    baseline: valued(get(c, "baseline")),
    record: valued(get(c, "record")),
    targets: arr(get(c, "targets")).map(valued),
    attempts: arr(get(c, "attempts")).map((a) => ({ ...fields(valued(a)), score: valueByBar(c, positive(get(a, "value"))) })),
    context: { ...fields(get(c, "context")), metrics: [{ key: get(c, "metric"), label: `${what} per ${per}` }] },
  };
}

/** The challenge's name: `display.name` when it is not blank, else its slug. */
export function displayName(c: Json): string {
  for (const v of [get(c, "display", "name"), get(c, "slug")]) {
    if (typeof v === "string" && rustTrim(v) !== "") return v;
  }
  return "";
}

/** The challenge's title: `display.title`, else its `title` (cb's, null for a README without
 * one), else its slug; a blank one is passed over. */
export function displayTitle(c: Json): string {
  return set(get(c, "display", "title")) ?? set(get(c, "title")) ?? strOf(get(c, "slug"));
}

/** Lovelace as ada: three decimals unless that rounds a cost above zero to `0.000`; then three
 * significant figures; below one lovelace, `< 0.000001 ₳`. */
export function ada(lovelace: number): string {
  const v = lovelace / 1e6;
  const three = rustFixed(v, 3);
  if (three !== "0.000" || Number.isNaN(v) || v <= 0) return `${three} ₳`;
  if (lovelace < 1) return "< 0.000001 ₳";
  const r = Number(rustExp(v, 2));
  const d = Math.min(Math.max(2 - Math.floor(Math.log10(r)), 3), 8);
  return `${rustFixed(v, d)} ₳`;
}

/** A submission id from results.jsonl that may name something: well-formed, not `baseline`. */
export function submissionId(v: Json): string | null {
  const s = typeof v === "string" ? v : null;
  return s !== null && isId(s) && s !== "baseline" ? s : null;
}

/** Exactly 40 lower-case hex characters: a full git object id. */
export function isCommit(s: string): boolean {
  return /^[0-9a-f]{40}$/.test(s);
}
