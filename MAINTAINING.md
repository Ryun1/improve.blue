# Maintaining the challenges

The maintainer's runbook. Every change below goes through a pull request
into `main`, like any other maintainer change (`CONTRIBUTING.md`); the
commands use the GitHub CLI (`gh`) from a full clone of this repository.
How the workflows fit together is in the README ("How it works") and
in the builder's
[pipeline documentation](https://github.com/Ryun1/auto-research-challenge-builder/blob/cb-v0.6.5/docs/pipeline.md).

## Launching a challenge

A new challenge is merged with `status = "draft"` in its `challenge.toml`.
The gate refuses every submission to a challenge that is not open.

1. Dispatch Preflight with the slug: `gh workflow run preflight.yml -f slug=aiken-lms`.
   It runs `cb preflight`, builds the judge, fetches Haskell `uplc` and runs
   the differential on the baseline (seed 1 and a fresh seed), and checks
   the cost model against Koios, every step whatever happened to the ones
   before. Read its summary and its `preflight` artifact; every step
   must pass.
2. Record the baseline: dispatch Accept with the slug as its `baseline`
   input, `gh workflow run accept.yml -f baseline=aiken-lms`. Accept scores
   the baseline twice and records a `baseline` line in
   `challenges/<slug>/results.jsonl` (it refuses if one is there already).
   Check that the line is on `main` before going on.
3. Open it: a pull request that sets `status = "open"` and, if `site.toml`
   lists the slug under `[[upcoming]]`, removes that entry (otherwise the
   site lists it once and warns on every build).

The baseline comes first because every attempt is recorded against the
record. Without a `baseline` line, `cb record` refuses the attempt ("no
baseline in results.jsonl"), so on an open challenge every Submission run
would end with a Comment job that records and lands nothing, and those
runs still count toward the participant's daily limit.

## A stuck patch

Accept decides one landed patch per run, oldest first. A patch whose
promotion entries in `results.jsonl` include three `infra_failed` and no
`promoted`, `valid_not_promoted` or `rejected` is stuck: Accept skips it
and goes on with the others. To see it:

- the plan job of every Accept run warns
  "three infra_failed promotion runs; left for the maintainer", with the
  slug and id;
- `cb pending aiken-lms` (full history needed) prints the ids still to
  decide under `pending` and the stuck ones under `stuck`.

Read the three entries' `reason` and the Accept runs' logs first. When it
was the differential, the record job's log says how it ended: `the
evaluators disagree`; `the judge failed on this program` (it refused the
program, went over its memory cap or took over 75 minutes); or
`not compared` (a Haskell run timed out, say). The same end three times is a
finding about the judge or the program, not a flaky runner, and a
disagreement is one even once: it needs fixing before anything is retried.

Nothing in the workflows clears a stuck id: whether an id is stuck is
computed from `results.jsonl` alone, by counting its `infra_failed`
promotion lines. To retry it, open a pull request that deletes that id's
`"stage":"promotion"` lines whose `"status"` is `"infra_failed"` from
`challenges/<slug>/results.jsonl`, each a whole line, and nothing else.
With fewer than three left the id is pending again (check with
`cb pending aiken-lms` on the branch). Merge it while no Accept run is in
progress (Accept and Comment push to the same file), then dispatch Accept
with the slug, `gh workflow run accept.yml -f slug=<slug>`: a change to `results.jsonl`
alone does not start it (Accept starts on a landing, on its daily
schedule at 05:23 UTC, or by dispatch). The deleted lines stay in the
history.

To decide a stuck patch by hand instead, delete its patch file from
`challenges/<slug>/submissions/` in a pull request: it is then no longer
landed, and its id stays blocked by its promotion entries.

## Re-running a failed Accept or Comment

**Accept.** A score job that fails, or a differential that ran and did not
end in agreement, makes the record job log `infra_failed` (one strike). A
differential that could not run at all (the Haskell executable could not be
fetched, or its job left no result) logs nothing: the record job
fails, Accept does not dispatch the next run, and the patch stays pending.
The same goes for a record job that fails to push. In every case the next
Accept run, on the daily schedule, at the next landing, or dispatched with
`gh workflow run accept.yml -f slug=<slug>`, plans from `main` as it is then and
picks that challenge's oldest pending patch again. Prefer that to re-running jobs of the failed
run, whose plan was made on an older `main`.

**The verdict comment.** After a promotion verdict, Accept's `notify` job
posts it on the entry's pull request, reading it from `results.jsonl` on
`main`. A GitHub API error is retried; if it still fails, the job warns and
succeeds, and the next job does not wait for it. To post it later, re-run
that job (`gh run rerun` with `--job` and the job's id): the comment
carries a hidden marker, so a re-run never posts a verdict twice.

**Comment.** A Comment run that failed before landing (an API error, or
`main` kept moving while it tried to push) leaves the pull request open.
Re-run it with `gh run rerun` and the run's id: it reads the same
Submission run's artifacts, and does nothing if the pull request has been
closed or pushed to since that run. If the patch did land (it is in
`challenges/<slug>/submissions/` on `main`) but the pull request is still
open, close it by hand: a re-run would be refused by the landing gate,
since the id has landed. The participant can also close and reopen the
pull request, which starts a new Submission run and counts toward their
daily limit.

## The scoring CPU

A timed challenge (one with a `[perf]` table) is scored on one CPU model,
the Intel Xeon 6975P-C: `SCORING_CPU`, in `lib.sh` under `scripts/ci/`. An
entry's `speedup` depends on the CPU far more than on anything else. Up to
1 January 2027, when any CPU would do, one entry's speedups on two CPU
models differed by up to 68%, and its margin over the record moved too
(`lisicky-sha-ahead`: 9.5% on an AMD EPYC 7763, 18.3% on an Intel Xeon
Platinum 8573C). On the Xeon 6975P-C alone, five jobs scored that entry 2.714
to 2.718, and two scored `cardanobikes-shake-events` 3.329 and 3.333
(1 January 2027).

A runner's CPU cannot be chosen, so Submission and Accept start lanes:
jobs that each look at their CPU (`scoring-cpu.sh`) and score only on that
one. On 1 January 2027, 9 of 32 jobs had it.

- Accept needs two lanes of 10, and a pull request's score one of 8. When a
  round finds too few, a second one runs (`timed_again`). With 9 in 32, both
  rounds of Accept find too few about once in 80 runs, and a pull request's
  about once in 200.
- The first lanes by number count, never by value. More lanes may score than
  are needed; theirs are not read.
- Without enough lanes Accept records nothing and its `record` job fails.
  The patch stays pending for the daily run, or dispatch Accept with its
  slug. A pull request's run fails too: re-run it.

If that CPU becomes rare, these failures say so. Then choose another: it
must be common, quiet ("Noisy CPUs", below) and able to run the judges (AVX2, BMI2, ADX,
SHA). Change `SCORING_CPU`, its test and the `SCORING.md` of each timed
challenge. Values from before and after do not compare.

## Noisy CPUs

CI's `challenges` jobs and the Preflight workflow take any CPU. On two
models, identical programs can differ by more than the 1% bar. The no-change
speedups of 129 preflights in CI, up to 30 December 2026:

| CPU | Preflights | Bench `unstable` | A/A band failed | Largest offset |
|---|---|---|---|---|
| AMD EPYC 9V45 | 19 | 10 | 2 | 2.14% |
| Intel Xeon 6973P-C | 4 | 4 | 1 | 1.47% |
| The other five | 106 | 1 | 0 | 0.59% |

The function `noisy_cpu`, also in `lib.sh`, names the two. There, CI reports
a timed challenge's preflight that failed the A/A band, and nothing else, as
a warning. Any other failure still fails the job. Run a failed Preflight
again. To add a model or take one off, measure it as above (the `A/A band`
and `wall-time guard` lines of CI's `challenges` jobs) and edit `noisy_cpu`
and its test.

## Changing a judge file after results exist

Everything under `challenges/<slug>/judge/` (and the verifier, bench and
reference it runs) decides scores. A change:

- changes the judge's cache key (a hash of the judge's files), so every
  participant rebuilds the judge once, and every scoring job builds it from
  source until `judges.pin` pins a judge with the new key: publish one after
  the merge ("Prebuilt judges", below);
- applies from the next run on: every Submission and Accept run uses
  `main`'s judge, including runs for pull requests opened before;
- leaves the values already in `results.jsonl` as they were measured. A
  promotion is decided on candidate/record, with the record's tree scored
  again by the current judge on the same samples, so the bar stays
  consistent, but values logged before and after the change are not
  comparable;
- re-judges nothing already decided. If the change makes verify stricter
  and the record (or another landed patch) would now fail, that is a wrong
  record: in the same pull request, delete its `promoted` line from
  `results.jsonl`. The record falls back to the previous `promoted` line,
  or the `baseline` line, and the id is pending again, so the next Accept
  run (dispatch it) judges it with the new judge.

Run `scripts/ci/check-challenges.sh` before the pull request (CI's
challenges job runs it in nine legs, `--shard 1/9` to `--shard 9/9`, and
for a pull request only on the challenges that it can affect), and
dispatch Preflight after the merge. A challenge's `ci.toml` says when its
`cb preflight` runs elsewhere, and why: `preflight = "rehearsal"`
(aiken-lms: the rehearsal's R01 runs it in the same CI run) or `"manual"`
(plutus-ml-dsa-44 and plutus-falcon-512: only the Preflight workflow does);
without the file, or with `"ci"` (plutus-v4-cost-redteam and dijkstra-wallet),
the script runs it. For the `"manual"` ones, dispatch
Preflight (`gh workflow run preflight.yml -f slug=<slug>`) after any change
to the judge, before relying on it: no pull request runs their
`cb preflight`.

The script knows two kinds of judge. One with `judge/Cargo.toml` is Rust: it
is formatted, linted, built and tested with cargo. One without it, and with an
executable `judge/test.sh`, is not (plutus-v4-cost-redteam's is Haskell and
Python): the script fetches its pinned prebuilt judge, runs the challenge's
`setup.sh`, which builds the judge if there was none to fetch, and then
`judge/test.sh`, whose exit status decides. A judge with neither file fails.

Never change `challenges/<slug>/baseline/`: every landed patch applies to
it, and `cb work --from`, `cb score --against-record` and the landing gate
rebuild trees from it.

## Prebuilt judges

Every scoring job starts on an empty runner. `judges.pin` names, for a
challenge, a judge that was built beforehand: its source key and the sha256
of its archive, an asset of this repository's release `judge-<slug>-<key>`.
`scripts/ci/get-judge.sh` downloads it, checks the sha256 and puts it in the
judge's cache, and `setup.sh` then installs it instead of building (about a
minute less per job, and about 21 minutes for plutus-v4-cost-redteam, which
must not be open without one: "plutus-v4-cost-redteam", below).

The pin only saves time. `setup.sh` computes the key from the sources it
finds, so a stale pin (the judge has changed since) is ignored, and a
missing pin, a failed download, an archive with another sha256 or a CPU that
might not run it is a warning at most; in each case the job builds the judge
from source, as it would with no pin. What the pin does decide is which
bytes judge: review a `judges.pin` diff as a change to the judge.

A judge takes two things from the machine that builds it, and its key names
neither; one that cannot run where it is installed fails there, with no
fall-back to a build:

- the image's C library. So the Judges workflow must stay on the image that
  Submission and Accept score on, `ubuntu-24.04`;
- the CPU. blst, which the Plutus judges link, is compiled for ADX alone
  when the build machine has it. So `get-judge.sh` leaves the pinned judge
  out on a CPU without ADX or BMI2, and that job builds its own.

After a change to a judge is merged:

1. Build it from `main`: `gh workflow run judges.yml -f slug=<slug>`.
2. When the run has succeeded, publish and pin what it built, on a new branch
   from an up-to-date `main` (the script edits that checkout's `judges.pin`):
   `scripts/dev/publish-judge.sh <slug> <run id>`. It checks that the run is
   a successful dispatch of `judges.yml` on `main` and that a scoring job
   would accept the archive, creates the release with your `gh` login, and
   only then rewrites the challenge's line in `judges.pin`. If the release
   exists already it stops and changes nothing. If it made the release but
   could not write `judges.pin`, it prints the line to add by hand. If the
   release exists but its line was lost (a discarded branch, say), do not
   delete it: check that the sha256 in the release's notes is the one in the
   run's log, and add `<slug> <key> <sha256>` by hand.
3. Open a pull request with the `judges.pin` diff. Its sha256 must be the one
   the run's log prints.

When the scoring image changes, remove every pin (`toolchains.pin`'s too) in
the same pull request, and publish again after the merge. A Plutus judge or
a toolchain rebuilt for the new image has the same key, so its release's name
is taken: once no pin names it, delete the old release and its tag first,
with `gh release delete judge-<slug>-<key> --cleanup-tag` (or `toolchain-…`).

The keys of the C challenges (`mldsa44-verify`, `slhdsa128s-verify`,
`slhdsa-shake128s-verify`) also cover the versions of gcc, clang, the linker
and libsodium, so they move when GitHub updates the runner image, with no
change here: when their score jobs' logs show `cargo` again, publish new ones.

Never put a judge in `actions/cache`: any job that can write that cache
could replace the judge.

## Prebuilt toolchains

An entry to a Haskell challenge is compiled in the scoring job, which needs
GHC, the built dependencies and a warm build: more than it has time to make.
A challenge has such a toolchain when it has a `packages.txt`, and
`toolchains.pin` names a prebuilt one as `judges.pin` names a judge: its key
and the sha256 of its archive, an asset of the release
`toolchain-<slug>-<key>`. `scripts/ci/get-toolchain.sh` checks the sha256 and
unpacks the archive to `~/.cache/cb-<slug>/` before `setup.sh` first runs,
in scoring jobs, in CI's challenges job and in Preflight. What is said above
of a pinned judge holds here too, with these differences:

- the key is over `setup.sh`, `build.sh`, `packages.txt`, `harness/` and
  `baseline/`. A pinned toolchain with another key than the sources have is
  left out with a warning, and `setup.sh` builds one;
- the archive holds GHC's symlinks, so its members are not checked: the
  sha256 alone decides, and a `toolchains.pin` diff is reviewed as a change
  to the judge;
- it works only in a runner's home directory, since GHC's package database
  holds absolute paths, and needs room: the unpacked size and 2 GiB more;
- a release asset must be smaller than 2 GiB. `build-toolchain.sh` fails if
  the archive is not.

`setup.sh` leaves `ghc/`, `cabal/`, `lib/`, `plutus/` and, last of all, `KEY`
in that directory. `KEY` holds what this prints in the challenge's directory
(the function `toolchain_key` in `lib.sh`, which every CI script reads):

```bash
find setup.sh build.sh packages.txt harness baseline -type f ! -name .DS_Store \
  -exec shasum -a 256 {} + | LC_ALL=C sort | shasum -a 256 | cut -c1-16
```

To publish and pin one, follow the three steps above: for such a challenge
the Judges workflow builds the toolchain and no judge, and
`scripts/dev/publish-judge.sh <slug> <run id>` publishes it and rewrites
`toolchains.pin`. It needs `zstd` and room to unpack the archive once. Run it
in a clean checkout: the key is over the files that are there, so an
untracked one under `harness/` or `baseline/` changes it, and the script then
refuses the archive.

## Bumping cb

`scripts/dev/bump-cb.sh 0.3.0` (with the new version) checks the release
read-only through `gh api` (each pinned asset's digest against the
release's `SHA256SUMS`, the uploader, that the release is immutable) and
only then rewrites `cb.pin`; review the printed commit and dates and the
diff. In the same pull request, update the `cargo install` line in the README:
`scripts/test/docs.test.sh` fails unless it names `cb.pin`'s version, and
checks every `cb` command in the docs against the pinned `cb`'s `--help`.
Read the release's changes for anything that moves a gate rule, the
`score.json` format or the record logic.

Submission, Comment, Accept and Site run `main`'s copy of `cb.pin`, so
from the merge on every run uses the new `cb`, including new runs for
pull requests opened before; an open pull request is judged by the new
gate when it is next pushed to or reopened, and a Comment run in progress
uses the `cb` it fetched. Participants with the old binary must fetch the
new one (`CONTRIBUTING.md`: use the pinned `cb`). Dispatch Preflight for
each open challenge after the merge.

## Starting a new round of a challenge

When a challenge changes enough that old and new values are not comparable
(a new metric, new rules), archive the round before the new one opens, in
the same pull request:

1. Move `challenges/<slug>/results.jsonl` and `challenges/<slug>/submissions/*.patch`
   to `challenges/<slug>/history/v<N>/` (`results.jsonl` and
   `submissions/`), where N is the round's number: `v1` for the first.
2. Write `challenges/<slug>/history/v<N>/round.toml` with exactly five
   strings, each on one line and without control characters: `title`
   (`"Round 1"`, at most 40 characters), `name` (what set the round apart,
   one phrase, at most 80), `summary` (one paragraph, at most 600), `metric`
   (the round's metric, at most 40) and `direction` (`"maximise"` or
   `"minimise"`). `challenges/mldsa44-verify/history/v1/round.toml` is an
   example.

The challenge's page then shows the round under "Earlier rounds", and the
People page counts its entries and records. `web/` reads `history/` itself
(`web/src/rounds.ts`; cb does not): a round that does not check is left out
with a `web: warning:` line in the Site run's log, and the rest of the site
is built. Run `node --test "web/test/*.test.*"`, which loads the real rounds.

## Closing a challenge

A closed challenge takes no submissions; its judge, results and record
downloads stay. In one pull request:

1. Check nothing is waiting: `cb pending <slug>` prints no `pending` and no
   `stuck` ids, and no submission for it is open.
2. Set `status = "closed"` in its `challenge.toml`.
3. Write `challenges/<slug>/closing.toml`: the date, the result, why it
   closed, what was measured and what is left to try (`web/src/closing.ts`
   checks it). The evidence is in `outcomes/<slug>/results/`, and the page
   takes every number from there. Use one of two forms, not both:
   - A testnet demo: `[demo]` (`ran`, `summary`, `refused`) and `[[tx]]`
     (`step`, `label`). The evidence is `preview.json` or `preprod.json`,
     named for the testnet the demo ran on, and its `network` and `magic`
     must be that testnet's (preview 2, preprod 1). Keep exactly one of the
     two: with both, neither or a mismatch, the site build fails. The page's
     links go to that network's explorer; name the network in `summary`.
     Each `[[tx]]` names a confirmed step of the file.
     `challenges/aiken-lms/closing.toml` is an example.
   - A comparison: `[bench]` (`ran`, `summary`, `note`) and up to 8 `[[row]]`
     (`label`). Each `label` names a row of `bench.json`, and `ran` must be
     the one in `bench.json`. The page itself adds "No Cardano network has
     this builtin." to the table. The `note` is always shown under the table:
     say there what is a projection. `run` and `commit` in `bench.json` are the
     CI run whose timing set the builtin's price, and the page says so.

   `ran` is this challenge's own submission, the one compared with this
   challenge's final record, even when a comparison also uses another
   challenge's program. When the two differ, the page says an earlier record
   was used.
4. Say so in the challenge's `README.md`, `PROMPT.md`, `SUBMITTING.md` and
   `context.toml` (`plain`), and in the root README's table. If the README's
   entry steps are for it, move them to an open challenge, with
   `README_SLUG` in `scripts/test/docs.test.sh`.

The page then opens with "Results" and "Pick up the work", and the home page
lists the challenge after the open ones. A `closing.toml` that does not check
is left out with a `web: warning:` line in the Site run's log, and the page
is the plain closed one (a demo whose network is in doubt, above, fails the
build instead). To reopen a challenge, set `status = "open"`: the
file is not read until it closes again.

## plutus-v4-cost-redteam

Its entries are scripts made to be slow, so it has rules of its own.

**Never open without a pinned judge** ("Prebuilt judges", above). Built
from source, the judge takes about 21 minutes on a GitHub runner. That fits
in Submission's 45-minute score job and in Accept's 75, but every entry would
wait for it in each of its three scoring runs.

**After a change to its judge.** Only `judge/build.sh` and `judge/haskell/`
are in the judge's source key. A change to either leaves the pin behind, so set
`status = "draft"` in the same pull request, publish and pin the new judge, and
open the challenge again in the pull request with the pin. The gate refuses
entries in between, and the site does not list a draft. Let Accept finish
first: `cb pending plutus-v4-cost-redteam` prints no `pending` ids. A change to
`judge/judge.py` alone keeps the key and needs no new pin.

**Closing it.** Close it before a hard fork to protocol version 12 is
enacted on mainnet: from then on mainnet runs the new builtins, and an entry
would be public while nodes can be given it. Nothing closes it by itself.
`judge/cost-model/check-koios.sh` fails once mainnet reports version 12, but
only the Preflight workflow runs it, when you dispatch it, and by then it is
late: watch for the hard fork proposal. It has no demo in `outcomes/`, so it
gets no `closing.toml` ("Closing a challenge", above), and its page is the
plain closed one.

**Private reports.** Its rules send any script that is cheap on today's mainnet
and slow to evaluate to private vulnerability reporting
([SECURITY.md](SECURITY.md)). If one arrives in a public pull request or issue
all the same, do not discuss there what makes it slow.

## dijkstra-wallet

Its entries are Rust, compiled to WebAssembly and played on simulated wallets.
Its judge is Rust, like the Plutus ones: `CB_UPLC_CACHE` holds it, and
`judges.pin` can name a prebuilt one.

**The compiler.** `setup.sh` installs Rust 1.97.1 with its WebAssembly target in
every scoring job, with a prebuilt judge too, because `cbuild` compiles the entry
with it. A new version changes what an entry compiles to: change
`judge/rust-toolchain.toml` and `RUSTC` in `judge/host/src/compile.rs` together,
as a change to the judge ("Changing a judge file after results exist", above).

**wasmtime.** It is the sandbox that the score relies on. When version 48 gets a
security fix, take it (`judge/host/Cargo.toml` and `judge/Cargo.lock`). If a fix
changes how instructions are counted, scores stay comparable only if no entry
comes near the limit.

**After a record.** Play the what-if table, which no workflow does, from the
record's own tree (`cb export` writes one, and `cbuild` compiles it):
`judge/bin/whatif --entry FILE --wallets 200` in the challenge's directory, on a
seed that was not used before. A record that is ahead only in the row `scored` is
tuned to the simulator. Then read what the entry says of itself at the top of its
`src/lib.rs`: the CIP is written from that.

**An infrastructure failure that says "not finished after 900 s"** can be an entry's
doing. The message has the instructions a second on each thread: some hundred
million or more is a slow machine, a few tens is an entry that waits for memory on
purpose. Accept runs it again by itself before anybody can look.

## The site

The pages of improve.blue are built by `web/`, not by cb. `scripts/ci/site.sh`
runs `cb feed` for the feeds and the data, `node web/export.ts` for the
records' files, then `node web/build.ts`, which
writes the pages over them. A change to a page is a pull request here: edit
`web/`, run the tests with cb on `PATH`, and open it:

    scripts/get-cb.sh
    PATH="$PWD/.cb/bin:$PATH" node --test "web/test/*.test.*"

Without cb on `PATH` the golden and shape tests skip (they say so, and pass), so a
run without it checks nothing of the pages. CI sets `WEB_REQUIRE_CB=1`, which turns
that skip into a failure; set it locally too if you want the same. The tests that run
the page's scripts in a DOM (`web/test/enhance.test.cjs`) need jsdom and skip without
`web/node_modules` (`npm ci --prefix web --ignore-scripts`); `scripts/test/lint.sh`
installs it and sets `WEB_REQUIRE_JSDOM=1`.

A link to any page shows a card on X, Discord, Slack and the like: the page's own title and
description (the Open Graph tags of `web/src/layout.ts`) with one picture for the whole site,
`web/assets/link-card.png`. The picture is drawn by hand from `web/card/link-card.html`, whose
first comment has the command; draw it again when the headline in `site.toml` changes. X keeps
a card it has fetched for some days, so a new picture shows late on links already posted.

A challenge whose metric is `speedup` (CPU time) has its record graph drawn from the
head-to-head gains of its records, multiplied up from the baseline (`web/src/chain.ts`): the
measured values move with the CI machine, so a better record is often measured lower. The
graph calls that value cumulative; the rest of the page gives the measured one.

The pages are checked by golden files, not by parity with cb. `web/test/golden.test.ts`
builds the repository and the three fixtures of `scripts/dev/web-fixture.sh` (hostile,
edge, private) from a pinned commit of this repository, so the goldens move only with
`web/` or the pinned cb and not with the results landing on `main`. For each it runs
the steps of `scripts/ci/site.sh` (the pinned `cb feed`, `node web/export.ts` and
`node web/build.ts`) and compares the files `web/` owns (of `assets/` only `accent.css`
and `favicon.svg`, which are generated from `site.toml`; the rest is in review as
`web/assets/`) with `web/test/golden/<name>/`. A selection of pages (`WHOLE` in the test)
is kept as it is; the others, nearly all submissions' diffs, are kept as one SHA-256
each in `hashes.txt`. When only a hash moves, build before and after with
`WEB_GOLDEN_OUT=<dir>`, which copies the built sites there, and diff the two.
It also runs the link and structure checks of `web/test/links.ts` on every page, and
the hostile build's raw-markup check. CI runs it in the web-golden job.

A change to a page makes the golden test fail with a diff. When the change is the one
intended, rewrite the goldens with

    WEB_GOLDEN_UPDATE=1 PATH="$PWD/.cb/bin:$PATH" node --test web/test/golden.test.ts

and review the diff of `web/test/golden/` in the pull request: it is the visual
change. When you bump cb, `scripts/dev/bump-cb.sh` prints a reminder: run
`node --test "web/test/*.test.*"` (with cb on `PATH`). A cb that changes the data
`web/` reads shows up as golden diffs or as shape failures (`web/test/shape.test.ts`);
fix `web/` for those. Bump the pinned commit (`PIN` in `golden.test.ts`, a commit of
`main`) only when the fixtures should follow newer challenges or a change to
`site.toml`, and regenerate the goldens in the same pull request.

`scripts/test/web-parity.sh` (`--all`, or `--only GLOB`) still compares `web/`'s bytes
with the pinned cb's pages. It is a local tool now, for seeing what a change moves
against cb; nothing runs it. Every page of `web/` differs from cb's since it loads
`theme.js`, so it prints differences and exits 1.

## More than one challenge

The repository has nine challenges: aiken-lms and plutus-slh-dsa, closed
on 2026-12-21; plutus-ml-dsa-44 and mldsa44-verify, closed on 2026-12-30; and the open
dijkstra-wallet, plutus-v4-cost-redteam, plutus-falcon-512, slhdsa128s-verify and
slhdsa-shake128s-verify. mldsa44-verify is C with x86_64 and
aarch64 backends, judged with the C verify kit in its `judge/ckit/`, not a
cb kit. Its judge
needs Linux x86_64 with seccomp, Valgrind and a CPU with AVX2, POPCNT,
BMI1, BMI2 and ADX, which every GitHub x86_64 runner has, and fails as
infrastructure without them; its build writes nine outputs, the four
runners, the scored runner at three more layout phases (`.bin/gcc-16`,
`-32`, `-48`), the portable-only `.bin/gcc-portable` and the static aarch64
`.bin/gcc-aarch64` (empty on an aarch64 judge), all listed in
`[build_sandbox]`; its setup.sh installs Valgrind, libsodium and, on
x86_64, `gcc-13-aarch64-linux-gnu`, `libc6-dev-arm64-cross` and
`qemu-user-static` (about 360 MB, 4 to 9 s), on aarch64
`binutils-x86-64-linux-gnu`, with `sudo apt-get` on a runner; its bench
ends `unstable`, an infrastructure failure, on some CPU models more than
others: 11 benches in 12 on the Intel Xeon 6973P-C, 2026-12-12.
plutus-falcon-512 is Falcon-512 in raw UPLC, with plutus-ml-dsa-44's kit.
slhdsa128s-verify (SLH-DSA-SHA2-128s in C) and slhdsa-shake128s-verify
(SLH-DSA-SHAKE-128s) have one judge between them: mldsa44-verify's kit at version 2, which adds the x86 SHA-256
instructions and a tenth output, `.bin/gcc-soft` (the scored build with
those instructions in plain C, which Valgrind runs), so its judge needs the
SHA extensions too. `scripts/test/kit-siblings.test.sh` (in the lint job)
keeps the two copies of `judge/` the same, so change both or neither. The
SHAKE one's bench ended `unstable` in 5 of 24 A/A runs, 4 of them on the AMD
EPYC 9V45 (2026-12-22).
Every workflow takes the slug from the pull request or the dispatch. What
is shared, or still written for one challenge:

- Accept runs one drain per challenge, side by side: `accept.yml -f
  slug=<slug>`, in concurrency group `accept-<slug>`, so one run at a time
  within a challenge and each run deciding that challenge's oldest pending
  patch. A landing, the daily run and a dispatch with no input are the
  fan-out: they start the drain of every challenge with a pending patch.
  Two challenges' verdicts can reach `main` at the same moment; each
  touches only its own `results.jsonl` and is rebuilt on the `main` it
  fetched, so neither is lost. A baseline record (`-f baseline=<slug>`)
  shares that challenge's group.
- CI's challenges job checks every challenge's judge in nine legs side by
  side (`scripts/ci/check-challenges.sh --shard I/9`, I = 1 to 9). Leg I
  takes the challenges at positions
  I-1, I+8, ... of `challenges/*/`, so a new challenge always lands in some
  leg; with nine challenges each leg has one, a tenth would share a leg (the
  script takes at most nine), and the job takes as long as
  the slowest judge (about 17 minutes on 2026-12-11; plutus-falcon-512's leg
  is estimated at about 20; plutus-v4-cost-redteam's builds its judge in about
  21 when none is pinned), not all of them in a
  row. With three legs, mldsa44-verify's arrival put aiken-lms and
  plutus-slh-dsa in one leg (21 minutes), and with four legs
  plutus-falcon-512's arrival would have done the same: add a leg to the
  matrix whenever a new challenge would make a leg check two slow
  judges. For a pull request each leg also passes `--changed-since HEAD^1`
  (the base): a challenge is checked only when a file of its own changed, or
  a file outside `challenges/` that is not the site, a document or
  `outcomes/` (the list is `READ_BY_NONE` in the script; a file it does not
  know counts for every challenge). A push to `main` checks them all, so a
  wrong entry in that list shows there. The docs test runs in a job of its own. CI's `arm` job
  (`ubuntu-24.04-arm`, the one job on another image: workflows.test.sh's
  W4 allows it by name) runs `scripts/ci/check-arm.sh mldsa44-verify`:
  setup, build, verify and bench of the baseline on aarch64, without cb
  (the pinned cb has no aarch64 Linux build). It ranks nothing; it fails
  when the aarch64 backend or the judge stops building or verifying there,
  never on bench's `guard` (a bench that ends `unstable` passes). Its
  setup installs `binutils-x86-64-linux-gnu` (about 18 MB) to disassemble
  the x86_64 cross objects. Submissions are never run natively on aarch64:
  their aarch64 native path runs under qemu at verify on x86_64, for its
  answers. The challenges job skips aiken-lms's `cb preflight`, which the
  rehearsal's R01 runs in the same CI run, and plutus-ml-dsa-44's and
  plutus-falcon-512's, which take about 37 and 24 minutes on a laptop: they
  run only in the Preflight workflow, so dispatch Preflight for either after
  any change to its judge (a pull request that changes it passes CI without
  one).
  plutus-slh-dsa's preflight runs in the job. Run the script before any
  pull request that touches a judge.
- CI's outcomes job (`scripts/ci/check-outcomes.sh`) type-checks and tests
  `outcomes/`. It builds the judges its entries name, and downloads the
  Aiken of `challenges/aiken-lms/aiken.pin` and the cardano-cli of
  `outcomes/cardano-cli.pin`, each checked against its sha256. A missing
  tool fails the job; only the live Koios test is skipped, and the log
  names it. It also runs `make test` of mldsa44-verify's C library
  (`outcomes/mldsa44-verify/c/`), as the arm job does on aarch64.
- Job timeouts are sized for plutus-ml-dsa-44, the slowest judge, from
  runs on an idle Apple M2 laptop (2026-12-09), taking a runner as twice
  as slow plus the cold build, with each estimate at most 0.6 of its
  limit. CI's challenges job: the script with CI's flags took 29.2 min
  (judges warm-built; a cold build adds about a minute per judge), so
  about 68 min on a runner: 120 minutes, kept for each leg. `cb preflight
  plutus-ml-dsa-44` took 37.0 min (verify 5.4 min, scoring 5.1 min, seven broken patches,
  determinism, hostable). Preflight adds the Haskell differential
  (`run-ci.sh` and two `differential.sh` runs), which cannot run on a
  laptop: estimated as the judge's own time on those cases, doubled for
  Haskell, then doubled for the runner (about 10 min for `run-ci.sh`, 28
  per differential), plus a 30-minute allowance: about 175 min, so 300
  minutes. Submission's score job: `cb score` is verify plus bench, 10.4
  min, about 24 on a runner: 45 minutes, unchanged. Accept's score job
  (a promotion also scores the record, so up to twice that): about 45 on
  a runner: 75 minutes. Accept's differential: one differential, 28, plus
  the 30-minute allowance: 105 minutes. After the first Preflight run of
  plutus-ml-dsa-44 on a runner, replace the estimates with its step times.
  plutus-falcon-512 fits these limits unchanged, from runs on a loaded
  Apple M2 (2026-12-14, CPU time): `cb preflight plutus-falcon-512` 25.3
  min (24.0 of wall time; verify 2.5 min, scoring 2.4 min, nine broken
  patches); `cb score` (verify 179 s, bench 171 s) 5.8 min, about 14 on a
  runner with the cold build, of Submission's 45, and twice that, 28, of
  Accept's 75; its leg of the challenges job (judge tests 7.7 min, no
  preflight) about 20 of 120; one differential about 16 (the judge's 4
  minutes on those cases, doubled twice), so Accept's differential about
  46 of 105 and Preflight about 125 of 300.
  `cb score` prints nothing until it is done, so `scripts/ci/score.sh`
  logs a phase timeline on stderr: `score.sh: +<secs>s <processes>` each
  time the set of judge processes running changes (sampled every 5 s), and
  `+<secs>s done`. Read a Submission or Accept score job's log for where its
  minutes go (the judge's build, verify, bench, the record's bench).
- For plutus-falcon-512, as for plutus-ml-dsa-44, the evaluation budget
  does not bound real time: the cap is 100× one transaction, and a program
  can be slow in the evaluator while cheap in steps and memory (an
  application under many enclosing bindings, a list rebuilt on every
  cons). The judge's watchdog gives such a program a time-limit verdict
  (`time limit exceeded at ...` from verify or bench), well inside the
  jobs' limits: its time limits (`iface::TIME_LIMITS`, verify 1,029 s,
  bench 408 + 408 + 156 s) add up to 2,001 s, 74% of Submission's
  45-minute score job (`tests/time_limits.rs` allows at most 85%).
  A score job that reaches its `timeout-minutes` instead is the sign that
  those limits need looking at.
- `scripts/dev/rehearse.sh` rehearses aiken-lms only (its slug is fixed in
  the script). `scripts/test/docs.test.sh` checks every challenge's
  `SUBMITTING.md` and `PROMPT.md`, and `RULES.md`, `SCORING.md` and
  `SAFETY.md` where a challenge has them (aiken-lms must). The README's
  entry lines (`scripts/join.sh`, `cb score`, `cb submit`) are compared
  with plutus-ml-dsa-44's only. plutus-slh-dsa's docs still give the older
  paste-an-id blocks (`cb work`, `cb patch`), which the test checks
  instead of the `join.sh` lines; aiken-lms's agent-first docs
  (`join.sh`, `cb submit`, `RULES.md`, `SCORING.md`, `SAFETY.md`, the
  site's display fields in `context.toml`) have no plutus-slh-dsa
  counterpart yet; plutus-ml-dsa-44 now has `RULES.md`, `SCORING.md` and
  `SAFETY.md` in that style.
- The Haskell differential exists only for UPLC challenges (those with a
  `judge/differential/`). For any other challenge, Accept's differential
  job writes `not_applicable` and the record job accepts that only when the
  challenge has no `judge/differential/` on `main`; Preflight lists the
  `fetch-uplc`, `run-ci`, `diff-*` and `koios` steps as skipped (`koios` runs
  where there is a `judge/cost-model/check-koios.sh`). Such a
  challenge's verify runs its own reference and oracle on every case.
  plutus-v4-cost-redteam is a UPLC challenge without one: its judge evaluates
  with the Haskell `uplc` itself. Its Preflight does run `koios`, which asks
  only whether mainnet is still below protocol version 12.
- The daily limit counts an account's Submission runs across all
  challenges.
