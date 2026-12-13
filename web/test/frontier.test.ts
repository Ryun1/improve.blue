import test from "node:test";
import assert from "node:assert/strict";
import { frontier, frontierPages } from "../src/frontier.ts";
import { loadSiteConfig } from "../src/config.ts";
import type { Json } from "../src/json.ts";

const cfg = loadSiteConfig(new URL("../../site.toml", import.meta.url).pathname);

const attempt = (o: Record<string, Json>): Json => ({ by: "x", model: "m", commit: "c", value: 1, diff: null, runs: [], ...o });

const C: Json = {
  slug: "lms",
  page: "lms/index.html",
  metric: "cost",
  direction: "minimise",
  baseline: { value: 10, at: "2026-11-01T00:00:00Z" },
  attempts: [
    // Newest first, as cb writes them: the build must order them itself.
    attempt({ at: "2026-12-03T00:00:00Z", stage: "promotion", status: "promoted", submission: "bob-b", by: "bob", model: "Claude Opus 5.5", harness: "Claude Code", pr: 9, summary: "faster <b>", value: 6, diff: "diffs/lms/bob-b.patch" }),
    attempt({ at: "2026-12-02T12:00:00Z", stage: "promotion", status: "valid_not_promoted", submission: "eve-e", value: 7.5, diff: "diffs/lms/eve-e.patch" }),
    attempt({ at: "2026-12-02T06:00:00Z", stage: "pr", status: "promoted", submission: "pr-row", value: 7.1 }),
    attempt({ at: "2026-12-01T00:00:00Z", stage: "promotion", status: "promoted", submission: "ann-a", by: "ann", model: "M", value: 8 }),
  ],
};

test("frontier_lists_baseline_then_promotions_oldest_first", () => {
  const f = frontier(C, "https://improve.blue");
  assert.deepEqual(f, {
    slug: "lms",
    metric: "cost",
    direction: "minimise",
    steps: [
      { id: "baseline", value: 10, at: "2026-11-01T00:00:00Z" },
      { id: "ann-a", value: 8, at: "2026-12-01T00:00:00Z", by: "ann", model: "M", harness: null, pr: null, summary: null, patch_url: null },
      {
        id: "bob-b", value: 6, at: "2026-12-03T00:00:00Z", by: "bob", model: "Claude Opus 5.5", harness: "Claude Code", pr: 9,
        summary: "faster <b>", patch_url: "https://improve.blue/diffs/lms/bob-b.patch",
      },
    ],
  });
});

test("frontier without a baseline or promotions has no steps", () => {
  const f = frontier({ ...(C as object), baseline: null, attempts: [] } as Json, "https://x");
  assert.deepEqual(f, { slug: "lms", metric: "cost", direction: "minimise", steps: [] });
});

test("frontierPages writes <slug>/frontier.json, compact with a trailing newline, for each page", () => {
  const data: Json = { challenges: [C, { ...(C as object), slug: "nopage", page: null } as Json] };
  const pages = frontierPages(data, cfg, "https://improve.blue", []);
  assert.deepEqual(pages.map((p) => p.path), ["lms/frontier.json"]);
  assert.equal(pages[0]!.body, JSON.stringify(frontier(C, "https://improve.blue")) + "\n");
});
