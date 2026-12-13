# Earlier Rounds on the Site Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A challenge's page shows the results of its earlier rounds and names everyone who took part in them, and the People page counts that work, starting with round 1 of `mldsa44-verify`.

**Architecture:** `cb feed` only reads a challenge's live `results.jsonl`, so a round moved to `challenges/<slug>/history/<id>/` is invisible to the site. `web/` gains one loader (`web/src/rounds.ts`) that reads each archived round straight from the repository and turns it into a closed pseudo-challenge in `challenges.json`'s shape, so the existing page helpers render it. The loader runs only when `web/build.ts` is given `--root`; without it the output is byte-identical to today's, which keeps `scripts/test/web-parity.sh` (byte parity with cb's pages) green.

**Tech Stack:** TypeScript on Node 24 (built-in type stripping, `node --test`), no new dependencies; bash for `scripts/ci/site.sh`.

**Spec:** the Design section below (there is no separate spec).

## Design

Ryan's request (2026-12-13): show round 1's results on the challenge page and give its participants credit, instead of the results just disappearing when round 2 opened.

What exists: round 2 of `mldsa44-verify` went live in place (#120, #121). Round 1's 47 result rows and 22 landed patches were moved to `challenges/mldsa44-verify/history/v1/`. Six people entered (lisicky, aravasio, Ennyw, cardanobikes, Schonalf, lodl); 21 records were set; lisicky's 3.653× was the last. The page's only trace of this is one "Learn more" link, and the People page no longer counts any of it.

Approaches considered:

1. **`web/` reads `history/` itself (chosen).** One loader, no change to cb, works for any challenge and any number of rounds. The strings in the rows are submitters' own; they are validated (login rule, id rule) and escaped by `web/src/html.ts` exactly as the same fields from `challenges.json` are.
2. **A second `cb feed` over a rebuilt round-1 challenge directory.** Would also give per-patch "See the changes" pages, but needs the whole old challenge tree kept and a second feed merged into the first. Too much machinery for an archive; the patch links go to GitHub instead.
3. **Teach `cb feed` about rounds.** The right long-term home, but it needs a cb release and pin bump first, and `web/` would still need all the page work here.

Decided by Ryan (2026-12-13): the winner of an earlier round gets the ♛ crown too, on the challenge page and on the People page.

Calls made here, not confirmed by Ryan:

- The People page is part of "credit": earlier rounds count toward a person's records, entries, models, joined date and best, and a round's winner is tagged "Won Round 1 of <name> ♛".
- The board beside the hero ("N people · N records") and the hub cards stay about the live round.
- No progress chart and no per-patch pages for an earlier round; each record links to its pull request and to its patch file on GitHub.

## Global Constraints

- Without `--root`, `node web/build.ts` writes exactly the bytes it writes today. `scripts/test/web-parity.sh --all` must pass unchanged (it never passes `--root`).
- No new npm dependency; no new file under `web/assets/` (`ASSETS` in `web/src/site.ts` is a fixed list).
- Every string from a results row (`by`, `model`, `harness`, `summary`) reaches a page only through `untrusted`; `round.toml` text through `untrustedPlain`; links only through `Href`.
- A person is a `by` that passes `login()` (`web/src/brief.ts`); a submission id is one that passes `isId()` (`web/src/config.ts`).
- A round that cannot be read or does not check is left out with one `web: warning: <slug>/history/<id>: <why>` line on stderr; the build still succeeds.
- Round ids match `^v[1-9][0-9]{0,2}$`. Rounds list newest first (highest number first).
- Checks before every commit: `npx --prefix web tsc -p web` and `node --test "web/test/*.test.*"` both pass.
- Commit messages: plain sentences, no bracketed CI markers of any kind (a quoted skip marker once disabled CI).
- Page copy: plain words, no em dashes, numbers as `num.valueText` prints them.

## Review Focus

1. A results row with markup in `by`, `model` or `summary` (`"><svg onload=x>`): the page shows it escaped; a `by` that fails `login()` is nobody (no credit line, no People row), and its record row shows `–` for who.
2. A broken round (unparseable `round.toml`, a non-JSON line, a row whose `slug` is another challenge's, `results.jsonl` a symlink): a warning, that round left out, every page still built, exit 0.
3. No `--root`, or a `--root` whose challenges have no `history/`: output byte-identical to a build without the feature.
4. A round with entrants but no promoted row, and a round with only its baseline: the section says no record was set and still credits who entered.
5. One person in an earlier round and in the live round: one People row, entries and records summed, joined at the earliest; the same submission id in two rounds counts as two entries.

---

## File Structure

| File | Responsibility |
|---|---|
| `web/src/rounds.ts` (new) | Read and check `history/<id>/`; build each `Round` |
| `web/test/rounds.test.ts` (new) | Loader tests |
| `challenges/mldsa44-verify/history/v1/round.toml` (new) | Round 1's title, name, summary, metric, direction |
| `web/src/site.ts`, `web/build.ts` | `--root`, pass `Rounds` to every renderer |
| `scripts/ci/site.sh` | Pass `--root challenges`; header comment |
| `MAINTAINING.md`, `challenges/mldsa44-verify/README.md` | How a round is archived |
| `web/src/challenge.ts`, `web/assets/style.css` | `#rounds` section (Task 2) |
| `web/src/people.ts` | Earlier rounds in the standings (Task 3) |

Tasks 2 and 3 both build on Task 1 and do not depend on each other.

---

### Task 1: The rounds loader and its plumbing

**Files:**
- Create: `web/src/rounds.ts`, `web/test/rounds.test.ts`, `challenges/mldsa44-verify/history/v1/round.toml`
- Modify: `web/src/site.ts`, `web/build.ts`, `web/test/build.test.ts`, `scripts/ci/site.sh`, `MAINTAINING.md`, `challenges/mldsa44-verify/README.md`

**Interfaces:**
- Produces:

```ts
// web/src/rounds.ts
export type Round = {
  /** The directory name, `v1`. */
  id: string;
  /** round.toml: `Round 1`. */
  title: string;
  /** round.toml: what set this round apart, one phrase. */
  name: string;
  /** round.toml: one paragraph. */
  summary: string;
  /** The round as a closed challenge in challenges.json's shape, for helpers that take one:
   * `{slug, state: "closed", direction, metric, min_improvement_bips, baseline, record, attempts}`. */
  c: Json;
  /** Submission ids with a regular file `history/<id>/submissions/<sub>.patch`, sorted. */
  patches: string[];
};
/** A challenge's rounds by slug, newest first. A slug with none is absent. */
export type Rounds = Map<string, Round[]>;
/** Throws `Error(why)` for anything that does not check. Pure: no filesystem. */
export function parseRound(slug: string, id: string, toml: string, jsonl: string, patches: string[]): Round;
/** Reads `<root>/<slug>/history/<id>/` for each slug; warns and skips a round that fails. */
export function loadRounds(root: string, slugs: string[]): Rounds;
/** `challenges/<slug>/history/<id>/submissions/<sub>.patch`, the repository path of a round's patch. */
export function patchPath(slug: string, id: string, sub: string): string;

// web/src/site.ts
export type Renderer = (data: Json, cfg: SiteConfig, base: string, patches: Patches, exports?: Exports, rounds?: Rounds) => Page[];
export function build(dataDir: string, cfg: SiteConfig, baseUrl: string, root?: string): void;
```

`round.c` exactly:
- `slug`: the challenge's slug. `state`: `"closed"`. `direction`, `metric`: from `round.toml`. `min_improvement_bips`: the last row's, else `0`.
- `baseline`: `{value, at}` of the first row with `stage == "baseline"` and a finite `value`, else `null`.
- `record`: `{value, by, at, status: "promoted", submission}` of the last row in file order with `stage == "promotion"`, `status == "promoted"` and a finite `value`, else `null` (`submission` only when the row has a string one).
- `attempts`: every row, newest first (file order reversed), each cut to the keys `at`, `stage`, `status`, `by`, `model`, `harness`, `summary`, `submission`, `pr`, `value`, `builds_on` (a key the row lacks stays absent; `runs` and the rest are dropped).

`parseRound` refuses (throws):
- `round.toml`: not parseable by `parseToml`; any key other than `title`, `name`, `summary`, `metric`, `direction`; any of the five missing or not a string; `title` over 40, `name` over 80, `metric` over 40, `summary` over 600 code points; a newline or control character in any of them; `direction` not `maximise` or `minimise`.
- `results.jsonl`: over 4 MiB; over 2,000 lines; a non-empty line that is not a JSON object; a row whose `slug` is not `slug`; a row whose `at`, `stage` or `status` is not a string; no rows at all.

`loadRounds` details: `history/` absent means no rounds, silently. A directory under `history/` whose name is not a round id is skipped with a warning. `round.toml` and `results.jsonl` are read only if `lstat` says regular file (no symlink), as `readRegular` in `web/src/export.ts` does; `submissions/` may be absent (no patches); only names `<isId>.patch` that are regular files count. Order: by the number in the id, highest first.

`round.toml` for round 1, exactly:

```toml
# Round 1 of mldsa44-verify, shown on the challenge's page under "Earlier rounds"
# (web/src/rounds.ts). Published: write to be read by anyone.
title     = "Round 1"
name      = "portable C, ranked by instructions"
summary   = "The first round allowed portable C99 only and ranked entries by the instructions they ran under Callgrind, for messages of any length. It opened on 11 December 2026 and ended on 13 December 2026, when the challenge moved to a round that allows assembly and intrinsics, fixes the message at 32 bytes and ranks by CPU time. Its results and patches are kept as they were judged."
metric    = "speedup"
direction = "maximise"
```

- [ ] **Step 1: Write the failing loader tests** in `web/test/rounds.test.ts`. Use an inline three-row fixture (baseline at 1.0; `alice`/`alice-a` promoted 1.5 with `pr: 7`; `bob`/`bob-b` `valid_not_promoted`). Tests, by name:
  - `a round parses`: `id`, `title`, `name`, `summary`; `c.state === "closed"`; `c.baseline` deep-equals `{value: 1.0, at: <baseline at>}`; `c.record` deep-equals `{value: 1.5, by: "alice", at: <at>, status: "promoted", submission: "alice-a"}`; `c.attempts` has 3 rows, the first is bob's; no row has a `runs` key.
  - `no promoted row: record is null`.
  - one test per refusal listed above, each `assert.throws(() => parseRound(...), /<the field or reason>/)`.
  - `the real round 1 loads`: `loadRounds(<repo>/challenges, ["mldsa44-verify", "aiken-lms"])` has only `mldsa44-verify`, one round `v1`, `c.record.by === "lisicky"`, 21 promoted attempts, 22 patches, and `num.valueText(round.c, round.c.record.value) === "3.653×"`.
  - `a broken round is skipped with a warning` (Review Focus 2): a temp root with `x/history/v1` (good) and `x/history/v2` (`results.jsonl` holding `not json`); `loadRounds` returns only `v1`; capture `process.stderr.write` and assert one line starting `web: warning: x/history/v2: `. Same with `results.jsonl` a symlink to a good file.
  - `rounds list newest first`: `v2`, `v10`, `v1` come back as `v10`, `v2`, `v1`.
  - `patchPath("s", "v1", "a-b-c")` is `challenges/s/history/v1/submissions/a-b-c.patch`.

- [ ] **Step 2: Run them, see them fail.** `node --test web/test/rounds.test.ts` fails: cannot find `../src/rounds.ts`.

- [ ] **Step 3: Write `round.toml` and `web/src/rounds.ts`.** `web/src/toml.ts`'s `parseToml` already reads this TOML. Keep the module free of imports from `site.ts`, `challenge.ts` and `people.ts` (`web/test/imports.test.ts` loads each module alone).

- [ ] **Step 4: Run the loader tests, see them pass.**

- [ ] **Step 5: Write the failing plumbing tests** in `web/test/build.test.ts`:
  - `--root is optional and changes nothing without history` (Review Focus 3): build the fixture twice into two dirs, once without `--root` and once with `--root` pointing at an empty temp dir; `snapshot()` of both is deep-equal.
  - `a renderer receives the rounds`: push a probe `Renderer` onto `pages` (the existing tests show how one is added and removed) that records its sixth argument; call `build(dir, cfg, base, root)` with a root that has `demo-one/history/v1`; the probe saw a `Map` with key `demo-one`.
  - `an unknown flag still fails`: `--rooot x` exits 1 (already true of `strict: true`; pin it).

- [ ] **Step 6: Plumb it.** `build.ts`: optional `--root`. `site.ts`: `build(dataDir, cfg, baseUrl, root?)` calls `loadRounds(root, pageSlugs(data))` when `root` is given, else an empty map; `render` and `Renderer` pass it as the sixth argument. No page function uses it yet.

- [ ] **Step 7: `scripts/ci/site.sh`.** Pass `--root challenges` to `web/build.ts`. In the header comment, step 1b, replace the claim that it "reads nothing a stranger wrote except through those files" with what is now true: it also reads `challenges/<slug>/history/<id>/` (`round.toml`, and the `results.jsonl` rows `cb record` wrote on main, whose `by`, `model`, `harness` and `summary` are submitters' text, checked and escaped by web/ like the same fields of `challenges.json`). Run `scripts/test/ci-scripts.test.sh` if it covers `site.sh`, and fix what the new flag changes.

- [ ] **Step 8: Docs.** `MAINTAINING.md`: a short section "Starting a new round of a challenge": move `results.jsonl` and `submissions/*.patch` to `history/v<N>/`, write `history/v<N>/round.toml` (the five keys and their limits), and the page shows the round under "Earlier rounds" and People counts it. `challenges/mldsa44-verify/README.md` line 284: add `round.toml` to the `history/v1/` line. Run `scripts/test/docs.test.sh`.

- [ ] **Step 9: Verify.** `npx --prefix web tsc -p web`, `node --test "web/test/*.test.*"`, `scripts/test/docs.test.sh`; with the pinned cb on PATH (`scripts/get-cb.sh`, then `export PATH="$PWD/.cb/bin:$PATH"`), `scripts/test/web-parity.sh --all`.

- [ ] **Step 10: Commit.** `git commit -m "web: read a challenge's earlier rounds from history/"`.

---

### Task 2: "Earlier rounds" on the challenge page

**Files:**
- Modify: `web/src/challenge.ts`, `web/assets/style.css`, `web/test/challenge.test.ts`

**Interfaces:**
- Consumes: `Round`, `Rounds`, `patchPath` from `web/src/rounds.ts`; the sixth `Renderer` argument.
- Produces: `challengePage(c, data, cfg, generatedAt, baseUrl, rec = null, rounds: Round[] = [])`; `challengePages` passes `rounds.get(slug) ?? []`.

The section, `<section id="rounds">` with `<h2>Earlier rounds</h2>`, comes right after `#records` and only when the challenge has at least one round. For each round, newest first, a block with `id="round-<id>"`:

1. `<h3>`: `<title>: <name>`, e.g. `Round 1: portable C, ranked by instructions`.
2. `<p class="note">`: the summary.
3. `<p class="round-result">`: with a record, `Final record 3.653× by <person>, set <time>.` (the winner crowned as the live record's holder is on the board: `person(login, true)`, linked to their GitHub profile, `num.valueText(round.c, value)`, `timeHtml`); when the record's `by` fails `login()`, `Final record 3.653×, set <time>.`; with no record, `No record was set.`
4. `<ul class="round-people">`: everyone with a non-baseline row whose `by` passes `login()`, most records first, then most entries, then earliest first row, then login. Each `<li>`: the person linked to their GitHub profile, then `8 records` / `1 record` / `entered`, then when they named models `with <model>, <model>` (each through `untrusted`, distinct, sorted). Before the list: `<p class="note">6 people took part.</p>` (`1 person took part.`). No list and no count line when nobody passes.
5. The records table: the existing `recordsTable` and `recordRow` on `round.c`, caption `<title> records, newest first`, the first `RECORDS_SHOWN` rows shown and the rest in `<details class="more">` with `Show all N records` and caption `Earlier <title> records`. The row of the round's final record (the attempt `round.c.record` names, found as `recordEntry` finds the live one) is crowned exactly as the live holder's row is; no other row is. Result cell: `num.valueText(round.c, value)`. Links cell: `PR #N` as today, then `Patch` to `Href.blob(repo, patchPath(slug, round.id, submission))` when the submission passes `isId` and is in `round.patches`. With no promoted row: no table.

`recordRow` today links a record through its `diff`; give it what it needs to take a patch link instead (an optional argument), without changing what it writes for the live round.

- [ ] **Step 1: Write the failing tests** in `web/test/challenge.test.ts` (it has challenge fixtures and a page helper; build the `Round` with `parseRound`):
  - `no rounds: the page is unchanged`: `challengePage(...)` with `[]` equals the call without the argument, and has no `id="rounds"`.
  - `a round shows after the records`: `id="rounds"` comes after `id="records"` and before `id="enter"`; the page has `<h3>Round 1: portable C, ranked by instructions</h3>`, the summary, `Final record 1.500×`, `2 people took part.`, `1 record`, `entered`.
  - `a record links its pull request and its patch`: `href="https://github.com/Ryun1/improve.blue/pull/7"` and `href="https://github.com/Ryun1/improve.blue/blob/main/challenges/<slug>/history/v1/submissions/alice-a.patch"`; no `Patch` link for a submission missing from `round.patches`.
  - `the round's winner is crowned`: with alice's two records and bob's one earlier record in the round, the `#rounds` part of the page has `♛` exactly twice: in `round-result` before alice's login, and in the row of her last record (`class="crown who"`); bob's row and alice's earlier row have none, and the `round-people` list has none.
  - `hostile text is escaped` (Review Focus 1): rows with `model` and `summary` of `"><svg onload=x>` and one row with `by` of `<img src=x>`: the page has no `<svg` and no `<img src=x`, has `&lt;svg`, and the bad `by` has no `<li>` in `round-people`.
  - `a round nobody won` (Review Focus 4): baseline plus one `valid_not_promoted` row: `No record was set.`, `1 person took part.`, `entered`, no `<table` inside `#rounds`.
  - `more than five records fold`: seven promoted rows: `Show all 7 records` inside `#rounds`.
  - `two rounds, newest first`: `id="round-v2"` comes before `id="round-v1"`.

- [ ] **Step 2: Run, see them fail.**

- [ ] **Step 3: Implement** in `web/src/challenge.ts`, with the few rules `style.css` needs beside the existing records rules (around its line 285): spacing between rounds, the people list as a wrapping row of avatar-and-name chips. Check light and dark, and a phone width (the records table already stacks).

- [ ] **Step 4: Run the tests, see them pass;** then `npx --prefix web tsc -p web` and the whole `node --test "web/test/*.test.*"`.

- [ ] **Step 5: Look at the real page.** With the pinned cb on PATH: `cb feed --out <tmp>/site --base-url https://improve.blue --at 2026-12-13T23:00:00Z`, then `node web/build.ts --data <tmp>/site --site-toml site.toml --base-url https://improve.blue --root challenges`. `<tmp>/site/mldsa44-verify/index.html` has `Final record 3.653×`, `6 people took part.`, `Show all 21 records`; the other three challenge pages have no `id="rounds"`. Open it in a browser and fix what looks wrong. Then `scripts/test/web-parity.sh --all` passes.

- [ ] **Step 6: Commit.** `git commit -m "web: show a challenge's earlier rounds on its page"`.

---

### Task 3: Earlier rounds on the People page

**Files:**
- Modify: `web/src/people.ts`, `web/src/site.ts` (pass the rounds to `peoplePage`), `web/test/people.test.ts`

**Interfaces:**
- Consumes: `Round`, `Rounds` from `web/src/rounds.ts`.
- Produces:

```ts
export type Person = {
  login: string; records: number; entries: number; models: string[]; joined: string; holds: string[];
  /** The best record they set, as [slug, value, round id or null for the live round]. */
  best: [string, number, string | null] | null;
  /** The earlier rounds whose final record is theirs, as [slug, round id], in challenge then round order. */
  won: [string, string][];
};
export function people(challenges: Json[], rounds?: Rounds): Person[];
export function peoplePage(challenges: Json[], cfg: SiteConfig, rounds?: Rounds): Html;
```

Rules:
- Every non-baseline row of every round of a listed challenge counts as the live rows do: `records` (stage `promotion`, status `promoted`, finite value), `entries` (a submission id counts once per challenge and round: key `<slug>/<round id>/<submission>`), `models`, `joined`.
- `best` compares as today, with a round treated as its own challenge: within the same slug and round by value in the round's direction; otherwise by gain over that round's own baseline (`gain(round.c, value)`).
- `won`: the round's `c.record.by`, when it passes `login()`.
- The page: a `best` from a round prints `num.valueText(round.c, value)` and under it `<name> · <round title>`. Each `won` adds, after the "Holds the … record ♛" tags and in the same `<span class="crown">`, `Won <round title> of <name> ♛` (`<name>` is `displayName` of the challenge). When anyone has a `won`, the hero's intro gains a second sentence: `The ♛ crown goes to whoever holds a challenge's current record, and moves when someone beats it. The winner of an earlier round keeps theirs.`
- With no rounds argument, or an empty map, `people` and `peoplePage` return exactly what they return today.

- [ ] **Step 1: Write the failing tests** in `web/test/people.test.ts`:
  - `no rounds: nothing changes`: `peoplePage(cs, cfg)` equals `peoplePage(cs, cfg, new Map())` for the file's existing fixtures.
  - `an earlier round counts`: a live challenge with only its baseline, plus a round where `alice` set two records and `bob` entered once: `people()` gives alice `records: 2, entries: 2, won: [[slug, "v1"]], best: [slug, <her last value>, "v1"]`, bob `records: 0, entries: 1, won: []`; the page says `2 people have taken part.`, alice's row has `<span class="crown">Won Round 1 of ` ending ` ♛</span>`, bob's row has no `♛`, and the intro ends `The winner of an earlier round keeps theirs.`
  - `the same person in both rounds` (Review Focus 5): alice has one promoted live row with submission `alice-a` and one promoted round row with the same submission id: one Person, `records: 2`, `entries: 2`, `joined` the round row's earlier time, `holds: [slug]`, `won: [[slug, "v1"]]`.
  - `best across rounds goes by gain`: round value 3.0 over a round baseline of 1.0 beats a live value of 1.2 over a live baseline of 1.0; the cell shows the round's value and `· Round 1`.
  - `a hostile login in a round is nobody` (Review Focus 1): a round row with `by: "<img src=x>"` adds no Person and no markup.

- [ ] **Step 2: Run, see them fail.**

- [ ] **Step 3: Implement.** `site.ts`'s `peoplePages` passes the renderer's `rounds`. No new CSS is expected: the tag reuses `.crown`.

- [ ] **Step 4: Run the tests, see them pass;** then `npx --prefix web tsc -p web` and the whole `node --test "web/test/*.test.*"`.

- [ ] **Step 5: Look at the real page.** Build as in Task 2 Step 5. `<tmp>/site/people/index.html`: lisicky's row has `Won Round 1 of ML-DSA-44 builtin in C and assembly ♛`; lisicky, aravasio, Ennyw, cardanobikes, Schonalf and lodl all have rows. Then `scripts/test/web-parity.sh --all` passes.

- [ ] **Step 6: Commit.** `git commit -m "web: count earlier rounds on the People page"`.
