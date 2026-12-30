// Port of cb 0.6.3 pages/chart.rs `mod tests`.
// Skipped: the first half of `a_claimed_value_is_never_drawn_as_measured` (it reads the Rust
// fixture site's aiken-lms page via `layout::fixture_site`); its second half (a chart with only
// decisions on main has no claim note) is ported as `no claim note without claims`.
// (`json!(f64::NAN)` is `null` in serde_json, so the NaN baseline case uses null.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { CHAIN_NOTE, CLAIM_NOTE, layFaces, recordChart, Scale, summary, takeClamped, TimeScale } from "../src/chart.ts";
import type { ChartSize } from "../src/chart.ts";
import { droppedAttrs, htmlStr } from "../src/html.ts";
import type { Json } from "../src/json.ts";

const AT = "2026-12-05T00:00:00Z";
type O = { [k: string]: Json };

const att = (at: string, stage: string, status: string, value: Json, id: string): O => ({
  at, stage, status, value, by: "u", submission: id, commit: "",
});
const baseEntry = (v: Json): O => att("2026-12-01T00:00:00Z", "baseline", "baseline", v, "");

function ch(direction: string, base: Json, toBeat: Json, attempts: O[]): O {
  return {
    state: "open", direction, metric: "m", min_improvement_bips: 100, submission_mode: "patch",
    baseline: { value: base, at: "2026-12-01T00:00:00Z" }, to_beat: toBeat, record: null,
    attempts: [...attempts].reverse(), // the JSON lists them newest first
  };
}

/** Every value of `name="…"` in `svg`. */
function attr(svg: string, name: string): string[] {
  const pat = ` ${name}="`;
  const out: string[] = [];
  let i = svg.indexOf(pat);
  while (i >= 0) {
    const rest = svg.slice(i + pat.length);
    out.push(rest.slice(0, rest.indexOf('"')));
    i = svg.indexOf(pat, i + 1);
  }
  return out;
}

/** Every number in a coordinate attribute, and the viewBox's size. */
function coords(svg: string): [number[], number[], [number, number]] {
  const vb = attr(svg, "viewBox")[0]!.split(" ").map(Number);
  const xs: number[] = [];
  const ys: number[] = [];
  for (const n of ["x", "x1", "x2", "cx"]) xs.push(...attr(svg, n).map(Number));
  for (const n of ["y", "y1", "y2", "cy"]) ys.push(...attr(svg, n).map(Number));
  for (const d of attr(svg, "d")) {
    let cmd = "M";
    let wantX = true;
    for (const tok of d.split(" ").filter((t) => t !== "Z")) {
      const alpha = /^[A-Za-z]/.test(tok);
      const [c, rest] = alpha ? [tok[0]!, tok.slice(1)] : [cmd, tok];
      if (c !== cmd) {
        wantX = c !== "V";
        cmd = c;
      }
      const v = Number(rest);
      assert.ok(rest !== "" && Number.isFinite(v), `path token ${tok} in ${d}`);
      if (c === "H") xs.push(v);
      else if (c === "V") ys.push(v);
      else {
        (wantX ? xs : ys).push(v);
        wantX = !wantX;
      }
    }
  }
  return [xs, ys, [vb[2]!, vb[3]!]];
}

/** Both sizes: no NaN/inf/undefined, every coordinate inside the viewBox, no attribute dropped. */
function check(c: Json): string[] {
  const out: string[] = [];
  droppedAttrs();
  takeClamped();
  for (const r of [recordChart(c, AT, "wide"), recordChart(c, AT, "narrow")]) {
    assert.ok(r !== null, "a chart");
    const svg = htmlStr(r);
    for (const bad of ["NaN", "nan", "inf", "undefined", "null"]) assert.ok(!svg.includes(bad), `${bad} in ${svg}`);
    const [xs, ys, [w, h]] = coords(svg);
    assert.ok(xs.length > 0 && ys.length > 0);
    for (const v of xs) assert.ok(v >= 0 && v <= w, `x ${v} outside 0..${w}: ${svg}`);
    for (const v of ys) assert.ok(v >= 0 && v <= h, `y ${v} outside 0..${h}: ${svg}`);
    out.push(svg);
  }
  assert.equal(droppedAttrs(), 0);
  // The scales alone keep every coordinate inside: the clamp never had to act.
  assert.equal(takeClamped(), 0, "a coordinate was clamped");
  return out;
}

const count = (s: string, pat: string): number => s.split(pat).length - 1;
const sum = (c: Json): string => summary(c)!;

test("chart has no style attribute and is a named group", () => {
  const c = ch("maximise", 1.0, 2.02, [
    baseEntry(1.0),
    att("2026-12-02T12:00:00Z", "promotion", "promoted", 1.5, "a"),
    att("2026-12-03T12:00:00Z", "promotion", "promoted", 2.0, "b"),
  ]);
  for (const w of check(c)) {
    assert.ok(!w.includes("style="), w);
    for (const a of [' fill="', ' stroke="', ' stroke-width="', ' stroke-dasharray="', ' stroke-opacity="', ' font-size="']) {
      assert.ok(!w.includes(a), `${a} in ${w}`);
    }
    assert.ok(w.startsWith('<svg class="chart '), w);
    assert.ok(w.includes(' role="group" aria-label="Baseline 1.0000'), w);
    assert.equal(count(w, 'class="area"'), 1, w);
    assert.equal(count(w, 'class="rec-line"'), 1, w);
    assert.equal(count(w, 'class="pt pt-rec pop '), 2, w);
    assert.equal(count(w, 'class="bar-line"'), 1, w);
    assert.ok(!w.includes("₳"), `no cost, no ada axis: ${w}`);
  }
  c["cost"] = { unit: "lovelace", per: "check", was: 643118.0, now: 321559.0 };
  for (const w of check(c)) {
    let ada = w.slice(w.indexOf('<g class="axis-ada"'));
    assert.ok(w.includes('<g class="axis-ada"'), "an ada axis");
    ada = ada.slice(0, ada.indexOf("</g>"));
    // 1× is the baseline's cost, 2× half of it.
    assert.ok(ada.includes(">0.643 ₳<") && ada.includes(">0.322 ₳<"), ada);
    assert.ok(ada.includes('text-anchor="start"'), ada);
  }
  // Not lovelace: no ada axis.
  (c["cost"] as O)["unit"] = "cycles";
  assert.ok(!check(c)[0]!.includes("₳"));
});

test("no baseline, no chart", () => {
  const c = ch("maximise", null, null, []);
  assert.equal(recordChart(c, AT, "wide"), null);
  assert.equal(summary(c), null);
  assert.equal(recordChart(ch("maximise", null, 1.0, []), AT, "wide"), null);
});

test("comparable targets are drawn as lines", () => {
  const c = ch("maximise", 1.0, 1.025, [baseEntry(1.0)]);
  c["targets"] = [
    { label: "Fits one transaction", comparable: "comparable", value: 4.49 },
    { label: "Builtin", comparable: "different", value: 3.0 },
    { label: "Far", comparable: "comparable", value: 86.9 },
  ];
  const s = check(c);
  assert.equal(count(s[0]!, 'class="goal-line"'), 1, s[0]);
  assert.ok(s[0]!.includes(">Fits one transaction 4.4900<"), s[0]);
  assert.ok(!s[0]!.includes("Builtin") && !s[0]!.includes("Far"), s[0]);
  assert.ok(s[1]!.includes(">4.4900<") && !s[1]!.includes(">Fits one"), s[1]);
  assert.ok(sum(c).includes("; Fits one transaction: 4.4900"));
});

test("only a baseline", () => {
  const c = ch("maximise", 1.0, 1.01, [baseEntry(1.0)]);
  const s = check(c);
  assert.equal(count(s[0]!, 'class="pt pt-base pop '), 1);
  assert.equal(count(s[0]!, "pt-rec"), 0);
  assert.ok(s[0]!.includes("Baseline 1"), s[0]);
  // no baseline entry and no times at all: still a flat line
  const e = ch("maximise", 1.0, null, []);
  (e["baseline"] as O)["at"] = "not a time";
  check(e);
});

test("records, steps, tries and failures", () => {
  const c = ch("maximise", 1.0, 1.2625, [
    baseEntry(1.0),
    att("2026-12-01T10:00:00Z", "pr", "rejected", null, "bad"),
    att("2026-12-02T10:00:00Z", "pr", "valid_claim_better", 1.2, "a"),
    att("2026-12-02T12:00:00Z", "promotion", "promoted", 1.25, "a"),
    att("2026-12-03T10:00:00Z", "pr", "valid_not_promoted", 1.1, "b"),
    att("2026-12-03T11:00:00Z", "promotion", "valid_not_promoted", 1.11, "b"),
    att("2026-12-04T10:00:00Z", "pr", "valid_claim_better", 1.3, "e"),
    att("2026-12-04T11:00:00Z", "promotion", "rejected", null, "e"),
    att("2026-12-04T12:00:00Z", "pr", "infra_failed", 9.0, "i"),
  ]);
  const w = check(c)[0]!;
  assert.equal(count(w, "pt pt-rec"), 1, w);
  assert.equal(count(w, "pt pt-try"), 2, w); // b once (its newest), e; a became the record
  assert.ok(w.includes("Valid, not a record: 1.1100, b, 2026-12-03 11:00 UTC"), w);
  // e's only value is its PR claim: the dot says so, and so does the chart's own text.
  assert.ok(w.includes("Rejected on main: 1.3000 (claim, not measured on main), e, 2026-12-04 10:00 UTC"), w);
  assert.ok(!w.includes("Rejected on main: 1.3000,"), w);
  // Its own mark: only e's dot is dashed (b's valid_not_promoted was measured on main).
  assert.equal(count(w, "pt-claim"), 1, w);
  assert.ok(w.includes('class="pt pt-try pt-claim pop '), w);
  assert.ok(w.includes(CLAIM_NOTE), w);
  assert.ok(sum(c).includes(CLAIM_NOTE));
  assert.ok(w.includes("Failed checks, bad, 2026-12-01 10:00 UTC"), w);
  assert.ok(w.includes("failed checks") && w.includes("bar ≥ 1.2625"));
  assert.ok(w.includes('role="group"') && w.includes('aria-label="Baseline 1.0000'));
  assert.ok(!w.includes("9.0000"), "infra failures are not drawn");
  // the step: one H…V pair per record, then a run to the end
  const d = w.slice(w.indexOf('class="rec-line" d="') + 21);
  assert.equal(count(d.slice(0, d.indexOf('"')), "V"), 1);
});

test("no claim note without claims", () => {
  // Only decisions on main: no claim note.
  const c = ch("maximise", 1.0, 1.2, [
    baseEntry(1.0),
    att("2026-12-02T12:00:00Z", "promotion", "promoted", 1.25, "a"),
    att("2026-12-03T11:00:00Z", "promotion", "valid_not_promoted", 1.1, "b"),
  ]);
  assert.ok(!sum(c).includes("claim"));
  for (const w of check(c)) assert.ok(!w.includes("pt-claim") && !w.includes("dashed"), w);
  assert.equal(droppedAttrs(), 0);
});

test("a hollow dot only for an id that was never promoted", () => {
  const commit = (n: number): string => `${n.toString(16)}${"a".repeat(39)}`;
  const p = ch("maximise", 1.0, 1.3, [
    baseEntry(1.0),
    att("2026-12-02T00:00:00Z", "pr", "valid_claim_better", 1.21, "a"),
    att("2026-12-02T01:00:00Z", "promotion", "promoted", 1.2, "a"),
    att("2026-12-03T00:00:00Z", "pr", "valid_claim_better", 1.25, "b"),
  ]);
  const s = check(p);
  assert.equal(count(s[0]!, "pt pt-try"), 1);
  // A PR-stage value is a claim, and says so.
  assert.ok(s[0]!.includes("Claims a record: 1.2500 (claim, not measured on main), b,") && !s[0]!.includes("1.2100"));
  // a claim without a submission id falls back to its commit: drawn once, not dropped
  const orphan = att("2026-12-03T05:00:00Z", "pr", "valid_claim_better", 1.27, "");
  orphan["commit"] = commit(0xc);
  const twice: O = { ...orphan, at: "2026-12-03T04:00:00Z" };
  (p["attempts"] as O[]).unshift(twice);
  (p["attempts"] as O[]).unshift(orphan);
  const s2 = check(p);
  assert.equal(count(s2[0]!, "pt pt-try"), 2, s2[0]);
  assert.ok(s2[0]!.includes("Claims a record: 1.2700 (claim, not measured on main), caaaaaa, 2026-12-03 05:00 UTC"));
});

test("faces and labels stay off the edges", () => {
  const c = ch("minimise", 100.0, 9.0, [baseEntry(100.0), att("2026-12-02T00:00:00Z", "promotion", "promoted", 10.0, "a")]);
  for (const svg of check(c)) {
    const bottom = svg.includes("chart-wide") ? 198 : 238;
    const rest = svg.slice(svg.indexOf('class="av-ring"'));
    assert.ok(svg.includes('class="av-ring"'), "a face");
    const num = (k: string): number => {
      const j = rest.indexOf(k) + k.length;
      return Number(rest.slice(j, j + rest.slice(j).indexOf('"')));
    };
    assert.ok(num('cy="') + num(' r="') <= bottom + 0.5, svg);
  }
  const c2 = ch("maximise", 0.0, 2.0, [baseEntry(0.0), att("2026-12-02T00:00:00Z", "promotion", "promoted", 1.0, "a")]);
  for (const svg of check(c2)) {
    const i = svg.indexOf('"start">Baseline ');
    assert.ok(i >= 0);
    const tag = svg.slice(svg.slice(0, i).lastIndexOf("<text"), i);
    const j = tag.indexOf(' y="') + 4;
    const y = Number(tag.slice(j, j + tag.slice(j).indexOf('"')));
    assert.ok(y >= 13, tag);
  }
});

/** Each `<text>` of an svg: its words and the box they take, at the size style.css sets and a
 * width between the site's fonts' (measured in a browser: up to 0.53 em a character). */
function textBoxes(svg: string): [string, number, number, number, number][] {
  const em = svg.includes("chart-wide") ? 10 : 12;
  return [...svg.matchAll(/<text(?: class="[^"]*")? x="([^"]*)" y="([^"]*)" text-anchor="([a-z]*)">([^<]*)</g)].map((m) => {
    const [x, y, wide] = [Number(m[1]), Number(m[2]), [...m[4]!].length * 0.55 * em];
    const left = m[3] === "end" ? x - wide : m[3] === "middle" ? x - wide / 2 : x;
    return [m[4]!, left, y - 0.95 * em, left + wide, y + 0.25 * em];
  });
}
function overlaps(svg: string): string[] {
  const t = textBoxes(svg);
  assert.ok(t.length > 4 && t.length === count(svg, "<text"), "every text is read");
  return t.flatMap((a, i) => t.slice(i + 1).filter((b) => a[1] < b[3] && b[1] < a[3] && a[2] < b[4] && b[2] < a[4]).map((b) => `${a[0]} / ${b[0]}`));
}

test("no two labels overlap, at either size", () => {
  // plutus-slh-dsa on 2026-12-22: the baseline at the top beside a reference point, faces under
  // the bar.
  const slh = ch("maximise", 1.0, 23.7136, [
    baseEntry(1.0),
    ...([[1.0, "a"], [21.6, "b"], [22.1, "c"], [22.9, "d"], [23.4788, "e"]] as const).map(([v, id], i) => att(`2026-12-0${4 + i}T0${i}:00:00Z`, "promotion", "promoted", v, id)),
  ]);
  slh["cost"] = { unit: "lovelace", per: "check", was: 7645000, now: 325000 };
  slh["targets"] = [{ label: "One transaction", comparable: "comparable", value: 4.49 }];
  for (const svg of check(slh)) {
    assert.deepEqual(overlaps(svg), []);
    assert.ok(svg.includes(">Baseline 1.0000<") && svg.includes(">Record 23.4788<") && svg.includes(">bar ≥ 23.7136<"), svg);
  }
  // Many shapes of data, from a fixed seed.
  let seed = 7;
  const rnd = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let k = 0; k < 400; k++) {
    const up = rnd() < 0.5;
    const base = 1 + 99 * rnd();
    let v = base;
    const rows = Array.from({ length: Math.floor(9 * rnd()) }, (_, i) => {
      const won = rnd() < 0.6;
      const next = up ? v * (1 + rnd()) : v * (1 - 0.6 * rnd());
      if (won) v = next;
      return att(new Date(Date.UTC(2026, 11, 1, 5) + (i + rnd()) * 3e7 * (1 + 4 * rnd())).toISOString(), "promotion", won ? "promoted" : "valid_not_promoted", next, `s${i}`);
    });
    rows.sort((a, b) => (String(a["at"]) < String(b["at"]) ? -1 : 1));
    const c = ch(up ? "maximise" : "minimise", base, up ? v * 1.01 : v * 0.99, [baseEntry(base), ...rows]);
    c["targets"] = Array.from({ length: Math.floor(4 * rnd()) }, (_, i) => ({ label: `Point ${i}`, comparable: "comparable", value: base * (0.2 + 4 * rnd()) }));
    if (rnd() < 0.5) c["cost"] = { unit: "lovelace", per: "check", was: 1e6 * base, now: 1e5 };
    if (rnd() < 0.2) c["state"] = "closed";
    for (const svg of [recordChart(c, "2026-12-22T00:00:00Z", "wide"), recordChart(c, "2026-12-22T00:00:00Z", "narrow")]) assert.deepEqual(overlaps(htmlStr(svg!)), [], `seed case ${k}`);
  }
});

test("time scale squeezes quiet stretches", () => {
  const H = 3_600;
  // a day of nothing, then four records an hour apart
  const ev = [0, 24 * H, 25 * H, 26 * H, 27 * H];
  const ts = new TimeScale(0, 28 * H, ev);
  const quiet = ts.frac(24 * H) - ts.frac(0);
  const busy = ts.frac(28 * H) - ts.frac(24 * H);
  // linear would give the quiet day 24/28 of the axis
  assert.ok(quiet < 0.5 && busy > 0.4, `${quiet} ${busy}`);
  assert.ok(ts.frac(0) > 0 && Math.abs(ts.frac(28 * H) - 1) < 1e-9);
  let prev = -1;
  for (let t = -H; t < 30 * H; t += 600) {
    const f = ts.frac(t);
    assert.ok(Number.isFinite(f) && f >= 0 && f <= 1 && f >= prev, `${t} ${f}`);
    prev = f;
  }
  // one instant only
  const one = new TimeScale(5, 5 + 86_400, [5, 5]);
  assert.ok(one.frac(5) < one.frac(5 + 86_400));
});

test("better is down when lower is better", () => {
  const c = ch("minimise", 41.0, 39.0, [baseEntry(41.0), att("2026-12-02T00:00:00Z", "promotion", "promoted", 40.0, "a")]);
  const s = check(c);
  const cy = (svg: string, cls: string): number => {
    const rest = svg.slice(svg.indexOf(cls));
    const j = rest.indexOf('cy="') + 4;
    return Number(rest.slice(j, j + rest.slice(j).indexOf('"')));
  };
  assert.ok(cy(s[0]!, "pt pt-rec") > cy(s[0]!, "pt pt-base"), "a lower record sits lower");
});

test("awkward values never break the picture", () => {
  const same = "2026-12-02T00:00:00Z";
  const many: O[] = [att("2026-12-01T00:00:00Z", "baseline", "baseline", 1.0, "")];
  for (let i = 0; i < 30; i++) many.push(att("2026-12-01T00:00:00Z", "pr", "valid_not_promoted", 1.0 + i / 100, `s${i}`));
  many.push(att("2026-12-01T00:00:00Z", "pr", "rejected", null, "x"));
  const cases = [
    // a record equal to the baseline
    ch("maximise", 1.0, 1.01, [baseEntry(1.0), att(same, "promotion", "promoted", 1.0, "a")]),
    // many attempts at the same time, and everything at one instant
    ch("maximise", 1.0, 1.5, many),
    // negative values
    ch("minimise", -5.0, -12.5, [baseEntry(-5.0), att(same, "promotion", "promoted", -12.0, "a")]),
    // huge and tiny ranges
    ch("maximise", 1.0, 1e300, [baseEntry(1.0), att(same, "promotion", "promoted", 9e299, "a")]),
    ch("maximise", -1.7e308, 1.7e308, [baseEntry(-1.7e308), att(same, "promotion", "promoted", 1.6e308, "a")]),
    ch("minimise", 1e-9, 9e-10, [baseEntry(1e-9), att(same, "promotion", "promoted", 9.5e-10, "a")]),
    ch("maximise", 1e-310, 2e-310, [baseEntry(1e-310)]),
    ch("maximise", 0.0, 0.0, [baseEntry(0.0)]),
    // null, strings and a non-finite to_beat
    ch("maximise", 1.0, "NaN", [
      baseEntry(1.0),
      att(same, "promotion", "promoted", null, "a"),
      att(same, "pr", "valid_claim_better", "Infinity", "b"),
      att("garbage", "promotion", "promoted", 2.0, "c"),
    ]),
  ];
  for (const c of cases) check(c);
  // a closed challenge draws no bar
  const c = { ...cases[0]!, state: "closed" };
  const s = check(c);
  assert.ok(!s[0]!.includes("bar ") && !s[1]!.includes("bar "));
  // and its time axis ends at its last point, not at generated_at
  assert.ok(s[0]!.includes(">12-02<") && !s[0]!.includes(">12-05<"), s[0]);
});

test("date labels keep clear of the end label", () => {
  for (const size of ["wide", "narrow"] as ChartSize[]) {
    for (const [start, endDay] of [["2026-11-12T00:00:00Z", 5], ["2025-12-20T00:00:00Z", 9]] as const) {
      for (let hour = 0; hour < 24; hour++) {
        const c = ch("maximise", 1.0, 1.2, []);
        (c["baseline"] as O)["at"] = start;
        c["attempts"] = [att(start, "baseline", "baseline", 1.0, "")];
        const at = `2026-12-${String(endDay).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00Z`;
        const svg = htmlStr(recordChart(c, at, size)!);
        let g = svg.slice(svg.indexOf('<g class="axis"'));
        g = g.slice(0, g.indexOf("</g>"));
        const xs = (anchor: string): number[] =>
          g.split("<text ").filter((t) => t.includes(`text-anchor="${anchor}"`)).map((t) => {
            const v = t.slice(t.indexOf('x="') + 3);
            return Number(v.slice(0, v.indexOf('"')));
          });
        const endX = Math.max(...xs("end"));
        const room = start.startsWith("2025") ? 120 : 64;
        for (const x of xs("middle")) assert.ok(endX - x >= room - 0.11, `${at}: ${x} vs ${endX}: ${g}`);
      }
    }
  }
});

test("ticks follow the 1-2-5 rule", () => {
  let s = Scale.new([1.0, 1.3418, 1.3553], 0.18, 0.22);
  assert.ok([0.1, 0.2, 0.05].some((k) => Math.abs(s.step - k) < 1e-12), JSON.stringify(s));
  assert.ok(s.lo <= 1.0 && s.hi >= 1.3553);
  assert.equal(s.label(1.1), "1.1");
  s = Scale.new([5.0], 0.18, 0.22);
  assert.ok(s.lo < 5.0 && s.hi > 5.0 && s.ok());
});

test("a tick label is in millions from a step of 100,000", () => {
  const whole = new Scale(150e6, 156e6, 2e6);
  assert.deepEqual(whole.ticks().map((v) => whole.label(v)), ["150M", "152M", "154M", "156M"]);
  const tenths = new Scale(150e6, 151e6, 5e5);
  assert.deepEqual(tenths.ticks().map((v) => tenths.label(v)), ["150.0M", "150.5M", "151.0M"]);
  assert.equal(new Scale(0, 3e5, 1e5).label(1e5), "0.1M");
  assert.equal(new Scale(0, 2e5, 5e4).label(1e5), "100000");
  assert.equal(new Scale(0, 2e15, 5e14).label(1e15), "1.00e15");
});

test("hostile ids stay in titles", () => {
  const c = ch("maximise", 1.0, 2.0, [
    baseEntry(1.0),
    att("2026-12-02T00:00:00Z", "pr", "valid_claim_better", 1.5, '"><script>alert(1)</script>'),
  ]);
  const s = check(c);
  assert.ok(!s[0]!.includes("<script") && s[0]!.includes("&lt;script&gt;"));
});

// A CPU-timed challenge ("speedup"): the line is the chain of head-to-head gains (chain.ts).
const paired = (at: string, stage: string, status: string, value: Json, id: string, ratios: number[]): O => ({
  ...att(at, stage, status, value, id), runs: ratios.map((r) => ({ paired_ratio: r })),
});
const speedup = (attempts: O[], over: O = {}): O => ({ ...ch("maximise", 1.0, 1.414, [baseEntry(1.0), ...attempts]), metric: "speedup", ...over });
const RECS = [
  paired("2026-12-02T00:00:00Z", "promotion", "promoted", 1.6, "a", [1.5, 1.5]),
  paired("2026-12-03T00:00:00Z", "promotion", "promoted", 1.4, "b", [1.02, 1.04]), // logged lower than a
];
/** The y of each step of the record line, in order. */
function steps(svg: string): number[] {
  const d = svg.slice(svg.indexOf('class="rec-line" d="') + 20);
  return [...d.slice(0, d.indexOf('"')).matchAll(/V([0-9.]+)/g)].map((m) => Number(m[1]));
}

test("a CPU-timed challenge's line only steps towards better", () => {
  const c = speedup([
    ...RECS,
    paired("2026-12-03T12:00:00Z", "promotion", "valid_not_promoted", 1.7, "c", [1.004, 1.006]),
    paired("2026-12-04T00:00:00Z", "pr", "valid_claim_better", 1.9, "d", [1.02]),
  ]);
  for (const w of check(c)) {
    const ys = steps(w);
    assert.equal(ys.length, 2);
    assert.ok(ys[1]! > ys[0]!, `a step back up: ${ys}`);
    assert.ok(w.includes("Record 1.545× cumulative<"), w);
    assert.ok(w.includes(w.includes("chart-wide") ? "bar at least 1.0100× the record<" : "bar at least 1.0100×<"), w);
    assert.ok(w.includes("Record: 1.500× cumulative, 1.5000× the baseline, measured 1.600×, a, 2026-12-02 00:00 UTC"), w);
    assert.ok(w.includes("Record: 1.545× cumulative, 1.0300× the record before it, measured 1.400×, b, 2026-12-03 00:00 UTC"), w);
    assert.ok(w.includes("Valid, not a record: 1.0050× the record, measured 1.700×, c, 2026-12-03 12:00 UTC"), w);
    assert.ok(w.includes("Claims a record: 1.0200× the record, measured 1.900× (claim, not measured on main), d, 2026-12-04 00:00 UTC"), w);
    // c is 0.5% past the record and the bar 1% past it: its dot lies between the two lines.
    const at = w.lastIndexOf('<circle class="pt pt-try', w.indexOf("Valid, not a record: 1.0050×"));
    const cy = Number(/cy="([0-9.]+)"/.exec(w.slice(at))![1]);
    const barY = Number(/<g class="bar-line"><line[^>]* y1="([0-9.]+)"/.exec(w)![1]);
    assert.ok(cy >= ys[1]! && cy <= barY, `${ys[1]} ${cy} ${barY}`);
  }
});

test("measured values stay on another metric, and when a record has no ratios", () => {
  const bare = att("2026-12-03T00:00:00Z", "promotion", "promoted", 1.4, "b");
  for (const c of [speedup(RECS, { metric: "fee_ratio" }), speedup([RECS[0]!, bare])]) {
    for (const w of check(c)) {
      assert.ok(!w.includes("cumulative") && !w.includes(CHAIN_NOTE), w);
      assert.ok(/>Record 1\.40+×?</.test(w) && w.includes(">bar ≥ 1.414"), w);
    }
  }
});

test("a chained chart draws no dot for an attempt without ratios", () => {
  const c = speedup([
    RECS[0]!,
    paired("2026-12-03T00:00:00Z", "pr", "valid_claim_better", 1.9, "e", [1.02]),
    att("2026-12-03T01:00:00Z", "promotion", "valid_not_promoted", 1.7, "e"), // e's newest: no runs
  ]);
  for (const w of check(c)) assert.equal(count(w, "pt pt-try"), 0, w);
});

test("a chained chart says what its line is", () => {
  const c = speedup(RECS, { record: { value: 1.4, status: "promoted" } });
  assert.equal(
    sum(c),
    "Baseline 1.000×; record 1.545× cumulative (measured 1.400×); to set a record: at least 1.0100× the record on the same samples. " +
      "2 records since the baseline; higher is better, drawn down. " + CHAIN_NOTE,
  );
  c["state"] = "closed";
  assert.ok(sum(c).startsWith("Baseline 1.000×; final record 1.545× cumulative (measured 1.400×). 2 records"), sum(c));
  for (const w of check(c)) {
    assert.ok(w.includes("Final record 1.545× cumulative<"), w);
    assert.equal(count(w, 'class="bar-line"'), 0, w);
  }
});

test("layFaces keeps crowded faces apart, and a lone one close to its dot", () => {
  const lifts = [20, 44, 68, -20, -44];
  assert.deepEqual(layFaces([{ x: 100, y: 50 }], lifts, 21, 13, 185, []), [70]);
  const pts = Array.from({ length: 8 }, (_, i) => ({ x: 100 + 13 * i, y: 50 + 3 * i }));
  const placed: { x: number; y: number }[] = [];
  const ys = layFaces(pts, lifts, 21, 13, 185, placed);
  assert.equal(placed.length, 8);
  pts.forEach((p, i) =>
    pts.slice(0, i).forEach((q, j) => assert.ok(Math.hypot(p.x - q.x, ys[i]! - ys[j]!) >= 21, `${j} and ${i}: ${ys}`)),
  );
  // No room below: above. No room anywhere: still inside.
  assert.deepEqual(layFaces([{ x: 100, y: 180 }], lifts, 21, 13, 185, []), [160]);
  assert.deepEqual(layFaces([{ x: 100, y: 50 }], [20], 21, 13, 40, []), [40]);
});

test("every face links to its GitHub profile", () => {
  const logins = ["ann", "bob", "cat", "dan", "eve", "fay", "gus", "hal"];
  const rows = logins.map((by, i): O => ({ ...att(`2026-12-02T0${i}:00:00Z`, "promotion", "promoted", 2 + i, `s${i}`), by }));
  const bad: O = { ...att("2026-12-02T09:00:00Z", "promotion", "valid_not_promoted", 9, "z"), by: "bad login!" };
  for (const w of check(ch("maximise", 1.0, 10, [baseEntry(1.0), ...rows, bad]))) {
    for (const l of logins) {
      assert.equal(count(w, `<a href="https://github.com/${l}" class="face pop `), 1, l);
      assert.ok(w.includes(` · ${l} on GitHub</`), w);
    }
    assert.equal(count(w, "<a "), 8);
    assert.equal(count(w, "<image "), 8, "no picture for a login that is not one");
  }
});

test("no strip for failed checks when there are none", () => {
  const ok = [baseEntry(1.0), att("2026-12-02T00:00:00Z", "promotion", "promoted", 2, "a")];
  assert.deepEqual(check(ch("maximise", 1.0, 2.1, ok)).map((w) => attr(w, "viewBox")[0]), ["0 0 720 222", "0 0 360 262"]);
  const failed = [...ok, att("2026-12-03T00:00:00Z", "pr", "rejected", null, "b")];
  assert.deepEqual(check(ch("maximise", 1.0, 2.1, failed)).map((w) => attr(w, "viewBox")[0]), ["0 0 720 260", "0 0 360 300"]);
});

test("the bar's label stays by its line among many faces", () => {
  // mldsa44-verify on 2026-12-30.
  const rows = ([
    ["14T00:34", 1.0246], ["14T01:07", 1.0556], ["14T03:39", 1.018], ["14T11:40", 1.0105], ["14T15:12", 1.0388], ["14T15:55", 1.0142],
    ["14T22:27", 1.0162], ["15T09:58", 1.017], ["15T18:53", 1.0166], ["15T23:10", 1.0163], ["16T11:47", 1.0173], ["26T02:15", 1.0218],
  ] as const).map(([t, r], i) => paired(`2026-12-${t}:00Z`, "promotion", "promoted", 1.6, `s${i}`, [i === 0 ? 1.6246 : r]));
  const c = speedup(rows, { baseline: { value: 1.0, at: "2026-12-13T21:24:59Z" } });
  c["attempts"] = (c["attempts"] as O[]).filter((a) => a["status"] !== "baseline");
  for (const size of ["wide", "narrow"] as const) {
    const w = htmlStr(recordChart(c, "2026-12-30T20:00:00Z", size)!);
    const g = w.slice(w.indexOf('class="bar-line"'));
    const [line, label] = [Number(/ y1="([0-9.]+)"/.exec(g)![1]), Number(/<text[^>]* y="([0-9.]+)"/.exec(g)![1])];
    assert.ok(label - line > -8 && label - line < 45, `${size}: bar at ${line}, label at ${label}`);
    assert.deepEqual(overlaps(w), []);
  }
});

test("each mark carries when the line reaches it", () => {
  for (const w of check(ch("maximise", 1.0, 3.3, [baseEntry(1.0), ...[2, 2.5, 3].map((v, i) => att(`2026-12-0${2 + i}T00:00:00Z`, "promotion", "promoted", v, `s${i}`))]))) {
    const ns = (cls: string): number[] => [...w.matchAll(new RegExp(` class="${cls} pop d([0-9]+)"`, "g"))].map((m) => Number(m[1]));
    const dots = ns("pt pt-rec");
    assert.equal(dots.length, 3, w);
    assert.deepEqual(ns("face"), dots, "a face comes with its dot");
    assert.deepEqual([...dots].sort((a, b) => a - b), dots);
    assert.ok(dots[0]! > 0 && dots[2]! <= 20, `${dots}`);
    assert.deepEqual(ns("pt pt-base"), [0]);
    assert.deepEqual(ns("rec-label rec-now"), [20]);
    assert.ok(!w.includes("pathLength"));
  }
});
