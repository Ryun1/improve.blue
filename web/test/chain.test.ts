import { test } from "node:test";
import assert from "node:assert/strict";
import { chain, meanRatio, recordAt } from "../src/chain.ts";
import type { Json } from "../src/json.ts";

type O = { [k: string]: Json };
const rec = (at: string, value: Json, ratios: Json[]): O => ({
  at, stage: "promotion", status: "promoted", value, runs: ratios.map((r) => ({ paired_ratio: r })),
});
/** `attempts` oldest first here; the feed lists them newest first. */
const ch = (base: Json, attempts: O[], metric = "speedup"): O => ({ metric, baseline: { value: base }, attempts: [...attempts].reverse() });
const near = (a: number, b: number, by = 1e-9): void => assert.ok(Math.abs(a - b) < by, `${a} vs ${b}`);
const secs = (iso: string): number => Date.parse(iso) / 1000;

test("meanRatio is the mean of every run's ratio, or nothing", () => {
  near(meanRatio({ runs: [{ paired_ratio: 1.02 }, { paired_ratio: 1.04 }] })!, 1.03);
  for (const runs of [[], [{ paired_ratio: null }], [{ paired_ratio: 1.02 }, {}], [{ paired_ratio: 0 }], [{ paired_ratio: -1 }]] as Json[]) {
    assert.equal(meanRatio({ runs }), null, JSON.stringify(runs));
  }
  assert.equal(meanRatio({}), null);
});

test("the chain multiplies each record's gain, whatever its logged value", () => {
  const a = rec("2026-12-02T00:00:00Z", 1.6, [1.5, 1.5]);
  const b = rec("2026-12-03T00:00:00Z", 1.4, [1.02, 1.04]);
  const c = chain(ch(1.0, [a, b]))!;
  assert.equal(c.steps.length, 2);
  near(c.steps[0]!.v, 1.5);
  near(c.steps[1]!.v, 1.545);
  near(c.of.get(b)!.ratio, 1.03);
  near(recordAt(c, secs("2026-12-01T00:00:00Z")), 1);
  near(recordAt(c, secs("2026-12-02T00:00:00Z")), 1.5);
  near(recordAt(c, secs("2026-12-09T00:00:00Z")), 1.545);
});

test("the mldsa44-verify records of 2026-12-30 only improve", () => {
  const pairs = [
    [1.6272389946870038, 1.622048763901112], [1.0394015491077115, 1.0717056095127162], [1.019410267500998, 1.0166429082346744],
    [1.0106503536058642, 1.0102823025979577], [1.0388383180486758, 1.0386651239960347], [1.0181665211507636, 1.0101370738755848],
    [1.0139278139558026, 1.0184825338851922], [1.0172437517697228, 1.0166646985650114], [1.0106199593332057, 1.0225828821572658],
    [1.0154656433122744, 1.0170599509510954], [1.0189747423886395, 1.015669657660787], [1.0207329880853222, 1.022959418445152],
  ];
  const raw = [1.623, 1.624, 1.668, 1.546, 1.596, 1.756, 1.746, 1.774, 1.767, 1.727, 2.031, 2.065];
  const vs = chain(ch(0.9998495, pairs.map((p, i) => rec(`2026-12-${i + 10}T00:00:00Z`, raw[i]!, p))))!.steps.map((s) => s.v);
  assert.equal(vs.length, 12);
  for (let i = 1; i < vs.length; i++) assert.ok(vs[i]! > vs[i - 1]!, `${vs}`);
  near(vs.at(-1)!, 2.0623, 1e-4);
});

test("a minimised chain falls", () => {
  const c = chain(ch(2.0, [rec("2026-12-02T00:00:00Z", 1.9, [0.9, 0.9]), rec("2026-12-03T00:00:00Z", 1.95, [0.95, 0.95])]))!;
  near(c.steps[0]!.v, 1.8);
  near(c.steps[1]!.v, 1.71);
});

test("no chain where it would mislead or cannot be made", () => {
  const a = rec("2026-12-02T00:00:00Z", 1.6, [1.5, 1.5]);
  assert.equal(chain(ch(1.0, [a], "fee_ratio")), null, "another metric");
  assert.equal(chain(ch(1.0, [])), null, "no record");
  assert.equal(chain(ch(null, [a])), null, "no baseline");
  assert.equal(chain(ch(1.0, [a, rec("2026-12-03T00:00:00Z", 1.7, [])])), null, "a record without ratios");
  assert.equal(chain(ch(1e300, [rec("2026-12-02T00:00:00Z", 1, [1e300])])), null, "overflow");
  // Not drawn, so not needed: no value, or a time that does not parse.
  assert.equal(chain(ch(1.0, [a, rec("2026-12-03T00:00:00Z", null, [])]))!.steps.length, 1);
  assert.equal(chain(ch(1.0, [a, rec("never", 1.7, [])]))!.steps.length, 1);
});
