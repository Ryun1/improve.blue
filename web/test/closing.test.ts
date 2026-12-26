import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { challengeBrief } from "../src/brief.ts";
import { challengePage } from "../src/challenge.ts";
import { loadClosings, parseClosing } from "../src/closing.ts";
import { loadSiteConfig } from "../src/config.ts";
import { droppedAttrs, htmlStr } from "../src/html.ts";
import { hub } from "../src/hub.ts";
import type { Json } from "../src/json.ts";

const ROOT = new URL("../../challenges", import.meta.url).pathname;
const cfg = loadSiteConfig(new URL("../../site.toml", import.meta.url).pathname);
const HASH = "ab".repeat(32);

const TOML = `closed = "2026-12-21"
result = "It got <b>cheaper</b>."
why = "Quiet."
[demo]
ran = "al-one"
summary = "We ran it."
refused = "a flipped bit"
[[tx]]
step = "spend"
label = "First spend"
[[next]]
title = "Build on it"
text = "Go on."
url = "https://example.org/x"
link = "Start here"
`;
const step = { step: "spend", status: "confirmed", txHash: HASH, fee: "404284", bytes: 3042, scripts: [{ declared: { mem: 1_000_000, cpu: 400_000_000 } }, { declared: { mem: 650_000, cpu: 100_000_000 } }] };
const evidence = (s: object = step): string => JSON.stringify({ steps: [{ step: "lock", status: "confirmed" }, s, { step: "later", status: "pending" }], refusals: [{}, {}] });

const c = (record: string, state = "closed"): Json => ({
  slug: "x", state, page: "x/index.html", title: "X", direction: "maximise", metric: "m", min_improvement_bips: 100, submission_mode: "patch",
  baseline: { value: 1, at: "2026-12-05T11:00:00Z" }, record: { value: 2, by: "al", at: "2026-12-07T00:00:00Z", submission: record, status: "promoted" },
  attempts: [
    { at: "2026-12-07T00:00:00Z", stage: "promotion", status: "promoted", by: "al", submission: record, value: 2 },
    { at: "2026-12-07T00:00:00Z", stage: "pr", status: "valid_claim_better", by: "al", submission: record, value: 2 },
    { at: "2026-12-05T11:00:00Z", stage: "baseline", status: "baseline", by: "baseline", submission: "baseline", value: 1 },
  ],
  budget: [{ key: "cpu_max", label: "Compute", limit: 10_000_000_000 }, { key: "mem_max", label: "Memory", limit: 16_500_000 }],
});
const page = (record: string): string =>
  htmlStr(challengePage(c(record), null, cfg, "2026-12-22T00:00:00Z", "https://improve.blue", null, [], parseClosing(TOML, evidence())));

test("a closing takes its numbers from the evidence", () => {
  const { demo } = parseClosing(TOML, evidence());
  assert.deepEqual(demo.txs, [{ label: "First spend", hash: HASH, fee: 404284, bytes: 3042, mem: 1_650_000, cpu: 500_000_000 }]);
  assert.equal(demo.confirmed, 2);
  assert.equal(demo.refused, 2);
});

test("a closing that does not check is refused", () => {
  const bad = (from: string, to: string, why: RegExp): void => {
    assert.ok(TOML.includes(from), from);
    assert.throws(() => parseClosing(TOML.replace(from, to), evidence()), why);
  };
  bad("2026-12-21", "2026-02-30", /not a date/);
  bad('why = "Quiet."', "", /`why` is missing/);
  bad('why = "Quiet."', 'why = "Quiet."\nwat = "?"', /unknown key `wat`/);
  bad('ran = "al-one"', 'ran = "../x"', /not a submission id/);
  bad('step = "spend"', 'step = "later"', /no confirmed step "later"/);
  bad("https://example.org/x", "http://example.org/x", /not an https link/);
  assert.throws(() => parseClosing(TOML, evidence({ ...step, txHash: "x" })), /txHash/);
  assert.throws(() => parseClosing(TOML, evidence({ ...step, fee: "-1" })), /fee/);
  assert.throws(() => parseClosing(TOML, "{"), /preview\.json/);
});

test("the page shows the results, then how to pick up the work, and no Enter", () => {
  droppedAttrs();
  const h = page("al-one");
  assert.equal(droppedAttrs(), 0);
  const at = ['id="hero"', 'href="#results"', 'href="#next"', '<section id="results">', '<section id="next">', 'id="records"'].map((s) => {
    const i = h.indexOf(s);
    assert.ok(i >= 0, s);
    return i;
  });
  assert.deepEqual(at, [...at].sort((a, b) => a - b));
  assert.ok(!h.includes('id="enter"'));
  assert.ok(h.includes("It ran from 5 December to 21 December 2026: 1 person, 1 entry, 1 record."));
  assert.ok(h.includes("5% of compute, 10% of memory") && h.includes("3042 bytes") && h.includes("0.404 tADA"));
  assert.ok(h.includes(`https://preview.cardanoscan.io/transaction/${HASH}`));
  assert.ok(h.includes("&lt;b&gt;cheaper") && !h.includes("<b>cheaper"));
  assert.ok(!h.includes("an earlier record"));
});

test("a demo of an earlier record says so", () => {
  assert.ok(page("al-two").includes("<code>al-one</code>, an earlier record."));
});

test("the home page puts closed challenges with results in a window of their own", () => {
  const data: Json = { challenges: [c("al-one"), { ...(c("al-one", "open") as object), slug: "y", title: "Y" }], upcoming: [] };
  const h = htmlStr(hub(data, cfg, new Set(["x"])));
  const [open, closed, ...rest] = h.slice(h.indexOf('id="challenges"')).split('<section class="win" id="closed"');
  assert.ok(closed !== undefined && rest.length === 0, h);
  assert.ok(closed.includes("Closed challenges</span>"));
  assert.ok(open.includes("Open the challenge →") && !open.includes("See the results →"));
  assert.ok(closed.includes("See the results →") && !closed.includes("Open the challenge →"));
  // the invitation to propose one stays with the open challenges
  assert.ok(open.includes("Propose a challenge") && !closed.includes("Propose a challenge"));
  // with none closed there is no empty window
  const none = htmlStr(hub(data, cfg));
  assert.ok(!none.includes('id="closed"') && !none.includes("See the results →"));
});

test("the brief says how to pick up the work", () => {
  const b = challengeBrief(c("al-one"), cfg, "https://improve.blue", parseClosing(TOML, evidence()));
  assert.ok(b.includes("## Pick up the work") && b.includes("cb work x --from record") && b.includes("https://example.org/x"));
});

test("loadClosings skips one that fails and reads outcomes/ beside the root", () => {
  const dir = mkdtempSync(join(tmpdir(), "web-closing-"));
  for (const s of ["good", "bare"]) {
    mkdirSync(join(dir, "challenges", s), { recursive: true });
    writeFileSync(join(dir, "challenges", s, "closing.toml"), TOML);
  }
  mkdirSync(join(dir, "outcomes/good/results"), { recursive: true });
  writeFileSync(join(dir, "outcomes/good/results/preview.json"), evidence());
  assert.deepEqual([...loadClosings(join(dir, "challenges"), ["good", "bare", "none"]).keys()], ["good"]);
});

// The site leaves out a closing.toml that does not check, with only a warning: this is what fails.
test("this repository's closing files check, and every closed challenge has one", () => {
  const slugs = readdirSync(ROOT).filter((s) => existsSync(join(ROOT, s, "challenge.toml")));
  const closed = slugs.filter((s) => /^status *= *"closed"/m.test(readFileSync(join(ROOT, s, "challenge.toml"), "utf8")));
  const files = slugs.filter((s) => existsSync(join(ROOT, s, "closing.toml")));
  assert.deepEqual([...loadClosings(ROOT, slugs).keys()], files);
  assert.deepEqual(closed.filter((s) => !files.includes(s)), []);
});
