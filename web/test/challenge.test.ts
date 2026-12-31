// Ports of the patch-mode tests of cb 0.6.3 pages/challenge.rs that do not need the Rust fixture
// site (that fixture's byte-for-byte check is web/test/golden.test.ts), plus the helpers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadSiteConfig } from "../src/config.ts";
import { challengePage, challengePages, codeText, copyButton, metricLabel, betterWords, person, publicRepo, recordExport } from "../src/challenge.ts";
import { droppedAttrs, htmlStr } from "../src/html.ts";
import { limitRows } from "../src/brief.ts";
import { arr, get, type Json } from "../src/json.ts";
import { parseRound, type Round } from "../src/rounds.ts";
import { pagePath } from "../src/submission.ts";

const cfg = loadSiteConfig(new URL("../../site.toml", import.meta.url).pathname);
const lms: Json = {
  slug: "lms", title: "LMS", state: "open", page: "lms/index.html", submission_mode: "patch", metric: "cost", direction: "minimise",
  display: { name: "LMS", headline: "Cheap.", plain: ["Make it cheaper."] },
  context: { metrics: [{ key: "cost", label: "Cost" }] },
  baseline: { value: 1.0 }, record: { value: 3.4, by: "heidi", at: "2026-12-01T00:00:00Z", submission: "heidi-x" },
  cost: { now: 185_000.0, was: 643_000.0, unit: "lovelace", per: "signature check" },
  attempts: [{ by: "heidi", status: "promoted", submission: "heidi-x", at: "2026-12-01T00:00:00Z", value: 3.4, diff: "diffs/lms/heidi-x.patch", pr: 7 }],
  budget: [{ label: "Compute", limit: 100, now: 38, started: 39 }],
  editable: ["program.flat.hex"], max_bytes: 2048,
};
const data: Json = { challenges: [lms], upcoming: [], generated_at: "2026-12-05T00:00:00Z" };
const render = (c: Json): string => htmlStr(challengePage(c, data, cfg, "2026-12-05T00:00:00Z", "https://improve.blue"));
const ids = (p: string): string[] => [...p.matchAll(/<section[^>]* id="([^"]+)"/g)].map((m) => m[1]!);

test("the page has the trimmed sections in order", () => {
  droppedAttrs();
  const p = render(lms);
  assert.equal(droppedAttrs(), 0);
  assert.deepEqual(ids(p), ["hero", "records", "budget", "enter"]);
  assert.equal(p.split("<h1").length - 1, 1);
  assert.ok(p.includes('<span class="big-n">0.185 ₳</span> <span class="big-u">per signature check</span>'));
  assert.ok(p.includes('<p class="big-x">3.48× cheaper</p><p class="big-sub">was 0.643 ₳</p>'));
  assert.ok(p.includes("♛ <bdi>heidi</bdi>") && p.includes("PR #7") && p.includes("See the changes"));
  assert.ok(p.includes("Compute") && p.includes("38%") && p.includes("(was 39%)"));
  for (const gone of ['id="attempts"', 'id="lineage"', 'id="measured"']) assert.ok(!p.includes(gone), gone);
});

test("a maximised metric with no cost shows its plain value and that higher is better", () => {
  const p = render({
    ...(lms as object), metric: "est_cycles", direction: "maximise", cost: null, min_improvement_bips: 200, to_beat: 153_000_000,
    context: { metrics: [{ key: "est_cycles", label: "Estimated cycles" }] },
    baseline: { value: 100_000_000 }, record: { value: 150_000_000, by: "heidi", at: "2026-12-01T00:00:00Z", submission: "heidi-x" },
    attempts: [{ by: "heidi", status: "promoted", submission: "heidi-x", at: "2026-12-01T00:00:00Z", value: 150_000_000, diff: "diffs/lms/heidi-x.patch", pr: 7 }],
  } as Json);
  const hero = p.slice(p.indexOf('id="hero"'), p.indexOf('id="records"'));
  assert.ok(hero.includes('<span class="big-n big-n-long">150,000,000</span>') && hero.includes("higher is better"), hero);
  assert.ok(!hero.includes("×") && !hero.includes("lower is better"), hero);
});

test("a hero number of nine characters or more gets the smaller size", () => {
  const hero = (value: number): string => render({ ...(lms as object), cost: null, baseline: { value }, record: null, attempts: [] } as Json);
  assert.ok(hero(1_234_567).includes('<span class="big-n big-n-long">1,234,567</span>'));
  assert.ok(hero(234_567).includes('<span class="big-n">234,567</span>'));
  const css = readFileSync(new URL("../assets/style.css", import.meta.url), "utf8");
  assert.ok(css.indexOf(".big-n-long {") > css.indexOf(".big-n {") && css.includes(".big-n {"));
});

test("By hand: a prebuilt-judge challenge needs Linux x86_64, no Rust, and fetches its judge", () => {
  const by = (slug: string): string => {
    const p = render({ ...(lms as object), slug, page: `${slug}/index.html` } as Json);
    return p.slice(p.indexOf("<summary>By hand</summary>"));
  };
  const v4 = by("plutus-v4-cost-redteam");
  assert.ok(v4.includes("You&#39;ll need Linux on x86_64, git, the GitHub CLI (signed in) and Valgrind, but no Rust. In a clone of your fork"), v4.slice(0, 400));
  assert.ok(v4.includes("scripts/ci/get-judge.sh plutus-v4-cost-redteam\n"));
  assert.ok(by("lms").includes("You&#39;ll need git, the GitHub CLI (signed in) and Rust. In a clone of your fork"));
});

test("a closed challenge says so and has no prompt", () => {
  const p = render({ ...(lms as object), state: "closed" } as Json);
  assert.ok(p.includes("This challenge is closed to new submissions.") && p.includes("See the records"));
  assert.ok(!p.includes('class="copy"') && !p.includes("To take the crown"));
});

test("a pending challenge sets no bar and says so", () => {
  const p = render({ ...(lms as object), state: "pending", baseline: null } as Json);
  assert.ok(p.includes("The bar is set by the first run on main.") && p.includes("Opening"));
  assert.ok(p.includes("No baseline has been scored yet"));
});

test("without a record the starting program holds", () => {
  const c = { ...(lms as object), record: { value: 1.0, status: "baseline" }, attempts: [] } as Json;
  const p = render(c);
  assert.ok(p.includes("No one yet") && p.includes("the starting program holds"));
  assert.ok(p.includes("The starting program still holds."));
});

test("more than five records fold the rest into details", () => {
  const one = (i: number): Json => ({ by: "a", status: "promoted", at: `2026-12-0${i}T00:00:00Z`, value: 1 + i });
  const p = render({ ...(lms as object), attempts: [1, 2, 3, 4, 5, 6, 7].map(one) } as Json);
  assert.ok(p.includes("Show all 7 records") && p.includes("Earlier records"));
});

test("hostile text is escaped", () => {
  const c = { ...(lms as object), display: { headline: "<script>x</script>", plain: ["<img src=x>"] } } as Json;
  const p = render(c);
  assert.ok(!p.includes("<script>x") && !p.includes("<img src=x"));
});

test("helpers", () => {
  assert.equal(metricLabel(lms), "Cost");
  assert.equal(metricLabel({ metric: "k" }), "k");
  assert.equal(betterWords({ direction: "maximise" }), "higher is better");
  assert.equal(betterWords(lms), "lower is better");
  assert.equal(htmlStr(codeText("a `b` c")), "a <code>b</code> c");
  assert.equal(htmlStr(copyButton("x", "Copy")), '<button type="button" class="copy" data-copy="x" hidden="">Copy</button>');
  assert.equal(htmlStr(person("bad login!", false)), "<bdi>bad login!</bdi>");
  assert.ok(htmlStr(person("heidi", true)).includes("♛ <bdi>heidi</bdi>"));
  assert.equal(publicRepo({ ...cfg, publicRepo: false }), null);
  assert.deepEqual(limitRows(lms).map((r) => r[0]), ["Editable", "Patched tree", "Ids", "Applies to", "Builds-on"]);
});

test("page paths follow the diff path", () => {
  assert.equal(pagePath("aiken-lms", "diffs/aiken-lms/ryun1-x.patch"), "aiken-lms/s/ryun1-x.html");
  for (const bad of ["diffs/other/x.patch", "diffs/aiken-lms/x.diff", "diffs/aiken-lms/a/b.patch", "diffs/aiken-lms/.patch", "diffs/aiken-lms/X.patch"]) {
    assert.equal(pagePath("aiken-lms", bad), null, bad);
  }
});

test("challengePages writes the page the challenge names", () => {
  const [p] = challengePages(data, cfg, "https://improve.blue");
  assert.equal(p!.path, "lms/index.html");
  assert.ok(p!.body.includes("<title>LMS: ") && p!.body.includes('href="../"'));
  // The display title, where there is one: cb writes no `title` for a README without one.
  const c = { ...(arr(get(data, "challenges"))[0] as object), title: null, display: { title: "LMS signatures" } };
  const [q] = challengePages({ ...(data as object), challenges: [c] } as Json, cfg, "https://improve.blue");
  assert.ok(q!.body.includes("<title>LMS signatures: "), q!.body.slice(0, 900));
});

// Ports of only_a_baseline_is_not_a_held_record, negative_numbers_carry_a_real_minus, the patch
// half of enter_in_every_state_and_mode, hostile_rows_are_text (patch mode) and the pending and
// fallback checks, which render a bare challenge with a default config.
import { NO_ONE_YET } from "../src/hub.ts";

const bare = { ...cfg, repo: null, publicRepo: true, join: null, setup: [] } as typeof cfg;
const renderBare = (c: Json, k = bare): string => {
  droppedAttrs();
  const s = htmlStr(challengePage(c, {}, k, "2026-12-05T00:00:00Z", "https://x"));
  assert.equal(droppedAttrs(), 0);
  for (const b of ["NaN", "undefined", ">null<", "inf<", "Infinity", "inf ₳"]) assert.ok(!s.includes(b), b);
  return s;
};
const MINUS = "−";

test("only a baseline is not a held record", () => {
  const b = { at: "2026-12-01T10:00:00Z", stage: "baseline", status: "baseline", by: "maint", submission: "baseline", commit: "", value: 1.0 };
  for (const record of [null, { value: 1.0, by: "maint", at: "2026-12-01T10:00:00Z", status: "baseline" }]) {
    const c: Json = {
      slug: "x", title: "X", state: "open", direction: "maximise", metric: "fee_ratio", submission_mode: "patch", min_improvement_bips: 100,
      baseline: { value: 1.0, at: "2026-12-01T10:00:00Z" }, record, to_beat: 1.01, board: [], attempts: [b], patches: [],
      context: { cost: { baseline: 643118.0, unit: "lovelace", per: "signature check" } },
      cost: { unit: "lovelace", per: "signature check", was: 643118.0, now: 643118.0 },
    };
    let s = renderBare(c);
    assert.ok(s.includes(`${NO_ONE_YET}. One signature check costs 0.643 ₳.`));
    assert.ok(s.includes('<span class="big-n">0.643 ₳</span> <span class="big-u">per signature check</span>'));
    assert.ok(s.includes('<dd class="v-holder">No one yet</dd>'));
    assert.ok(s.includes('<dd class="v-take">≥ 1.0100</dd><dd class="s">1% past the baseline</dd>'));
    assert.ok(!s.includes("♛") && !s.includes("maint"));
    assert.ok(s.includes("The starting program still holds. The first valid entry that beats it by 1% takes the crown."));
    assert.ok(s.includes("0 people · 0 records"));
    s = renderBare({ ...(c as object), state: "closed" } as Json);
    assert.ok(s.includes("Closed. No record was set; the baseline was 1.0000.") && !s.includes("To take the crown") && s.includes("No record was set.</p>"));
  }
});

test("negative numbers carry a real minus", () => {
  const c: Json = {
    slug: "x", title: "X", state: "open", direction: "minimise", metric: "m", submission_mode: "patch", min_improvement_bips: 0,
    baseline: { value: -2.0, at: "2026-12-01T10:00:00Z" },
    record: { value: -3.5, by: "a", at: "2026-12-02T10:00:00Z", submission: "a-x", status: "promoted" }, to_beat: -3.6,
    attempts: [
      { at: "2026-12-02T10:00:00Z", stage: "promotion", status: "promoted", by: "a", submission: "a-x", value: -3.5 },
      { at: "2026-12-01T10:00:00Z", stage: "baseline", status: "baseline", value: -2.0 },
    ],
  };
  const s = renderBare(c);
  assert.ok(s.includes(`The record is ${MINUS}3.5000, +75.00% on the starting program&#39;s ${MINUS}2.0000.`));
  assert.ok(s.includes(`<span class="big-n">${MINUS}3.5000</span>`));
  assert.ok(s.includes(`<dd class="v-take">&lt; ${MINUS}3.6000</dd>`));
  assert.ok(s.includes(`>${MINUS}3.5000<`));
  for (const a of [">-2", ">-3", " -2", " -3"]) assert.ok(!s.includes(a), a);
});

test("enter in every state (patch half)", () => {
  const c: Json = {
    slug: "z", title: "Z", state: "closed", direction: "maximise", metric: "m", submission_mode: "patch", min_improvement_bips: 100, editable: ["a/"],
    max_bytes: 64, max_patch_bytes: 32, baseline: { value: 1.0, at: "2026-12-01T00:00:00Z" }, record: null, to_beat: 1.01, attempts: [], prompt: "Go.",
    agent: "z/agent.md", submit_steps: ["Fork it. Then edit."], judging: { statistic: "s", pairing: "p", runner: "r", salted_inputs: false },
  };
  let s = renderBare(c);
  const e = s.slice(s.indexOf('id="enter"'));
  assert.ok(e.includes("This challenge is closed to new submissions.") && !e.includes("cb work") && !e.includes("Limits"));
  const p: Json = { ...(c as object), state: "pending", baseline: null };
  s = renderBare(p);
  assert.ok(s.includes("No baseline has been scored yet") && s.includes("cb work z"));
  assert.ok(s.includes('<pre class="code" id="prompt-z" tabindex="0">Join the '));
  assert.ok(!s.includes("agent-prompt") && !s.includes("follow it.") && !s.includes("step-head"));
  assert.equal(s.split('<button type="button" class="copy"').length - 1, 2);
  assert.ok(!s.includes("The rules, briefly") && s.includes("<dt>Patch file</dt>") && s.includes("at most 32 bytes"));
  const pub = { ...bare, repo: "o/r" } as typeof cfg;
  assert.ok(!renderBare(p, pub).includes("RULES.md"));
  assert.ok(renderBare({ ...(p as object), rules_file: true } as Json, pub).includes('https://github.com/o/r/blob/main/challenges/z/RULES.md"'));
  const never = renderBare({ ...(c as object), baseline: null, record: null } as Json);
  assert.ok(never.includes("Closed without a result.") && !never.includes("Final record"));
});

test("a private repository gets its note and an unmarked pull-request mount", () => {
  const c: Json = { slug: "z", title: "Z", state: "open", direction: "maximise", metric: "m", submission_mode: "patch", min_improvement_bips: 0, baseline: { value: 1, at: "2026-12-01T00:00:00Z" }, record: null, attempts: [] };
  const s = renderBare(c, { ...bare, repo: "o/r", publicRepo: false } as typeof cfg);
  // Once in the note under the prompt (when the prompt lacks it) and once in "By hand".
  assert.ok(s.includes("The repository is private"));
  assert.equal(s.match(/<div id="open-prs"[^>]*>/)![0], '<div id="open-prs">');
});

test("a pending challenge shows no chart, stats or crown", () => {
  const s = renderBare({ ...(lms as object), state: "pending", baseline: null, record: null, attempts: [] } as Json);
  const main = s;
  assert.ok(s.includes("No records yet: the bar is set by the first run on main."));
  assert.ok(!main.includes('class="chart') && !main.includes('class="stats"') && !main.includes("♛"));
});

test("hostile text in every field is text", () => {
  const evil = "\"><script>alert(1)</script>\u202e";
  const c: Json = {
    slug: "h", title: "T", state: "open", direction: "maximise", metric: evil, submission_mode: "patch", min_improvement_bips: 250, baseline: { value: 2.0, at: "t0" },
    record: { value: 3.0, by: evil, at: evil, submission: "javascript:alert(1)", status: "promoted" }, to_beat: 3.075,
    // The title goes into the generated prompt as repository text (context.toml refuses invisible characters there).
    display: { name: evil, title: "T", headline: evil, params: evil, plain: [evil], diagram: "a\nb", diagram_title: evil, diagram_caption: evil },
    cost: { unit: "lovelace", per: evil, was: 100.0, now: 50.0 }, budget: [{ key: "k", label: evil, limit: 10.0, started: 4.0, now: 2.0 }],
    attempts: [{ at: evil, status: "promoted", stage: "promotion", value: 3.0, by: evil, model: evil, summary: evil, pr: 7, submission: "javascript:alert(1)", diff: "javascript:alert(1)" }],
  };
  const s = renderBare(c);
  assert.ok(!s.includes("<script>alert") && !s.includes("\u202e"));
  assert.ok(s.includes("2.5% past the record") && s.includes("♛ <bdi>"));
  for (const h of s.split('href="').slice(1).map((r) => r.slice(0, r.indexOf('"')))) assert.ok(!h.startsWith("javascript"), h);
});

test("challengePages writes nothing for a null page or a reserved slug", () => {
  const mk = (slug: string, page: Json): Json => ({ ...(lms as object), slug, page });
  const d = (c: Json): Json => ({ challenges: [c], upcoming: [], generated_at: "t" });
  assert.deepEqual(challengePages(d(mk("lms", null)), cfg, "https://x"), []);
  assert.deepEqual(challengePages(d(mk("feeds", "feeds/index.html")), cfg, "https://x"), []);
  assert.deepEqual(challengePages(d(mk("lms", "other/index.html")), cfg, "https://x"), []);
});

// ---- The "Get the record" box (record.json from web/export.ts) ----

const B = "https://improve.blue";
const recJson = (over: Record<string, Json> = {}): Json => ({
  slug: "lms", id: "heidi-x", value: 3.4, metric: "cost", by: "heidi", model: "M", harness: "H", pr: 7, summary: "s",
  promoted_at: "2026-12-01T00:00:00Z", patch_sha: "ab".repeat(20), source_commit: "c",
  tarball: { url: `${B}/lms/record.tar.gz`, sha256: "00", bytes: 10 },
  patch: { url: `${B}/lms/record.patch` },
  files: [{ name: "Program<x>.hex", url: `${B}/lms/record/Program.hex`, sha256: "00" }],
  ...over,
});
const withBox = (v: Json): string => {
  const r = recordExport(v, B, "lms");
  assert.ok(typeof r !== "string", String(r));
  return htmlStr(challengePage(lms, data, cfg, "2026-12-05T00:00:00Z", B, r));
};

test("box_absent_without_record_json", () => {
  const p = render(lms);
  assert.ok(!p.includes("record-export") && !p.includes("record.tar.gz"));
});

test("box_links_and_commands", () => {
  const p = withBox(recJson());
  assert.deepEqual(ids(p), ["hero", "records", "budget", "record-export", "enter"]);
  const box = p.slice(p.indexOf('id="record-export"'), p.indexOf('id="enter"'));
  assert.ok(box.includes(`href="${B}/lms/record.tar.gz"`) && box.includes(">Source (.tar.gz)</a>"), box);
  assert.ok(box.includes(`href="${B}/lms/record.patch"`) && box.includes(">Patch</a>"), box);
  assert.ok(box.includes(`href="${B}/lms/record/Program.hex"`) && box.includes("Program&lt;x&gt;.hex</a>"), box);
  assert.ok(!box.includes("Program<x>"), box);
  assert.ok(box.includes(`href="${B}/lms/record.json"`) && box.includes(">Provenance (record.json)</a>"), box);
  assert.ok(box.includes(`href="${B}/lms/frontier.json"`) && box.includes(">History (frontier.json)</a>"), box);
  assert.ok(box.includes(`>curl -L ${B}/lms/record.tar.gz | tar xz</pre>`), box);
  assert.ok(box.includes(">cb work lms --from record --force</pre>"), box);
  assert.equal(box.split('class="copy"').length - 1, 2, box);
  assert.ok(!box.includes("still the baseline"), box);
});

test("box for a baseline record has no patch link and says so", () => {
  const p = withBox(recJson({ id: "baseline", patch: null, by: "", model: null, harness: null, pr: null, summary: null }));
  const box = p.slice(p.indexOf('id="record-export"'), p.indexOf('id="enter"'));
  assert.ok(box.includes("The record is still the baseline."), box);
  assert.ok(box.indexOf("The record is still the baseline.") < box.indexOf("Source (.tar.gz)"), box);
  assert.ok(!box.includes("record.patch") && !box.includes(">Patch</a>"), box);
  assert.equal(box.split('class="copy"').length - 1, 2, box);
});

test("recordExport refuses a record.json of the wrong shape or with foreign URLs", () => {
  const bad: [string, Json][] = [
    ["not an object", [] as Json],
    ["wrong slug", recJson({ slug: "other" })],
    ["no id", recJson({ id: 7 })],
    ["tarball elsewhere", recJson({ tarball: { url: "https://evil.example/lms/record.tar.gz", sha256: "00", bytes: 1 } })],
    ["tarball of another slug", recJson({ tarball: { url: `${B}/other/record.tar.gz`, sha256: "00", bytes: 1 } })],
    ["javascript patch", recJson({ patch: { url: "javascript:alert(1)" } })],
    ["dot-dot file", recJson({ files: [{ name: "x", url: `${B}/lms/../x`, sha256: "0" }] })],
    ["quote in file", recJson({ files: [{ name: "x", url: `${B}/lms/record/a"b`, sha256: "0" }] })],
    ["files not a list", recJson({ files: {} })],
    ["file name not a string", recJson({ files: [{ name: 1, url: `${B}/lms/record/a`, sha256: "0" }] })],
  ];
  for (const [why, v] of bad) assert.equal(typeof recordExport(v, B, "lms"), "string", why);
});

// ---- Earlier rounds (history/<id>/, web/rounds.ts) ----

const ROUND_TOML = `title = "Round 1"
name = "portable C, ranked by instructions"
summary = "The first round allowed portable C only."
metric = "speedup"
direction = "maximise"
`;
const rBase: Json = { at: "2026-11-01T00:00:00Z", stage: "baseline", status: "baseline", by: "baseline", submission: "baseline", value: 1.0 };
const rAlice: Json = {
  at: "2026-11-02T00:00:00Z", stage: "promotion", status: "promoted", by: "alice", model: "M1", summary: "Faster.", submission: "alice-a", pr: 7, value: 1.5,
};
const rBob: Json = { at: "2026-11-03T00:00:00Z", stage: "pr", status: "valid_not_promoted", by: "bob", submission: "bob-b", pr: 8, value: 1.2 };
const mkRound = (rows: Json[], id = "v1", patches = ["alice-a"], toml = ROUND_TOML): Round =>
  parseRound("lms", id, toml, rows.map((r) => JSON.stringify({ slug: "lms", ...(r as object) })).join("\n") + "\n", patches);
const withRounds = (rounds: Round[]): string => {
  droppedAttrs();
  const s = htmlStr(challengePage(lms, data, cfg, "2026-12-05T00:00:00Z", B, null, rounds));
  assert.equal(droppedAttrs(), 0);
  return s;
};
/** The `#rounds` section of a page, up to the next section. */
const roundsPart = (p: string): string => {
  const i = p.indexOf('<section id="rounds"');
  assert.ok(i >= 0, "no #rounds");
  const j = p.indexOf("<section", i + 1);
  return p.slice(i, j < 0 ? undefined : j);
};

test("no rounds: the page is unchanged", () => {
  const p = withRounds([]);
  assert.equal(p, render(lms));
  assert.ok(!p.includes('id="rounds"'));
  const [pg] = challengePages(data, cfg, B, [], new Map(), new Map());
  assert.equal(pg!.body, challengePages(data, cfg, B)[0]!.body);
});

test("a round shows after the records", () => {
  const p = withRounds([mkRound([rBase, rAlice, rBob])]);
  assert.deepEqual(ids(p), ["hero", "records", "rounds", "budget", "enter"]);
  assert.ok(p.indexOf('id="records"') < p.indexOf('id="rounds"') && p.indexOf('id="rounds"') < p.indexOf('id="enter"'));
  const r = roundsPart(p);
  assert.ok(r.includes("<h2>Earlier rounds</h2>"), r);
  assert.ok(r.includes('id="round-v1"'), r);
  assert.ok(r.includes("<h3>Round 1: portable C, ranked by instructions</h3>"), r);
  assert.ok(r.includes('<p class="note">The first round allowed portable C only.</p>'), r);
  assert.ok(r.includes("Final record 1.500×"), r);
  assert.ok(r.includes("2 people took part."), r);
  assert.ok(r.includes("1 record") && r.includes("entered") && r.includes("with <bdi>M1</bdi>"), r);
  assert.ok(r.includes("Round 1 records, newest first"), r);
  // alice (1 record) before bob (entered); the baseline is nobody.
  assert.ok(r.indexOf("<bdi>alice</bdi>", r.indexOf("round-people")) < r.indexOf("<bdi>bob</bdi>", r.indexOf("round-people")), r);
  assert.ok(!r.includes(">baseline<"), r);
});

test("a record links its pull request and its patch", () => {
  const blob = "https://github.com/Ryun1/improve.blue/blob/main/challenges/lms/history/v1/submissions";
  let r = roundsPart(withRounds([mkRound([rBase, rAlice, rBob])]));
  assert.ok(r.includes('href="https://github.com/Ryun1/improve.blue/pull/7"'), r);
  assert.ok(r.includes(`href="${blob}/alice-a.patch"`) && r.includes(">Patch</a>"), r);
  assert.ok(r.includes('href="https://github.com/alice"'), r);
  r = roundsPart(withRounds([mkRound([rBase, rAlice, rBob], "v1", [])]));
  assert.ok(r.includes('href="https://github.com/Ryun1/improve.blue/pull/7"') && !r.includes("Patch"), r);
  // A private repository links neither.
  const p = htmlStr(challengePage(lms, data, { ...cfg, publicRepo: false }, "2026-12-05T00:00:00Z", B, null, [mkRound([rBase, rAlice])]));
  r = roundsPart(p);
  assert.ok(!r.includes("/pull/") && !r.includes("Patch"), r);
});

test("the round's winner is crowned", () => {
  const bob1 = { ...(rBob as object), at: "2026-11-01T12:00:00Z", stage: "promotion", status: "promoted", submission: "bob-1", value: 1.2 } as Json;
  const alice2 = { ...(rAlice as object), at: "2026-11-04T00:00:00Z", submission: "alice-c", pr: 9, value: 2.0 } as Json;
  const r = roundsPart(withRounds([mkRound([rBase, bob1, rAlice, alice2], "v1", ["alice-a", "alice-c", "bob-1"])]));
  assert.equal(r.split("♛").length - 1, 2, r);
  const result = r.slice(r.indexOf('class="round-result"'), r.indexOf("</p>", r.indexOf('class="round-result"')));
  assert.ok(result.includes("Final record 2.000× by ") && result.includes("♛ <bdi>alice</bdi>") && result.includes("<time"), result);
  const people = r.slice(r.indexOf('class="round-people'), r.indexOf("</ul>", r.indexOf('class="round-people')));
  assert.ok(!people.includes("♛") && people.includes("2 records") && people.includes("1 record<"), people);
  const rows = r.slice(r.indexOf("<tbody")).split('<tr role="row">').slice(1);
  assert.equal(rows.length, 3);
  assert.ok(rows[0]!.includes('class="crown who"') && rows[0]!.includes("2.000×") && rows[0]!.includes("alice-c.patch"), rows[0]);
  assert.ok(!rows[1]!.includes("♛") && rows[1]!.includes("alice-a.patch"), rows[1]);
  assert.ok(!rows[2]!.includes("♛") && rows[2]!.includes("<bdi>bob</bdi>"), rows[2]);
});

test("hostile text in a round is escaped", () => {
  const evil = '"><svg onload=x>';
  const bad = { ...(rBob as object), by: "<img src=x>", submission: "bad-x", stage: "promotion", status: "promoted", value: 1.7, at: "2026-11-05T00:00:00Z" } as Json;
  const p = withRounds([mkRound([rBase, { ...(rAlice as object), model: evil, summary: evil } as Json, rBob, bad])]);
  assert.ok(!p.includes("<svg onload") && !p.includes("<img src=x"), p);
  const r = roundsPart(p);
  assert.ok(r.includes("&lt;svg"), r);
  assert.ok(r.includes("2 people took part."), r);
  const people = r.slice(r.indexOf('class="round-people'), r.indexOf("</ul>", r.indexOf('class="round-people')));
  assert.equal(people.split("<li>").length - 1, 2, people);
  assert.ok(!people.includes("img src") && !people.includes("&lt;img"), people);
  // The bad `by` holds the final record: no one is named or crowned for it.
  assert.ok(r.includes("Final record 1.700×, set "), r);
  assert.ok(!r.includes("♛"), r);
  const row = r.slice(r.indexOf("<tbody")).split('<tr role="row">')[1]!;
  assert.ok(row.includes('<th scope="row" role="rowheader"><div>–</div></th>'), row);
});

test("a round nobody won", () => {
  const r = roundsPart(withRounds([mkRound([rBase, rBob])]));
  assert.ok(r.includes("No record was set."), r);
  assert.ok(r.includes("1 person took part.") && r.includes("entered"), r);
  assert.ok(!r.includes("<table") && !r.includes("Final record"), r);
  const only = roundsPart(withRounds([mkRound([rBase])]));
  assert.ok(only.includes("No record was set.") && !only.includes("took part") && !only.includes("round-people") && !only.includes("<table"), only);
});

test("more than five records in a round fold", () => {
  const one = (i: number): Json => ({ ...(rAlice as object), at: `2026-11-0${i}T00:00:00Z`, submission: `alice-${i}`, value: 1 + i / 10 });
  const r = roundsPart(withRounds([mkRound([rBase, ...[1, 2, 3, 4, 5, 6, 7].map(one)])]));
  assert.ok(r.includes("Show all 7 records") && r.includes("Earlier Round 1 records"), r);
  assert.ok(r.includes("7 records"), r);
});

test("two rounds, newest first", () => {
  const v2 = mkRound([rBase, rBob], "v2", [], ROUND_TOML.replace("Round 1", "Round 2"));
  const p = withRounds([v2, mkRound([rBase, rAlice])]);
  assert.ok(p.indexOf('id="round-v2"') >= 0 && p.indexOf('id="round-v2"') < p.indexOf('id="round-v1"'));
  assert.equal(p.split('id="rounds"').length - 1, 1);
  const [pg] = challengePages(data, cfg, B, [], new Map(), new Map([["lms", [v2]]]));
  assert.ok(pg!.body.includes('id="round-v2"'));
});

test("people in the board and the records link to their GitHub profiles", () => {
  const at = "2026-11-30T00:00:00Z";
  const rec = (by: string, id: string): object => ({ by, status: "promoted", submission: id, at, value: 2, pr: 6 });
  const c = { ...(lms as object), attempts: [...arr(get(lms, "attempts")), rec("bob", "bob-1"), rec("bad login!", "bad-1")] } as Json;
  const p = render(c);
  const board = p.slice(p.indexOf('id="stands"'), p.indexOf('id="records"'));
  assert.ok(/v-holder[^>]*><a href="https:\/\/github\.com\/heidi" class="person"/.test(board), board);
  const rows = p.slice(p.indexOf("<tbody")).split("<tr ").slice(1);
  assert.ok(rows[0]!.includes('<a href="https://github.com/heidi" class="person"') && rows[0]!.includes("♛"), rows[0]);
  assert.ok(rows[1]!.includes('<a href="https://github.com/bob" class="person"') && !rows[1]!.includes("♛"), rows[1]);
  assert.ok(rows[2]!.includes('<span class="person"><bdi>bad login!</bdi></span>'), rows[2]);
});

test("a wallet challenge's page leads with ada and keeps the score beside it", () => {
  const entry = { by: "heidi", stage: "promotion", status: "promoted", submission: "heidi-x", at: "2026-12-02T00:00:00Z", value: 1.25, runs: [{ paired_ratio: 1.2 }] };
  const p = render({
    ...(lms as object), metric: "cost_ratio", direction: "maximise", min_improvement_bips: 100, to_beat: 1.2625, to_beat_strict: false, budget: [],
    context: { metrics: [{ key: "cost", label: "Avoidable cost" }] },
    baseline: { value: 1.0, at: "2026-12-01T00:00:00Z" }, record: { value: 1.25, by: "heidi", at: "2026-12-02T00:00:00Z", submission: "heidi-x" },
    cost: { unit: "lovelace", per: "1,000 payments", was: 10_000_000, now: 8_000_000 }, attempts: [entry],
  } as Json);
  for (const s of [
    '<span class="big-n">8.000 ₳</span> <span class="big-u big-label">Avoidable cost per 1,000 payments, lower is better</span>',
    '<p class="big-x">1.25× cheaper</p><p class="big-sub">was 10.000 ₳</p>',
    '<dd class="v-take">≤ 7.920 ₳</dd><dd class="s">score ≥ 1.2625, 1% past the record</dd>',
    "both runs must measure at least 1.0100× the record&#39;s score",
    "1.25× cheaper · score 1.2500",
    "Baseline 10.000 ₳; record 8.000 ₳; to set a record: ≤ 7.920 ₳",
  ]) assert.ok(p.includes(s), `${s} in ${p}`);
  assert.ok(!p.includes("per check"));
});

test("a challenge in ada is compared with the strategies its targets name", () => {
  const targets = [
    { label: "One big", comparable: "comparable", value: 1.0 },
    { label: "Old <way>", comparable: "comparable", value: 0.2, note: "Ported by us." },
    { label: "Older", comparable: "comparable", value: 0.1, note: "Ported by us." },
    { label: "A guess", comparable: "different", value: 0.05 },
  ];
  const c = (over: object): Json => ({
    ...(lms as object), metric: "cost_ratio", direction: "maximise", min_improvement_bips: 100, to_beat: 1.2625, budget: [], targets,
    context: { metrics: [{ key: "cost", label: "Avoidable cost" }] },
    baseline: { value: 1.0, at: "2026-12-01T00:00:00Z" }, record: { value: 1.25, by: "heidi", at: "2026-12-02T00:00:00Z", submission: "heidi-x" },
    cost: { unit: "lovelace", per: "1,000 payments", was: 10_000_000, now: 8_000_000 }, ...over,
  }) as Json;
  droppedAttrs();
  const vs = (p: string): string => { const i = p.indexOf('<div class="vs">'); return i < 0 ? "" : p.slice(i, p.indexOf("</div>", i)); };
  const p = render(c({}));
  assert.equal(droppedAttrs(), 0);
  const plain = vs(p).replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
  assert.equal(
    plain,
    "|Compared with existing strategies|Older|100.0 ₳|12.5× the record|Old &lt;way&gt;|50.0 ₳|6.25× the record|One big|10.0 ₳|1.25× the record|Record|8.0 ₳|heidi|Avoidable cost per 1,000 payments, lower is better. Ported by us.|",
  );
  assert.ok(vs(p).includes('width="1000.0"') && vs(p).includes('width="80.0"'), vs(p));
  // Only the near one is a line on the chart: the far ones would flatten the records.
  assert.ok(p.includes("One big 10.000 ₳") && !p.includes("Older 100.000"));
  // With no record it is the starting program; without targets, or by score, there is none.
  const none = vs(render(c({ record: null, attempts: [] })));
  assert.ok(none.includes("10.0× the starting program") && none.includes(">Starting program<"), none);
  assert.equal(vs(render(c({ targets: [] }))), "");
  assert.equal(vs(render(c({ cost: null }))), "");
});
