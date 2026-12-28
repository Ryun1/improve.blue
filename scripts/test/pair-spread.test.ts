// Tests for scripts/dev/pair-spread.ts. Run: node --test "scripts/test/*.test.ts" (CI's lint job).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { attempts, median, pairs, perRun, report } from "../dev/pair-spread.ts";

const A = "Intel(R) Xeon(R) 6975P-C";
const B = "AMD EPYC 9V74 80-Core Processor";
const SPLIT = "independent runs disagree on clearing the bar 0.01: candidate/record [Some(1.004), Some(1.017)]";

type Run = [cpu: string, ratio: number | null, status?: string];
function entry(submission: string, status: string, runs: Run[], over: object = {}): string {
  return JSON.stringify({
    stage: "promotion",
    submission,
    status,
    reason: "",
    runs: runs.map(([cpu, ratio, s]) => ({
      status: s ?? "valid",
      host_policy: { cpu_model: cpu },
      paired: ratio === null ? null : { ratio, submission: "rec", value: 1 },
    })),
    ...over,
  });
}
const file = (...lines: string[]): string => lines.map((l) => `${l}\n`).join("");

test("only promotion attempts with every run valid and paired are compared", () => {
  const text = file(
    entry("baseline", "baseline", [[A, null], [B, null]], { stage: "baseline" }),
    entry("a-1", "valid_claim_better", [[A, 1.5]], { stage: "pr" }),
    entry("a-1", "promoted", [[A, 1.02], [B, 1.03]]),
    entry("a-2", "infra_failed", [[A, 1.02], [B, 0.98, "infra_failed"]]), // an unstable run's ratio is no measurement
    entry("a-3", "infra_failed", [[A, 1.02], [B, null]]),
  );
  const r = attempts(text);
  assert.deepEqual(r.compared.map((a) => a.submission), ["a-1"]);
  assert.equal(r.left, 2);
});

test("the gap is in bips of the ratio, and the CPU pair does not depend on the order of the runs", () => {
  const p = pairs(attempts(file(
    entry("a-1", "promoted", [[A, 1.02], [B, 1.03]]),
    entry("a-2", "promoted", [[B, 1.05], [A, 1.02]]),
    entry("a-3", "promoted", [[A, 1.011], [A, 1.0115]]),
  )).compared);
  assert.deepEqual(p.map((x) => Math.round(x.gap)), [100, 300, 5]);
  assert.deepEqual(p[0]?.cpus, p[1]?.cpus);
  assert.deepEqual(p.map((x) => x.cpus[0] === x.cpus[1]), [false, false, true]);
});

test("an attempt of more than two runs gives every pair of them", () => {
  const p = pairs(attempts(file(entry("a-1", "promoted", [[A, 1.01], [B, 1.02], [A, 1.04]]))).compared);
  assert.deepEqual(p.map((x) => Math.round(x.gap)), [100, 300, 200]);
});

test("median and the spread of one run", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.throws(() => median([]), /no values/);
  // Two runs of standard deviation s differ by one of s*sqrt(2), whose median size is 0.954 s.
  const r = perRun([30, 40]);
  assert.equal(r.rms.toFixed(1), "25.0");
  assert.equal(r.typical.toFixed(1), "36.7");
});

test("the report counts splits and the promotions that came right after one", () => {
  const text = file(
    entry("a-1", "infra_failed", [[B, 1.004], [A, 1.017]], { reason: SPLIT }),
    entry("a-1", "promoted", [[A, 1.019], [A, 1.018]]),
    entry("a-2", "promoted", [[A, 1.02], [B, 1.02]]),
    entry("a-3", "infra_failed", [[B, 1.0], [A, 1.02]], { reason: SPLIT }),
    entry("a-3", "valid_not_promoted", [[A, 1.0], [B, 1.001]]),
  );
  const out = report(text);
  assert.match(out, /5 attempts compared, 0 left out/);
  assert.match(out, /2 of 5 attempts split on the bar/);
  assert.match(out, /1 of 2 promotions came on the attempt after a split/);
  assert.match(out, /same CPU model +1 +10 +10/);
  assert.match(out, /different CPU models +4 +70 +200/);
});

test("a file with nothing to compare says so", () => {
  assert.match(report(file(entry("a-1", "promoted", [[A, null], [B, null]]))), /0 attempts compared, 1 left out/);
  assert.match(report(""), /0 attempts compared, 0 left out/);
});

test("a malformed file is refused, with the line", () => {
  assert.throws(() => attempts("{}\nnot json\n"), /line 2: not JSON/);
  assert.throws(() => attempts(file(entry("a-1", "promoted", [["\u001b[31mred", 1.0], [B, 1.0]]))), /line 1: .*cpu_model/);
  assert.throws(() => attempts(file(entry("a-1", "promoted", [[A, -1], [B, 1.0]]))), /line 1: .*ratio/);
  assert.throws(() => attempts(file(entry("../x", "promoted", [[A, 1], [B, 1.0]]))), /line 1: .*submission/);
});

test("the command reads the recorded results of mldsa44-verify", () => {
  const tool = new URL("../dev/pair-spread.ts", import.meta.url).pathname;
  const results = new URL("../../challenges/mldsa44-verify/results.jsonl", import.meta.url).pathname;
  const run = (...args: string[]) => spawnSync(process.execPath, [tool, ...args], { encoding: "utf8" });
  const ok = run(results);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout, report(readFileSync(results, "utf8")));
  assert.equal(run().status, 2);
  assert.equal(run("no/such/file").status, 1);
});
