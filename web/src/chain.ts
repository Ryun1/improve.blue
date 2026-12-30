// The chained record of a CPU-timed challenge (metric `speedup`), for its chart.
//
// A record there is decided by candidate/record, timed in the same run. The logged `value` is the
// candidate's speedup over the reference in that run, and it moves by 10% or more with the CI
// machine, so a better record is often logged lower than the one it beat. The chain shows what was
// judged: the baseline times each record's gain over the record before it.
import { arr, finite, get, strOf, type Json } from "./json.ts";
import { epoch } from "./num.ts";

/** One record on the chain: its time, its chained value, and the mean ratio that made it. */
export type Step = { t: number; v: number; ratio: number };

export type Chain = {
  base: number;
  /** Each drawn record, oldest first. Never empty. */
  steps: Step[];
  /** The step of each drawn record, by its entry in `attempts`. */
  of: Map<Json, Step>;
};

/** The mean of an attempt's `runs[].paired_ratio`, as cb's decision takes it; null unless it has
 * a run and every run's ratio is finite and above 0. */
export function meanRatio(a: Json): number | null {
  const runs = arr(get(a, "runs"));
  let total = 0;
  for (const r of runs) {
    const x = finite(get(r, "paired_ratio"));
    if (x === null || !(x > 0)) return null;
    total += x;
  }
  return runs.length > 0 && Number.isFinite(total) ? total / runs.length : null;
}

/** The chain of `c`'s records; null for another metric (a deterministic score is drawn as
 * measured), without a baseline or a record, or when any drawn record has no ratio: chained and
 * measured values never share a picture. */
export function chain(c: Json): Chain | null {
  const base = finite(get(c, "baseline", "value"));
  if (get(c, "metric") !== "speedup" || base === null) return null;
  const recs: { a: Json; t: number }[] = [];
  for (const a of arr(get(c, "attempts")).toReversed()) {
    const t = epoch(strOf(get(a, "at")));
    if (get(a, "status") === "promoted" && finite(get(a, "value")) !== null && t !== null) recs.push({ a, t });
  }
  if (recs.length === 0) return null;
  recs.sort((x, y) => x.t - y.t);
  const steps: Step[] = [];
  const of = new Map<Json, Step>();
  let v = base;
  for (const { a, t } of recs) {
    const ratio = meanRatio(a);
    if (ratio === null) return null;
    v *= ratio;
    if (!Number.isFinite(v)) return null;
    const step = { t, v, ratio };
    steps.push(step);
    of.set(a, step);
  }
  return { base, steps, of };
}

/** The chained record standing at time `t`: the baseline before the first record. */
export function recordAt(ch: Chain, t: number): number {
  return ch.steps.findLast((s) => s.t <= t)?.v ?? ch.base;
}
