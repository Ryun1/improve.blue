// A challenge's page (cb 0.6.3 pages/challenge.rs, patch mode, and pages.rs's `challenge_page`
// wrapper): `<slug>/index.html`. The hero (what it is, in the challenge's own words, and its
// diagram), where it stands, the progress chart, the records, the room left in a transaction,
// how to enter and the about section.
//
// Every string from a submission (login, model, summary) goes in through `untrusted`;
// repository text (`context.toml`'s display fields) through `untrustedPlain`; links only through
// `Href`. Not ported: the research page, and the in-place/research branches of Enter (a patch
// challenge always has a generated prompt, and the build refuses any other mode); `#not-checked`,
// `#why`, `#targets` and `#data` are only used by cb's research page.
//
// `#rounds`, "Earlier rounds", is web/'s own (cb has no rounds): each round read from the
// challenge's `history/` (web/rounds.ts), with who took part and its records. So are `#results`
// and `#next` of a closed challenge with a `closing.toml` (web/closing.ts).
import { mesh, seed, term } from "./art.ts";
import { limitRows, login } from "./brief.ts";
import { comparables, recordChart, summary } from "./chart.ts";
import { isId, type SiteConfig } from "./config.ts";
import { ada, adaCost, adaView, displayName, displayTitle as title } from "./data.ts";
import {
  a, aAttrs, avatar, caption, concat, EMPTY, el, Href, ident, isEmpty, Repo, stackCell, stackCol, stackRow, stackRowHead,
  stackTable, text, untrusted, untrustedPlain, type Html,
} from "./html.ts";
import { hasRecord, holder, mini, NO_ONE_YET, people, pill, section as hubSection, standing, timeHtml, times } from "./hub.ts";
import { menuItems, page } from "./layout.ts";
import { arr, asU64, finite, get, set, strOf, type Json } from "./json.ts";
import * as num from "./num.ts";
import * as prompt from "./prompt.ts";
import type { Bench, BenchRow, Closing, Closings, Demo } from "./closing.ts";
import { patchPath, type Round, type Rounds } from "./rounds.ts";
import { rustFixed } from "./rustfmt.ts";
import { isSlug, pageSlugs } from "./slugs.ts";
import type { Exports, Page, Patches } from "./site.ts";
import { pagePath } from "./submission.ts";
import { stripInvisible } from "./text.ts";

/** The page sits one directory down: `<slug>/index.html`. */
const DEPTH = 1;

/** How many records show before "Show all N records". */
const RECORDS_SHOWN = 5;

const same = (x: Json, y: string): boolean => x === y;

function section(id: string, heading: string, body: Html): Html {
  return el("section", [["id", id]], concat([el("h2", [], text(heading)), body]));
}

function dlRow(term_: string, def: Html): Html {
  return concat([el("dt", [], text(term_)), el("dd", [], def)]);
}

/** The metric in words: its label from `context.metrics`, else its key. */
export function metricLabel(c: Json): string {
  const key = strOf(get(c, "metric"));
  for (const m of arr(get(c, "context", "metrics"))) {
    if (get(m, "key") === key) return set(get(m, "label")) ?? key;
  }
  return key;
}

export function betterWords(c: Json): string {
  return get(c, "direction") === "maximise" ? "higher is better" : "lower is better";
}

/** The attempt that set the standing record (newest first): the record's submission, else the
 * promoted entry at the record's time. */
function recordEntry(c: Json): Json | null {
  if (num.recordIsBaseline(c)) return null;
  const id = strOf(get(c, "record", "submission"));
  const at = strOf(get(c, "record", "at"));
  if (id === "" && at === "") return null;
  return (
    arr(get(c, "attempts")).find(
      (x) => get(x, "status") === "promoted" && (id === "" ? same(get(x, "at"), at) : same(get(x, "submission"), id)),
    ) ?? null
  );
}

/** `value_text` with U+2212 for minus, as the page prints numbers. */
function vt(c: Json, v: number | null): string {
  return num.minus(num.valueText(c, v));
}

/** What one unit of the cost is, `[cost].per` ("signature check"), else "check". */
function per(c: Json): Html {
  const p = set(get(c, "cost", "per"));
  return p === null ? text("check") : untrustedPlain(p);
}

/** The promoted entries, newest first (as the attempts are listed). */
function records(c: Json): Json[] {
  return arr(get(c, "attempts")).filter((x) => get(x, "status") === "promoted");
}

/** `1 record`, `6 records`. */
function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** `#hero`: the state and the parameters, the headline (the page's one `<h1>`), the plain
 * paragraphs and two buttons; beside them the board; under both, the progress chart. */
function hero(c: Json, generatedAt: string, closing: Closing | null): Html {
  const state = strOf(get(c, "state"));
  const copy: Html[] = [
    el("p", [["class", "crumb"]], concat([a(Href.internal("index.html", DEPTH), text("Challenges")), text(" / "), untrustedPlain(title(c))])),
  ];
  let eyebrow = state === "open" ? pill("pill open", text("Open")) : state === "pending" ? pill("pill", text("Opening")) : pill("pill", text("Closed"));
  const params = set(get(c, "display", "params"));
  if (params !== null) eyebrow = concat([eyebrow, text(" "), el("span", [["class", "params"]], untrustedPlain(params))]);
  copy.push(el("p", [["class", "eyebrow"]], eyebrow));
  const headline = set(get(c, "display", "headline")) ?? set(get(c, "context", "one_line")) ?? title(c);
  copy.push(el("h1", [], untrustedPlain(headline)));
  const plain = arr(get(c, "display", "plain"))
    .map(set)
    .filter((s): s is string => s !== null);
  if (plain.length === 0) {
    const s = set(get(c, "summary"));
    if (s !== null) copy.push(el("p", [], untrustedPlain(s)));
  }
  for (const p of plain) copy.push(el("p", [], untrustedPlain(p)));
  const [target, label] =
    closing !== null ? ["results", "See the results"] : state === "closed" ? ["records", "See the records"] : ["enter", "Enter this challenge →"];
  const buttons = concat([
    aAttrs(Href.fragment(target), [["class", "button"]], text(label)),
    closing !== null
      ? aAttrs(Href.fragment("next"), [["class", "button outline"]], text("Pick up the work"))
      : aAttrs(Href.internal("how/index.html", DEPTH), [["class", "button outline"]], text("How it works")),
  ]);
  copy.push(el("p", [["class", "buttons"]], buttons));
  const parts: Html[] = [el("div", [], concat(copy))];
  parts.push(board(c));
  const p = progress(c, generatedAt);
  if (p !== null) parts.push(p);
  return el("section", [["id", "hero"], ["class", "hero"]], concat(parts));
}

/** One stat of `#stands`: its name, its value and a line under it. */
function stat(valueClass: string, key: string, value: Html, sub: Html): Html {
  return el(
    "div",
    [["class", "stat"]],
    concat([el("dt", [], text(key)), el("dd", [["class", valueClass]], value), el("dd", [["class", "s"]], sub)]),
  );
}

/** The sentence that opens `#stands`. */
function standsLead(c: Json): Html {
  const state = strOf(get(c, "state"));
  const base = finite(get(c, "baseline", "value"));
  const rec = hasRecord(c) ? finite(get(c, "record", "value")) : null;
  if (state === "pending" || base === null) {
    return text(state === "closed" ? "Closed without a result." : "The bar is set by the first run on main.");
  }
  const closed = state === "closed";
  const lead: Html[] = [text(closed ? "Closed. " : "")];
  const cost = adaCost(c);
  if (rec !== null && cost !== null) {
    const [now, was] = cost;
    lead.push(text("One "), per(c), text(` now costs ${ada(now)}, down from ${ada(was)}. That's ${times(was / now)} cheaper than where we started.`));
  } else if (rec !== null) {
    const word = closed ? "The final record is" : "The record is";
    lead.push(text(`${word} ${vt(c, rec)}, ${num.gainText(c, rec, base)} on the starting program's ${vt(c, base)}.`));
  } else if (closed) {
    lead.push(text(`No record was set; the baseline was ${vt(c, base)}.`));
  } else {
    lead.push(text(`${NO_ONE_YET}.`));
    if (cost !== null) lead.push(text(" One "), per(c), text(` costs ${ada(cost[1])}.`));
  }
  return concat(lead);
}

/** A person: their GitHub avatar (when the login passes `Href.user`'s rule) and their login,
 * crowned (`♛`) when they hold the record. */
export function person(login: string, crowned: boolean): Html {
  const parts: Html[] = [];
  const src = Href.avatar(login, 64);
  if (src !== null) parts.push(avatar(src, "av", 24));
  if (crowned) parts.push(text("♛ "));
  parts.push(untrusted(login));
  return concat(parts);
}

/** The board beside the hero's words (`#stands`). */
function board(c: Json): Html {
  const state = strOf(get(c, "state"));
  const base = finite(get(c, "baseline", "value"));
  const attrs: [string, string][] = [["id", "stands"], ["class", "board"]];
  if (state === "pending" || base === null) {
    return el("div", attrs, el("p", [["class", "lead"]], standsLead(c)));
  }
  const rec = hasRecord(c) ? finite(get(c, "record", "value")) : null;
  const cost = adaCost(c);
  let big: string;
  let unit: Html;
  let cheaper: string | null = null;
  let sub: Html;
  if (rec !== null && cost !== null) {
    const [now, was] = cost;
    big = ada(now);
    unit = concat([text("per "), per(c)]);
    cheaper = `${times(was / now)} cheaper`;
    sub = text(`was ${ada(was)}`);
  } else if (cost !== null) {
    big = ada(cost[1]);
    unit = concat([text("per "), per(c)]);
    sub = standsLead(c);
  } else {
    big = vt(c, rec ?? base);
    unit = concat([untrustedPlain(metricLabel(c)), text(`, ${betterWords(c)}`)]);
    sub = standsLead(c);
    if (num.inAda(c) && rec !== null && rec > 0) {
      cheaper = `${times(base / rec)} cheaper`;
      sub = text(`was ${vt(c, base)}`);
    }
  }
  const unitClass = cost !== null ? "big-u" : "big-u big-label";
  // A long number gets a smaller size, so that it stays on one line.
  let fig = el("span", [["class", [...big].length >= 9 ? "big-n big-n-long" : "big-n"]], text(big));
  if (!isEmpty(unit)) fig = concat([fig, text(" "), el("span", [["class", unitClass]], unit)]);
  const body: Html[] = [el("p", [["class", "big"]], fig)];
  if (cheaper !== null) body.push(el("p", [["class", "big-x"]], text(cheaper)));
  body.push(el("p", [["class", "big-sub"]], sub));
  const stats: Html[] = [];
  const login = holder(c);
  let who: Html;
  let since: Html;
  if (login !== null) {
    who = profile(login, true);
    since = concat([text("since "), timeHtml(strOf(get(c, "record", "at")))]);
  } else if (hasRecord(c)) {
    who = text("–");
    since = timeHtml(strOf(get(c, "record", "at")));
  } else {
    who = text("No one yet");
    since = text("the starting program holds");
  }
  stats.push(stat("v-holder", "Record holder", who, since));
  if (state !== "closed") {
    const t = num.targetText(c);
    const score = set(get(c, "score_to_beat"));
    if (t !== null) stats.push(stat("v-take", "To take the crown", text(num.minus(t)), text(score === null ? num.minStep(c) : `score ${num.minus(score)}, ${num.minStep(c)}`)));
  }
  body.push(el("dl", [["class", "stats"]], concat(stats)));
  if (state !== "closed") {
    const note = num.pairedBarNote(c);
    if (note !== null) body.push(el("p", [["class", "note"]], text(note)));
  }
  const right = `${count(people(c), "person", "people")} · ${count(records(c).length, "record", "records")}`;
  body.push(el("p", [["class", "board-count"]], text(right)));
  return el("div", attrs, concat(body));
}

/** `#progress`: the chart at both sizes and the same facts as a sentence. null without a baseline. */
function progress(c: Json, generatedAt: string): Html | null {
  const wide = recordChart(c, generatedAt, "wide");
  if (wide === null) return null;
  const narrow = recordChart(c, generatedAt, "narrow");
  if (narrow === null) return null;
  const note = summary(c);
  if (note === null) return null;
  const body = concat([el("h2", [["class", "vh"]], text("Progress")), wide, narrow, el("p", [["class", "chart-note"]], text(note)), compared(c) ?? EMPTY]);
  return el("div", [["id", "progress"], ["class", "hero-chart"]], body);
}

/** Under the chart of a challenge shown in ada: what each comparable `[[targets]]` costs, dearest
 * first, then the record (or the starting program), as bars from 0 with a number each. The chart's
 * scale is the records', where most of these would be far off it. null without a target. */
function compared(c: Json): Html | null {
  const others = comparables(c).sort((x, y) => y[1] - x[1]);
  const now = standing(c);
  if (!num.inAda(c) || others.length === 0 || now === null || !(now > 0)) return null;
  const record = hasRecord(c);
  const most = Math.max(others[0]![1], now);
  const row = (label: Html, v: number, under: Html, cls: string): Html => {
    const bar = el(
      "svg",
      [["class", "vs-bar"], ["aria-hidden", "true"], ["focusable", "false"], ["viewBox", "0 0 1000 12"], ["preserveAspectRatio", "none"]],
      el("rect", [["x", "0"], ["y", "0"], ["width", barWidth(v, most)], ["height", "12"]], EMPTY),
    );
    return el("li", cls === "" ? [] : [["class", cls]], concat([el("span", [["class", "vs-who"]], label), bar, el("span", [["class", "vs-n"]], concat([el("b", [], text(`${rustFixed(v, 1)} ₳`)), mini(under)]))]));
  };
  const rows = others.map(([label, v]) => row(untrustedPlain(label), v, text(`${times(v / now)} the ${record ? "record" : "starting program"}`), ""));
  const by = holder(c);
  rows.push(row(text(record ? "Record" : "Starting program"), now, by === null ? EMPTY : untrusted(by), "vs-now"));
  // What the targets' notes say, each once.
  const notes = [...new Set(arr(get(c, "targets")).map((t) => set(get(t, "note"))).filter((s): s is string => s !== null))];
  const note = concat([untrustedPlain(metricLabel(c)), text(", lower is better."), ...notes.flatMap((s) => [text(" "), untrustedPlain(s)])]);
  return el("div", [["class", "vs"]], concat([el("h3", [], text("Compared with existing strategies")), el("ul", [], concat(rows)), el("p", [["class", "chart-note"]], note)]));
}

/** Rust's `str::lines`: split on `\n`, a trailing `\r` dropped, no empty last line. */
function rustLines(s: string): string[] {
  if (s === "") return [];
  const ls = s.split("\n");
  if (ls[ls.length - 1] === "") ls.pop();
  return ls.map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
}

/** `#about`, "About <name>": the diagram in a terminal window over a faceted mesh, and the
 * `[[links]]` as "Learn more". null with neither. */
function aboutSection(c: Json): Html | null {
  let artBox = EMPTY;
  const diagram = get(c, "display", "diagram");
  if (typeof diagram === "string") {
    const lines = rustLines(diagram.replace(/^\n+|\n+$/g, "")).map((l): [string, string] => ["", stripInvisible(l)]);
    const name = stripInvisible(set(get(c, "display", "diagram_title")) ?? "diagram.txt");
    const sd = seed(`challenge ${strOf(get(c, "slug"))}`);
    const parts: Html[] = [mesh(500, 360, 9, 6, sd, "fill", "diagmesh"), term(name, lines)];
    const cap = set(get(c, "display", "diagram_caption"));
    if (cap !== null) parts.push(el("p", [["class", "diagcap"]], untrustedPlain(cap)));
    artBox = el("div", [["class", "art diagram"]], concat(parts));
  }
  const links: Html[] = [];
  for (const l of arr(get(c, "display", "links"))) {
    const href = Href.external(strOf(get(l, "url")));
    if (href === null) continue;
    const label = set(get(l, "label"));
    if (label === null) continue;
    let li = a(href, untrustedPlain(label));
    const n = set(get(l, "note"));
    if (n !== null) li = concat([li, el("span", [["class", "mini"]], untrustedPlain(n))]);
    links.push(el("li", [], li));
  }
  if (isEmpty(artBox) && links.length === 0) return null;
  const body: Html[] = [];
  if (links.length > 0) {
    body.push(el("div", [], concat([el("h3", [], text("Learn more")), el("ul", [["class", "links"]], concat(links))])));
  }
  body.push(artBox);
  const h2 = concat([text("About "), untrustedPlain(displayName(c))]);
  const sec = concat([el("div", [["class", "head"]], el("h2", [], h2)), el("div", [["class", "about"]], concat(body))]);
  return el("section", [["id", "about"]], sec);
}

/** A share of a transaction's limit in words: `38%`, `under 1%`. */
function share(v: number, limit: number): string {
  const p = (v / limit) * 100;
  return p > 0 && p < 0.5 ? "under 1%" : `${rustFixed(p, 0)}%`;
}

/** A width in the budget bar's 1000-unit viewBox. */
function barWidth(v: number, limit: number): string {
  return rustFixed(Math.min(Math.max((v / limit) * 1000, 0), 1000), 1);
}

/** `#budget`, "Room left in a transaction". null without a `[[budget]]` entry that has a limit
 * and a value now. */
function budgetSection(c: Json): Html | null {
  const rows: Html[] = [];
  for (const r of arr(get(c, "budget"))) {
    const label = set(get(r, "label")) ?? set(get(r, "key"));
    if (label === null) continue;
    const limit = finite(get(r, "limit"));
    if (limit === null || !(limit > 0)) continue;
    const now = finite(get(r, "now"));
    if (now === null) continue;
    const started = finite(get(r, "started"));
    let pct = text(share(now, limit));
    if (started !== null && share(started, limit) !== share(now, limit)) {
      pct = concat([pct, text(" "), el("span", [["class", "was"]], text(`(was ${share(started, limit)})`))]);
    }
    const rect = (cls: string, y: string, h: string, w: string): Html =>
      el("rect", [["class", cls], ["x", "0"], ["y", y], ["width", w], ["height", h]], EMPTY);
    const bars = concat([
      rect("b-lim", "0", "12", "1000.0"),
      rect("b-was", "0", "12", started === null ? "0.0" : barWidth(started, limit)),
      rect("b-now", "3", "6", barWidth(now, limit)),
    ]);
    const svg = el(
      "svg",
      [["class", "budget-bar"], ["aria-hidden", "true"], ["focusable", "false"], ["viewBox", "0 0 1000 12"], ["preserveAspectRatio", "none"]],
      bars,
    );
    const li = concat([el("b", [], untrustedPlain(label)), svg, el("span", [["class", "b-pct"]], pct)]);
    rows.push(el("li", [], li));
  }
  if (rows.length === 0) return null;
  const lead = concat([text("How much of a transaction's fixed allowance one "), per(c), text(" takes. The less it takes, the more is left for everything else.")]);
  const body = concat([el("p", [["class", "note"]], lead), el("ul", [["class", "budget"]], concat(rows))]);
  const key = (cls: string, word: string): Html => el("li", [], concat([el("span", [["class", cls]], EMPTY), text(word)]));
  const legend = el(
    "ul",
    [["class", "legend"], ["aria-hidden", "true"]],
    concat([key("key key-now", "Now"), key("key key-was", "Start"), key("key key-lim", "Limit")]),
  );
  return hubSection("budget", "Room left in a transaction", legend, body);
}

const RECORD_COLS = ["Who", "What they changed", "Result", "When", "Links"];

/** One record's row: who (♛ on the holder) and with which model, what they changed, the score
 * and its cost per check, when, and links to its pull request and its patch. `patch` is given
 * for a row of an earlier round (`roundBlock`): its patch file on GitHub, or null for none, in
 * place of the `diff` links; and there a `by` that is not a login is nobody. */
function recordRow(c: Json, r: Json, crowned: boolean, repo: Repo | null, patch?: Href | null): Html {
  const round = patch !== undefined;
  const by = round ? login(get(r, "by")) : set(get(r, "by"));
  let who: Html = by === null ? text("–") : crowned ? el("span", [["class", "crown who"]], profile(by, true)) : el("b", [["class", "who"]], profile(by, false));
  const model = set(get(r, "model"));
  if (model !== null) who = concat([who, mini(concat([text("with "), untrusted(model)]))]);
  const sum = set(get(r, "summary"));
  const what = sum === null ? text("–") : untrusted(sum);
  const v = finite(get(r, "value"));
  const scoreText = num.minus(num.valueByBar(c, v));
  const cost = adaCost(c);
  let score: Html;
  if (cost !== null && v !== null && v > 0) {
    score = concat([
      el("b", [["class", "now"]], text(`${ada(cost[1] / v)} per check`)),
      mini(text(`${times(v)} cheaper · score ${scoreText}`)),
    ]);
  } else {
    const own = set(get(r, "score"));
    const base = finite(get(c, "baseline", "value"));
    score =
      num.inAda(c) && own !== null && v !== null && v > 0 && base !== null
        ? concat([el("b", [["class", "now"]], text(scoreText)), mini(text(`${times(base / v)} cheaper · score ${num.minus(own)}`))])
        : text(scoreText);
  }
  if (isEmpty(score)) score = text("–");
  const links: Html[] = [];
  const diff = round ? null : get(r, "diff");
  const pp = typeof diff === "string" ? pagePath(strOf(get(c, "slug")), diff) : null;
  const pageHref = pp === null ? null : Href.internal(pp, DEPTH);
  if (pageHref !== null) links.push(a(pageHref, text("See the changes")));
  const pr = asU64(get(r, "pr"));
  if (repo !== null && pr !== null) links.push(a(Href.pr(repo, pr), text(`PR #${pr}`)));
  if (pageHref === null && typeof diff === "string") {
    const h = Href.internal(diff, DEPTH);
    if (h !== null) links.push(a(h, text("Patch")));
  }
  if (patch) links.push(a(patch, text("Patch")));
  // One span: a phone's stacked cell is a grid, which would put the " · " on a line of its own.
  const linksCell = links.length === 0 ? text("–") : el("span", [], concat(links.map((l, i) => (i === 0 ? l : concat([text(" · "), l])))));
  const cells = concat([
    stackRowHead(el("div", [], who)),
    stackCell("What they changed", "", what),
    stackCell("Result", "num", el("div", [], score)),
    stackCell("When", "", timeHtml(strOf(get(r, "at")))),
    stackCell("Links", "", linksCell),
  ]);
  return stackRow([], cells);
}

/** A records table of `rows`, captioned `name`. */
function recordsTable(name: Html, rows: Html): Html {
  const cols = concat(RECORD_COLS.map((c) => stackCol(text(c))));
  return stackTable("records", caption(name, false), cols, rows);
}

/** `#records`: every record, newest first, the first five shown and the rest in a `<details>`;
 * then the open pull requests (`enhance.js` lists them from the deploy's `state.json`). */
function recordsSection(c: Json, cfg: SiteConfig): Html {
  const repo = publicRepo(cfg);
  const recs = records(c);
  const crowned = hasRecord(c) ? recordEntry(c) : null;
  let body: Html;
  if (recs.length === 0) {
    let words: string;
    switch (strOf(get(c, "state"))) {
      case "pending":
        words = "No records yet: the bar is set by the first run on main.";
        break;
      case "closed":
        words = "No record was set.";
        break;
      default: {
        const p = num.stepPct(asU64(get(c, "min_improvement_bips")) ?? 0);
        words =
          p !== null
            ? `The starting program still holds. The first valid entry that beats it by ${p} takes the crown.`
            : "The starting program still holds. The first valid entry that beats it takes the crown.";
      }
    }
    body = el("p", [["class", "empty"]], text(words));
  } else {
    const row = (r: Json): Html => recordRow(c, r, crowned !== null && crowned === r, repo === null ? null : repo[0]);
    const shown = recs.slice(0, RECORDS_SHOWN);
    const more = recs.slice(RECORDS_SHOWN);
    body = recordsTable(text("Records, newest first"), concat(shown.map(row)));
    if (more.length > 0) {
      const d = concat([el("summary", [], text(`Show all ${recs.length} records`)), recordsTable(text("Earlier records"), concat(more.map(row)))]);
      body = concat([body, el("details", [["class", "more"]], d)]);
    }
  }
  // A static link, and enhance.js's list from state.json. Mounted only for a public repository;
  // the repository a listed pull request must belong to is the one this page's own links use.
  let pulls = EMPTY;
  if (repo !== null) {
    const h = Href.github(`https://github.com/${repo[1]}/pulls`);
    if (h !== null) pulls = el("p", [], a(h, text("Open pull requests on GitHub")));
  }
  const slug = strOf(get(c, "slug"));
  const boxAttrs: [string, string][] = [["id", "open-prs"]];
  if (cfg.publicRepo && isSlug(slug)) {
    boxAttrs.push(["data-slug", slug]);
    if (repo !== null) boxAttrs.push(["data-repo", repo[1]]);
  }
  body = concat([body, el("div", boxAttrs, pulls)]);
  return hubSection("records", "Records", null, body);
}

/** A person linked to their GitHub profile (`person`; unlinked when the login fails `Href.user`). */
function profile(who: string, crowned: boolean): Html {
  return aAttrs(Href.user(who), [["class", "person"]], person(who, crowned));
}

/** One person's part in an earlier round. */
type Entrant = { login: string; records: number; entries: Set<string>; models: Set<string>; first: number };

/** Everyone with a row in round `c` but the baseline's, by `login`: most records first, then most
 * entries (distinct submission ids), then the earliest first row, then login. */
function entrants(c: Json): Entrant[] {
  const by = new Map<string, Entrant>();
  // The attempts are newest first; `first` counts in the file's order.
  arr(get(c, "attempts"))
    .toReversed()
    .forEach((r, i) => {
      if (get(r, "stage") === "baseline" || get(r, "status") === "baseline" || get(r, "baseline") === true) return;
      const l = login(get(r, "by"));
      if (l === null) return;
      let e = by.get(l);
      if (e === undefined) {
        e = { login: l, records: 0, entries: new Set(), models: new Set(), first: i };
        by.set(l, e);
      }
      if (get(r, "stage") === "promotion" && get(r, "status") === "promoted" && finite(get(r, "value")) !== null) e.records++;
      const sub = get(r, "submission");
      if (typeof sub === "string" && isId(sub)) e.entries.add(sub);
      const m = set(get(r, "model"));
      if (m !== null) e.models.add(m);
    });
  const order = (x: Entrant, y: Entrant): number =>
    y.records - x.records || y.entries.size - x.entries.size || x.first - y.first || (x.login < y.login ? -1 : x.login > y.login ? 1 : 0);
  return [...by.values()].sort(order);
}

/** One earlier round, `#round-<id>`: its title and name, its summary, its final record (its
 * winner crowned), who took part, and its records as `#records` lists the live ones, each
 * linked to its pull request and its patch file on GitHub. */
function roundBlock(round: Round, repo: Repo | null): Html {
  const c = round.c;
  const slug = strOf(get(c, "slug"));
  const parts: Html[] = [
    el("h3", [], concat([untrustedPlain(round.title), text(": "), untrustedPlain(round.name)])),
    el("p", [["class", "note"]], untrustedPlain(round.summary)),
  ];
  const value = hasRecord(c) ? finite(get(c, "record", "value")) : null;
  let result: Html;
  if (value === null) {
    result = text("No record was set.");
  } else {
    const at = timeHtml(strOf(get(c, "record", "at")));
    const who = login(get(c, "record", "by"));
    // The span inside the link: around it, the link's own colour would win over the crown's.
    const by = who === null ? EMPTY : concat([text(" by "), a(Href.user(who), el("span", [["class", "flow-crown"]], person(who, true)))]);
    result = concat([text(`Final record ${vt(c, value)}`), by, text(", set "), at, text(".")]);
  }
  parts.push(el("p", [["class", "round-result"]], result));
  const es = entrants(c);
  if (es.length > 0) {
    parts.push(el("p", [["class", "note"]], text(`${count(es.length, "person", "people")} took part.`)));
    const items = es.map((e) => {
      let what = text(e.records > 0 ? count(e.records, "record", "records") : "entered");
      const models = [...e.models].sort();
      if (models.length > 0) what = concat([what, text(" with "), concat(models.map((m, i) => (i === 0 ? untrusted(m) : concat([text(", "), untrusted(m)]))))]);
      return el("li", [], concat([profile(e.login, false), mini(what)]));
    });
    parts.push(el("ul", [["class", "round-people legend"]], concat(items)));
  }
  const recs = records(c);
  if (recs.length > 0) {
    const crowned = hasRecord(c) ? recordEntry(c) : null;
    const patch = (r: Json): Href | null => {
      const sub = get(r, "submission");
      if (repo === null || typeof sub !== "string" || !isId(sub) || !round.patches.includes(sub)) return null;
      return Href.blob(repo, patchPath(slug, round.id, sub));
    };
    const row = (r: Json): Html => recordRow(c, r, crowned !== null && crowned === r, repo, patch(r));
    const name = untrustedPlain(round.title);
    let table = recordsTable(concat([name, text(" records, newest first")]), concat(recs.slice(0, RECORDS_SHOWN).map(row)));
    const more = recs.slice(RECORDS_SHOWN);
    if (more.length > 0) {
      const d = concat([
        el("summary", [], text(`Show all ${recs.length} records`)),
        recordsTable(concat([text("Earlier "), name, text(" records")]), concat(more.map(row))),
      ]);
      table = concat([table, el("details", [["class", "more"]], d)]);
    }
    parts.push(table);
  }
  const id = ident(`round-${round.id}`);
  return el("div", id === null ? [["class", "round"]] : [["class", "round"], ["id", id]], concat(parts));
}

/** `#rounds`, "Earlier rounds": each of the challenge's earlier rounds, newest first. It is drawn
 * with style.css's existing rules (`legend`, `flow-crown`, the records table's), as the assets
 * stay byte-identical to cb's until the switch (web/test/assets.test.ts). */
function roundsSection(rounds: Round[], cfg: SiteConfig): Html {
  const repo = publicRepo(cfg);
  return hubSection("rounds", "Earlier rounds", null, concat(rounds.map((r) => roundBlock(r, repo === null ? null : repo[0]))));
}

/** Text with `code` spans between backticks, as `limitRows` writes them. */
export function codeText(s: string): Html {
  return concat(s.split("`").map((part, i) => (i % 2 === 1 ? el("code", [], text(part)) : text(part))));
}

/** The repository, when the site may link to it. */
export function publicRepo(cfg: SiteConfig): [Repo, string] | null {
  if (cfg.repo === null || !cfg.publicRepo) return null;
  const r = Repo.parse(cfg.repo);
  return r === null ? null : [r, cfg.repo];
}

/** `<button class="copy" data-copy="…" hidden>`: the page script shows it and copies `target`. */
export function copyButton(target: string, label: string): Html {
  return el("button", [["type", "button"], ["class", "copy"], ["data-copy", target], ["hidden", ""]], text(label));
}

/** `#limits`: what a submission must stay within, as a `<dl>`. */
function limitsHtml(c: Json): Html | null {
  const rows = limitRows(c);
  if (rows.length === 0) return null;
  const dl = concat(rows.map(([term_, value]) => dlRow(term_, codeText(value))));
  return concat([el("h3", [["id", "limits"]], text("Limits")), el("dl", [["class", "limits"]], dl)]);
}

const PENDING_NOTE = "No baseline has been scored yet: the bar is set by the first run on main.";

/** `#enter` of an open or pending patch-mode challenge: the generated prompt with its copy button,
 * the "By hand" commands in a `<details>`, the rules briefly, and where to read more. */
function patchEnter(c: Json, cfg: SiteConfig, agentPrompt: string, lines: string[]): Html {
  const slug = strOf(get(c, "slug"));
  const body: Html[] = [
    el(
      "p",
      [["class", "enter-lead"]],
      text("Copy this into Claude Code, Codex or any coding agent. It sets everything up and checks each attempt with the real judge before anything is sent."),
    ),
  ];
  if (get(c, "state") === "pending") body.push(el("p", [["class", "enter-note"]], text(PENDING_NOTE)));
  // The generated prompt says so already; an `agent_prompt` of the maintainer's may not.
  if (!cfg.publicRepo && !agentPrompt.includes(prompt.PRIVATE_REPO)) {
    body.push(el("p", [["class", "enter-note"]], text(prompt.PRIVATE_REPO)));
  }
  const id = `prompt-${slug}`;
  body.push(el("pre", [["class", "code"], ["id", id], ["tabindex", "0"]], text(agentPrompt)), copyButton(id, "Copy prompt"));

  const lead = `You'll need ${prompt.needs(slug)} ${prompt.whereToRun(cfg, "page")}`;
  const hid = `byhand-${slug}`;
  const hand = concat([
    el("summary", [], text("By hand")),
    el("p", [], codeText(lead)),
    el("pre", [["class", "code"], ["id", hid], ["tabindex", "0"]], text(lines.join("\n"))),
    copyButton(hid, "Copy commands"),
    el(
      "p",
      [],
      codeText(
        `Edit the files in \`work/${slug}/\` and check each change with \`cb score ${slug}\`. \`cb submit\` scores your work again, commits the patch and opens the pull request; it also takes \`--model "…"\` and \`--harness "…"\`, the AI model and the tool you used, which are published as written: use the names their makers use in public, such as \`Claude Opus 5.5\` and \`Claude Code\`. ${prompt.nextAttempt(slug)}`,
      ),
    ),
  ]);
  body.push(el("details", [["class", "byhand"]], hand));

  const rules = arr(get(c, "display", "rules")).filter((r): r is string => set(r) !== null);
  if (rules.length > 0) {
    body.push(el("h3", [], text("The rules, briefly")), el("ul", [["class", "rules"]], concat(rules.map((r) => el("li", [], untrustedPlain(r))))));
  } else {
    // No `rules` in context.toml: the limits a submission must stay within.
    const l = limitsHtml(c);
    if (l !== null) body.push(l);
  }
  let links = a(Href.internal("how/index.html", DEPTH), text("How it works"));
  const path = `challenges/${slug}/RULES.md`;
  // Linked only when `cb feed` found the file (`rules_file`).
  const repo = get(c, "rules_file") === true ? publicRepo(cfg) : null;
  const h = repo === null ? null : Href.blob(repo[0], path);
  if (h !== null) links = concat([links, text(" · "), a(h, text("The full rules (RULES.md)"))]);
  body.push(el("p", [["class", "enter-links"]], links));
  return concat(body);
}

/** `<slug>/record.json` (web/export.ts), checked: its links, each under `<base>/<slug>/`. */
export type RecordExport = {
  baseline: boolean;
  tarball: Href;
  patch: Href | null;
  files: [string, Href][];
};

const isObj = (v: Json): v is { [k: string]: Json } => v !== null && typeof v === "object" && !Array.isArray(v);

/** `record.json` of `slug` as the box needs it, or why it will not do. Our own output, but its
 * strings come from submissions and the repository: every URL must be a file under
 * `<base>/<slug>/` (`Href.exported`). */
export function recordExport(v: Json, base: string, slug: string): RecordExport | string {
  if (!isObj(v)) return "not an object";
  if (v.slug !== slug) return `slug ${JSON.stringify(v.slug)} is not ${JSON.stringify(slug)}`;
  if (typeof v.id !== "string" || v.id === "") return "id is not a string";
  const link = (u: Json, what: string): Href | string => {
    const h = typeof u === "string" ? Href.exported(base, slug, u) : null;
    return h ?? `${what} is not a URL under ${base}/${slug}/`;
  };
  const tarball = link(get(v, "tarball", "url"), "tarball.url");
  if (typeof tarball === "string") return tarball;
  let patch: Href | null = null;
  if (v.patch !== null) {
    const p = link(get(v, "patch", "url"), "patch.url");
    if (typeof p === "string") return p;
    patch = p;
  }
  if (!Array.isArray(v.files)) return "files is not a list";
  const files: [string, Href][] = [];
  for (const [i, f] of v.files.entries()) {
    const name = get(f, "name");
    if (typeof name !== "string" || name === "") return `files[${i}].name is not a string`;
    const h = link(get(f, "url"), `files[${i}].url`);
    if (typeof h === "string") return h;
    files.push([name, h]);
  }
  return { baseline: v.id === "baseline", tarball, patch, files };
}

/** `#record-export`: the standing record to download (from `record.json`), its history
 * (`frontier.json`), and the two ways to start from it. */
function recordExportSection(slug: string, base: string, r: RecordExport): Html {
  const body: Html[] = [];
  if (r.baseline) body.push(el("p", [["class", "enter-note"]], text("The record is still the baseline.")));
  const links: Html[] = [a(r.tarball, text("Source (.tar.gz)"))];
  if (r.patch !== null) links.push(a(r.patch, text("Patch")));
  for (const [name, h] of r.files) links.push(a(h, untrustedPlain(name)));
  links.push(a(Href.absolute(base, `${slug}/record.json`), text("Provenance (record.json)")));
  links.push(a(Href.absolute(base, `${slug}/frontier.json`), text("History (frontier.json)")));
  body.push(el("p", [["class", "enter-links"]], concat(links.flatMap((l, i) => (i === 0 ? [l] : [text(" · "), l])))));
  const commands: [string, string, string][] = [
    [`record-curl-${slug}`, `curl -L ${base}/${slug}/record.tar.gz | tar xz`, "Copy command"],
    [`record-work-${slug}`, `cb work ${slug} --from record --force`, "Copy command"],
  ];
  for (const [id, cmd, label] of commands) {
    body.push(el("pre", [["class", "code"], ["id", id], ["tabindex", "0"]], text(cmd)), copyButton(id, label));
  }
  return section("record-export", "Get the record", concat(body));
}

/** `#enter`. A closed challenge says so and nothing else; an open or pending one has `patchEnter`. */
function enterSection(c: Json, cfg: SiteConfig): Html {
  if (get(c, "state") === "closed") {
    return section("enter", "Enter", el("p", [["class", "enter-lead"]], text("This challenge is closed to new submissions.")));
  }
  const p = prompt.generated(c, cfg);
  const lines = prompt.byHand(c, cfg);
  if (p === null || lines === null) throw new Error(`web: ${strOf(get(c, "slug"))}: a challenge that is not patch mode is not supported by web/ (cb renders it)`);
  return section("enter", "Enter", patchEnter(c, cfg, p, lines));
}

/** `5 December 2026`, from an ISO date or time; null when it is not one. */
function day(iso: string): string | null {
  const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(iso);
  const month = m === null ? undefined : MONTHS[Number(m[2]) - 1];
  return m === null || month === undefined ? null : `${Number(m[3])} ${month} ${m[1]}`;
}
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The limit of budget row `key` (`mem_max`, `cpu_max`), when the challenge gives one. */
function budgetLimit(c: Json, key: string): number | null {
  const l = finite(get(arr(get(c, "budget")).find((r) => get(r, "key") === key) ?? null, "limit"));
  return l !== null && l > 0 ? l : null;
}

/** `#results` of a closed challenge: what came of it, when it ran and why it closed, then its
 * evidence (a demo or a comparison) and the link to the write-up. */
function resultsSection(c: Json, cl: Closing, repo: Repo | null): Html {
  const body: Html[] = [el("p", [], untrustedPlain(cl.result))];
  const entries = new Set(arr(get(c, "attempts")).map((r) => get(r, "submission")).filter((s) => typeof s === "string" && s !== "baseline"));
  const to = day(cl.closed)!;
  const start = day(strOf(get(c, "baseline", "at")));
  // "5 December to 21 December 2026": the year once when it is the same.
  const from = start !== null && start.slice(-5) === to.slice(-5) ? start.slice(0, -5) : start;
  const ran = `${from === null ? "It closed on" : `It ran from ${from} to`} ${to}: ${count(people(c), "person", "people")}, ${count(entries.size, "entry", "entries")}, ${count(records(c).length, "record", "records")}.`;
  body.push(el("p", [], concat([text(`${ran} `), untrustedPlain(cl.why)])));

  const e = cl.evidence;
  body.push(...(e.kind === "demo" ? demoResults(c, e.demo) : benchResults(c, e.bench)));
  const h = repo === null ? null : Href.blob(repo, `outcomes/${strOf(get(c, "slug"))}/README.md`);
  const writeUp = e.kind === "demo" ? "The full write-up, with every transaction" : "The full write-up, with every measurement";
  if (h !== null) body.push(el("p", [["class", "enter-links"]], a(h, text(writeUp))));
  return section("results", "Results", concat(body));
}

/** A note when `ran`, this challenge's own submission that the evidence ran, is not this
 * challenge's final record. */
function earlierRecord(c: Json, ran: string, what: string, notYet: string): Html[] {
  if (get(c, "record", "submission") === ran) return [];
  return [el("p", [["class", "note"]], concat([
    text(`${what} `), el("code", [], text(ran)), text(`, an earlier record. The final record came later and ${notYet}.`),
  ]))];
}

const DEMO_COLS = ["Transaction", "Share of the limits", "Size", "Fee", "Link"];

/** The demo on a testnet, each transaction linked on that network's explorer. */
function demoResults(c: Json, d: Demo): Html[] {
  const body: Html[] = [el("h3", [], text("Tried on a real network")), el("p", [], untrustedPlain(d.summary))];
  body.push(...earlierRecord(c, d.ran, "The demo ran", "hasn't been run on the testnet"));
  const mem = budgetLimit(c, "mem_max");
  const cpu = budgetLimit(c, "cpu_max");
  const rows = d.txs.map((t) => {
    const parts: string[] = [];
    if (cpu !== null) parts.push(`${share(t.cpu, cpu)} of compute`);
    if (mem !== null) parts.push(`${share(t.mem, mem)} of memory`);
    return stackRow([], concat([
      stackRowHead(untrustedPlain(t.label)),
      stackCell("Share of the limits", "", text(parts.length === 0 ? "–" : parts.join(", "))),
      stackCell("Size", "", text(num.bytesText(t.bytes))),
      stackCell("Fee", "", text(`${rustFixed(t.fee / 1e6, 3)} tADA`)),
      stackCell("Link", "", a(Href.external(`https://${d.network}.cardanoscan.io/transaction/${t.hash}`), text(`${t.hash.slice(0, 8)}…`))),
    ]));
  });
  body.push(stackTable("records", caption(text("Transactions that ran the verifier"), false), concat(DEMO_COLS.map((h) => stackCol(text(h)))), concat(rows)));
  body.push(el("p", [["class", "note"]], text(
    "The fee is the whole transaction's, in test ada: running the check, the contract around it, and the transaction's own size. The shares are of what each transaction reserved, which includes a safety margin.",
  )));
  body.push(el("p", [], concat([
    text(`${d.confirmed} transactions were confirmed in all. ${d.refused} tampered ones were refused before they were sent: `), untrustedPlain(d.refusedWords), text("."),
  ])));
  return body;
}

const BENCH_COLS = ["Measure", "On chain today", "With the builtin (projected)"];

/** A measured number in its row's unit. The site groups digits from five on; in this table, where
 * two columns are read against each other, four are grouped too. */
function measured(v: number, unit: BenchRow["unit"]): string {
  if (unit === "lovelace") return ada(v);
  const s = unit === "bytes" ? num.bytesText(v) : `${num.groupDigits(String(v))} ${unit === "mem" ? "units" : "steps"}`;
  return s.replace(/^(\d)(\d{3}) /, "$1,$2 ");
}

/** The comparison of a program on chain today with a builtin that no Cardano network has: the
 * table's caption always says so, and the note is right under it. `ran` is this challenge's own
 * submission, the one compared with this challenge's final record; the comparison may use another
 * challenge's program too. */
function benchResults(c: Json, b: Bench): Html[] {
  const body: Html[] = [el("h3", [], text("What a builtin would change")), el("p", [], untrustedPlain(b.summary))];
  body.push(...earlierRecord(c, b.ran, "The comparison used", "isn't in these numbers"));
  const rows = b.rows.map((r) =>
    stackRow([], concat([
      stackRowHead(untrustedPlain(r.label)),
      stackCell(BENCH_COLS[1]!, "", text(measured(r.onchain, r.unit))),
      stackCell(BENCH_COLS[2]!, "", text(measured(r.builtin, r.unit))),
    ])),
  );
  body.push(stackTable("records", caption(text("The same check, both ways. No Cardano network has this builtin."), true), concat(BENCH_COLS.map((h) => stackCol(text(h)))), concat(rows)));
  body.push(el("p", [["class", "note"]], untrustedPlain(b.note)));
  body.push(el("p", [], text(`Both versions accepted the same ${b.accept} saved cases and refused the same ${b.refuse}.`)));
  body.push(el("p", [], concat([
    a(Href.external(b.run), text("The run whose timing set the builtin's price")), text(", at commit "), el("code", [], text(b.commit.slice(0, 8))), text("."),
  ])));
  return body;
}

/** `#next` of a closed challenge: how to start from its final program, and what is left to try. */
function nextSection(c: Json, cl: Closing, exported: boolean): Html {
  const items = cl.next.map((n) => {
    const link = n.link === null ? EMPTY : el("p", [], a(Href.external(n.link.url), untrustedPlain(n.link.label)));
    return concat([el("h3", [], untrustedPlain(n.title)), el("p", [], untrustedPlain(n.text)), link]);
  });
  const lead: Html[] = [text("This challenge is closed to new submissions, but the work is open: everything here is under the Apache-2.0 licence, yours to use and build on.")];
  if (exported) lead.push(text(" The final program is under "), a(Href.fragment("record-export"), text("Get the record")), text("."));
  const others = concat([text("Want to compete instead? "), a(Href.internal("join/index.html", DEPTH), text("See the open challenges")), text(".")]);
  return section("next", "Pick up the work", concat([el("p", [], concat(lead)), ...items, el("p", [["class", "enter-links"]], others)]));
}

/** The `<main>` of a challenge's page, in order: `#hero` (holding `#stands` and `#progress`),
 * `#records`, `#rounds` (only with earlier rounds), `#budget`, `#record-export` (only with a
 * `record.json`), `#enter` and `#about`. A closed challenge with a `closing` has `#results`,
 * `#next` and `#record-export` right after the hero, and no `#enter`. */
export function challengePage(
  c: Json, _data: Json, cfg: SiteConfig, generatedAt: string, baseUrl: string, rec: RecordExport | null = null, rounds: Round[] = [], closing: Closing | null = null,
): Html {
  const slug = strOf(get(c, "slug"));
  const exported = rec !== null && isSlug(slug) ? recordExportSection(slug, baseUrl, rec) : null;
  const shown = adaView(c);
  const main = [hero(shown, generatedAt, closing)];
  if (closing !== null) {
    const repo = publicRepo(cfg);
    main.push(resultsSection(shown, closing, repo === null ? null : repo[0]), nextSection(c, closing, exported !== null));
    if (exported !== null) main.push(exported);
  }
  main.push(recordsSection(shown, cfg));
  if (rounds.length > 0) main.push(roundsSection(rounds, cfg));
  const b = budgetSection(c);
  if (b !== null) main.push(b);
  if (closing === null) {
    if (exported !== null) main.push(exported);
    main.push(enterSection(c, cfg));
  }
  const ab = aboutSection(c);
  if (ab !== null) main.push(ab);
  return concat(main);
}

/** `<slug>/index.html` for each listed challenge with a `page`. Only the pages `pageSlugs` names
 * (a valid, unreserved slug whose `page` is `<slug>/index.html`): the build deletes and rewrites
 * exactly those, and a `page` anywhere else would write outside what it owns. */
export function challengePages(
  data: Json, cfg: SiteConfig, base: string, _patches: Patches = [], exports: Exports = new Map(), rounds: Rounds = new Map(),
  closings: Closings = new Map(),
): Page[] {
  const out: Page[] = [];
  const generatedAt = strOf(get(data, "generated_at"));
  const slugs = pageSlugs(data);
  for (const c of arr(get(data, "challenges"))) {
    const slug = strOf(get(c, "slug"));
    if (!slugs.includes(slug)) continue;
    const path = `${slug}/index.html`;
    const alternates: ["json" | "markdown", Href][] = [];
    const feed = get(c, "feed");
    const fh = typeof feed === "string" ? Href.internal(feed, 1) : null;
    if (fh !== null) alternates.push(["json", fh]);
    const agent = get(c, "agent");
    const ah = typeof agent === "string" ? Href.internal(agent, 1) : null;
    if (ah !== null) alternates.push(["markdown", ah]);
    const main = challengePage(c, data, cfg, generatedAt, base, exports.get(slug) ?? null, rounds.get(slug) ?? [], closings.get(slug) ?? null);
    const body = page(
      {
        cfg,
        menu: menuItems(data, cfg, 1),
        depth: 1,
        title: title(c),
        description: set(get(c, "summary")),
        scripts: [],
        alternates,
        home: false,
        generatedAt,
        base,
      },
      main,
    );
    out.push({ path, body });
  }
  return out;
}
