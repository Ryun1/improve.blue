import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadRounds, parseRound, patchPath } from "../src/rounds.ts";
import { get, type Json } from "../src/json.ts";
import * as num from "../src/num.ts";

const ROOT = new URL("../../challenges", import.meta.url).pathname;

const TOML = `title = "Round 1"
name = "portable C"
summary = "The first round."
metric = "speedup"
direction = "maximise"
`;

const BASE_AT = "2026-12-11T16:32:59Z";
const ALICE_AT = "2026-12-11T18:00:51Z";
const ROWS = [
  { at: BASE_AT, slug: "x", stage: "baseline", status: "baseline", by: "baseline", submission: "baseline", value: 1.0, min_improvement_bips: 100, runs: [] },
  { at: ALICE_AT, slug: "x", stage: "promotion", status: "promoted", by: "alice", submission: "alice-a", value: 1.5, pr: 7, model: "m", min_improvement_bips: 100, runs: [{}] },
  { at: "2026-12-11T19:00:00Z", slug: "x", stage: "promotion", status: "valid_not_promoted", by: "bob", submission: "bob-b", value: 1.4, pr: 8, min_improvement_bips: 100, runs: [{}] },
];
const jsonl = (rows: unknown[]): string => rows.map((r) => JSON.stringify(r) + "\n").join("");
const JSONL = jsonl(ROWS);

const parse = (toml = TOML, lines = JSONL): ReturnType<typeof parseRound> => parseRound("x", "v1", toml, lines, ["alice-a"]);
const tomlWith = (k: string, v: string | null): string =>
  TOML.split("\n")
    .filter((l) => !l.startsWith(`${k} =`))
    .concat(v === null ? [] : [`${k} = ${v}`])
    .join("\n");

test("a round parses", () => {
  const r = parse();
  assert.equal(r.id, "v1");
  assert.equal(r.title, "Round 1");
  assert.equal(r.name, "portable C");
  assert.equal(r.summary, "The first round.");
  assert.deepEqual(r.patches, ["alice-a"]);
  assert.equal(get(r.c, "slug"), "x");
  assert.equal(get(r.c, "state"), "closed");
  assert.equal(get(r.c, "direction"), "maximise");
  assert.equal(get(r.c, "metric"), "speedup");
  assert.equal(get(r.c, "min_improvement_bips"), 100);
  assert.deepEqual(get(r.c, "baseline"), { value: 1.0, at: BASE_AT });
  assert.deepEqual(get(r.c, "record"), { value: 1.5, by: "alice", at: ALICE_AT, status: "promoted", submission: "alice-a" });
  const at = get(r.c, "attempts") as Json[];
  assert.equal(at.length, 3);
  assert.equal(get(at[0]!, "by"), "bob");
  assert.equal(get(at[2]!, "stage"), "baseline");
  for (const a of at) assert.ok(!Object.hasOwn(a as object, "runs"));
  assert.ok(!Object.hasOwn(at[0] as object, "slug"));
  assert.ok(!Object.hasOwn(at[0] as object, "harness"), "a key the row lacks stays absent");
  assert.deepEqual(Object.keys(at[1] as object).sort(), ["at", "by", "model", "pr", "stage", "status", "submission", "value"]);
});

test("no promoted row: record is null", () => {
  const r = parse(TOML, jsonl([ROWS[0], ROWS[2]]));
  assert.equal(get(r.c, "record"), null);
  assert.equal(get(parse(TOML, jsonl([ROWS[2]])).c, "baseline"), null);
});

test("a promoted row without a finite value is no record; the last one wins", () => {
  const later = { ...ROWS[1], at: "2026-12-12T00:00:00Z", by: "carol", submission: "carol-c", value: 2 };
  assert.equal(get(parse(TOML, jsonl([...ROWS, later])).c, "record", "by"), "carol");
  assert.equal(get(parse(TOML, jsonl([ROWS[0], { ...ROWS[1], value: null }])).c, "record"), null);
  const noSub = { ...ROWS[1] } as Record<string, unknown>;
  delete noSub.submission;
  assert.ok(!Object.hasOwn(get(parse(TOML, jsonl([noSub])).c, "record") as object, "submission"));
});

test("round.toml that does not parse is refused", () => {
  assert.throws(() => parse('title = "Round 1\n'), /round\.toml: toml: line 1/);
});

test("round.toml with an unknown key is refused", () => {
  assert.throws(() => parse(TOML + 'extra = "x"\n'), /round\.toml: unknown key `extra`/);
  assert.throws(() => parse(TOML + "[t]\n"), /round\.toml: unknown key `t`/);
});

test("round.toml with a key missing or not a string is refused", () => {
  for (const k of ["title", "name", "summary", "metric", "direction"]) {
    assert.throws(() => parse(tomlWith(k, null)), new RegExp(`round\\.toml: \`${k}\` is missing or not a string`));
    assert.throws(() => parse(tomlWith(k, "3")), new RegExp(`round\\.toml: \`${k}\` is missing or not a string`));
  }
});

test("round.toml with an empty value is refused", () => {
  assert.throws(() => parse(tomlWith("title", '" "')), /round\.toml: `title` is empty/);
});

test("round.toml values over their limit are refused", () => {
  for (const [k, max] of [["title", 40], ["name", 80], ["metric", 40], ["summary", 600]] as const) {
    assert.doesNotThrow(() => parse(tomlWith(k, JSON.stringify("é".repeat(max)))), k);
    assert.throws(() => parse(tomlWith(k, JSON.stringify("é".repeat(max + 1)))), new RegExp(`round\\.toml: \`${k}\` is over ${max} characters`));
  }
});

test("round.toml values with a newline or control character are refused", () => {
  assert.throws(() => parse(tomlWith("summary", '"a\\nb"')), /round\.toml: `summary` has a newline or control character/);
  assert.throws(() => parse(tomlWith("name", '"a\\u0007b"')), /round\.toml: `name` has a newline or control character/);
  assert.throws(() => parse(tomlWith("title", '"a\\u202eb"')), /round\.toml: `title` has a newline or control character/);
});

test("round.toml with an unknown direction is refused", () => {
  assert.throws(() => parse(tomlWith("direction", '"up"')), /round\.toml: `direction` must be "maximise" or "minimise"/);
});

test("results.jsonl over 4 MiB is refused", () => {
  const pad = { ...ROWS[0], pad: "x".repeat(4 * 1024 * 1024) };
  assert.throws(() => parse(TOML, jsonl([pad])), /results\.jsonl: over 4 MiB/);
});

test("results.jsonl over 2000 lines is refused", () => {
  assert.doesNotThrow(() => parse(TOML, jsonl(Array(2000).fill(ROWS[2]))));
  assert.throws(() => parse(TOML, jsonl(Array(2001).fill(ROWS[2]))), /results\.jsonl: over 2000 lines/);
});

test("results.jsonl with a line that is not a JSON object is refused", () => {
  for (const bad of ["not json", "[1]", "3", "null", '"s"']) {
    assert.throws(() => parse(TOML, JSONL + bad + "\n"), /results\.jsonl: line 4 is not a JSON object/, bad);
  }
  assert.doesNotThrow(() => parse(TOML, JSONL + "\n\n"), "empty lines are skipped");
});

test("results.jsonl with another challenge's row is refused", () => {
  assert.throws(() => parse(TOML, jsonl([...ROWS, { ...ROWS[2], slug: "y" }])), /results\.jsonl: line 4: slug "y" is not "x"/);
  const noSlug = { ...ROWS[2] } as Record<string, unknown>;
  delete noSlug.slug;
  assert.throws(() => parse(TOML, jsonl([noSlug])), /results\.jsonl: line 1: slug null is not "x"/);
});

test("results.jsonl rows need a string at, stage and status", () => {
  for (const k of ["at", "stage", "status"]) {
    assert.throws(() => parse(TOML, jsonl([ROWS[0], { ...ROWS[1], [k]: 1 }])), new RegExp(`results\\.jsonl: line 2: \`${k}\` is not a string`));
  }
});

test("results.jsonl with no rows is refused", () => {
  assert.throws(() => parse(TOML, ""), /results\.jsonl: no rows/);
  assert.throws(() => parse(TOML, "\n"), /results\.jsonl: no rows/);
});

test("a patch name that is not a submission id is refused; patches come back sorted", () => {
  assert.throws(() => parseRound("x", "v1", TOML, JSONL, ["../a"]), /patch "\.\.\/a" is not a submission id/);
  assert.deepEqual(parseRound("x", "v1", TOML, JSONL, ["bob-b", "alice-a"]).patches, ["alice-a", "bob-b"]);
});

test("the real round 1 loads", () => {
  const rounds = loadRounds(ROOT, ["mldsa44-verify", "aiken-lms"]);
  assert.deepEqual([...rounds.keys()], ["mldsa44-verify"]);
  const rs = rounds.get("mldsa44-verify")!;
  assert.deepEqual(rs.map((r) => r.id), ["v1"]);
  const r = rs[0]!;
  assert.equal(r.title, "Round 1");
  assert.equal(get(r.c, "record", "by"), "lisicky");
  const at = get(r.c, "attempts") as Json[];
  assert.equal(at.length, 47);
  assert.equal(at.filter((a) => get(a, "stage") === "promotion" && get(a, "status") === "promoted").length, 21);
  assert.equal(r.patches.length, 22);
  assert.equal(num.valueText(r.c, get(r.c, "record", "value") as number), "3.653×");
});

/** `<root>/x/history/<id>/` with a good round.toml and results.jsonl. */
function goodRound(root: string, id: string): string {
  const d = join(root, "x", "history", id);
  mkdirSync(join(d, "submissions"), { recursive: true });
  writeFileSync(join(d, "round.toml"), TOML);
  writeFileSync(join(d, "results.jsonl"), JSONL);
  return d;
}

function capture(t: { mock: { method: Function } }): string[] {
  const said: string[] = [];
  t.mock.method(process.stderr, "write", (s: string | Uint8Array) => {
    said.push(String(s));
    return true;
  });
  return said;
}

test("a broken round is skipped with a warning", (t) => {
  const said = capture(t);
  const root = mkdtempSync(join(tmpdir(), "web-rounds-"));
  goodRound(root, "v1");
  const v2 = join(root, "x", "history", "v2");
  mkdirSync(v2);
  writeFileSync(join(v2, "round.toml"), TOML);
  writeFileSync(join(v2, "results.jsonl"), "not json\n");
  let rs = loadRounds(root, ["x"]);
  assert.deepEqual(rs.get("x")!.map((r) => r.id), ["v1"]);
  assert.equal(said.length, 1);
  assert.match(said[0]!, /^web: warning: x\/history\/v2: .+\n$/);

  said.length = 0;
  const good = join(root, "good.jsonl");
  writeFileSync(good, JSONL);
  rmSync(join(v2, "results.jsonl"));
  symlinkSync(good, join(v2, "results.jsonl"));
  rs = loadRounds(root, ["x"]);
  assert.deepEqual(rs.get("x")!.map((r) => r.id), ["v1"]);
  assert.equal(said.length, 1);
  assert.match(said[0]!, /^web: warning: x\/history\/v2: results\.jsonl: not a regular file\n$/);
});

test("history/ absent means no rounds, silently; a bad directory name warns", (t) => {
  const said = capture(t);
  const root = mkdtempSync(join(tmpdir(), "web-rounds-"));
  mkdirSync(join(root, "x"));
  assert.equal(loadRounds(root, ["x"]).size, 0);
  assert.deepEqual(said, []);
  goodRound(root, "v1");
  mkdirSync(join(root, "x", "history", "v0"));
  mkdirSync(join(root, "x", "history", "old"));
  writeFileSync(join(root, "x", "history", "README"), "");
  const rs = loadRounds(root, ["x"]);
  assert.deepEqual(rs.get("x")!.map((r) => r.id), ["v1"]);
  assert.equal(said.length, 2);
  for (const s of said) assert.match(s, /^web: warning: x\/history: "(v0|old)" is not a round id \(v1, v2, \.\.\.\)\n$/);
});

test("a round with no round.toml, or a symlinked round directory, is skipped with a warning", (t) => {
  const said = capture(t);
  const root = mkdtempSync(join(tmpdir(), "web-rounds-"));
  const v1 = goodRound(root, "v1");
  mkdirSync(join(root, "x", "history", "v2"));
  symlinkSync(v1, join(root, "x", "history", "v3"));
  const rs = loadRounds(root, ["x"]);
  assert.deepEqual(rs.get("x")!.map((r) => r.id), ["v1"]);
  assert.deepEqual(said, ["web: warning: x/history/v2: round.toml: missing\n", "web: warning: x/history/v3: not a directory\n"]);
});

test("only regular <id>.patch files under submissions/ count", () => {
  const root = mkdtempSync(join(tmpdir(), "web-rounds-"));
  const d = goodRound(root, "v1");
  const s = join(d, "submissions");
  writeFileSync(join(s, "bob-b.patch"), "");
  writeFileSync(join(s, "alice-a.patch"), "");
  writeFileSync(join(s, "Bad_Id.patch"), "");
  writeFileSync(join(s, "notes.txt"), "");
  mkdirSync(join(s, "dir-d.patch"));
  symlinkSync(join(s, "bob-b.patch"), join(s, "link-l.patch"));
  assert.deepEqual(loadRounds(root, ["x"]).get("x")![0]!.patches, ["alice-a", "bob-b"]);
  const bare = mkdtempSync(join(tmpdir(), "web-rounds-"));
  // submissions/ absent: no patches.
  rmSync(join(goodRound(bare, "v1"), "submissions"), { recursive: true });
  assert.deepEqual(loadRounds(bare, ["x"]).get("x")![0]!.patches, []);
});

test("rounds list newest first", () => {
  const root = mkdtempSync(join(tmpdir(), "web-rounds-"));
  for (const id of ["v2", "v10", "v1"]) goodRound(root, id);
  assert.deepEqual(loadRounds(root, ["x"]).get("x")!.map((r) => r.id), ["v10", "v2", "v1"]);
});

test("patchPath", () => {
  assert.equal(patchPath("s", "v1", "a-b-c"), "challenges/s/history/v1/submissions/a-b-c.patch");
});
