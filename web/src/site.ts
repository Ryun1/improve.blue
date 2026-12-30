// The site build (cb 0.6.3 pages.rs `write`): reads cb feed's output in place, renders the pages
// it owns and rewrites them, and leaves everything else (feeds/, diffs/, challenges.json,
// state.json, anything unrelated) alone.
import { readFileSync, readdirSync, mkdirSync, rmSync, writeFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { accents } from "./config.ts";
import type { SiteConfig } from "./config.ts";
import { accentCss, droppedSoFar, faviconSvg } from "./html.ts";
import { challengePages, recordExport, type RecordExport } from "./challenge.ts";
import { frontierPages } from "./frontier.ts";
import { submissionPages } from "./submission.ts";
import { briefPages } from "./brief.ts";
import { hubPage } from "./hub.ts";
import { peoplePage, TITLE as PEOPLE_TITLE, DESCRIPTION as PEOPLE_DESCRIPTION } from "./people.ts";
import { howPage, TITLE as HOW_TITLE, DESCRIPTION as HOW_DESCRIPTION } from "./how.ts";
import { joinPage, TITLE as JOIN_TITLE, DESCRIPTION as JOIN_DESCRIPTION } from "./join.ts";
import { menuItems, notFoundPage, page } from "./layout.ts";
import type { Html } from "./html.ts";
import type { Json } from "./json.ts";
import { arr, get, strOf } from "./json.ts";
import { isSlug, pageSlugs } from "./slugs.ts";
import { checkShape } from "./shape.ts";
import { loadRounds, type Rounds } from "./rounds.ts";
import { loadClosings, type Closings } from "./closing.ts";

export { isSlug, pageSlugs };

const SCHEMA = 2;

export type Page = { path: string; body: string };
/** `[path under the data dir, text]`, one per file under `diffs/`. */
export type Patches = [string, string][];
/** Each challenge's checked `<slug>/record.json` (web/export.ts's output), by slug; a challenge
 * without one (or with one the build refused) is not in it. */
export type Exports = Map<string, RecordExport>;
export type Renderer = (data: Json, cfg: SiteConfig, base: string, patches: Patches, exports?: Exports, rounds?: Rounds, closings?: Closings) => Page[];

/** The cb-rendered paths the generator deletes and rewrites, besides each listed challenge's
 * `<slug>/index.html`, `<slug>/agent.md`, `<slug>/s/` and `<slug>/frontier.json` (see `owned`;
 * the last is web/'s own, cb writes none). A trailing `/` is a directory. */
const OWNED: readonly string[] = ["index.html", "404.html", "agent.md", "assets/", "join/", "how/", "people/"];

/** Everything the build deletes before it rewrites. */
export function owned(data: Json): string[] {
  return [...OWNED, ...pageSlugs(data).flatMap((s) => [`${s}/index.html`, `${s}/agent.md`, `${s}/s/`, `${s}/frontier.json`])];
}

/** The page functions Tasks 6-12 add to. */
export const render: Renderer = (data, cfg, base, patches, exports = new Map(), rounds = new Map(), closings = new Map()) =>
  pages.flatMap((p) => p(data, cfg, base, patches, exports, rounds, closings));
/** `join/`, `people/` and `how/` (pages.rs `join_doc`, `people_doc`, `how_doc`): depth 1, no scripts or alternates. */
function innerPage(path: string, title: string, description: string, main: (data: Json, cfg: SiteConfig, rounds: Rounds) => Html): Renderer {
  return (data, cfg, base, _patches, _exports, rounds = new Map()) => [
    {
      path,
      body: page(
        {
          cfg,
          menu: menuItems(data, cfg, 1),
          depth: 1,
          title,
          description,
          scripts: [],
          alternates: [],
          home: false,
          generatedAt: strOf(get(data, "generated_at")),
          base,
        },
        main(data, cfg, rounds),
      ),
    },
  ];
}
const joinPages = innerPage("join/index.html", JOIN_TITLE, JOIN_DESCRIPTION, (d, c) => joinPage(arr(get(d, "challenges")), c));
const peoplePages = innerPage("people/index.html", PEOPLE_TITLE, PEOPLE_DESCRIPTION, (d, c, r) => peoplePage(arr(get(d, "challenges")), c, r));
const howPages = innerPage("how/index.html", HOW_TITLE, HOW_DESCRIPTION, howPage);
/** The registry: each page function adds its pages here. */
export const pages: Renderer[] = [notFoundPage, hubPage, challengePages, submissionPages, joinPages, howPages, peoplePages, briefPages, frontierPages];

const ASSETS = ["style.css", "theme.js", "lib.js", "enhance.js", "aero.css", "aero-wall.svg", "instrument-sans.woff2", "link-card.png"];
const ASSET_DIR = new URL("../assets/", import.meta.url);

/** `assets/`: the eight shipped files byte for byte, then the two generated from `site.toml`. */
function assetFiles(cfg: SiteConfig): [string, Uint8Array | string][] {
  const [light, dark] = accents(cfg);
  return [
    ...ASSETS.map((n): [string, Uint8Array] => [`assets/${n}`, readFileSync(new URL(n, ASSET_DIR))]),
    ["assets/accent.css", accentCss(light, dark)],
    ["assets/favicon.svg", faviconSvg(light)],
  ];
}

function readPatches(dir: string): Patches {
  const out: Patches = [];
  const walk = (rel: string): void => {
    let names: string[];
    try {
      names = readdirSync(join(dir, rel)).sort();
    } catch {
      return;
    }
    for (const n of names) {
      const r = `${rel}/${n}`;
      if (statSync(join(dir, r)).isDirectory()) walk(r);
      else out.push([r, readFileSync(join(dir, r), "utf8")]);
    }
  };
  walk("diffs");
  return out;
}

/** `<slug>/record.json` of each listed challenge with a page, where the export step wrote one.
 * One that does not parse or check (`recordExport`) is left out with a `web: warning:` line:
 * the page is still built, without its "Get the record" box. */
function readExports(dataDir: string, data: Json, base: string): Exports {
  const out: Exports = new Map();
  for (const slug of pageSlugs(data)) {
    const path = `${slug}/record.json`;
    let src: string;
    try {
      src = readFileSync(join(dataDir, path), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      process.stderr.write(`web: warning: ${path}: ${(e as Error).message}\n`);
      continue;
    }
    let r: RecordExport | string;
    try {
      r = recordExport(JSON.parse(src) as Json, base, slug);
    } catch (e) {
      r = (e as Error).message;
    }
    if (typeof r === "string") process.stderr.write(`web: warning: ${path}: ${r}; the page has no "Get the record" box\n`);
    else out.set(slug, r);
  }
  return out;
}

/** Throws `Error(message)`, before anything is written, for data the generator will not render. */
export function check(dataDir: string): Json {
  let src: string;
  try {
    src = readFileSync(join(dataDir, "challenges.json"), "utf8");
  } catch {
    throw new Error(`${dataDir} is not cb feed output (no challenges.json)`);
  }
  let data: Json;
  try {
    data = JSON.parse(src) as Json;
  } catch (e) {
    throw new Error(`${join(dataDir, "challenges.json")}: ${(e as Error).message}`);
  }
  if (!Array.isArray(get(data, "challenges"))) throw new Error("challenges.json has no challenges array");
  const v = get(data, "site_schema_version");
  if (v !== SCHEMA) throw new Error(`site_schema_version ${JSON.stringify(v)} is not supported (web/ renders ${SCHEMA})`);
  for (const c of arr(get(data, "challenges"))) {
    const slug = strOf(get(c, "slug"));
    const no = (what: string): Error => new Error(`${slug}: ${what} is not supported by web/ (cb renders it)`);
    if (get(c, "family") === "research") throw no("family research");
    const mode = get(c, "submission_mode");
    if (mode !== "patch") throw no(`submission_mode ${JSON.stringify(mode)}`);
  }
  // cb changes page data without bumping the schema version, and the renderer reads leniently:
  // refuse a challenges.json that is not the shape it was written against.
  const problems = checkShape(data);
  if (problems.length > 0) throw new Error(`challenges.json is not the shape web/ renders:\n${problems.join("\n")}`);
  return data;
}

/** `root` is the repository's `challenges/` (build.ts `--root`): each listed challenge's earlier
 * rounds are read from its `history/` (web/rounds.ts), and each closed one's result from its
 * `closing.toml` (web/closing.ts). Without it there are none, and the pages are cb's byte for
 * byte. */
export function build(dataDir: string, cfg: SiteConfig, baseUrl: string, root?: string): number {
  if (cfg.theme !== "aero") throw new Error(`site.toml: theme ${JSON.stringify(cfg.theme)} is not supported by web/ (cb renders it)`);
  const data = check(dataDir);
  const files: [string, Uint8Array | string][] = assetFiles(cfg);
  const out = resolve(dataDir);
  const droppedBefore = droppedSoFar();
  const rounds: Rounds = root === undefined ? new Map() : loadRounds(root, pageSlugs(data));
  // Only a closed challenge has a result to show: a closing.toml may be merged before it closes.
  const shut = pageSlugs(data).filter((s) => arr(get(data, "challenges")).some((c) => get(c, "slug") === s && get(c, "state") === "closed"));
  const closings: Closings = root === undefined ? new Map() : loadClosings(root, shut);
  for (const p of render(data, cfg, baseUrl, readPatches(dataDir), readExports(dataDir, data, baseUrl), rounds, closings)) {
    if (resolve(out, p.path).slice(0, out.length + 1) !== out + "/") throw new Error(`${p.path}: not a path under the output`);
    files.push([p.path, p.body]);
  }
  // Rendered in full: now rewrite what the site owns, and nothing else.
  for (const o of owned(data)) rmSync(join(dataDir, o), { recursive: true, force: true });
  for (const [path, body] of files) {
    const p = join(dataDir, path);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, body);
  }
  // A restricted attribute whose value failed its rule was left out: the page is still safe,
  // but may mean something else (a `hidden` dropped shows a control). cb prints the same line
  // with `site:`; build.ts's messages all start `web:`.
  const dropped = droppedSoFar() - droppedBefore;
  if (dropped > 0) process.stderr.write(`web: warning: ${dropped} attribute(s) left out because their value failed its rule\n`);
  return files.length;
}
