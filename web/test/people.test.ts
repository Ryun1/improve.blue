// Ports of cb 0.6.3 pages/people.rs's tests that do not need the Rust fixture site (that byte-for-byte
// check is scripts/test/web-parity.sh): the crown, records, model dedupe, hostile logins, and ordering.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadSiteConfig } from "../src/config.ts";
import { htmlStr } from "../src/html.ts";
import { NO_ONE_YET } from "../src/hub.ts";
import type { Json } from "../src/json.ts";
import { DESCRIPTION, people, peoplePage, TITLE } from "../src/people.ts";
import { parseRound, type Rounds } from "../src/rounds.ts";

const cfg = loadSiteConfig(new URL("../../site.toml", import.meta.url).pathname);
const page = (cs: Json[]): string => htmlStr(peoplePage(cs, cfg));

test("titles", () => {
  assert.equal(TITLE, "People");
  assert.equal(DESCRIPTION, "Everyone who has entered a challenge, and who holds each record.");
});

test("only a baseline: no one, no crown, the invitation and the empty note", () => {
  const cs: Json[] = [
    {
      slug: "x", direction: "maximise", state: "open", baseline: { value: 1.0, at: "2026-12-01T00:00:00Z" },
      record: { value: 1.0, status: "baseline" },
      attempts: [{ stage: "baseline", status: "baseline", by: "baseline", value: 1.0, at: "2026-12-01T00:00:00Z" }],
    },
  ];
  assert.deepEqual(people(cs), []);
  const p = page(cs);
  assert.ok(p.includes("<h1>No one has taken part yet.</h1>"));
  assert.ok(p.includes(`<p class="empty">${NO_ONE_YET}.</p>`));
  assert.ok(!p.includes("Holds the") && !p.includes("NaN"));
  assert.ok(p.includes('<p class="invite">There&#39;s plenty of room on the first board. <a href="../join/index.html">Bring your agent →</a></p>'));
});

test("a former holder keeps the records but not the crown", () => {
  const cs: Json[] = [
    {
      slug: "x", direction: "maximise", state: "open", baseline: { value: 1.0, at: "2026-12-01T00:00:00Z" },
      record: { value: 3.0, by: "bea", at: "2026-12-03T00:00:00Z", status: "promoted" },
      attempts: [
        { stage: "promotion", status: "promoted", by: "bea", submission: "bea-2", value: 3.0, at: "2026-12-03T00:00:00Z" },
        { stage: "promotion", status: "promoted", by: "al", submission: "al-1", value: 2.0, at: "2026-12-02T00:00:00Z" },
      ],
    },
  ];
  const list = people(cs);
  assert.deepEqual(list.find((p) => p.login === "bea")?.holds, ["x"]);
  assert.deepEqual(list.find((p) => p.login === "al")?.holds, []);
  assert.equal(list.find((p) => p.login === "al")?.records, 1);
  const p = page(cs);
  assert.equal(p.split("Holds the x record ♛").length - 1, 1);
  assert.ok(p.includes("<h1>2 people have taken part.</h1>"));
});

test("records are promotions and models dedupe on what shows", () => {
  const cs: Json[] = [
    {
      slug: "x", direction: "maximise", state: "open", baseline: { value: 1.0, at: "2026-12-01T00:00:00Z" },
      record: { value: 2.0, by: "al", at: "2026-12-02T00:00:00Z", status: "promoted" },
      attempts: [
        { stage: "promotion", status: "promoted", by: "al", submission: "al-1", value: 2.0, at: "2026-12-02T00:00:00Z", model: "gpt\u200B-6" },
        { stage: "pr", status: "promoted", by: "al", submission: "al-2", value: 9.0, at: "2026-12-03T00:00:00Z", model: "gpt-6" },
        { stage: "promotion", status: "baseline", by: "bo", submission: "bo-1", value: 1.0, at: "2026-12-01T00:00:00Z" },
      ],
    },
  ];
  const list = people(cs);
  assert.equal(list.length, 1);
  assert.deepEqual([list[0]!.records, list[0]!.entries, list[0]!.best, list[0]!.models], [1, 2, ["x", 2.0, null], ["gpt-6"]]);
});

test("hostile logins and models are escaped or dropped", () => {
  const evil = "<img src=x onerror=alert(1)>";
  const cs: Json[] = [
    {
      slug: "x", direction: "maximise", state: "open", baseline: { value: 1.0, at: "2026-12-01T00:00:00Z" },
      record: { value: 2.0, by: evil, at: "2026-12-02T00:00:00Z", status: "promoted" },
      attempts: [{ stage: "promotion", status: "promoted", by: evil, model: evil, submission: "javascript:alert(1)", value: 2.0, at: "2026-12-02T00:00:00Z" }],
    },
  ];
  assert.deepEqual(people(cs), []);
  const p = page(cs);
  for (const bad of ["<img", "onerror", "javascript:", "Holds the"]) assert.ok(!p.includes(bad), bad);
  // A model that is markup is text inside <bdi>.
  const ok: Json[] = [
    {
      slug: "x", direction: "maximise", state: "open", baseline: { value: 1.0 },
      attempts: [{ by: "mal", model: "<b>m</b>", at: "2026-12-02T00:00:00Z" }],
    },
  ];
  assert.ok(page(ok).includes("<bdi>&lt;b&gt;m&lt;/b&gt;</bdi>"));
});

test("ordering: records, entries, who joined first, then login by bytes", () => {
  const at = (d: string): string => `2026-12-${d}T00:00:00Z`;
  const row = (by: string, d: string, sub: string, promoted = false): Json => ({
    by, at: at(d), submission: sub, value: 2, ...(promoted ? { stage: "promotion", status: "promoted" } : { stage: "pr", status: "rejected" }),
  });
  const cs: Json[] = [
    {
      slug: "x", direction: "maximise", state: "open", baseline: { value: 1.0 },
      attempts: [
        row("zed", "03", "z-1"), row("bob", "03", "b-1"), row("amy", "03", "a-1"), row("cat", "02", "c-1"),
        row("dan", "05", "d-1", true), row("eve", "04", "e-1"), row("eve", "04", "e-2"), row("bad", "06", "no"),
        { by: "late", at: "not a time", submission: "l-1" },
        // U+FF5E sorts after the astral U+10000 in UTF-16 but before it in UTF-8.
        row("a～", "07", "f-1"), row("a\u{10000}", "07", "g-1"),
      ],
    },
  ];
  // The two odd logins fail the login rule, so they are no one's; "late" joined at no time: last.
  assert.deepEqual(people(cs).map((p) => p.login), ["dan", "eve", "cat", "amy", "bob", "zed", "bad", "late"]);
});

test("models sort by UTF-8 bytes: U+FF5E before U+10000", () => {
  // UTF-16 order would put the astral name (a surrogate pair) first.
  const m = (model: string, sub: string): Json => ({ by: "al", at: "2026-12-02T00:00:00Z", submission: sub, model });
  const cs: Json[] = [{ slug: "x", direction: "maximise", state: "open", baseline: { value: 1.0 }, attempts: [m("a\u{10000}", "1"), m("a\uFF5E", "2")] }];
  assert.deepEqual(people(cs)[0]!.models, ["a\uFF5E", "a\u{10000}"]);
});

// Earlier rounds (web/rounds.ts): web/'s own, not in cb.
const ROUND_TOML = `title = "Round 1"
name = "portable C"
summary = "The first round."
metric = "speedup"
direction = "maximise"
`;
const jsonl = (rows: object[]): string => rows.map((r) => JSON.stringify({ slug: "x", ...r }) + "\n").join("");
const roundBase = { stage: "baseline", status: "baseline", by: "baseline", submission: "baseline", value: 1.0, at: "2026-11-01T00:00:00Z" };
const rounds = (rows: object[]): Rounds => new Map([["x", [parseRound("x", "v1", ROUND_TOML, jsonl([roundBase, ...rows]), [])]]]);
const promoted = (by: string, sub: string, value: number, at: string): object => ({ stage: "promotion", status: "promoted", by, submission: sub, value, at });
const onlyBaseline: Json = {
  slug: "x", direction: "maximise", state: "open", baseline: { value: 1.0, at: "2026-12-01T00:00:00Z" },
  record: { value: 1.0, status: "baseline" },
  attempts: [{ stage: "baseline", status: "baseline", by: "baseline", value: 1.0, at: "2026-12-01T00:00:00Z" }],
};
/** The `<tr>` of `who` on a People page. */
const rowOf = (p: string, who: string): string => {
  const i = p.indexOf(`href="https://github.com/${who}"`);
  assert.ok(i >= 0, who);
  return p.slice(p.lastIndexOf("<tr", i), p.indexOf("</tr>", i));
};

test("no rounds: nothing changes", () => {
  const fixtures: Json[][] = [
    [onlyBaseline],
    [
      {
        slug: "x", direction: "maximise", state: "open", baseline: { value: 1.0, at: "2026-12-01T00:00:00Z" },
        record: { value: 3.0, by: "bea", at: "2026-12-03T00:00:00Z", status: "promoted" },
        attempts: [
          { stage: "promotion", status: "promoted", by: "bea", submission: "bea-2", value: 3.0, at: "2026-12-03T00:00:00Z", model: "m" },
          { stage: "promotion", status: "promoted", by: "al", submission: "al-1", value: 2.0, at: "2026-12-02T00:00:00Z" },
        ],
      },
    ],
  ];
  for (const cs of fixtures) {
    assert.equal(htmlStr(peoplePage(cs, cfg, new Map())), page(cs));
    assert.deepEqual(people(cs, new Map()), people(cs));
  }
  assert.ok(!page(fixtures[1]!).includes("earlier round"));
});

test("an earlier round counts", () => {
  const rs = rounds([
    promoted("alice", "alice-a", 1.5, "2026-11-02T00:00:00Z"),
    { stage: "pr", status: "valid_not_promoted", by: "bob", submission: "bob-b", value: 1.4, at: "2026-11-03T00:00:00Z" },
    promoted("alice", "alice-c", 2.5, "2026-11-04T00:00:00Z"),
  ]);
  const list = people([onlyBaseline], rs);
  const alice = list.find((p) => p.login === "alice")!;
  const bob = list.find((p) => p.login === "bob")!;
  assert.deepEqual([alice.records, alice.entries, alice.won, alice.best], [2, 2, [["x", "v1"]], ["x", 2.5, "v1"]]);
  assert.deepEqual([bob.records, bob.entries, bob.won], [0, 1, []]);
  const p = htmlStr(peoplePage([onlyBaseline], cfg, rs));
  assert.ok(p.includes("<h1>2 people have taken part.</h1>"));
  const a = rowOf(p, "alice");
  assert.match(a, /<span class="crown">Won Round 1 of [^<]* ♛<\/span>/);
  assert.ok(a.includes('<span class="crown">Won Round 1 of x ♛</span>'));
  assert.ok(!rowOf(p, "bob").includes("♛"));
  assert.ok(
    p.includes(
      "<p class=\"intro\">The ♛ crown goes to whoever holds a challenge&#39;s current record, and moves when someone beats it. The winner of an earlier round keeps theirs.</p>",
    ),
  );
});

test("the same person in both rounds", () => {
  const live: Json = {
    slug: "x", direction: "maximise", state: "open", baseline: { value: 1.0, at: "2026-12-01T00:00:00Z" },
    record: { value: 1.2, by: "alice", at: "2026-12-02T00:00:00Z", status: "promoted" },
    attempts: [
      promoted("alice", "alice-a", 1.2, "2026-12-02T00:00:00Z") as Json,
      { stage: "baseline", status: "baseline", by: "baseline", value: 1.0, at: "2026-12-01T00:00:00Z" },
    ],
  };
  const list = people([live], rounds([promoted("alice", "alice-a", 1.5, "2026-11-02T00:00:00Z")]));
  assert.equal(list.length, 1);
  const a = list[0]!;
  assert.deepEqual(
    [a.login, a.records, a.entries, a.joined, a.holds, a.won],
    ["alice", 2, 2, "2026-11-02T00:00:00Z", ["x"], [["x", "v1"]]],
  );
});

test("best across rounds goes by gain", () => {
  const live: Json = {
    slug: "x", direction: "maximise", state: "open", baseline: { value: 1.0, at: "2026-12-01T00:00:00Z" },
    record: { value: 1.2, by: "alice", at: "2026-12-02T00:00:00Z", status: "promoted" },
    attempts: [promoted("alice", "alice-b", 1.2, "2026-12-02T00:00:00Z") as Json],
  };
  const rs = rounds([promoted("alice", "alice-a", 3.0, "2026-11-02T00:00:00Z")]);
  assert.deepEqual(people([live], rs)[0]!.best, ["x", 3.0, "v1"]);
  const a = rowOf(htmlStr(peoplePage([live], cfg, rs)), "alice");
  assert.ok(a.includes("3.000×"), a);
  assert.ok(a.includes('<span class="mini">x · Round 1</span>'), a);
  // Lower than the live gain, it does not.
  assert.deepEqual(people([live], rounds([promoted("alice", "alice-a", 1.1, "2026-11-02T00:00:00Z")]))[0]!.best, ["x", 1.2, null]);
});

test("a hostile login in a round is nobody", () => {
  const evil = "<img src=x>";
  const rs = rounds([{ ...promoted(evil, "e-1", 2.0, "2026-11-02T00:00:00Z"), model: evil }]);
  assert.deepEqual(people([onlyBaseline], rs), []);
  const p = htmlStr(peoplePage([onlyBaseline], cfg, rs));
  assert.ok(!p.includes("<img") && !p.includes("Won ") && !p.includes("earlier round"), p);
  assert.equal(p, page([onlyBaseline]));
});
