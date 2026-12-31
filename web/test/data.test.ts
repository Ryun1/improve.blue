import { test } from "node:test";
import assert from "node:assert/strict";
import { ada, adaAt, adaCost, adaView, costOf, displayName, displayTitle, isCommit, submissionId } from "../src/data.ts";
import { targetText, valueText } from "../src/num.ts";
import type { Json } from "../src/json.ts";
import { get } from "../src/json.ts";

const j = (x: unknown): Json => x as Json;

test("cost, ada and display name", () => {
  const c = j({ slug: "s", cost: { unit: "lovelace", per: "signature check", was: 643118, now: 184713.6 } });
  assert.deepEqual(costOf(c), [184713.6, 643118]);
  assert.equal(ada(184714), "0.185 ₳");
  assert.equal(ada(643118), "0.643 ₳");
  assert.equal(ada(184713.6), "0.185 ₳");
  assert.equal(ada(499), "0.000499 ₳");
  assert.equal(ada(500), "0.001 ₳");
  assert.equal(ada(123), "0.000123 ₳");
  assert.equal(ada(12), "0.0000120 ₳");
  assert.equal(ada(1), "0.00000100 ₳");
  assert.equal(ada(0.4), "< 0.000001 ₳");
  assert.equal(ada(99.996), "0.000100 ₳");
  assert.equal(ada(499.9999), "0.000500 ₳");
  assert.equal(ada(0), "0.000 ₳");
  assert.equal(ada(NaN), "NaN ₳");
  assert.equal(displayName(j({ slug: "s", display: { name: " " } })), "s");
  assert.equal(displayName(j({ slug: "s", display: { name: "N" } })), "N");
  assert.equal(displayName(j({})), "");
  // The title: the display's, then the README's, then the slug; a blank one is passed over.
  assert.equal(displayTitle(j({ slug: "s", title: "R", display: { title: "D", name: "N" } })), "D");
  assert.equal(displayTitle(j({ slug: "s", title: "R", display: { title: " " } })), "R");
  assert.equal(displayTitle(j({ slug: "s", title: null, display: null })), "s");
  assert.deepEqual(adaCost(c), costOf(c));
  assert.equal(adaCost(j({ cost: { unit: "cycles", now: 1, was: 2 } })), null);
  assert.equal(costOf(j({ cost: null })), null);
  assert.equal(costOf(j({})), null);
  assert.equal(costOf(j({ cost: { now: 0, was: 1 } })), null);
});

test("submission ids and commits", () => {
  assert.equal(submissionId("alice-x"), "alice-x");
  assert.equal(submissionId("baseline"), null);
  assert.equal(submissionId("../x"), null);
  assert.equal(submissionId(5 as unknown as Json), null);
  assert.equal(isCommit("a".repeat(40)), true);
  assert.equal(isCommit("A".repeat(40)), false);
  assert.equal(isCommit("a".repeat(39)), false);
  assert.equal(isCommit("a".repeat(39) + "\n"), false);
});

test("a cost of many things turns every value into ada, lower is better", () => {
  const c = j({
    slug: "w", metric: "cost_ratio", direction: "maximise", min_improvement_bips: 100, to_beat: 1.1241905765188427,
    baseline: { value: 1.0622903978102944, at: "a" }, record: { value: 1.1130599767513296, by: "x" },
    context: { metrics: [{ key: "cost_ratio", label: "Cost ratio" }, { key: "cost", label: "Avoidable cost" }] },
    cost: { unit: "lovelace", per: "1,000 payments", was: 8551078, now: 7682495 },
    attempts: [{ status: "promoted", value: 1.1130599767513296 }, { status: "rejected", value: null }],
  });
  const v = adaView(c);
  const at = (...p: (string | number)[]): string => valueText(v, get(v, ...p) as number | null);
  assert.deepEqual([at("baseline", "value"), at("record", "value"), at("attempts", 0, "value"), at("attempts", 1, "value")], ["8.050 ₳", "7.682 ₳", "7.682 ₳", "–"]);
  assert.deepEqual([get(v, "attempts", 0, "score"), get(v, "score_to_beat"), get(v, "record", "by")], ["1.1131", "≥ 1.1242", "x"]);
  // The bar as printed still clears the bar, and the runs are still told to beat the score.
  assert.equal(targetText(v), "≤ 7.606 ₳");
  assert.ok(adaAt(c, 1.1241905765188427)! >= 7.606);
  // One thing ("signature check"), another unit or a minimised score: as it is.
  for (const over of [{ cost: { unit: "lovelace", per: "signature check", was: 1, now: 1 } }, { cost: { unit: "steps", per: "2 runs", was: 1, now: 1 } }, { cost: null }, { direction: "minimise" }]) {
    const o = j({ ...(c as object), ...over });
    assert.equal(adaView(o), o);
  }
});
