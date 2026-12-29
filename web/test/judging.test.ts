import { test } from "node:test";
import assert from "node:assert/strict";
import { FIXED_INPUTS, FRESH_SEEDS, PAIRING, PAIRING_FIXED, cautions, facts, gateRules, pairing, steps } from "../src/judging.ts";
import type { Json } from "../src/json.ts";

const ch = (salted: boolean): Json => ({
  slug: "z", submission_mode: "patch", max_bytes: 64, max_patch_bytes: 32,
  judging: { statistic: "s", pairing: "p", runner: "r", salted_inputs: salted },
  context: { cautions: ["", "Only one check.", "  "] },
});
const words = (f: [string, { __html: string }][]): string[] => f.map(([k, v]) => `${k}: ${v.__html}`);

test("steps, rules and facts", () => {
  const c = ch(false);
  const s = steps(c);
  assert.ok(s.includes("It becomes the record only if both runs clear the bar."));
  assert.ok(s.includes(FIXED_INPUTS) && !s.includes(FRESH_SEEDS));
  assert.ok(s.includes("A patch rejected on main is removed."));
  const g = gateRules(c);
  assert.ok(g[0]!.includes("`challenges/z/submissions/<id>.patch`"));
  assert.ok(g.some((r) => r.includes("at most 32 bytes")));
  assert.ok(g.some((r) => r.includes("at most 64 bytes")));
  // The source policy is a rule of the challenges that have one, and only theirs.
  assert.ok(!g.some((r) => r.includes("source policy")));
  const h = gateRules({ ...(c as object), haskell_policy: true } as Json);
  assert.ok(h[5]!.startsWith("The header names"));
  assert.deepEqual(h.splice(6, 1), ["The patched tree passes the Haskell source policy."]);
  assert.deepEqual(h, g);
  const f = words(facts(c));
  assert.ok(f.includes(`Pairing: ${PAIRING_FIXED}`));
  assert.ok(!f.includes("Pairing: p"));
  assert.ok(f.includes("Inputs: Fixed"));
  assert.ok(f.some((x) => x.startsWith("Large jumps: ")));
});

test("salted inputs, and a challenge that says little", () => {
  const c = ch(true);
  const s = steps(c);
  assert.ok(s.includes(FRESH_SEEDS) && !s.includes(FIXED_INPUTS));
  assert.ok(s.some((x) => x.includes("two independent runs with fresh seeds")));
  const f = words(facts(c));
  assert.ok(f.includes(`Pairing: ${PAIRING}`));
  assert.ok(f.includes("Inputs: Salted per run"));
  const quiet = { ...(c as object), judging: {} } as Json;
  assert.equal(pairing(quiet), PAIRING);
  assert.ok(!words(facts(quiet)).some((x) => x.startsWith("Inputs")));
  assert.ok(gateRules({ slug: "z" }).some((r) => r.includes("at most the cap")));
});

test("cautions leave out blank lines", () => {
  assert.deepEqual(cautions(ch(true)), ["Only one check."]);
  assert.deepEqual(cautions({}), []);
});

test("the statistic and runner are text", () => {
  const c = ch(true) as { judging: { runner: string } };
  c.judging.runner = "<script>x</script>";
  const f = words(facts(c as unknown as Json));
  assert.ok(f.some((x) => x.includes("&lt;script&gt;")));
  assert.ok(!f.some((x) => x.includes("<script")));
});
