import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { challengeBrief } from "../src/brief.ts";
import { challengePage } from "../src/challenge.ts";
import { loadClosings, parseClosing, type Closing, type Demo } from "../src/closing.ts";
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
const evidence = (s: object = step, net: object = { network: "preview", magic: 2 }): string =>
  JSON.stringify({ ...net, steps: [{ step: "lock", status: "confirmed" }, s, { step: "later", status: "pending" }], refusals: [{}, {}] });
const PREPROD = evidence(step, { network: "preprod", magic: 1 });
/** A `read` that finds only the files given. */
const only = (files: { [name: string]: string }) => (name: string): string | null => files[name] ?? null;

/** A closing whose evidence is `ev`, whatever file it asks for. */
const parse = (toml: string, ev: string): Closing => parseClosing(toml, (name) => (name === "preprod.json" ? null : ev));
const demoOf = (cl: Closing): Demo => {
  assert.ok(cl.evidence.kind === "demo");
  return cl.evidence.demo;
};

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
  htmlStr(challengePage(c(record), null, cfg, "2026-12-22T00:00:00Z", "https://improve.blue", null, [], parse(TOML, evidence())));

test("a closing takes its numbers from the evidence", () => {
  const demo = demoOf(parse(TOML, evidence()));
  assert.deepEqual(demo.txs, [{ label: "First spend", hash: HASH, fee: 404284, bytes: 3042, mem: 1_650_000, cpu: 500_000_000 }]);
  assert.equal(demo.confirmed, 2);
  assert.equal(demo.refused, 2);
});

test("a closing that does not check is refused", () => {
  const bad = (from: string, to: string, why: RegExp): void => {
    assert.ok(TOML.includes(from), from);
    assert.throws(() => parse(TOML.replace(from, to), evidence()), why);
  };
  bad("2026-12-21", "2026-02-30", /not a date/);
  bad('why = "Quiet."', "", /`why` is missing/);
  bad('why = "Quiet."', 'why = "Quiet."\nwat = "?"', /unknown key `wat`/);
  bad('ran = "al-one"', 'ran = "../x"', /not a submission id/);
  bad('step = "spend"', 'step = "later"', /no confirmed step "later"/);
  bad("https://example.org/x", "http://example.org/x", /not an https link/);
  assert.throws(() => parse(TOML, evidence({ ...step, txHash: "x" })), /txHash/);
  assert.throws(() => parse(TOML, evidence({ ...step, fee: "-1" })), /fee/);
  assert.throws(() => parse(TOML, "{"), /preview\.json/);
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
  const b = challengeBrief(c("al-one"), cfg, "https://improve.blue", parse(TOML, evidence()));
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
  mkdirSync(join(dir, "outcomes/bare/results"), { recursive: true });
  writeFileSync(join(dir, "outcomes/bare/results/preview.json"), "{");
  assert.deepEqual([...loadClosings(join(dir, "challenges"), ["good", "bare", "none"]).keys()], ["good"]);
});

const BENCH_TOML = `closed = "2026-12-31"
result = "It is <b>cheaper</b>."
why = "Quiet."
[bench]
ran = "al-one"
summary = "We <i>compared</i> the two."
note = "The builtin price is a <u>projection</u>."
[[row]]
label = "Script <size>"
[[row]]
label = "Memory"
[[row]]
label = "Steps"
[[row]]
label = "Fee"
[[next]]
title = "Build on it"
text = "Go on."
`;
const ROWS = [
  { label: "Fee", onchain: 1_234_567, builtin: 6000, unit: "lovelace" },
  { label: "Script <size>", onchain: 12_345, builtin: 64, unit: "bytes" },
  { label: "Memory", onchain: 9_876_543, builtin: 1400, unit: "mem" },
  { label: "Steps", onchain: 8_765_432_100, builtin: 250_000_000, unit: "steps" },
  { label: "Not shown", onchain: 777_777, builtin: 1, unit: "steps" },
];
const BENCH = { ran: "al-one", rows: ROWS, timings: [{}], agree: { accept: 400, refuse: 34 }, run: "https://example.org/run/1", commit: "cd".repeat(20) };
const bench = (over: object = {}): string => JSON.stringify({ ...BENCH, ...over });
const benchPage = (record: string, ev = bench()): string =>
  htmlStr(challengePage(c(record), null, cfg, "2026-12-31T00:00:00Z", "https://improve.blue", null, [], parse(BENCH_TOML, ev)));

test("a bench page takes its numbers from the evidence, in the order of closing.toml", () => {
  droppedAttrs();
  const h = benchPage("al-one");
  assert.equal(droppedAttrs(), 0);
  const results = h.slice(h.indexOf('<section id="results">'), h.indexOf('<section id="next">'));
  for (const s of ["On chain today", "With the builtin (projected)", "12,345 bytes", "64 bytes", "9,876,543 units", "1,400 units",
    "8,765,432,100 steps", "250,000,000 steps", "1.235 ₳", "0.006 ₳", "400", "34", "https://example.org/run/1", "cdcdcdcd"]) {
    assert.ok(results.includes(s), s);
  }
  const at = ["Script &lt;size&gt;", "Memory", "Steps", "Fee"].map((l) => results.indexOf(`>${l}</th>`));
  assert.ok(at.every((i) => i >= 0), results);
  assert.deepEqual(at, [...at].sort((a, b) => a - b));
  assert.ok(!results.includes("Not shown") && !results.includes("777,777"));
  assert.ok(results.includes("Both versions accepted the same 400 saved cases and refused the same 34."));
  // `run` and `commit` set the price; the run made no comparison.
  assert.ok(results.includes(">The run whose timing set the builtin&#39;s price</a>, at commit <code>cdcdcdcd</code>."), results);
  assert.ok(!results.includes("testnet") && !results.includes("real network") && !results.includes("an earlier record"));
  assert.ok(!h.includes('id="enter"'));
});

test("the note is always shown, right after the table", () => {
  const h = benchPage("al-one");
  assert.ok(h.includes('</table><p class="note">The builtin price is a &lt;u&gt;projection&lt;/u&gt;.</p>'), h);
  assert.ok(!h.includes("<details"));
  assert.throws(() => parse(BENCH_TOML.replace(/^note = .*$/m, ""), bench()), /`note` is missing/);
});

test("the page itself says no network has the builtin, whatever the note says", () => {
  const h = benchPage("al-one");
  assert.ok(!BENCH_TOML.includes("No Cardano network"));
  assert.ok(h.includes("<caption>The same check, both ways. No Cardano network has this builtin.</caption>"), h);
});

test("the bench table separates thousands from 1,000 up", () => {
  const rows = ROWS.map((r) => (r.label === "Memory" ? { ...r, onchain: 2500, builtin: 999 } : r.label === "Script <size>" ? { ...r, onchain: 2048, builtin: 1000 } : r));
  const h = benchPage("al-one", bench({ rows }));
  for (const s of [">2,500 units<", ">999 units<", ">2,048 bytes (2 KiB)<", ">1,000 bytes<"]) assert.ok(h.includes(s), s);
});

test("a bench page escapes every field", () => {
  const h = benchPage("al-one");
  for (const bad of ["<b>", "<i>", "<u>", "<size>"]) assert.ok(!h.includes(bad), bad);
  for (const good of ["&lt;b&gt;cheaper", "&lt;i&gt;compared", "&lt;u&gt;projection", "Script &lt;size&gt;"]) assert.ok(h.includes(good), good);
});

test("a comparison of an earlier record says so", () => {
  assert.ok(benchPage("al-two").includes("<code>al-one</code>, an earlier record."));
});

test("a closing has exactly one of [demo] and [bench]", () => {
  const either = /either \[demo\] with \[\[tx\]\] or \[bench\] with \[\[row\]\]/;
  const both = BENCH_TOML + `[demo]\nran = "al-one"\nsummary = "s"\nrefused = "r"\n[[tx]]\nstep = "spend"\nlabel = "l"\n`;
  assert.throws(() => parse(both, bench()), either);
  assert.throws(() => parse(BENCH_TOML + `[[tx]]\nstep = "spend"\nlabel = "l"\n`, bench()), either);
  assert.throws(() => parse(TOML + `[[row]]\nlabel = "Fee"\n`, evidence()), either);
  assert.throws(() => parse('closed = "2026-12-31"\nresult = "r"\nwhy = "w"\n[[next]]\ntitle = "t"\ntext = "x"\n', bench()), either);
});

test("a bench closing that does not check is refused", () => {
  const bad = (from: string | RegExp, to: string, why: RegExp): void => {
    const t = BENCH_TOML.replace(from, to);
    assert.notEqual(t, BENCH_TOML, String(from));
    assert.throws(() => parse(t, bench()), why);
  };
  bad('label = "Memory"', 'label = "Memroy"', /no row "Memroy" in bench\.json/);
  bad('label = "Memory"', 'label = "Fee"', /"Fee" is named twice/);
  bad('label = "Memory"', 'label = "Memory"\nonchain = 1', /unknown key `onchain`/);
  bad('ran = "al-one"', 'ran = "../x"', /not a submission id/);
  bad(/\[\[row\]\][^]*(?=\[\[next\]\])/, "", /no \[\[row\]\]/);
  bad("[[next]]", '[[row]]\nlabel = "Not shown"\n'.repeat(5) + "[[next]]", /over 8 \[\[row\]\]/);

  const badEv = (over: object, why: RegExp): void => {
    assert.throws(() => parse(BENCH_TOML, bench(over)), why);
  };
  const row = (over: object): object => ({ rows: ROWS.map((r) => (r.label === "Memory" ? { ...r, ...over } : r)) });
  badEv({ ran: "al-two" }, /`ran` is "al-one" but bench\.json says "al-two"/);
  badEv(row({ onchain: "1400" }), /Memory: onchain/);
  badEv(row({ builtin: 0 }), /Memory: builtin/);
  badEv(row({ builtin: 1.5 }), /Memory: builtin/);
  badEv(row({ unit: "ada" }), /Memory: unknown unit/);
  badEv({ rows: [...ROWS, ROWS[0]] }, /two rows "Fee"/);
  badEv({ agree: { accept: 400 } }, /agree/);
  badEv({ agree: { accept: -1, refuse: 34 } }, /agree/);
  badEv({ run: "http://example.org" }, /`run`/);
  badEv({ commit: "abc" }, /`commit`/);
  assert.throws(() => parse(BENCH_TOML, "{"), /bench\.json/);
});

test("the brief of a bench closing carries the note", () => {
  const b = challengeBrief(c("al-one"), cfg, "https://improve.blue", parse(BENCH_TOML, bench()));
  assert.ok(b.includes("We <i>compared</i> the two. The builtin price is a <u>projection</u>."), b);
  assert.ok(b.includes("The comparison ran `al-one`") && b.includes("outcomes/x/") && b.includes("## Pick up the work"), b);
  assert.ok(!b.includes("demo"), b);
});

test("loadClosings reads bench.json for a [bench] closing", () => {
  const dir = mkdtempSync(join(tmpdir(), "web-closing-bench-"));
  for (const s of ["good", "wrong"]) {
    mkdirSync(join(dir, "challenges", s), { recursive: true });
    writeFileSync(join(dir, "challenges", s, "closing.toml"), BENCH_TOML);
    mkdirSync(join(dir, "outcomes", s, "results"), { recursive: true });
    writeFileSync(join(dir, "outcomes", s, "results", s === "good" ? "bench.json" : "preview.json"), bench());
  }
  assert.deepEqual([...loadClosings(join(dir, "challenges"), ["good", "wrong"]).keys()], ["good"]);
});

test("a preprod demo links the preprod explorer", () => {
  const cl = parseClosing(TOML, only({ "preprod.json": PREPROD }));
  assert.equal(demoOf(cl).network, "preprod");
  const h = htmlStr(challengePage(c("al-one"), null, cfg, "2026-12-22T00:00:00Z", "https://improve.blue", null, [], cl));
  assert.ok(h.includes(`href="https://preprod.cardanoscan.io/transaction/${HASH}"`), h);
  assert.ok(!h.includes("preview"), h);
  assert.equal(demoOf(parse(TOML, evidence())).network, "preview");
  assert.ok(page("al-one").includes(`href="https://preview.cardanoscan.io/transaction/${HASH}"`) && !page("al-one").includes("preprod"));
});

/** Each way the evidence of a demo can fail to say which network it ran on. */
const NETWORK_FAULTS: [{ [name: string]: string }, RegExp][] = [
  [{ "preview.json": evidence(), "preprod.json": PREPROD }, /both preview\.json and preprod\.json are there/],
  [{}, /neither preview\.json nor preprod\.json is there/],
  [{ "preview.json": PREPROD }, /preview\.json: .*network "preview" and magic 2, not "preprod" and 1/],
  [{ "preprod.json": evidence() }, /preprod\.json: .*network "preprod" and magic 1, not "preview" and 2/],
  [{ "preprod.json": evidence(step, { network: "preprod", magic: 2 }) }, /not "preprod" and 2/],
  [{ "preview.json": evidence(step, { network: "preprod", magic: 2 }) }, /not "preprod" and 2/],
  [{ "preprod.json": evidence(step, { network: "preprod", magic: "1" }) }, /not "preprod" and "1"/],
  [{ "preview.json": evidence(step, {}) }, /not null and null/],
];

test("a demo's evidence must say one network, the one of its file name", () => {
  for (const [files, why] of NETWORK_FAULTS) assert.throws(() => parseClosing(TOML, only(files)), why);
});

test("loadClosings fails on evidence that disagrees about its network", () => {
  for (const [files, why] of NETWORK_FAULTS) {
    const dir = mkdtempSync(join(tmpdir(), "web-closing-net-"));
    mkdirSync(join(dir, "challenges/x"), { recursive: true });
    writeFileSync(join(dir, "challenges/x/closing.toml"), TOML);
    mkdirSync(join(dir, "outcomes/x/results"), { recursive: true });
    for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, "outcomes/x/results", name), body);
    assert.throws(() => loadClosings(join(dir, "challenges"), ["x"]), (e: Error) => e.message.startsWith("x: ") && why.test(e.message), String(why));
  }
});

// web-fixture.sh copies challenges/ without outcomes/: nothing is in doubt there.
test("loadClosings skips a closing when there is no outcomes/ at all", () => {
  const dir = mkdtempSync(join(tmpdir(), "web-closing-none-"));
  mkdirSync(join(dir, "challenges/x"), { recursive: true });
  writeFileSync(join(dir, "challenges/x/closing.toml"), TOML);
  assert.deepEqual([...loadClosings(join(dir, "challenges"), ["x"]).keys()], []);
});

// A checkout with outcomes/ has every closed challenge's evidence: a directory deleted or
// renamed must not deploy the site without the results.
test("loadClosings fails when a demo's directory is missing from outcomes/", () => {
  for (const there of ["outcomes/other/results", "outcomes/x", "outcomes/x/result"]) {
    const dir = mkdtempSync(join(tmpdir(), "web-closing-gone-"));
    mkdirSync(join(dir, "challenges/x"), { recursive: true });
    writeFileSync(join(dir, "challenges/x/closing.toml"), TOML);
    mkdirSync(join(dir, there), { recursive: true });
    assert.throws(() => loadClosings(join(dir, "challenges"), ["x"]), /^Error: x: \[demo\]: neither preview\.json nor preprod\.json is there$/, there);
  }
});

// The site leaves out a closing.toml that does not check, with only a warning: this is what fails.
test("this repository's closing files check, and every closed challenge has one", () => {
  const slugs = readdirSync(ROOT).filter((s) => existsSync(join(ROOT, s, "challenge.toml")));
  const closed = slugs.filter((s) => /^status *= *"closed"/m.test(readFileSync(join(ROOT, s, "challenge.toml"), "utf8")));
  const files = slugs.filter((s) => existsSync(join(ROOT, s, "closing.toml")));
  assert.deepEqual([...loadClosings(ROOT, slugs).keys()], files);
  assert.deepEqual(closed.filter((s) => !files.includes(s)), []);
});
