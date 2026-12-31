// The People page (cb 0.6.3 pages/people.rs), `people/index.html`: a hero, then the standings across
// every listed challenge: who, records, entries, best, the AI models used and when they joined, the
// holder of a challenge's current record marked "Holds the <name> record ♛". A person is a login
// that passes `login`; models are submission text and go through `untrusted`. Given a challenge's
// earlier rounds (web/rounds.ts, web/'s own), their rows count too, and a round's winner is marked
// "Won <round> of <name> ♛".
import * as art from "./art.ts";
import { login } from "./brief.ts";
import { person } from "./challenge.ts";
import type { SiteConfig } from "./config.ts";
import { adaAt, adaView, displayName } from "./data.ts";
import {
  a, aAttrs, caption, concat, el, Href, stackCell, stackCol, stackRow, stackTable, text, untrusted, untrustedPlain, visible,
  type Html,
} from "./html.ts";
import { hasRecord, holder, mini, NO_ONE_YET, section } from "./hub.ts";
import { arr, asF64, get, strOf, type Json } from "./json.ts";
import * as num from "./num.ts";
import type { Round, Rounds } from "./rounds.ts";
import { clip, cmpRust, rustTrim } from "./text.ts";

export const TITLE = "People";
export const DESCRIPTION = "Everyone who has entered a challenge, and who holds each record.";

/** Below this many people, the page invites more. */
const INVITE_BELOW = 5;
/** A model name is cut to this many characters, and a person shows at most `MODELS_SHOWN`. */
const MAX_MODEL = 60;
const MODELS_SHOWN = 5;

const COLS = ["Who", "Records", "Entries", "Best", "AI models used", "Joined"] as const;

/** One person's standing across every challenge. */
type Person = {
  login: string;
  /** Promotions on main that set a record (stage `promotion`, status `promoted`). */
  records: number;
  /** Distinct entries: a submission id counts once; a row without one counts on its own. */
  entries: number;
  /** The best record they set, as [slug, value, round id or null for the live round]. */
  best: [string, number, string | null] | null;
  /** The `--model` of their entries as they show, distinct, sorted. */
  models: string[];
  /** The time of their first entry, as the results give it. */
  joined: string;
  /** The slugs of the challenges whose current record they hold. */
  holds: string[];
  /** The earlier rounds whose final record is theirs, as [slug, round id], in challenge then round order. */
  won: [string, string][];
};

/** `v` against the baseline in the challenge's direction (above 1 is better); null without a usable baseline. */
function gain(c: Json, v: number): number | null {
  const base = asF64(get(c, "baseline", "value"));
  if (base === null) return null;
  const g = get(c, "direction") === "maximise" ? v / base : base / v;
  return base > 0 && v > 0 && Number.isFinite(g) ? g : null;
}

/** A time as seconds for ordering: one that does not parse sorts last. (bool, i64, str) in Rust. */
type JoinedKey = [boolean, number, string];
function joinedKey(at: string): JoinedKey {
  const t = num.epoch(at);
  return t !== null ? [false, t, at] : [true, 0, at];
}
function cmpKey(x: JoinedKey, y: JoinedKey): number {
  if (x[0] !== y[0]) return x[0] ? 1 : -1;
  if (x[1] !== y[1]) return x[1] < y[1] ? -1 : 1;
  return cmpRust(x[2], y[2]);
}

type Acc = { p: Person; subs: string[]; best: [number | null, string, number, string | null] | null };

/** Everyone with an entry on `challenges` or one of their earlier `rounds` (the baseline is no one's),
 * most records first, then most entries, then who joined first, then by login. A round counts as a
 * challenge of its own: its submissions are its own entries, and its best compares by gain. */
export function people(challenges: Json[], rounds: Rounds = new Map()): Person[] {
  const acc: Acc[] = [];
  for (const live of challenges) {
    const slug = strOf(get(live, "slug"));
    const parts: [Json, string | null][] = [[live, null], ...(rounds.get(slug) ?? []).map((r): [Json, string] => [r.c, r.id])];
    for (const [c, round] of parts) {
      const maxi = get(c, "direction") === "maximise";
      for (const e of arr(get(c, "attempts"))) {
        if (get(e, "stage") === "baseline" || get(e, "status") === "baseline") continue;
        const who = login(get(e, "by"));
        if (who === null) continue;
        let x = acc.find((y) => y.p.login === who);
        if (x === undefined) {
          x = { p: { login: who, records: 0, entries: 0, best: null, models: [], joined: "", holds: [], won: [] }, subs: [], best: null };
          acc.push(x);
        }
        const sub = get(e, "submission");
        if (typeof sub === "string" && sub !== "") {
          const key = round === null ? `${slug}/${sub}` : `${slug}/${round}/${sub}`;
          if (!x.subs.includes(key)) {
            x.subs.push(key);
            x.p.entries += 1;
          }
        } else {
          x.p.entries += 1;
        }
        const at = strOf(get(e, "at"));
        if (x.p.joined === "" || cmpKey(joinedKey(at), joinedKey(x.p.joined)) < 0) x.p.joined = at;
        // Compared as it shows, so two names that render alike count once.
        const model = rustTrim(visible(strOf(get(e, "model"))));
        if (model !== "" && !x.p.models.includes(model)) x.p.models.push(model);
        const raw = asF64(get(e, "value"));
        const value = raw !== null && Number.isFinite(raw) ? raw : null;
        const promoted = get(e, "stage") === "promotion" && get(e, "status") === "promoted";
        if (promoted && value !== null) {
          x.p.records += 1;
          const g = gain(c, value);
          let better: boolean;
          if (x.best === null) better = true;
          else if (x.best[1] === slug && x.best[3] === round) better = maxi ? value > x.best[2] : value < x.best[2];
          else better = g !== null && (x.best[0] === null || g > x.best[0]);
          if (better) x.best = [g, slug, value, round];
        }
      }
    }
  }
  for (const c of challenges.filter((c) => get(c, "type") !== "research")) {
    const h = holder(c);
    if (h !== null) acc.find((x) => x.p.login === h)?.p.holds.push(strOf(get(c, "slug")));
  }
  for (const c of challenges) {
    const slug = strOf(get(c, "slug"));
    for (const r of rounds.get(slug) ?? []) {
      const w = login(get(r.c, "record", "by"));
      if (w !== null) acc.find((x) => x.p.login === w)?.p.won.push([slug, r.id]);
    }
  }
  const out = acc.map((x) => {
    x.p.best = x.best === null ? null : [x.best[1], x.best[2], x.best[3]];
    x.p.models.sort(cmpRust);
    return x.p;
  });
  out.sort(
    (a, b) =>
      b.records - a.records ||
      b.entries - a.entries ||
      cmpKey(joinedKey(a.joined), joinedKey(b.joined)) ||
      cmpRust(a.login, b.login),
  );
  return out;
}

function find(challenges: Json[], slug: string): Json | undefined {
  return challenges.find((c) => get(c, "slug") === slug);
}

/** The day someone joined, `<time datetime="…">2026-12-01</time>`; the text as it is when it is not a
 * time; a dash when empty. */
function day(at: string): Html {
  const t = num.epoch(at);
  const iso = num.utcIso(at);
  if (t !== null && iso !== null) {
    const [y, m, d] = num.ymd(t);
    const p = (n: number, w: number): string => String(n).padStart(w, "0");
    return el("time", [["datetime", iso]], text(`${p(y, 4)}-${p(m, 2)}-${p(d, 2)}`));
  }
  return rustTrim(at) === "" ? text("–") : untrusted(at);
}

function findRound(rounds: Rounds, slug: string, id: string): Round | undefined {
  return rounds.get(slug)?.find((r) => r.id === id);
}

function row(p: Person, challenges: Json[], rounds: Rounds): Html {
  const who: Html[] = [aAttrs(Href.user(p.login), [["class", "name"]], person(p.login, false))];
  for (const slug of p.holds) {
    const c = find(challenges, slug);
    const name = c === undefined ? slug : displayName(c);
    who.push(el("span", [["class", "crown"]], concat([text("Holds the "), untrustedPlain(name), text(" record ♛")])));
  }
  for (const [slug, id] of p.won) {
    const c = find(challenges, slug);
    const name = c === undefined ? slug : displayName(c);
    const title = findRound(rounds, slug, id)?.title ?? id;
    who.push(el("span", [["class", "crown"]], concat([text("Won "), untrustedPlain(title), text(" of "), untrustedPlain(name), text(" ♛")])));
  }
  let best: Html;
  if (p.best !== null && p.best[2] !== null) {
    // From an earlier round: its own value, then which challenge and round.
    const r = findRound(rounds, p.best[0], p.best[2]);
    const name = displayName(find(challenges, p.best[0]) ?? null);
    const under = concat([untrustedPlain(name), text(" · "), untrustedPlain(r?.title ?? p.best[2])]);
    best = el("div", [], concat([text(num.minus(num.valueText(r?.c ?? null, p.best[1]))), mini(under)]));
  } else if (p.best !== null) {
    const c = find(challenges, p.best[0]) ?? null;
    const shown = adaView(c);
    best = el("div", [], concat([text(num.minus(num.inAda(shown) ? num.valueText(shown, adaAt(c, p.best[1])) : num.valueText(c, p.best[1]))), mini(untrustedPlain(displayName(c)))]));
  } else {
    best = text("–");
  }
  let models: Html;
  if (p.models.length === 0) {
    models = text("–");
  } else {
    const parts: Html[] = [];
    p.models.slice(0, MODELS_SHOWN).forEach((m, i) => {
      if (i > 0) parts.push(text(", "));
      parts.push(untrusted(clip(m, MAX_MODEL)));
    });
    if (p.models.length > MODELS_SHOWN) parts.push(text(` and ${p.models.length - MODELS_SHOWN} more`));
    models = concat(parts);
  }
  const cells = [el("div", [], concat(who)), text(String(p.records)), text(String(p.entries)), best, models, day(p.joined)];
  return stackRow([], concat(cells.map((h, i) => stackCell(COLS[i]!, i >= 1 && i < 4 ? "num" : "", h))));
}

/** The `<main>` of the People page from the listed challenges and their earlier rounds. */
export function peoplePage(challenges: Json[], _cfg: SiteConfig, rounds: Rounds = new Map()): Html {
  const list = people(challenges, rounds);
  const n = list.length;
  const headline = n === 0 ? "No one has taken part yet." : n === 1 ? "1 person has taken part." : `${n} people have taken part.`;
  let intro = "The ♛ crown goes to whoever holds a challenge's current record, and moves when someone beats it.";
  if (list.some((p) => p.won.length > 0)) intro += " The winner of an earlier round keeps theirs.";
  const copy: Html[] = [el("p", [["class", "params"]], text(TITLE)), el("h1", [], text(headline)), el("p", [["class", "intro"]], text(intro))];
  const scored = challenges.some((c) => get(c, "type") !== "research");
  const held = challenges.some((c) => get(c, "type") !== "research" && hasRecord(c));
  if (scored && !held) copy.push(el("p", [["class", "empty"]], text(`${NO_ONE_YET}.`)));
  const mesh = art.mesh(800, 520, 12, 8, art.seed("people"), "wire", "bgmesh");
  const artHtml = concat([mesh, el("pre", [["class", "asciiart"], ["aria-hidden", "true"]], text(art.CROWN))]);
  const hero = el("section", [["class", "hero"]], concat([el("div", [], concat(copy)), el("div", [["class", "art"]], artHtml)]));

  const body: Html[] = [];
  if (list.length > 0) {
    body.push(
      stackTable(
        "people",
        caption(text("Everyone who has entered, most records first"), false),
        concat(COLS.map((h) => stackCol(text(h)))),
        concat(list.map((p) => row(p, challenges, rounds))),
      ),
    );
  }
  if (list.length < INVITE_BELOW) {
    const invite = concat([text("There's plenty of room on the first board. "), a(Href.internal("join/index.html", 1), text("Bring your agent →"))]);
    body.push(el("p", [["class", "invite"]], invite));
  }
  return concat([hero, section("standings", "Standings", null, concat(body))]);
}
