# Challenge Graphs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Challenge graphs animate, only ever step towards better, and link every face to its GitHub profile.

**Architecture:** A new pure module, `web/src/chain.ts`, turns head-to-head ratios into a chained record, which `chart.ts` draws for `speedup` challenges. `chart.ts` also spreads and links the faces and gives each mark a delay class. `style.css` holds the animation and `enhance.js` starts it when the graph is seen.

**Tech Stack:** TypeScript on Node 24 (`node --test`), CSS, plain JavaScript. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-30-challenge-graphs-design.md`

## Global Constraints

- `web/` and docs only; no change to cb.
- The chart is styled by classes only: no presentation attribute, no `style=`.
- Submission text reaches the chart only in `<title>`, through `untrustedPlain`; links only through `Href.user`.
- `enhance.js` must pass `web/test/script-check.test.ts`: classes are set with `attr(e, "class", …)`, never `classList`.
- A challenge whose metric is not `speedup` keeps its measured values.
- Reduced motion, no script and print all show the finished graph.
- Commit subjects start `web:`; never write a CI skip marker in a message.

## Review Focus

- A `speedup` record without ratios among others that have them: the whole graph is raw (Task 1).
- A login that fails `Href.user`: no picture and no link in the graph; plain text in the table (Tasks 2, 3).
- Many records within hours: every face can still be clicked (Task 2).
- A browser without `IntersectionObserver`: the finished graph, never a blank one (Task 4).
- A 39-character login in the table on a phone: it wraps inside its cell (Tasks 3, 5).

---

### Task 1: Chain the records of a `speedup` challenge

**Files:** Create `web/src/chain.ts`, `web/test/chain.test.ts`. Modify `web/src/chart.ts` (`series`, `summary`, `recordChart`), `web/test/chart.test.ts`.

**Interfaces — produces:**

```ts
export type Step = { t: number; v: number; ratio: number };
export type Chain = { base: number; steps: Step[]; of: Map<Json, Step> }; // `of` is keyed by the attempt object
export function meanRatio(a: Json): number | null;          // null unless there is a run and every ratio is finite and > 0
export function chain(c: Json): Chain | null;
export function recordAt(ch: Chain, t: number): number;     // last step with step.t <= t, else base
```

`chain` is null when `metric !== "speedup"`, without a finite baseline or a drawn record (promoted, finite `value`, parseable `at`), when a drawn record has no `meanRatio`, or when a product is not finite. Records go in time order; ties keep the feed's oldest-first order.

When `chain(c)` is not null, `chart.ts` differs as follows:

| Part | Chained |
|---|---|
| Record value; title | the step's `v`; `Record: {v} cumulative, {ratio, 4 decimals}× {the baseline \| the record before it}, measured {value}, who, time` |
| Other attempt's value; title | `recordAt(t) × meanRatio`; `{word}: {ratio}× the record, measured {value}{ (claim, not measured on main)}, who, time`. Without a ratio: no dot, and no older entry of that submission in its place |
| Bar; its label | `barFor(maximise, last v, bips)?.[0]`, only when `to_beat` is finite; `bar {ratioNeeded(maximise, bips)} the record` |
| End label | `{Record \| Final record} {v} cumulative` |
| `summary` | `record {v} cumulative (measured {record.value})`; `to set a record: {ratioNeeded} the record on the same samples`; `CHAIN_NOTE` after `drawn down.` |

```ts
export const CHAIN_NOTE =
  "The line chains the gain of each record over the one before it, measured on the same samples; a single run reports a different value.";
```

- [ ] **Step 1: Write failing tests.** `chain.test.ts`:
  - `meanRatio`: runs 1.02 and 1.04 give 1.03; `[]`, `null`, a missing ratio, 0 and -1 give null.
  - Records logged 1.6 then 1.4 with ratios `[1.5, 1.5]`, `[1.02, 1.04]` on base 1 give 1.5 and 1.545; `recordAt` before, at and after them gives 1, 1.5, 1.545.
  - The 12 `mldsa44-verify` ratio pairs live on 2026-12-30, on base 0.9998495, strictly increase and end at 2.0623 (±0.0001).
  - A minimised chain with ratios 0.9 then 0.95 on base 2 gives 1.8, 1.71.
  - Null for: metric `fee_ratio`; no record; a null baseline; one record without ratios; overflow.

  `chart.test.ts`, on the 1.6-then-1.4 case at both sizes: the `V` values of `rec-line` strictly increase; the page has `Record 1.5450 cumulative` and `bar at least 1.0100× the record`; a non-record with ratios 1.004 and 1.006 has the title `1.0050× the record, measured`; one without ratios has no dot. The same data with metric `fee_ratio`, or with one record lacking ratios, contains no `cumulative`. A closed one says `Final record 1.5450 cumulative` and has no bar.
- [ ] **Step 2:** `node --test web/test/chain.test.ts web/test/chart.test.ts`: the new tests fail, the old ones pass.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command plus `web/test/imports.test.ts` and `web/test/challenge.test.ts`: all pass.
- [ ] **Step 5:** Commit `web: draw a CPU-timed challenge's records from their head-to-head gains`.

### Task 2: Faces that link and do not pile up; no empty strip

**Files:** Modify `web/src/chart.ts`, `web/assets/style.css`, `web/test/chart.test.ts`, `web/test/links.ts` (the `svg` case also accepts `role="group"` with an `aria-label`).

**Interfaces — produces:**

```ts
/** For each point in order, the centre height of its face: the first lift at least `gap` from every
 * placed centre and inside [lo, hi], else the lift inside that is farthest from them. Adds to `placed`. */
export function layFaces(pts: readonly { x: number; y: number }[], lifts: readonly number[], gap: number,
  lo: number, hi: number, placed: { x: number; y: number }[]): number[];
```

- Records are laid first: lifts `[20, 44, 68, -20, -44]`, gap 21. Then tries: lifts `[0, -16, 16, -32, 32]`, gap 15.
- A face not touching its dot gets `<line class="stem">` from dot to face, drawn before all faces.
- Each face is `aAttrs(Href.user(p.by), [["class", "face"]], …)`. Its `<title>` is the point's title followed by ` · {login} on GitHub`.
- The `<svg>` is `role="group"` with the same `aria-label`.
- Without failed checks the viewBox height is `bottom + 24`, `bottom` unchanged (198 wide, 178 narrow).
- CSS: a pointer over or focus on `.face` thickens its ring and shows a visible focus outline.

- [ ] **Step 1: Write failing tests.** `layFaces` puts 8 points 13 apart at centres at least 21 apart, and one lone point at lift 20. In a chart with 8 records an hour apart by valid logins, all 8 hrefs `https://github.com/<login>` are present in each size. A by-line `bad login!` gives no `<a` and no `<image`. Heights: `0 0 720 222` and `0 0 360 202` without failures, 260 and 240 with one. Change the existing `role=img` assertion to `role="group"`.
- [ ] **Step 2:** Run `chart.test.ts`; the new tests fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `node --test web/test/chart.test.ts web/test/links.test.ts web/test/challenge.test.ts`: pass, including `no two labels overlap`.
- [ ] **Step 5:** Commit `web: link the graph's faces to GitHub and spread them out`.

### Task 3: Linked people in the board and tables

**Files:** Modify `web/src/challenge.ts` (`profile`, `board`, `recordRow`), `web/assets/style.css`, `web/test/challenge.test.ts`.

**Interfaces — produces:** `profile(who, crowned)` returns `aAttrs(Href.user(who), [["class", "person"]], person(who, crowned))`. The board and `recordRow` call it in place of `person`. `person` itself is unchanged.

CSS: `.person` is an inline flex row, centred, with a 7px gap; it inherits its colour and is underlined on hover and focus. The name uses `overflow-wrap: break-word`, not `anywhere`, which would let the table squeeze names mid-word.

- [ ] **Step 1: Write failing tests.** The board and each records row, crowned or not, contain `<a href="https://github.com/<login>" class="person"`. A `by` of `bad login!` renders in a `<span class="person">` with no link.
- [ ] **Step 2:** Run `challenge.test.ts`; they fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run it again: pass.
- [ ] **Step 5:** Commit `web: link record holders to their GitHub profiles`.

### Task 4: Motion

**Files:** Modify `web/src/chart.ts` (delay classes), `web/assets/style.css`, `web/assets/aero.css` (delete the `.rec-line { stroke-dasharray: none; animation: none; }` rule), `web/assets/enhance.js`, `web/test/script-check.test.ts` (allow `IntersectionObserver` in `enhance.js`), `web/test/enhance.test.cjs`, `web/test/chart.test.ts`.

- Every dot, stem and face, and the end label, has the classes `pop dN`: `N = round(20 × (x − firstX) / (endX − firstX))`, 0 to 20. Drop `pathLength`, now unused.
- `enhance.js` `charts()`, run through `guarded`: does nothing without `IntersectionObserver`. For each `svg.chart` it observes at threshold 0.35 and then adds `chart-wait`; when first seen it swaps that for `chart-play` and stops observing.
- CSS inside `@media screen and (prefers-reduced-motion: no-preference)`: `.chart-wait` clips `.rec-line` and `.area` to nothing and hides `.pop`. `.chart-play` wipes both open with `clip-path`, 1.5 s linear, and pops `.pop` in over 350 ms after `N × 75ms`. All use `animation-fill-mode: backwards`, so the end state is the plain graph. This replaces the `draw` keyframes.

- [ ] **Step 1: Write failing tests.** `chart.test.ts`: the first record's dot and face share a `dN`; N never decreases along the records and is 0 to 20. `enhance.test.cjs`, with a stub observer: `chart-wait` on load; `chart-play` without `chart-wait` after an intersecting entry, and unobserved; an entry that is not intersecting changes nothing; with no `IntersectionObserver` the class is untouched.
- [ ] **Step 2:** `npm ci --prefix web`, then run those files; the new tests fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run them with `web/test/script-check.test.ts`: pass.
- [ ] **Step 5:** Commit `web: draw the record graph when it scrolls into view`.

### Task 5: Goldens and the real pages

**Files:** Modify `web/test/golden/**` (generated) and `MAINTAINING.md` ("The site": one sentence on the chained graph of `speedup` challenges).

- [ ] **Step 1:** `WEB_GOLDEN_UPDATE=1 PATH="$PWD/.cb/bin:$PATH" node --test web/test/golden.test.ts`. The golden diff touches only graphs, their notes, `.person` links and, in `hashes.txt`, challenge pages.
- [ ] **Step 2:** Build the site with today's results as `scripts/ci/site.sh` does. For all nine challenges, no `rec-line` steps away from better; the three `speedup` pages say `cumulative` and no other page does.
- [ ] **Step 3:** In Chrome at 1280 and 390 px, light and dark: screenshot `mldsa44-verify`, `plutus-ml-dsa-44` and `slhdsa128s-verify` before, during and after the animation, and once with reduced motion. Labels are legible, faces are separate, names sit beside pictures, a 39-character login stays in its cell, and a click on a face opens its profile.
- [ ] **Step 4:** Full suite, with cb and jsdom required: `WEB_REQUIRE_CB=1 WEB_REQUIRE_JSDOM=1 PATH="$PWD/.cb/bin:$PATH" node --test "web/test/*.test.*"`, and the type check CI runs. All pass.
- [ ] **Step 5:** Commit `web: goldens for the moving graphs`.
