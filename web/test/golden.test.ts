// Golden pages: every visual change to the site shows as a diff in review. Each fixture is built
// from a pinned commit of this repository (so the goldens move with web/ or the pinned cb, never
// with new results on main) as scripts/ci/site.sh builds the site: cb feed (the pinned one, on
// PATH) writes the data at test time, web/export.ts each record's files, and web/build.ts the
// pages, with the earlier rounds. The files web/ owns are compared with web/test/golden/<name>/:
// the pages, and of assets/ only accent.css and favicon.svg, which are generated from site.toml
// (the rest is web/assets/ byte for byte, already in review). The pages of WHOLE are kept as they
// are; the others, which show the same layouts again (nearly all are submissions' diffs), only as
// a SHA-256 each in hashes.txt, so a change to any page still fails. The inputs are never
// committed. Without cb on PATH these tests skip (scripts/get-cb.sh, then
// PATH="$PWD/.cb/bin:$PATH").
//
//   node --test web/test/golden.test.ts                         compare
//   WEB_GOLDEN_UPDATE=1 node --test web/test/golden.test.ts     rewrite the goldens (an intended change)
//   WEB_GOLDEN_OUT=DIR node --test web/test/golden.test.ts      also copy each built site to DIR/<name>/
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { owned } from "../src/site.ts";
import { checkLinks, rawMarkupProblems, structureProblems, walkHtml } from "./links.ts";

/** The commit every fixture is built from: a commit of main. Bump it deliberately, then
 * regenerate the goldens (WEB_GOLDEN_UPDATE=1) and review their diff. */
const PIN = "7c899761b8e05a74a51a721437302f0ee3e945ad";
const AT = "2026-12-22T00:00:00Z";
const BASE = "https://improve.blue";
const REPO = new URL("../../", import.meta.url).pathname;
const GOLDEN = new URL("./golden/", import.meta.url).pathname;
const UPDATE = process.env["WEB_GOLDEN_UPDATE"] === "1";
const OUT = process.env["WEB_GOLDEN_OUT"];
const HAS_CB = spawnSync("cb", ["--version"], { encoding: "utf8" }).status === 0;
const skip = HAS_CB ? false : "cb is not on PATH (scripts/get-cb.sh, then PATH=\"$PWD/.cb/bin:$PATH\")";
// CI sets WEB_REQUIRE_CB=1: a missing cb is then a failure, not a green skip.
if (!HAS_CB && process.env["WEB_REQUIRE_CB"] === "1") test("cb is on PATH (WEB_REQUIRE_CB=1)", () => assert.fail(skip as string));

function run(cmd: string, args: string[], cwd: string): string {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `${cmd} ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

/** The files under `dir` as relative paths, sorted. */
function files(dir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    for (const n of readdirSync(join(dir, rel === "" ? "." : rel))) {
      const r = rel === "" ? n : `${rel}/${n}`;
      if (statSync(join(dir, r)).isDirectory()) walk(r);
      else out.push(r);
    }
  };
  if (existsSync(dir)) walk("");
  return out.sort();
}

/** The pages kept whole, by fixture: every page that is not a challenge's, the pages of
 * `challenges` (but not their submissions') and the submission pages named. */
const WHOLE: { [name: string]: { challenges: string[]; submissions: string[] } } = {
  repo: {
    challenges: ["aiken-lms", "mldsa44-verify", "plutus-falcon-512", "plutus-ml-dsa-44", "plutus-slh-dsa"],
    // Aiken; a record in raw UPLC, with a compiled .hex file; C.
    submissions: ["aiken-lms/s/ryun1-small-consts.html", "plutus-ml-dsa-44/s/colll78-v8-20261218.html", "mldsa44-verify/s/lisicky-lanes.html"],
  },
  // The entry whose fields and patch carry the needles.
  hostile: { challenges: ["aiken-lms"], submissions: ["aiken-lms/s/cardanochest-marker-byte.html"] },
  edge: { challenges: ["aiken-lms", "plutus-slh-dsa"], submissions: [] },
  private: { challenges: ["aiken-lms"], submissions: ["aiken-lms/s/ryun1-small-consts.html"] },
};
const HASHES = "hashes.txt";

function whole(name: string, path: string): boolean {
  const { challenges, submissions } = WHOLE[name]!;
  if (path.includes("/s/")) return submissions.includes(path);
  const [top, rest] = path.split("/");
  return rest === undefined || ["assets", "how", "join", "people"].includes(top!) || challenges.includes(top!);
}

/** What is kept of a build: the whole files, and hashes.txt with a `<sha256>  <path>` line for each other. */
function kept(name: string, got: Map<string, Buffer>): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let hashes = "";
  for (const [f, b] of got) {
    if (whole(name, f)) out.set(f, b);
    else hashes += `${createHash("sha256").update(b).digest("hex")}  ${f}\n`;
  }
  return out.set(HASHES, Buffer.from(hashes));
}

/** The two assets generated from site.toml; the other files of assets/ are web/assets/'s. */
const GENERATED = ["assets/accent.css", "assets/favicon.svg"];

/** What web/ owns in `site`, of assets/ only GENERATED: [path, bytes]. */
function ownedFiles(site: string): Map<string, Buffer> {
  const data = JSON.parse(readFileSync(join(site, "challenges.json"), "utf8"));
  const mine = [...owned(data).filter((o) => o !== "assets/"), ...GENERATED];
  const out = new Map<string, Buffer>();
  for (const f of files(site)) {
    if (mine.some((o) => (o.endsWith("/") ? f.startsWith(o) : f === o))) out.set(f, readFileSync(join(site, f)));
  }
  return out;
}

const built = new Map<string, string>();
const temps: string[] = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
function build(name: string): string {
  const have = built.get(name);
  if (have !== undefined) return have;
  const work = mkdtempSync(join(tmpdir(), `web-golden-${name}-`));
  temps.push(work);
  const repo = join(work, "repo");
  const site = join(work, "site");
  run("bash", [join(REPO, "scripts/dev/web-fixture.sh"), "--from", PIN, name, repo], REPO);
  run("cb", ["feed", "--root", join(repo, "challenges"), "--out", site, "--base-url", BASE, "--at", AT], repo);
  const root = join(repo, "challenges");
  run("node", [join(REPO, "web/export.ts"), "--data", site, "--root", root, "--cb", "cb", "--base-url", BASE, "--commit", PIN], REPO);
  run("node", [join(REPO, "web/build.ts"), "--data", site, "--site-toml", join(repo, "site.toml"), "--base-url", BASE, "--root", root], REPO);
  if (OUT !== undefined) cpSync(site, join(OUT, name), { recursive: true });
  built.set(name, site);
  return site;
}

for (const name of Object.keys(WHOLE)) {
  test(`golden pages: ${name}`, { skip }, () => {
    const site = build(name);
    const got = kept(name, ownedFiles(site));
    const dir = join(GOLDEN, name);
    if (UPDATE) {
      rmSync(dir, { recursive: true, force: true });
      for (const [f, b] of got) {
        mkdirSync(dirname(join(dir, f)), { recursive: true });
        writeFileSync(join(dir, f), b);
      }
    } else {
      assert.deepEqual([...got.keys()].sort(), files(dir), `the files differ from web/test/golden/${name}/`);
      for (const [f, b] of got) {
        const want = readFileSync(join(dir, f));
        const only = f === HASHES ? " (pages kept as a hash: to see what changed, build before and after with WEB_GOLDEN_OUT and diff)" : "";
        if (!b.equals(want)) assert.equal(b.toString("utf8"), want.toString("utf8"), `${name}/${f}${only}`);
      }
    }
  });

  test(`links and structure: ${name}`, { skip }, () => {
    const site = build(name);
    assert.deepEqual(checkLinks(site, BASE), []);
    for (const rel of walkHtml(site)) {
      assert.deepEqual(structureProblems(readFileSync(join(site, rel), "utf8")), [], rel);
    }
    if (name === "hostile") {
      const pages = walkHtml(site).map((rel) => readFileSync(join(site, rel), "utf8"));
      for (const t of pages) {
        assert.deepEqual(rawMarkupProblems(t), []);
        assert.doesNotMatch(t, /<img src=x|<svg onload/);
      }
      assert.ok(pages.some((t) => t.includes("&lt;/script&gt;")), "no page shows the escaped needle");
    }
  });
}
