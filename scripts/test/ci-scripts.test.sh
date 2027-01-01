#!/usr/bin/env bash
# Unit tests for scripts/ci/ and the stub gh (scripts/dev/stub-gh/gh).
# No network, no real cb and no judge: gh is the stub, cb is
# scripts/test/fixtures/ci/fake-cb, the judge's binaries are small shell scripts,
# and origin is a local bare repository. Runs on macOS bash 3.2 and Linux bash 5.
#
#   bash scripts/test/ci-scripts.test.sh [name-filter]
#
# The end-to-end check with the real cb and judge is scripts/dev/rehearse.sh.
set -euo pipefail

HERE=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(CDPATH='' cd -- "$HERE/../.." && pwd)
CI=$ROOT/scripts/ci
STUB=$ROOT/scripts/dev/stub-gh
FAKE_CB=$ROOT/scripts/test/fixtures/ci/fake-cb
FILTER=${1:-}

BASE=$(mktemp -d "${TMPDIR:-/tmp}/ci-scripts-test.XXXXXX")
trap 'rm -rf "$BASE"' EXIT

# Nothing from the caller's environment steers the scripts under test.
unset GITHUB_ACTIONS GITHUB_OUTPUT GITHUB_STEP_SUMMARY RUNNER_TEMP CB_REHEARSAL CB_UPLC_CACHE CB_PQV_CACHE STUB_DIR FAKE \
  NOISY_CPUINFO SCORING_CPUINFO TIMED LANES LANES_AGAIN JUDGES_PIN JUDGES_URL_BASE JUDGES_PLATFORM JUDGES_CPUINFO TOOLCHAINS_PIN TOOLCHAINS_URL_BASE \
  TOOLCHAINS_PLATFORM TOOLCHAINS_CPUINFO TOOLCHAINS_HOME TOOLCHAINS_MAX_BYTES TOOLCHAINS_STALL_SECS \
  BASELINE PR HEAD_SHA AUTHOR LOGIN LOGIN_ID ARTIFACTS CONCLUSION SLUG ID STAGE LANDING BY \
  BY_ID RUNS DIFFERENTIAL SHA REPO HEAD_OWNER HEAD_BRANCH BASE_REF ACTOR CAP
export PATH="$STUB:$PATH"
# Never the real gh: every gh call here must reach the stub.
if [ "$(command -v gh || true)" != "$STUB/gh" ] || [ ! -x "$STUB/gh" ]; then
  echo "FAIL setup: $STUB/gh is missing or not first on PATH; refusing to run against a real gh"
  exit 1
fi
export CB_BIN=$FAKE_CB
# retry (lib.sh) sleeps 0 s between attempts here.
export CB_RETRY_SLEEP=0
# Commits made by the tests have an identity; the scripts' own commits must set theirs.
export GIT_CONFIG_NOSYSTEM=1
export GIT_CONFIG_GLOBAL=$BASE/gitconfig
printf '[user]\n\tname = tester\n\temail = tester@example.invalid\n[init]\n\tdefaultBranch = main\n[advice]\n\tdetachedHead = false\n[commit]\n\tgpgsign = false\n' >"$GIT_CONFIG_GLOBAL"

A=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
B=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb

PASSES=0
FAILS=0
ok() {
  printf 'ok %s\n' "$1"
  PASSES=$((PASSES + 1))
}
fail() {
  printf 'FAIL %s: %s\n' "$1" "$2"
  FAILS=$((FAILS + 1))
}
# run_test <name>: runs test_<name> under set -e in a subshell, in a fresh directory. The
# subshell is a plain command, never part of a condition: bash ignores set -e inside a
# condition, and a command substitution does not inherit it.
run_test() {
  local name=$1 d rc
  case $name in *"$FILTER"*) ;; *) return 0 ;; esac
  d=$BASE/$name
  mkdir -p "$d"
  set +e
  (
    cd "$d" || exit 1
    set -e
    "test_$name"
  ) >"$d.out" 2>&1
  rc=$?
  set -e
  if [ "$rc" = 0 ]; then
    ok "$name"
  else
    fail "$name" "$(tail -n 15 "$d.out")"
  fi
}

# expect <what> <command...>: the command must succeed.
expect() {
  local what=$1
  shift
  "$@" || {
    echo "expected: $what"
    return 1
  }
}
has() { grep -q -- "$2" "$1" 2>/dev/null; }
# hasnt: the file is there and has no such line. A missing file fails: it would prove nothing.
hasnt() {
  local rc=0
  [ -e "$1" ] || {
    echo "hasnt: there is no $1"
    return 1
  }
  grep -q -- "$2" "$1" || rc=$?
  [ "$rc" = 1 ]
}

# stub_dir: a fresh $STUB_DIR in the current directory, with an empty gh.log.
stub_dir() {
  mkdir -p stub
  : >stub/gh.log
  STUB_DIR=$PWD/stub
  export STUB_DIR
}
# fake_dir: a fresh $FAKE in the current directory, with an empty cb.log.
fake_dir() {
  mkdir -p fake
  : >fake/cb.log
  FAKE=$PWD/fake
  export FAKE
}

# hours_ago <hours>: that time, as the API writes times.
hours_ago() { jq -nr --argjson h "$1" 'now - $h * 3600 | floor | todate'; }
# run_page <login> <hours ago> <id>...: one page of the workflow runs API: that login's runs,
# created then. An id that is not a number stays text.
run_page() {
  local login=$1 at
  at=$(hours_ago "$2")
  shift 2
  printf '%s\n' "$@" | jq -Rnc --arg login "$login" --arg at "$at" '[inputs | tonumber? // .] | to_entries
    | {total_count: length, workflow_runs: map({id: .value, run_number: (.key + 1), workflow_id: 77,
        actor: {login: $login}, created_at: $at})}'
}

# origin_repo: ./origin.git (bare) holding challenges/toy (patch mode) on main, and a
# clone ./seed to make commits in. Prints nothing.
origin_repo() {
  git init -q --bare origin.git
  git clone -q origin.git seed 2>/dev/null
  (
    cd seed
    mkdir -p challenges/toy/submissions
    printf '[challenge]\nslug = "toy"\nstatus = "open"\n\n[submissions]\nmode = "patch"\nbase = "baseline"\n' \
      >challenges/toy/challenge.toml
    : >challenges/toy/results.jsonl
    git add -A
    git commit -q -m init
    git push -q origin HEAD:main
  )
}
# runner_clone <dir>: a fresh full clone of ./origin.git at main.
runner_clone() { git clone -q origin.git "$1"; }
# origin_log <format>: the last commit on origin's main, in that format.
origin_log() { git --git-dir=origin.git log -1 --format="$1" main; }

# ---------------------------------------------------------------- the helpers above

test_hasnt_fails_when_the_file_is_missing() {
  echo here >there
  expect "no such line" hasnt there gone
  if hasnt there here; then
    echo "hasnt passed on a line that is there"
    return 1
  fi
  if hasnt missing here; then
    echo "hasnt passed on a missing file"
    return 1
  fi
}

# ---------------------------------------------------------------- lib.sh

test_out_refuses_a_newline() {
  printf 'pre=1\n' >outputs.env
  cp outputs.env before
  if (. "$CI/lib.sh" && out slug "$RE_SLUG" $'x\nok=true') >log 2>&1; then
    echo "out accepted a value with a newline"
    return 1
  fi
  expect "outputs.env unchanged" cmp -s outputs.env before
  expect "an ::error:: line" has log '^::error::'
  expect "the value is not echoed" hasnt log 'ok=true'
}

test_out_accepts_a_slug() {
  (. "$CI/lib.sh" && out slug "$RE_SLUG" aiken-lms) >log 2>&1
  expect "slug=aiken-lms in ./outputs.env" has outputs.env '^slug=aiken-lms$'
  (export GITHUB_OUTPUT=$PWD/gh-out && . "$CI/lib.sh" && out ok "$RE_FLAG" true) >log 2>&1
  expect "ok=true in \$GITHUB_OUTPUT" has gh-out '^ok=true$'
}

test_out_refuses_what_its_regex_refuses() {
  local v
  for v in '' 'Aiken' '-x' 'a b' "$(printf 'a\rb')" 'a=b'; do
    if (. "$CI/lib.sh" && out slug "$RE_SLUG" "$v") >log 2>&1; then
      echo "accepted slug '$v'"
      return 1
    fi
  done
  if (. "$CI/lib.sh" && out 'k=v' "$RE_SLUG" ok) >log 2>&1; then
    echo "accepted a key with '='"
    return 1
  fi
  expect "nothing written" test ! -s outputs.env
}

test_regexes_are_the_global_constraints() {
  (
    . "$CI/lib.sh"
    [ "$RE_SLUG" = '^[a-z0-9][a-z0-9-]{0,62}$' ] && [ "$RE_ID" = '^[a-z0-9][a-z0-9-]{2,62}$' ] &&
      [ "$RE_LOGIN" = '^[A-Za-z0-9-]{1,39}$' ] && [ "$RE_NUM" = '^[0-9]{1,12}$' ] &&
      [ "$RE_SHA" = '^[0-9a-f]{40}$' ] && [ "$RE_STAGE" = '^(baseline|promotion)$' ] &&
      [ "$RE_FLAG" = '^(true|false)$' ]
  ) || {
    echo "a regex differs from the plan's Global Constraints"
    return 1
  }
  (. "$CI/lib.sh" && valid ryun1-x "$RE_ID" && ! valid ab "$RE_ID" && valid "$A" "$RE_SHA" &&
    ! valid "${A}a" "$RE_SHA" && valid 1234567890 "$RE_NUM" && ! valid 1234567890123 "$RE_NUM") || {
    echo "valid() disagrees with a regex"
    return 1
  }
}

test_cb_runs_cb_bin() {
  fake_dir
  (. "$CI/lib.sh" && cb comment --gate x) >log
  expect "fake cb was called" has fake/cb.log '^comment --gate x$'
}

test_is_patch_mode_reads_both_quote_styles_and_fails_loudly() {
  printf '[submissions]\nmode = "patch"\n' >dq.toml
  printf "[submissions]\nmode = 'patch'\n" >sq.toml
  printf '[submissions]\nmode = "pr"\n[other]\nmode = "patch"\n' >no.toml
  expect "double quotes" bash -c '. "$1" && is_patch_mode dq.toml' _ "$CI/lib.sh"
  expect "single quotes" bash -c '. "$1" && is_patch_mode sq.toml' _ "$CI/lib.sh"
  expect "another table's mode is not it" bash -c '. "$1" && ! is_patch_mode no.toml' _ "$CI/lib.sh"
  local rc
  set +e
  bash -c '. "$1" && if is_patch_mode missing.toml; then exit 0; else exit 7; fi' _ "$CI/lib.sh" >log 2>&1
  rc=$?
  set -e
  expect "a missing file ends the script, not 'not patch mode' (got $rc)" test "$rc" = 1
  expect "and says so" has log 'cannot read missing.toml'
}

# cb_on_path: ./cbpath/cb is the fake cb; the runner has no CB_BIN, only cb on PATH.
cb_on_path() {
  mkdir -p cbpath
  ln -s "$FAKE_CB" cbpath/cb
}

test_cb_runs_the_cb_on_path_without_cb_bin() {
  fake_dir
  cb_on_path
  set +e
  (unset CB_BIN; PATH=$PWD/cbpath:$PATH; . "$CI/lib.sh" && cb comment --gate y) >log 2>&1
  rc=$?
  set -e
  expect "status 0, not a recursion crash ($rc)" test "$rc" = 0
  expect "the cb on PATH was called" has fake/cb.log '^comment --gate y$'
}

# push_main: ./job is a clone of origin; the build functions below commit there.
pm_setup() {
  origin_repo
  runner_clone job
}
pm_build_adds() {
  echo "$1" >>challenges/toy/results.jsonl
  git add challenges/toy/results.jsonl
  bot commit -q -m "results: $1 [skip actions]"
}
b_one() { pm_build_adds one; }
b_nothing() { nothing_to_push; }
# A command failing with status 2 is not "nothing to push", and the rest never runs.
b_fails() {
  sh -c 'exit 2'
  pm_build_adds never
}
# First attempt: a rival pushes between our fetch and our push.
b_race() {
  if [ ! -e ../raced ]; then
    : >../raced
    (cd ../rival && pm_build_adds rival && git push -q origin HEAD:main)
  fi
  echo x >>../builds
  pm_build_adds ours
}
# pm_run <build-fn>: push_main in ./job, as the scripts call it; prints its status.
pm_run() {
  set +e
  (cd job && . "$CI/lib.sh" && push_main "$1") >log 2>&1
  echo $?
  set -e
}

test_push_main_pushes() {
  pm_setup
  local rc
  rc=$(pm_run b_one)
  expect "push_main returned 0 (got $rc)" test "$rc" = 0
  expect "origin has the commit" test "$(origin_log %s)" = "results: one [skip actions]"
  expect "committed as cb-bot" test "$(origin_log '%cn <%ce>')" = "cb-bot <cb-bot@users.noreply.github.com>"
}

test_push_main_nothing_to_push() {
  pm_setup
  local rc before
  before=$(origin_log %H)
  rc=$(pm_run b_nothing)
  expect "push_main returned 2 (got $rc)" test "$rc" = 2
  expect "origin unchanged" test "$(origin_log %H)" = "$before"
}

test_push_main_aborts_on_a_failing_command() {
  pm_setup
  local rc before
  before=$(origin_log %H)
  rc=$(pm_run b_fails)
  expect "push_main returned 1 (got $rc)" test "$rc" = 1
  expect "origin unchanged" test "$(origin_log %H)" = "$before"
  expect "no retry after an abort" test "$(grep -c 'attempt' log)" = 0
}

test_push_main_rebuilds_after_a_lost_race() {
  pm_setup
  runner_clone rival
  local rc
  rc=$(pm_run b_race)
  expect "push_main returned 0 (got $rc)" test "$rc" = 0
  expect "two builds" test "$(wc -l <builds | tr -d ' ')" = 2
  expect "ours on top of the rival's" test "$(git --git-dir=origin.git log --format=%s -2 main | tr '\n' '|')" = "results: ours [skip actions]|results: rival [skip actions]|"
  expect "never a merge" test "$(git --git-dir=origin.git rev-list --merges main | wc -l | tr -d ' ')" = 0
}

# lying_git: ./lying/git is git, except that its first push lands, then a rival pushes on top,
# then it reports failure: a push whose answer was lost.
lying_git() {
  local real
  real=$(command -v git)
  mkdir -p lying
  cat >lying/git <<EOF
#!/bin/sh
if [ "\$1" = push ] && [ ! -e "$PWD/lied" ]; then
  : >"$PWD/lied"
  "$real" "\$@" || exit 9
  (cd "$PWD/rival" && "$real" pull -q --ff-only && echo rival >>challenges/toy/results.jsonl &&
    "$real" add challenges/toy/results.jsonl && "$real" -c user.name=r -c user.email=r@x commit -q -m rival &&
    "$real" push -q origin HEAD:main) || exit 9
  echo "fatal: the remote end hung up unexpectedly" >&2
  exit 128
fi
exec "$real" "\$@"
EOF
  chmod 755 lying/git
}
b_count() {
  echo x >>../builds
  pm_build_adds ours
}

# late_git: ./late/git is git, except that push 1 reports failure without landing (yet), and
# push 2 first lands push 1's commit, then really pushes (and fails: not a fast-forward).
late_git() {
  local real
  real=$(command -v git)
  mkdir -p late
  cat >late/git <<EOF
#!/bin/sh
if [ "\$1" = push ]; then
  n=\$(cat "$PWD/pushes" 2>/dev/null || echo 0); n=\$((n + 1)); echo \$n >"$PWD/pushes"
  case \$n in
    1) "$real" rev-parse HEAD >"$PWD/first"; echo "fatal: the remote end hung up unexpectedly" >&2; exit 128 ;;
    2) "$real" push -q origin "\$(cat "$PWD/first"):refs/heads/main" || exit 9 ;;
  esac
fi
exec "$real" "\$@"
EOF
  chmod 755 late/git
}

# Attempt 1 lands late, attempt 2 fails (not a fast-forward), attempt 3 must see attempt 1's
# commit on main and succeed without building again.
test_push_main_an_earlier_push_that_lands_late_is_success() {
  pm_setup
  late_git
  local rc
  set +e
  (cd job && PATH=$PWD/../late:$PATH && . "$CI/lib.sh" && push_main b_count && git rev-parse HEAD >../head) >log 2>&1
  rc=$?
  set -e
  expect "push_main returned 0 (got $rc)" test "$rc" = 0
  expect "two pushes (got $(cat pushes))" test "$(cat pushes)" = 2
  expect "two builds, no third (got $(wc -l <builds | tr -d ' '))" test "$(wc -l <builds | tr -d ' ')" = 2
  expect "main is attempt 1's commit" test "$(git --git-dir=origin.git rev-parse main)" = "$(cat first)"
  expect "HEAD is attempt 1's commit" test "$(cat head)" = "$(cat first)"
  expect "says so" has log 'the push reported as failed landed'
}

test_push_main_a_lost_answer_is_success() {
  pm_setup
  runner_clone rival
  lying_git
  local rc
  set +e
  (cd job && PATH=$PWD/../lying:$PATH && . "$CI/lib.sh" && push_main b_count && git log --format=%s -1 >../head) >log 2>&1
  rc=$?
  set -e
  expect "push_main returned 0 (got $rc)" test "$rc" = 0
  expect "the push really failed once" test -e lied
  expect "one build, no rebuild" test "$(wc -l <builds | tr -d ' ')" = 1
  expect "ours once, under the rival's" test "$(git --git-dir=origin.git log --format=%s -2 main | tr '\n' '|')" = "rival|results: ours [skip actions]|"
  expect "HEAD is our commit" test "$(cat head)" = "results: ours [skip actions]"
  expect "says so" has log 'the push reported as failed landed'
}

# ---------------------------------------------------------------- stub gh

test_stub_gh_answers_and_logs() {
  stub_dir
  echo body1 >b1
  echo body2 >b2
  gh pr comment 4 --body-file b1
  gh pr comment 4 --body-file b2
  expect "comment-4-1.md" cmp -s stub/comment-4-1.md b1
  expect "comment-4-2.md" cmp -s stub/comment-4-2.md b2
  gh pr close 4 --comment "bye"
  expect "closed-4" has stub/closed-4 bye
  echo '{"state":"OPEN","headRefOid":"abc","title":"t"}' >stub/pr-4.json
  expect "pr view prints the fields asked for" test "$(gh pr view 4 --json state,headRefOid)" = '{"state":"OPEN","headRefOid":"abc"}'
  echo '[]' >stub/pulls.json
  expect "api pulls" test "$(gh api -X GET repos/o/r/pulls -f state=open)" = '[]'
  {
    run_page a 1 11 12
    run_page b 1 13
    run_page a 30 14
  } >stub/runs.json
  expect "api runs: every page, through --jq" test "$(gh api --paginate 'repos/o/r/actions/workflows/submission.yml/runs?actor=a' \
    --jq '.workflow_runs[].id' | tr '\n' ' ')" = '11 12 14 '
  gh workflow run accept.yml --ref main -R o/r
  expect "workflow run logged" has stub/gh.log '^gh workflow run accept.yml --ref main -R o/r$'
  local rc=0
  gh repo delete o/r >log 2>&1 || rc=$?
  expect "anything else exits 99 (got $rc)" test "$rc" = 99
  expect "and says so" has log 'stub gh: unexpected call'
  expect "every call logged" test "$(wc -l <stub/gh.log | tr -d ' ')" = 8
}

# What a wrong field list or filter does on GitHub, it does here.
test_stub_gh_applies_json_jq_and_the_runs_query() {
  stub_dir
  echo '{"state":"OPEN"}' >stub/pr-4.json
  local rc=0
  gh pr view 4 --json state,headRefOid >log 2>&1 || rc=$?
  expect "a field pr-4.json lacks fails" test "$rc" != 0
  {
    run_page a 1 11
    run_page a 30 12
  } >stub/runs.json
  expect "runs created before the query's time are left out" \
    test "$(gh api --paginate "repos/o/r/actions/workflows/submission.yml/runs?actor=a&created=>=$(hours_ago 24)&per_page=100" \
      --jq '.workflow_runs[].id')" = 11
  echo 'from the bot' >stub/comment-4-1.md
  echo '[{"user":{"login":"mallory"},"body":"from mallory"}]' >stub/issue-comments-4.json
  expect "comments, raw" test "$(gh api --paginate repos/o/r/issues/4/comments | jq -sc '[.[][].user.login]')" = '["github-actions[bot]","mallory"]'
  expect "comments, filtered" test "$(gh api --paginate repos/o/r/issues/4/comments --jq '.[] | select(.user.login == "mallory") | .body')" = 'from mallory'
}

# The one call scripts/ci/site.sh makes: gh api graphql --paginate, answered in the real shape.
SITE_QUERY='query=x pullRequests(states: [OPEN], first: 100, after: $endCursor) { pageInfo { hasNextPage endCursor } }'
test_stub_gh_answers_the_site_query() {
  stub_dir
  local out rc=0
  out=$(gh api graphql --paginate -f owner=o -f name=r -f "$SITE_QUERY" 2>&1) || rc=$?
  expect "no graphql-pulls.json: exit 0 (got $rc)" test "$rc" = 0
  expect "no graphql-pulls.json: one empty page" test "$(jq -c '.data.repository.pullRequests.nodes' <<<"$out")" = '[]'
  printf '%s\n%s\n' '{"data":{"repository":{"pullRequests":{"nodes":[{"number":4}],"pageInfo":{"hasNextPage":true,"endCursor":"c1"}}}}}' \
    '{"data":{"repository":{"pullRequests":{"nodes":[{"number":9}],"pageInfo":{"hasNextPage":false,"endCursor":"c2"}}}}}' >stub/graphql-pulls.json
  expect "every page" test "$(gh api graphql --paginate -f owner=o -f name=r -f "$SITE_QUERY" | jq -s -c '[.[].data.repository.pullRequests.nodes[].number]')" = '[4,9]'
  : >stub/graphql-fail
  rc=0
  gh api graphql --paginate -f owner=o -f name=r -f "$SITE_QUERY" >log 2>&1 || rc=$?
  expect "graphql-fail: exit 1 (got $rc)" test "$rc" = 1
  rc=0
  gh api graphql --paginate -f owner=o -f name=r -f query=other >log 2>&1 || rc=$?
  expect "another query is unexpected (got $rc)" test "$rc" = 99
  rc=0
  gh api 'repos/o/r/pulls/7' --jq . >log 2>&1 || rc=$?
  expect "the old per-pull REST call is unexpected (got $rc)" test "$rc" = 99
}

# ---------------------------------------------------------------- site.sh

# site_page <hasNextPage> <endCursor> <node JSON>...: one GraphQL response page.
site_page() {
  local more=$1 cursor=$2
  shift 2
  jq -n -c --argjson more "$more" --arg c "$cursor" '{data: {repository: {pullRequests:
    {nodes: $ARGS.positional | map(fromjson), pageInfo: {hasNextPage: $more, endCursor: $c}}}}}' --args "$@"
}
# site_node <number> <title> <login|null> <path>...
site_node() {
  local n=$1 t=$2 l=$3
  shift 3
  jq -n -c --argjson n "$n" --arg t "$t" --arg l "$l" '{number: $n, title: $t,
    author: (if $l == "null" then null else {login: $l} end), createdAt: "2026-12-05T00:00:00Z",
    isDraft: false, files: {nodes: ($ARGS.positional | map({path: .}))}}' --args "$@"
}
run_site() {
  mkdir -p repo/scripts/ci
  cp "$CI"/*.sh repo/scripts/ci/
  # web/build.ts stands in for the real generator (web/test checks that): it records its
  # arguments, and fails when ./web/fail exists.
  mkdir -p repo/web
  cat >repo/web/build.ts <<'JS'
import { existsSync, writeFileSync } from "node:fs";
writeFileSync("web/build.args", process.argv.slice(2).join(" ") + "\n");
if (existsSync("web/fail")) process.exit(1);
JS
  # web/export.ts stands in too: it records its arguments and whether web/build.ts had run.
  cat >repo/web/export.ts <<'JS'
import { existsSync, writeFileSync } from "node:fs";
writeFileSync("web/export.args", process.argv.slice(2).join(" ") + "\n");
writeFileSync("web/export.order", existsSync("web/build.args") ? "after build\n" : "before build\n");
if (existsSync("web/export-fail")) process.exit(1);
JS
  (cd repo && git init -q 2>/dev/null && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m x
    SITE_URL=http://localhost/ REPO=o/r GH_TOKEN=x scripts/ci/site.sh) >log 2>&1
}

test_site_builds_state_from_one_query() {
  stub_dir
  fake_dir
  {
    site_page true c1 \
      "$(site_node 3 "a$(printf '\342\200\256')b$(printf '\r')c" alice challenges/aiken-lms/submissions/alice-x.patch)" \
      "$(site_node 5 deleted null challenges/aiken-lms/x 'challenges/bad$(id)/y' 'challenges/Upper/z' README.md)"
    site_page false c2 "$(site_node 8 "t" "bob$(printf '\342\200\213')" "$(printf 'challenges/aiken-lms\n/evil')")"
  } >stub/graphql-pulls.json
  expect "exit 0" run_site
  local st=repo/site/state.json
  expect "web/build.ts ran with the data, site.toml, the base URL and the root (got $(cat repo/web/build.args))" \
    test "$(cat repo/web/build.args)" = '--data site --site-toml site.toml --base-url http://localhost/ --root challenges'
  expect "web/export.ts ran before web/build.ts (got $(cat repo/web/export.order))" test "$(cat repo/web/export.order)" = "before build"
  expect "web/export.ts got the data, root, cb, base URL and a 40-hex commit (got $(cat repo/web/export.args))" \
    test "$(sed -E 's/--commit [0-9a-f]{40}$/--commit HEX/; s# --cb [^ ]* # --cb CB #' repo/web/export.args)" = \
    '--data site --root challenges --cb CB --base-url http://localhost/ --commit HEX'
  expect "one gh call, the GraphQL query (got $(grep -c '^gh ' stub/gh.log))" test "$(grep -c '^gh ' stub/gh.log)" = 1
  expect "it is the paginated graphql call" has stub/gh.log '^gh api graphql --paginate -f owner=o -f name=r -f query='
  expect "only generated_at and pulls" test "$(jq -c keys "$st")" = '["generated_at","pulls"]'
  expect "both pages, in order (got $(jq -c '[.pulls[].number]' "$st"))" test "$(jq -c '[.pulls[].number]' "$st")" = '[3,5,8]'
  expect "the keys of a pull" test "$(jq -c '.pulls[0] | keys' "$st")" = '["author","challenges","created_at","draft","number","title"]'
  expect "title stripped of U+202E and CR (got $(jq -c '.pulls[0].title' "$st"))" test "$(jq -r '.pulls[0].title' "$st")" = abc
  expect "a deleted account's author is null" test "$(jq -c '.pulls[1].author' "$st")" = null
  expect "only slug-shaped challenges (got $(jq -c '.pulls[1].challenges' "$st"))" test "$(jq -c '.pulls[1].challenges' "$st")" = '["aiken-lms"]'
  expect "login stripped of U+200B" test "$(jq -r '.pulls[2].author' "$st")" = bob
  expect "a newline in the slug segment is no slug (got $(jq -c '.pulls[2].challenges' "$st"))" test "$(jq -c '.pulls[2].challenges' "$st")" = '[]'
}

test_site_fails_when_web_build_fails_or_node_is_missing() {
  stub_dir
  fake_dir
  site_page false c "$(site_node 3 t u challenges/aiken-lms/x)" >stub/graphql-pulls.json
  mkdir -p repo/web
  : >repo/web/fail
  if run_site; then
    echo "a failed web build did not fail site.sh"
    return 1
  fi
  expect "says so" has log 'web/build.ts failed'
  expect "no state.json after a failed build" test ! -e repo/site/state.json
  unlink repo/web/fail
  # A PATH with the tools site.sh needs, and no node.
  mkdir -p nonode
  local t
  for t in bash env jq mktemp date rm mkdir dirname cat grep sed tr awk cut sort head uname; do ln -sf "$(command -v "$t")" "nonode/$t"; done
  ln -sf "$STUB/gh" nonode/gh
  ln -sf "$FAKE_CB" nonode/cb
  mkdir -p repo/scripts/ci
  cp "$CI"/*.sh repo/scripts/ci/
  local rc=0
  (cd repo && PATH=$PWD/../nonode SITE_URL=http://localhost/ REPO=o/r GH_TOKEN=x scripts/ci/site.sh) >log 2>&1 || rc=$?
  expect "no node: exit 1 (got $rc: $(tail -n 3 log | tr '\n' ' '))" test "$rc" = 1
  expect "no node: says what to do" has log 'node not found: Site needs Node 24'
  expect "no node: no state.json" test ! -e repo/site/state.json
}

test_site_fails_on_a_failed_or_malformed_query() {
  stub_dir
  fake_dir
  : >stub/graphql-fail
  if run_site; then
    echo "a failed query did not fail site.sh"
    return 1
  fi
  expect "no state.json after a failed query" test ! -e repo/site/state.json
  unlink stub/graphql-fail
  echo '{"errors":[{"message":"x"}]}' >stub/graphql-pulls.json
  if run_site; then
    echo "a page without data did not fail site.sh"
    return 1
  fi
  expect "no state.json after a malformed page" test ! -e repo/site/state.json
  expect "says so" has log 'malformed'
  site_page false c "$(site_node 0 t u)" >stub/graphql-pulls.json
  if run_site; then
    echo "number 0 did not fail site.sh"
    return 1
  fi
}

# ---------------------------------------------------------------- resolve-pr.sh

# resolve: runs resolve-pr.sh for alice:feature at $A; outputs in ./out.
resolve() {
  REPO=o/r HEAD_OWNER=alice HEAD_BRANCH=feature HEAD_SHA=$A GITHUB_OUTPUT=$PWD/out \
    "$CI/resolve-pr.sh" >log 2>&1
}
pull() { # pull <number> <sha> <login> <id>
  printf '{"number":%s,"head":{"sha":"%s"},"base":{"ref":"main"},"user":{"login":"%s","id":%s}}' "$@"
}

test_resolve_finds_one_pr() {
  stub_dir
  printf '[%s]\n' "$(pull 7 "$A" alice 42)" >stub/pulls.json
  expect "exit 0" resolve
  expect "pr=7" has out '^pr=7$'
  expect "login=alice" has out '^login=alice$'
  expect "login_id=42" has out '^login_id=42$'
  expect "sha" has out "^sha=$A\$"
  expect "the API asked for open PRs into main from alice:feature" \
    has stub/gh.log '^gh api -X GET repos/o/r/pulls -f state=open -f base=main -f head=alice:feature --paginate$'
}

test_resolve_reads_every_page() {
  stub_dir
  printf '[%s]\n[%s]\n' "$(pull 6 "$B" alice 42)" "$(pull 7 "$A" alice 42)" >stub/pulls.json
  expect "exit 0" resolve
  expect "pr=7 from page 2" has out '^pr=7$'
}

test_resolve_zero_is_a_notice() {
  stub_dir
  echo '[]' >stub/pulls.json
  expect "exit 0" resolve
  expect "a notice" has log '^::notice::'
  expect "no outputs" test ! -s out
}

test_resolve_two_dies() {
  stub_dir
  printf '[%s,%s]\n' "$(pull 7 "$A" alice 42)" "$(pull 8 "$A" alice 42)" >stub/pulls.json
  if resolve; then
    echo "two PRs at one head did not fail"
    return 1
  fi
  expect "an error" has log '^::error::'
  expect "no outputs" test ! -s out
}

test_resolve_ignores_another_head_sha() {
  stub_dir
  printf '[%s,%s]\n' "$(pull 8 "$B" alice 42)" "$(pull 7 "$A" alice 42)" >stub/pulls.json
  expect "exit 0" resolve
  expect "pr=7 only" test "$(grep -c '^pr=' out)" = 1
  expect "pr=7" has out '^pr=7$'
}

test_resolve_refuses_a_bad_login() {
  stub_dir
  printf '[%s]\n' "$(pull 7 "$A" 'a b' 42)" >stub/pulls.json
  if resolve; then
    echo "a login with a space was accepted"
    return 1
  fi
  expect "no outputs at all" test ! -s out
  expect "the login is not echoed" hasnt log 'a b'
}

test_resolve_refuses_a_bad_head_sha_env() {
  stub_dir
  echo '[]' >stub/pulls.json
  if REPO=o/r HEAD_OWNER=alice HEAD_BRANCH=feature HEAD_SHA=nope GITHUB_OUTPUT=$PWD/out \
    "$CI/resolve-pr.sh" >log 2>&1; then
    echo "a malformed HEAD_SHA was accepted"
    return 1
  fi
  expect "no API call" test ! -s stub/gh.log
}

# ---------------------------------------------------------------- daily-cap.sh

test_daily_cap_under_the_cap() {
  stub_dir
  run_page alice 1 1 2 3 >stub/runs.json
  REPO=o/r ACTOR=alice CAP=10 GITHUB_RUN_ID=3 GITHUB_OUTPUT=$PWD/out "$CI/daily-cap.sh" >log 2>&1
  expect "capped=false" has out '^capped=false$'
  expect "no gate.json" test ! -e gate.json
  expect "asked for submission.yml runs by alice" has stub/gh.log 'submission.yml/runs?actor=alice&created=>='
}

test_daily_cap_over_the_cap() {
  stub_dir
  # shellcheck disable=SC2046 # one id per word
  run_page alice 1 $(seq 1 11) >stub/runs.json
  REPO=o/r ACTOR=alice CAP=10 GITHUB_RUN_ID=11 GITHUB_OUTPUT=$PWD/out "$CI/daily-cap.sh" >log 2>&1
  expect "capped=true" has out '^capped=true$'
  expect "gate.json refuses" test "$(jq -r '.ok' gate.json)" = false
  expect "names the cap" has gate.json 'daily cap: alice started 11 Submission runs'
  expect "no billing words" hasnt gate.json 'billed'
}

# A burst of 15 runs (ids 1001..1015, the API listing newest first) whose gate jobs reach the cap
# step in any order: each counts only the runs created up to itself, so runs 1001-1010 are judged
# and 1011-1015 capped, whichever asks first.
test_daily_cap_a_burst_judges_the_first_cap_runs() {
  stub_dir
  # shellcheck disable=SC2046 # one id per word
  run_page alice 1 $(seq 1015 -1 1001) >stub/runs.json
  local id judged='' capped=''
  for id in 1015 1003 1010 1011 1001 1014 1007 1012 1002 1004 1005 1006 1008 1009 1013; do
    unlink out 2>/dev/null || true
    unlink gate.json 2>/dev/null || true
    REPO=o/r ACTOR=alice CAP=10 GITHUB_RUN_ID=$id GITHUB_OUTPUT=$PWD/out "$CI/daily-cap.sh" >log 2>&1
    if grep -q '^capped=true$' out; then capped="$capped $id"; else judged="$judged $id"; fi
  done
  expect "judged: 1001-1010 (got$judged)" test "$(tr ' ' '\n' <<<"$judged" | sort -n | tr '\n' ' ')" = " 1001 1002 1003 1004 1005 1006 1007 1008 1009 1010 "
  expect "capped: 1011-1015 (got$capped)" test "$(tr ' ' '\n' <<<"$capped" | sort -n | tr '\n' ' ')" = " 1011 1012 1013 1014 1015 "
}

test_daily_cap_the_tenth_run_is_judged_even_after_the_eleventh_exists() {
  stub_dir
  # shellcheck disable=SC2046 # one id per word
  run_page alice 1 $(seq 1 12) >stub/runs.json
  REPO=o/r ACTOR=alice CAP=10 GITHUB_RUN_ID=10 GITHUB_OUTPUT=$PWD/out "$CI/daily-cap.sh" >log 2>&1
  expect "capped=false" has out '^capped=false$'
  expect "counted 10" has log 'up to run 10: 10 (cap 10)'
}

# Only the actor's runs of the last 24 hours count, over every page.
test_daily_cap_counts_one_actor_over_24_hours() {
  stub_dir
  {
    run_page alice 1 101 102
    run_page alice 23 103
    run_page alice 25 90 91 92
    run_page alice 72 80 81 82
    run_page bob 1 104 105 106
  } >stub/runs.json
  REPO=o/r ACTOR=alice CAP=2 GITHUB_RUN_ID=110 GITHUB_OUTPUT=$PWD/out "$CI/daily-cap.sh" >log 2>&1
  expect "three runs" has log 'up to run 110: 3 (cap 2)'
  expect "capped" has out '^capped=true$'
  unlink out
  REPO=o/r ACTOR=alice CAP=3 GITHUB_RUN_ID=110 GITHUB_OUTPUT=$PWD/out "$CI/daily-cap.sh" >log 2>&1
  expect "at the cap: not capped" has out '^capped=false$'
}

test_daily_cap_needs_the_run_id() {
  stub_dir
  run_page alice 1 1 2 3 >stub/runs.json
  # env -u: on a runner the test itself has a GITHUB_RUN_ID.
  if env -u GITHUB_RUN_ID REPO=o/r ACTOR=alice CAP=10 GITHUB_OUTPUT=$PWD/out "$CI/daily-cap.sh" >log 2>&1; then
    echo "ran without GITHUB_RUN_ID"
    return 1
  fi
  run_page alice 1 1 x >stub/runs.json
  if REPO=o/r ACTOR=alice CAP=10 GITHUB_RUN_ID=3 GITHUB_OUTPUT=$PWD/out "$CI/daily-cap.sh" >log 2>&1; then
    echo "accepted a malformed run id"
    return 1
  fi
}

# ---------------------------------------------------------------- gate.sh

# gate_repo: origin with a PR 5 head at refs/pull/5/head; ./job is main's checkout.
gate_repo() {
  origin_repo
  (
    cd seed
    git checkout -q -b pr
    echo p >challenges/toy/submissions/alice-x.patch
    # PR_EXTRA: the head also adds a second patch and edits challenge.toml.
    if [ -n "${PR_EXTRA:-}" ]; then
      echo o >challenges/toy/submissions/other.patch
      echo '# edited by the PR' >>challenges/toy/challenge.toml
    fi
    git add -A
    git commit -q -m pr
    git push -q origin HEAD:refs/pull/5/head
  )
  runner_clone job
  PRHEAD=$(git --git-dir=origin.git rev-parse refs/pull/5/head)
}
run_gate() { # run_gate <base-ref> <head-sha>; outputs in job/outputs.env
  (cd job && BASE_REF=$1 PR=5 HEAD_SHA=$2 AUTHOR=alice "$CI/gate.sh") >log 2>&1
}

test_gate_outputs_ok_slug_base() {
  gate_repo
  fake_dir
  printf '{"ok":true,"slug":"toy","submission":"alice-x","tree":"t","head":"%s","errors":[]}\n' "$PRHEAD" >fake/gate-out.json
  expect "exit 0" run_gate main "$PRHEAD"
  local base
  base=$(git -C job rev-parse HEAD)
  expect "ok=true" has job/outputs.env '^ok=true$'
  expect "slug=toy" has job/outputs.env '^slug=toy$'
  expect "timed=false" has job/outputs.env '^timed=false$'
  expect "base=main's tip" has job/outputs.env "^base=$base\$"
  expect "cb gate on main's tip with --actor" has fake/cb.log \
    "^gate --base $base --head $PRHEAD --actor alice --out submission --json gate.json\$"
  expect "the summary line" has log '^{"ok":true,"slug":"toy"'
}

test_gate_refusal_has_no_slug() {
  gate_repo
  fake_dir
  printf '{"ok":false,"slug":"toy","errors":["no"]}\n' >fake/gate-out.json
  expect "exit 0" run_gate main "$PRHEAD"
  expect "ok=false" has job/outputs.env '^ok=false$'
  expect "no slug" hasnt job/outputs.env '^slug='
}

test_gate_refuses_a_base_other_than_main() {
  gate_repo
  fake_dir
  if run_gate Main "$PRHEAD"; then
    echo "base Main accepted"
    return 1
  fi
  expect "cb never ran" test ! -s fake/cb.log
  expect "no outputs" test ! -e job/outputs.env
}

test_gate_refuses_a_head_that_moved() {
  gate_repo
  fake_dir
  if run_gate main "$A"; then
    echo "a head other than refs/pull/5/head accepted"
    return 1
  fi
  expect "cb never ran" test ! -s fake/cb.log
}

# GitHub starts the run a moment before refs/pull/N/head shows the push (seen on #184 and #188).
test_gate_waits_for_a_pr_ref_that_lags() {
  gate_repo
  fake_dir
  printf '{"ok":true,"slug":"toy","errors":[]}\n' >fake/gate-out.json
  git --git-dir=origin.git update-ref refs/pushed "$PRHEAD"
  git --git-dir=origin.git update-ref refs/pull/5/head "$PRHEAD~1"
  # The ref catches up during the first wait.
  mkdir lagbin
  cat >lagbin/sleep <<EOF
#!/usr/bin/env bash
git --git-dir="$PWD/origin.git" update-ref refs/pull/5/head "$PRHEAD"
EOF
  chmod +x lagbin/sleep
  PATH=$PWD/lagbin:$PATH expect "exit 0" run_gate main "$PRHEAD"
  expect "it waited once" test "$(grep -c 'trying again' log)" = 1
  expect "ok=true" has job/outputs.env '^ok=true$'
  expect "cb gate read the pushed head" has fake/cb.log "^gate .*--head $PRHEAD "
}

test_gate_refuses_a_forged_slug() {
  gate_repo
  fake_dir
  jq -n '{ok: true, slug: "x\nok=true", errors: []}' >fake/gate-out.json
  if run_gate main "$PRHEAD"; then
    echo "a slug with a newline accepted"
    return 1
  fi
  expect "no outputs at all" test ! -s job/outputs.env
}

# ---------------------------------------------------------------- score.sh

test_score_modes() {
  fake_dir
  mkdir -p gate/submission
  echo '{"status":"valid","value":1.5,"reason":null}' >fake/score.json
  "$CI/score.sh" pr toy gate/submission >log 2>&1
  local sb=''
  [ "$(uname -s)" != Linux ] || sb=' --sandbox'
  expect "pr" has fake/cb.log "^score toy --submission gate/submission$sb --out score.json\$"
  "$CI/score.sh" baseline toy '' >log 2>&1
  expect "baseline" has fake/cb.log "^score toy --baseline$sb --out score.json\$"
  "$CI/score.sh" promotion toy alice-x >log 2>&1
  expect "promotion" has fake/cb.log "^score toy --id alice-x --against-record$sb --out score.json\$"
  expect "prints the summary" has log '^{"status":"valid","value":1.5,"reason":null}$'
  expect "no core dumps" has fake/score-env '^core=0$'
}

test_score_retries_infra_failed_once() {
  fake_dir
  echo '{"status":"infra_failed","value":null,"reason":"x"}' >fake/score-1.json
  echo '{"status":"valid","value":2,"reason":null}' >fake/score-2.json
  "$CI/score.sh" promotion toy alice-x >log 2>&1
  expect "scored twice" test "$(cat fake/score-calls)" = 2
  expect "the second claim stands" test "$(jq -r .status score.json)" = valid
  rm -f fake/score-calls
  echo '{"status":"infra_failed","value":null,"reason":"x"}' >fake/score.json
  rm fake/score-1.json fake/score-2.json
  mkdir -p gate/submission
  "$CI/score.sh" pr toy gate/submission >log 2>&1
  expect "a PR score is retried, once" test "$(cat fake/score-calls)" = 2
  echo 0 >fake/score-calls
  PR_RETRY_SECS=-1 "$CI/score.sh" pr toy gate/submission >log 2>&1
  expect "but not after a long first run" test "$(cat fake/score-calls)" = 1
  echo 0 >fake/score-calls
  PR_RETRY_SECS=-1 "$CI/score.sh" promotion toy alice-x >log 2>&1
  expect "a promotion is, however long it took" test "$(cat fake/score-calls)" = 2
}

test_score_fails_only_without_score_json() {
  fake_dir
  echo '{"status":"rejected","value":null,"reason":"verify failed"}' >fake/score.json
  expect "a rejection exits 0" "$CI/score.sh" baseline toy
  rm fake/score.json
  if "$CI/score.sh" baseline toy >log 2>&1; then
    echo "no score.json and exit 0"
    return 1
  fi
}

test_score_refuses_bad_arguments() {
  fake_dir
  local args
  for args in 'pr toy' 'pr toy --x' 'promotion toy AB' 'promotion toy' 'baseline Toy' 'verify toy' 'baseline toy x'; do
    # shellcheck disable=SC2086 # split on purpose
    if "$CI/score.sh" $args >log 2>&1; then
      echo "accepted: $args"
      return 1
    fi
  done
  expect "cb never ran" test ! -s fake/cb.log
}

test_score_cache_is_under_runner_temp_on_a_runner() {
  fake_dir
  echo '{"status":"valid","value":1,"reason":null}' >fake/score.json
  mkdir rt
  GITHUB_ACTIONS=true RUNNER_TEMP=$PWD/rt CB_UPLC_CACHE=/elsewhere CB_PQV_CACHE=/elsewhere \
    "$CI/score.sh" baseline toy >log 2>&1
  expect "CB_UPLC_CACHE under RUNNER_TEMP" has fake/score-env "^CB_UPLC_CACHE=$PWD/rt/"
  expect "CB_PQV_CACHE under RUNNER_TEMP" has fake/score-env "^CB_PQV_CACHE=$PWD/rt/"
}

test_score_seeds_the_judge_first() {
  fake_dir
  echo '{"status":"valid","value":1,"reason":null}' >fake/score.json
  judge_release "$K1"
  "$CI/score.sh" baseline toy >log 2>&1
  expect "the entry is there when cb score runs" has fake/score-env "^uplc-entries=$K1 \$"
  # An archive it refuses costs the prebuilt judge, never the score.
  export CB_UPLC_CACHE=$PWD/uplc2
  echo x >>"rel/judge-toy-$K1.tar.gz"
  "$CI/score.sh" baseline toy >log 2>&1
  expect "a warning" has log '^::warning::get-judge.sh: '
  expect "nothing seeded" has fake/score-env '^uplc-entries=$'
  expect "scored all the same" has log '^{"status":"valid","value":1,"reason":null}$'
}

# ---------------------------------------------------------------- get-judge.sh

K1=0123456789abcdef
K2=fedcba9876543210

# judge_release <key>: packs ./pack/bin (made here unless the test made it) as toy's release
# asset for <key>, pins it, and points get-judge.sh at both, as on a Linux runner, with the
# caches ./uplc and ./pqv.
judge_release() {
  if [ ! -e pack ]; then
    mkdir -p pack/bin
    printf '#!/bin/sh\necho the judge\n' >pack/bin/verify
    chmod 755 pack/bin/verify
  fi
  pack_judge "$1" bin
  pin_judge "$1"
  export JUDGES_PIN=$PWD/judges.pin JUDGES_URL_BASE=file://$PWD/rel
  export CB_UPLC_CACHE=$PWD/uplc CB_PQV_CACHE=$PWD/pqv
  scoring_cpu
}
# scoring_cpu: a Linux x86_64 machine whose CPU a prebuilt judge can run on.
scoring_cpu() {
  printf 'processor\t: 0\nflags\t\t: fpu avx2 bmi1 bmi2 adx sha_ni\n' >cpuinfo
  export JUDGES_PLATFORM='Linux x86_64' JUDGES_CPUINFO=$PWD/cpuinfo
}
# pack_judge <key> <member>...: the archive, of these members of ./pack, named as given.
pack_judge() {
  local key=$1
  shift
  mkdir -p rel
  # COPYFILE_DISABLE: no ._* members for extended attributes on macOS.
  (cd pack && COPYFILE_DISABLE=1 tar -cPzf "../rel/judge-toy-$key.tar.gz" "$@")
}
# pin_judge <key>: ./judges.pin pins the archive as it is now.
pin_judge() {
  printf '# a comment\n\nother %s %064d\ntoy %s %s\n' "$K2" 0 "$1" \
    "$(shasum -a 256 <"rel/judge-toy-$1.tar.gz" | cut -c1-64)" >judges.pin
}
# get_judge: get-judge.sh toy, its output in ./log; a non-zero exit is reported with it.
get_judge() {
  local rc=0
  "$CI/get-judge.sh" toy >log 2>&1 || rc=$?
  [ "$rc" = 0 ] || {
    echo "get-judge.sh exited $rc: $(cat log)"
    return 1
  }
}
# nothing_in <dir>: it has no entry, hidden ones included (or does not exist).
nothing_in() { [ -z "$(ls -A "$1" 2>/dev/null)" ]; }

test_get_judge_seeds_the_uplc_cache() {
  judge_release "$K1"
  expect "exit 0" get_judge
  expect "bin/verify is executable" test -x "uplc/$K1/bin/verify"
  expect "with the archive's bytes" cmp pack/bin/verify "uplc/$K1/bin/verify"
  expect "no other entry in the root" test "$(ls -A uplc)" = "$K1"
  expect "only bin/ in the entry" test "$(ls -A "uplc/$K1")" = bin
  expect "the other cache is untouched" nothing_in pqv
  expect "no warning" hasnt log '^::warning::'
}

test_get_judge_seeds_the_pqv_cache_for_the_c_kit() {
  mkdir -p challenges/toy/judge/ckit pack/bin/ref
  echo verify >pack/bin/verify
  echo gcc >pack/bin/ref/gcc
  # Neither the archive's modes nor the caller's umask decide the entry's.
  chmod 777 pack/bin pack/bin/ref pack/bin/verify
  chmod 644 pack/bin/ref/gcc
  judge_release "$K1"
  (umask 000 && get_judge)
  expect "bin/ref/gcc" cmp pack/bin/ref/gcc "pqv/$K1/bin/ref/gcc"
  expect "it is executable" test -x "pqv/$K1/bin/ref/gcc"
  expect "nothing group- or other-writable" test -z "$(find pqv \( -perm -020 -o -perm -002 \) -print)"
  expect "no other entry in the root" test "$(ls -A pqv)" = "$K1"
  expect "the other cache is untouched" nothing_in uplc
}

# Each archive is refused for its own reason, and leaves nothing behind.
test_get_judge_refuses_bad_archives() {
  local c want a=rel/judge-toy-$K1.tar.gz
  mkdir -p pack/bin pack/other
  echo verify >pack/bin/verify
  echo x >pack/x
  echo x >pack/other/x
  ln -s verify pack/bin/symlink
  ln pack/bin/verify pack/bin/hardlink
  head -c 100000 /dev/urandom >pack/bin/big
  for c in missing hash symlink hardlink dot dotdot absolute outside empty truncated; do
    judge_release "$K1"
    case $c in
      missing) mv "$a" elsewhere && want='download failed' ;;
      hash) echo x >>"$a" && want='sha256' ;;
      symlink) pack_judge "$K1" bin/verify bin/symlink && want='neither a file nor a directory' ;;
      hardlink) pack_judge "$K1" bin/verify bin/hardlink && want='neither a file nor a directory' ;;
      dot) pack_judge "$K1" bin/verify bin/./big && want='outside bin/' ;;
      dotdot) pack_judge "$K1" bin/verify bin/../x && want='outside bin/' ;;
      absolute) pack_judge "$K1" bin/verify "$PWD/pack/bin/verify" && want='outside bin/' ;;
      outside) pack_judge "$K1" bin/verify other/x && want='outside bin/' ;;
      empty) pack_judge "$K1" -T /dev/null && want='has no bin/' ;;
      truncated) pack_judge "$K1" bin/verify bin/big && head -c 50000 "$a" >short && mv short "$a" && want='cannot be read' ;;
    esac
    case $c in missing | hash) ;; *) pin_judge "$K1" ;; esac
    expect "$c: exit 0" get_judge
    expect "$c: a warning saying '$want', got: $(cat log)" has log "^::warning::.*$want"
    expect "$c: the cache root is empty" nothing_in uplc
  done
}

test_get_judge_without_a_pin_does_nothing() {
  local c
  for c in no-file comments another-slug platform no-cache; do
    judge_release "$K1"
    case $c in
      no-file) mv judges.pin elsewhere ;;
      comments) printf '# toy %s\n' "$K1" >judges.pin ;;
      another-slug) sed 's/^toy /toy-2 /' judges.pin >other.pin && mv other.pin judges.pin ;;
      platform) export JUDGES_PLATFORM='Darwin arm64' ;;
      no-cache) unset CB_UPLC_CACHE ;;
    esac
    expect "$c: exit 0" get_judge
    expect "$c: says why" has log '^::notice::'
    expect "$c: no warning" hasnt log '^::warning::'
    expect "$c: nothing seeded" nothing_in uplc
    expect "$c: nor in the other cache" nothing_in pqv
  done
}

# A judge built on a machine with ADX has no other code path: it would die on a CPU without it.
test_get_judge_skips_a_cpu_it_may_not_run_on() {
  local c
  judge_release "$K1"
  for c in no-adx no-bmi2 longer-words other-line no-file; do
    case $c in
      no-adx) printf 'flags\t\t: fpu avx2 bmi2\n' >cpuinfo ;;
      no-bmi2) printf 'flags\t\t: fpu avx2 bmi1 adx\n' >cpuinfo ;;
      longer-words) printf 'flags\t\t: fpu xadx adx_x bmi2\n' >cpuinfo ;;
      other-line) printf 'model name\t: x adx bmi2 x\nflags\t\t: fpu avx2\n' >cpuinfo ;;
      no-file) mv cpuinfo elsewhere ;;
    esac
    # A download would fail, with a warning.
    JUDGES_URL_BASE=file://$PWD/none get_judge
    expect "$c: says why" has log '^::notice::.*this CPU lacks ADX or BMI2'
    expect "$c: no download tried" hasnt log '^::warning::'
    expect "$c: nothing seeded" nothing_in uplc
  done
  scoring_cpu
  get_judge
  expect "with both flags: seeded" test -x "uplc/$K1/bin/verify"
}

test_get_judge_warns_on_a_malformed_pin() {
  local c
  for c in 'garbage' "Bad $K1 $(printf %064d 0)" "other $K1 abc" "other  $K1 $(printf %064d 0)" \
    "$(printf 'other %s %064d\r' "$K1" 0)" "$(printf 'toy %s %064d' "$K2" 0)"; do
    judge_release "$K1"
    printf '%s\n' "$c" >>judges.pin
    expect "'$c': exit 0" get_judge
    expect "'$c': a warning" has log '^::warning::.*judges.pin'
    expect "'$c': nothing seeded" nothing_in uplc
  done
}

test_get_judge_stale_pin_is_harmless() {
  judge_release "$K1"
  get_judge
  expect "seeded under the pinned key" test -x "uplc/$K1/bin/verify"
  expect "nothing under the key the sources now have" test ! -e "uplc/$K2"
  # Another archive for the same key: the entry that is there stays.
  cp "uplc/$K1/bin/verify" before
  echo other >pack/bin/verify
  judge_release "$K1"
  expect "a second call exits 0" get_judge
  expect "the entry is unchanged" cmp before "uplc/$K1/bin/verify"
  expect "nothing else in the root" test "$(ls -A uplc)" = "$K1"
}

test_get_judge_refuses_bad_arguments() {
  local args
  judge_release "$K1"
  for args in '' 'Toy' '../toy' 'toy x'; do
    # shellcheck disable=SC2086 # split on purpose
    if "$CI/get-judge.sh" $args >log 2>&1; then
      echo "accepted: '$args'"
      return 1
    fi
    expect "'$args': an error line" has log '^::error::'
  done
  expect "nothing seeded" nothing_in uplc
}

# The repository's own judges.pin is where the script looks, and parses.
test_get_judge_reads_the_repository_pin() {
  expect "judges.pin" test -f "$ROOT/judges.pin"
  scoring_cpu
  get_judge
  expect "no judge pinned for toy" has log '^::notice::.*pins no judge for toy'
}

# ---------------------------------------------------------------- build-judge.sh

# judge_source: challenges/toy/setup.sh, which "builds" a judge into $CB_UPLC_CACHE/$K1 as a real
# one does: files dated $BUILT, one JSON object on stdout ($SAYS replaces it), the rest on stderr.
judge_source() {
  mkdir -p challenges/toy tmp
  cat >challenges/toy/setup.sh <<EOF
#!/bin/sh
echo "compiling" >&2
d=\$CB_UPLC_CACHE/$K1
mkdir -p "\$d/bin/ref"
echo verify >"\$d/bin/verify"
echo gcc >"\$d/bin/ref/gcc"
chmod 755 "\$d/bin/verify" "\$d/bin/ref/gcc"
touch -t "\${BUILT:-202601010000}" "\$d/bin/verify"
[ -n "\${SAYS+set}" ] || SAYS='{"ok": true, "judge": "$K1", "cached": false, "secs": 1}'
printf '%s\n' "\$SAYS"
EOF
  chmod 755 challenges/toy/setup.sh
  git init -q .
  git add challenges
  git commit -q -m judge
}
# build_judge: build-judge.sh for toy, its output in ./log.
build_judge() { SLUG=toy TMPDIR=$PWD/tmp "$CI/build-judge.sh" >log 2>&1; }

test_build_judge_packs_the_cache_entry() {
  local a=judge-out/judge-toy-$K1.tar.gz sum says rc
  judge_source
  # A cache and a pin that are there already are not used: it always builds.
  judge_release "$K1"
  get_judge
  build_judge || { cat log && return 1; }
  expect "only the archive" test "$(ls -A judge-out)" = "judge-toy-$K1.tar.gz"
  expect "its members" test "$(tar -tzf "$a" | LC_ALL=C sort | tr '\n' ' ')" = 'bin/ bin/ref/ bin/ref/gcc bin/verify '
  sum=$(shasum -a 256 <"$a" | cut -c1-64)
  expect "prints the key, the commit and the sha256" has log "$K1.*commit $(git rev-parse HEAD).*$sum"
  expect "this build's bytes" test "$(tar -xzOf "$a" bin/verify)" = verify
  expect "no temporary files left" nothing_in tmp
  case $(tar --version) in
    *'GNU tar'*)
      BUILT=202602020000 build_judge
      expect "the same bytes from another build" test "$(shasum -a 256 <"$a" | cut -c1-64)" = "$sum"
      ;;
  esac
  mv judge-out first
  for says in '{"ok": false, "detail": "x"}' "{\"ok\": true, \"judge\": \"$K1\", \"cached\": true}" \
    '{"ok": true, "judge": "../../x", "cached": false}' "{\"ok\": true, \"judge\": \"$K2\", \"cached\": false}" \
    "{\"ok\": \"true\", \"judge\": \"$K1\", \"cached\": false}" 'not json' ''; do
    rc=0
    SAYS=$says build_judge || rc=$?
    expect "'$says' dies (got $rc)" test "$rc" = 1
    expect "'$says': an error line" has log '^::error::'
    expect "'$says': no archive" nothing_in judge-out
  done
  printf '#!/bin/sh\nexit 1\n' >challenges/toy/setup.sh
  rc=0
  build_judge || rc=$?
  expect "a failed setup.sh dies (got $rc)" test "$rc" = 1
  rc=0
  SLUG=../toy "$CI/build-judge.sh" >log 2>&1 || rc=$?
  expect "a bad slug dies (got $rc)" test "$rc" = 1
}

test_built_judge_round_trips() {
  judge_source
  build_judge
  mv judge-out rel
  pin_judge "$K1"
  export JUDGES_PIN=$PWD/judges.pin JUDGES_URL_BASE=file://$PWD/rel CB_UPLC_CACHE=$PWD/uplc
  scoring_cpu
  get_judge
  expect "get-judge.sh accepts it" test -x "uplc/$K1/bin/verify"
  expect "with what was built" test "$(cat "uplc/$K1/bin/ref/gcc")" = gcc
}

# ---------------------------------------------------------------- get-toolchain.sh

# any_zstd: a zstd on PATH, for this machine's scripts and tests alike: the real one if it is
# installed (it is on a runner), else a stand-in that calls gzip.
any_zstd() {
  if command -v zstd >/dev/null 2>&1; then return; fi
  mkdir -p zstd-bin
  cat >zstd-bin/zstd <<'SH'
#!/bin/sh
case " $* " in
  *' -dc '*) for f; do :; done; exec gzip -dc <"$f" ;;
  *) exec gzip -c ;;
esac
SH
  chmod 755 zstd-bin/zstd
  export PATH="$PWD/zstd-bin:$PATH"
}
# toolchain_env: a machine that a pinned toolchain is for, with the home directory ./home.
toolchain_env() {
  mkdir -p home
  scoring_cpu
  export HOME=$PWD/home TOOLCHAINS_HOME=$PWD/home TOOLCHAINS_PLATFORM='Linux x86_64' \
    TOOLCHAINS_CPUINFO=$PWD/cpuinfo TOOLCHAINS_PIN=$PWD/toolchains.pin TOOLCHAINS_URL_BASE=file://$PWD/rel
  any_zstd
}
# toolchain_sources [dir]: <dir>/challenges/toy (default ./challenges/toy), the files a
# toolchain's key covers.
toolchain_sources() {
  local c=${1:-.}/challenges/toy
  mkdir -p "$c/harness/src" "$c/baseline"
  printf '#!/bin/sh\nexit 0\n' >"$c/setup.sh"
  printf '#!/bin/sh\nexit 0\n' >"$c/build.sh"
  chmod 755 "$c/setup.sh" "$c/build.sh"
  echo 'pkg pkg src' >"$c/packages.txt"
  echo 'main = pure ()' >"$c/harness/src/Main.hs"
  echo 'module Value where' >"$c/baseline/Value.hs"
}
# key_of [dir]: toy's toolchain key, by lib.sh.
key_of() { bash -c '. "$1/lib.sh" && toolchain_key "$2"' - "$CI" "${1:-.}/challenges/toy"; }
# toolchain_dir <dir> <key>: a small toolchain, with what a real one has: executables, a
# symlink, a read-only file, and times of a fraction of a second, which cabal compares.
toolchain_dir() {
  mkdir -p "$1"/ghc/bin "$1"/cabal/store "$1"/lib "$1"/plutus/dist-cand
  printf '#!/bin/sh\necho ghc\n' >"$1/ghc/bin/ghc-9.6.7"
  chmod 755 "$1/ghc/bin/ghc-9.6.7"
  ln -s ghc-9.6.7 "$1/ghc/bin/ghc"
  echo registered >"$1/cabal/store/package.db"
  chmod 444 "$1/cabal/store/package.db"
  echo blst >"$1/lib/libblst.a"
  echo object >"$1/plutus/dist-cand/Value.o"
  perl -MTime::HiRes=utime -e 'utime(1700000000.25, 1700000000.25, $ARGV[0]) or exit 1' "$1/plutus/dist-cand/Value.o"
  printf '%s\n' "$2" >"$1/KEY"
}
mtime_of() { perl -MTime::HiRes=stat -e 'printf "%.2f\n", (stat $ARGV[0])[9]' "$1"; }
# toolchain_release: toy's sources, and ./pack (made here unless the test made it) as the release
# asset for their key TK, pinned.
toolchain_release() {
  toolchain_env
  [ -d challenges/toy ] || toolchain_sources
  TK=$(key_of)
  [ -d pack ] || toolchain_dir pack "$TK"
  TA=rel/toolchain-toy-$TK.tar.zst
  mkdir -p rel
  COPYFILE_DISABLE=1 tar --format=posix -C pack -cf - . | zstd -q -c >"$TA"
  pin_toolchain
}
# pin_toolchain: ./toolchains.pin pins the archive as it is now.
pin_toolchain() {
  printf '# a comment\n\nother %s %064d\ntoy %s %s\n' "$K2" 0 "$TK" "$(shasum -a 256 <"$TA" | cut -c1-64)" >toolchains.pin
}
# get_toolchain: get-toolchain.sh toy, its output in ./log; a non-zero exit is reported with it.
get_toolchain() {
  local rc=0
  "$CI/get-toolchain.sh" toy >log 2>&1 || rc=$?
  [ "$rc" = 0 ] || {
    echo "get-toolchain.sh exited $rc: $(cat log)"
    return 1
  }
}

test_toolchain_key_covers_its_sources() {
  local f before after
  toolchain_sources
  before=$(key_of)
  expect "16 hex digits: '$before'" test "$(printf '%s' "$before" | grep -cE '^[0-9a-f]{16}$')" = 1
  # What a challenge's setup.sh runs to write KEY (MAINTAINING.md).
  after=$(cd challenges/toy && find setup.sh build.sh packages.txt harness baseline -type f ! -name .DS_Store \
    -exec shasum -a 256 {} + | LC_ALL=C sort | shasum -a 256 | cut -c1-16)
  expect "the documented command's" test "$after" = "$before"
  echo x >challenges/toy/README.md
  expect "not another file's" test "$(key_of)" = "$before"
  for f in setup.sh build.sh packages.txt harness/src/Main.hs baseline/Value.hs; do
    cp "challenges/toy/$f" saved
    echo '# changed' >>"challenges/toy/$f"
    expect "$f changes it" test "$(key_of)" != "$before"
    cat saved >"challenges/toy/$f"
  done
  mv challenges/toy/harness/src/Main.hs challenges/toy/harness/src/Other.hs
  expect "a renamed file changes it" test "$(key_of)" != "$before"
  mv challenges/toy/harness/src/Other.hs challenges/toy/harness/src/Main.hs
  expect "back to the first" test "$(key_of)" = "$before"
  ln -s Main.hs challenges/toy/harness/src/Link.hs
  if key_of; then
    echo "a symlink among the sources gave a key"
    return 1
  fi
  mv challenges/toy/harness/src/Link.hs elsewhere
  mv challenges/toy/harness elsewhere-too
  if key_of 2>/dev/null; then
    echo "no harness/ gave a key"
    return 1
  fi
}

test_get_toolchain_unpacks_the_pinned_archive() {
  local d=home/.cache/cb-toy
  toolchain_release
  (umask 077 && get_toolchain)
  expect "no warning: $(cat log)" hasnt log '^::warning::'
  expect "ghc runs through its symlink" test "$("$d/ghc/bin/ghc")" = ghc
  expect "which is still one" test -L "$d/ghc/bin/ghc"
  expect "the key" test "$(cat "$d/KEY")" = "$TK"
  expect "the time cabal compares" test "$(mtime_of "$d/plutus/dist-cand/Value.o")" = 1700000000.25
  expect "its owner may write in every directory" test -z "$(find "$d" -type d ! -perm -700 -print)"
  expect "nothing beside it" test "$(ls -A home/.cache)" = cb-toy
}

# Each archive is refused for its own reason, and leaves nothing behind.
test_get_toolchain_refuses_a_bad_archive() {
  local c want
  # zstd and tar log each run.
  mkdir spy
  any_zstd
  for c in zstd tar; do
    printf '#!/bin/sh\necho %s >>"%s/spied"\nexec "%s" "$@"\n' "$c" "$PWD" "$(command -v "$c")" >"spy/$c"
  done
  chmod 755 spy/*
  for c in missing hash truncated truncated-pinned not-zstd other-key no-ghc; do
    [ ! -d pack ] || mv pack "pack.before-$c"
    toolchain_release
    case $c in
      missing) mv "$TA" elsewhere && want='download failed' ;;
      hash) echo x >>"$TA" && want='sha256' ;;
      truncated | truncated-pinned)
        head -c 200 "$TA" >short && mv short "$TA" && want='sha256'
        [ "$c" = truncated ] || want='cannot be read'
        ;;
      not-zstd) echo garbage >"$TA" && want='cannot be read' ;;
      other-key)
        echo "$K2" >pack/KEY
        toolchain_release && want='not a toolchain'
        ;;
      no-ghc)
        mv pack/ghc "ghc.$c"
        toolchain_release && want='not a toolchain'
        ;;
    esac
    case $c in truncated-pinned | not-zstd) pin_toolchain ;; esac
    : >spied
    PATH=$PWD/spy:$PATH get_toolchain
    expect "$c: a warning saying '$want', got: $(cat log)" has log "^::warning::.*$want"
    expect "$c: there is no toolchain" test ! -e home/.cache/cb-toy
    expect "$c: nor anything beside it" nothing_in home/.cache
    case $c in
      hash | truncated) expect "$c: nothing read the archive" test ! -s spied ;;
      other-key) expect "$c: the spies work" test -s spied ;;
    esac
  done
}

# stalling_server <n>: serves ./rel over https on localhost, with a certificate that curl trusts
# here. Its first <n> answers stop halfway and stay open for 8 s; the later ones are whole. Each
# request is a line in ./requests. Points TOOLCHAINS_URL_BASE at it; the server is SERVER_PID.
stalling_server() {
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=localhost -addext subjectAltName=DNS:localhost \
    -keyout server.key -out server.crt >/dev/null 2>&1
  cat >server.py <<'PY'
import http.server, os, ssl, sys, time

stalls = int(sys.argv[1])

class Handler(http.server.BaseHTTPRequestHandler):
    seen = 0

    def do_GET(self):
        Handler.seen += 1
        stall = Handler.seen <= stalls
        with open("requests", "a") as f:
            f.write(self.path + "\n")
        with open("rel/" + os.path.basename(self.path), "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data[: len(data) // 2] if stall else data)
        self.wfile.flush()
        if stall:
            time.sleep(8)

    def log_message(self, *args):
        pass

server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
server.daemon_threads = True
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain("server.crt", "server.key")
server.socket = context.wrap_socket(server.socket, server_side=True)
with open("port.new", "w") as f:
    f.write(str(server.server_address[1]))
os.rename("port.new", "port")
server.serve_forever()
PY
  : >requests
  python3 -I server.py "$1" >server.log 2>&1 &
  SERVER_PID=$!
  local i=0
  while [ ! -s port ]; do
    i=$((i + 1))
    [ "$i" -le 100 ] || { cat server.log && return 1; }
    sleep 0.1
  done
  TOOLCHAINS_URL_BASE=https://localhost:$(cat port)
  export TOOLCHAINS_URL_BASE CURL_CA_BUNDLE=$PWD/server.crt
}

# A download that stalls is given up early, which leaves time to try again.
test_get_toolchain_retries_a_stalled_download() {
  toolchain_release
  stalling_server 1
  trap 'kill "$SERVER_PID"' EXIT
  TOOLCHAINS_STALL_SECS=1 get_toolchain
  expect "no warning, got: $(cat log)" hasnt log '^::warning::'
  expect "unpacked" test -x home/.cache/cb-toy/ghc/bin/ghc
  expect "asked twice" test "$(wc -l <requests | tr -d ' ')" = 2
}

test_get_toolchain_needs_the_disk_space() {
  toolchain_release
  mkdir bin
  # df -Pk, with a space in the file system's name, as macOS has.
  printf '#!/bin/sh\necho "Filesystem 1024-blocks Used Available Capacity Mounted on"\necho "a disk 9999999999 1 ${FREE_KB} 1%% /"\n' >bin/df
  chmod 755 bin/df
  FREE_KB=2000000 PATH=$PWD/bin:$PATH get_toolchain
  expect "a warning, got: $(cat log)" has log '^::warning::.*not enough free disk space'
  expect "nothing unpacked" nothing_in home/.cache
  FREE_KB=unknown PATH=$PWD/bin:$PATH get_toolchain
  expect "no answer from df: a warning, got: $(cat log)" has log '^::warning::.*free disk space'
  expect "no answer from df: nothing unpacked" nothing_in home/.cache
  FREE_KB=3000000 PATH=$PWD/bin:$PATH get_toolchain
  expect "with enough: unpacked" test -x home/.cache/cb-toy/ghc/bin/ghc
}

test_get_toolchain_without_a_pin_does_nothing() {
  local c
  for c in no-packages no-file comments another-slug platform cpu home; do
    toolchain_release
    # A download would fail, with a warning.
    export TOOLCHAINS_URL_BASE=file://$PWD/none
    case $c in
      no-packages) mv challenges/toy/packages.txt saved ;;
      no-file) mv toolchains.pin elsewhere ;;
      comments) printf '# toy %s\n' "$TK" >toolchains.pin ;;
      another-slug) sed 's/^toy /toy-2 /' toolchains.pin >other.pin && mv other.pin toolchains.pin ;;
      platform) export TOOLCHAINS_PLATFORM='Darwin arm64' ;;
      cpu) printf 'flags\t\t: fpu avx2 bmi2\n' >cpuinfo ;;
      home) export TOOLCHAINS_HOME=/home/runner ;;
    esac
    get_toolchain
    if [ "$c" = no-packages ]; then
      expect "$c: says nothing" test ! -s log
      mv saved challenges/toy/packages.txt
    else
      expect "$c: says why" has log '^::notice::'
      expect "$c: no warning" hasnt log '^::warning::'
    fi
    expect "$c: nothing unpacked" test ! -e home/.cache
  done
}

test_get_toolchain_keeps_an_existing_directory() {
  toolchain_release
  mkdir -p home/.cache/cb-toy
  echo "$TK" >home/.cache/cb-toy/KEY
  # A download would fail, with a warning.
  TOOLCHAINS_URL_BASE=file://$PWD/none get_toolchain
  expect "the same key: says so" has log '^::notice::.*already there'
  expect "the same key: nothing downloaded" hasnt log '^::warning::'
  # Another key's is somebody's: it stays too, but not in silence.
  echo "$K2" >home/.cache/cb-toy/KEY
  get_toolchain
  expect "another key: a warning" has log '^::warning::.*another key'
  expect "another key: unchanged" test "$(cat home/.cache/cb-toy/KEY)" = "$K2"
  expect "only KEY in it" test "$(ls -A home/.cache/cb-toy)" = KEY
  expect "nothing beside it" test "$(ls -A home/.cache)" = cb-toy
}

test_get_toolchain_ignores_a_stale_or_malformed_pin() {
  toolchain_release
  echo 'x = 1' >>challenges/toy/harness/src/Main.hs
  get_toolchain
  expect "stale: a warning, got: $(cat log)" has log '^::warning::.*other sources'
  expect "stale: nothing unpacked" test ! -e home/.cache
  toolchain_release
  echo garbage >>toolchains.pin
  get_toolchain
  expect "malformed: a warning" has log '^::warning::.*toolchains.pin is malformed'
  expect "malformed: nothing unpacked" test ! -e home/.cache
}

test_get_toolchain_refuses_bad_arguments() {
  local args
  toolchain_release
  for args in '' 'Toy' '../toy' 'toy x'; do
    # shellcheck disable=SC2086 # split on purpose
    if "$CI/get-toolchain.sh" $args >log 2>&1; then
      echo "accepted: '$args'"
      return 1
    fi
    expect "'$args': an error line" has log '^::error::'
  done
  expect "nothing unpacked" test ! -e home/.cache
}

# The repository's own toolchains.pin is where the script looks, and parses.
test_get_toolchain_reads_the_repository_pin() {
  expect "toolchains.pin" test -f "$ROOT/toolchains.pin"
  toolchain_release
  unset TOOLCHAINS_PIN
  get_toolchain
  expect "no toolchain pinned for toy" has log '^::notice::.*pins no toolchain for toy'
}

test_score_gets_the_toolchain_first() {
  fake_dir
  echo '{"status":"valid","value":1,"reason":null}' >fake/score.json
  toolchain_release
  # cb, which notes the toolchain that is there when it runs.
  mkdir bin
  printf '#!/bin/sh\ncat "$HOME/.cache/cb-toy/KEY" >"%s/seen" 2>/dev/null\nexec "%s" "$@"\n' "$PWD" "$FAKE_CB" >bin/cb
  chmod 755 bin/cb
  export CB_BIN=$PWD/bin/cb
  "$CI/score.sh" baseline toy >log 2>&1
  expect "it is there when cb score runs" test "$(cat seen)" = "$TK"
  # An archive it refuses costs the prebuilt toolchain, never the score.
  mv home/.cache elsewhere
  echo x >>"$TA"
  "$CI/score.sh" baseline toy >log 2>&1
  expect "a warning" has log '^::warning::get-toolchain.sh: '
  expect "no toolchain" test ! -s seen
  expect "scored all the same" has log '^{"status":"valid","value":1,"reason":null}$'
}

# ---------------------------------------------------------------- build-toolchain.sh

# toolchain_source: ./challenges/toy, whose setup.sh leaves a toolchain in $HOME/.cache/cb-toy,
# with the KEY $SAYS (default: the right one; empty: none), as a real one does.
toolchain_source() {
  toolchain_env
  toolchain_sources
  cat >challenges/toy/setup.sh <<'SH'
#!/bin/sh
d=$HOME/.cache/cb-toy
if [ ! -d "$d" ]; then
  mkdir -p "$(dirname "$d")"
  cp -Rp ../../pack "$d"
fi
key=$(find setup.sh build.sh packages.txt harness baseline -type f ! -name .DS_Store -exec shasum -a 256 {} + |
  LC_ALL=C sort | shasum -a 256 | cut -c1-16)
echo "${SAYS-$key}" >"$d/KEY"
exit "${EXIT_SETUP:-0}"
SH
  TK=$(key_of)
  TA=toolchain-out/toolchain-toy-$TK.tar.zst
  toolchain_dir pack "$TK"
  git init -q .
  git add challenges
  git commit -q -m toolchain
}
build_toolchain() { SLUG=toy COPYFILE_DISABLE=1 "$CI/build-toolchain.sh" >log 2>&1; }

test_build_toolchain_packs_what_setup_left() {
  local c rc
  toolchain_source
  build_toolchain || { cat log && return 1; }
  expect "only the archive" test "$(ls -A toolchain-out)" = "${TA##*/}"
  expect "prints the key, the commit and the sha256" has log \
    "$TK.*commit $(git rev-parse HEAD).*$(shasum -a 256 <"$TA" | cut -c1-64)"
  # A scoring job accepts it.
  mv toolchain-out rel
  TA=rel/${TA##*/}
  pin_toolchain
  mv home/.cache built
  get_toolchain
  expect "get-toolchain.sh accepts it: $(cat log)" test "$(home/.cache/cb-toy/ghc/bin/ghc)" = ghc
  expect "with the times setup.sh left" test \
    "$(mtime_of home/.cache/cb-toy/plutus/dist-cand/Value.o)" = "$(mtime_of built/cb-toy/plutus/dist-cand/Value.o)"
  expect "and a mode it left" test ! -w home/.cache/cb-toy/cabal/store/package.db -o "$(id -u)" = 0
  # What it refuses to pack.
  for c in setup no-key other-key no-lib home too-big; do
    [ ! -e home/.cache ] || mv home/.cache "cache.$c"
    rc=0
    case $c in
      setup) EXIT_SETUP=1 build_toolchain || rc=$? ;;
      no-key) SAYS='' build_toolchain || rc=$? ;;
      other-key) SAYS=$K2 build_toolchain || rc=$? ;;
      no-lib)
        mv pack/lib lib
        build_toolchain || rc=$?
        mv lib pack/lib
        ;;
      home) TOOLCHAINS_HOME=/home/runner build_toolchain || rc=$? ;;
      too-big)
        TOOLCHAINS_MAX_BYTES=100 build_toolchain || rc=$?
        expect "$c: says the limit" has log '^::error::.*2 GiB'
        ;;
    esac
    expect "$c: dies (got $rc)" test "$rc" = 1
    expect "$c: an error line" has log '^::error::'
    expect "$c: no archive" nothing_in toolchain-out
  done
}

# Without packages.txt there is no toolchain; with it, no judge archive: one of the two scripts
# builds, the other passes.
test_build_toolchain_and_build_judge_share_the_challenges() {
  toolchain_source
  SLUG=toy "$CI/build-judge.sh" >log 2>&1 || { cat log && return 1; }
  expect "packages.txt: no judge archive" test ! -e judge-out
  expect "packages.txt: says why" has log '^::notice::.*build-toolchain.sh'
  expect "packages.txt: setup.sh did not run" test ! -e home/.cache
  mv challenges/toy/packages.txt elsewhere
  build_toolchain || { cat log && return 1; }
  expect "no packages.txt: no toolchain archive" test ! -e toolchain-out
  expect "no packages.txt: says why" has log '^::notice::.*no packages.txt'
  expect "no packages.txt: setup.sh did not run" test ! -e home/.cache
  local rc=0
  SLUG=../toy "$CI/build-toolchain.sh" >log 2>&1 || rc=$?
  expect "a bad slug dies (got $rc)" test "$rc" = 1
}

# ---------------------------------------------------------------- publish-judge.sh

# judges_run: what GitHub holds after Judges run 77 for toy (run-77.json and artifact-77/ in the
# stub), and ./judges.pin, which pins toy's previous judge between two others.
judges_run() {
  stub_dir
  mkdir -p stub/artifact-77 tmp pack/bin
  printf '#!/bin/sh\necho ran >"%s/ran"\n' "$PWD" >pack/bin/verify
  chmod 755 pack/bin/verify
  jq -n --arg sha "$A" '{id: 77, name: "Judges", path: ".github/workflows/judges.yml", head_branch: "main",
    event: "workflow_dispatch", status: "completed", conclusion: "success", head_sha: $sha}' >stub/run-77.json
  judge_artifact bin
  printf '# a comment\naiken %s %064d\ntoy %s %064d\n\n# another\ntoy-2 %s %064d\n' "$K2" 1 "$K2" 2 "$K2" 3 >judges.pin
  cp judges.pin pin.before
}
# judge_artifact <member>...: run 77's artifact is an archive of these members of ./pack.
judge_artifact() {
  pack_judge "$K1" "$@"
  mv "rel/judge-toy-$K1.tar.gz" stub/artifact-77/
}
publish() { TMPDIR=$PWD/tmp JUDGES_PIN=$PWD/judges.pin "$ROOT/scripts/dev/publish-judge.sh" "$@" >log 2>&1; }
# refused <what> <text>: publish toy 77 exits 1 saying <text>, makes no release and leaves the pin.
refused() {
  local rc=0
  publish toy 77 || rc=$?
  expect "$1: exit 1 (got $rc)" test "$rc" = 1
  expect "$1: says '$2', got: $(cat log)" has log "$2"
  expect "$1: no release" hasnt stub/gh.log '^gh release'
  expect "$1: the pin is unchanged" cmp pin.before judges.pin
}

test_publish_judge_pins_after_the_release() {
  local sum t=judge-toy-$K1
  judges_run
  publish toy 77 || { cat log && return 1; }
  sum=$(shasum -a 256 <"stub/artifact-77/$t.tar.gz" | cut -c1-64)
  expect "the release: tag, target, not latest" has stub/gh.log \
    "^gh release create $t .*/$t.tar.gz --repo Ryun1/improve.blue --target $A --latest=false --title "
  expect "with the artifact's bytes" cmp "stub/artifact-77/$t.tar.gz" "stub/release-$t/$t.tar.gz"
  sed "s/^toy .*/toy $K1 $sum/" pin.before >want
  expect "only toy's line changed" cmp want judges.pin
  expect "says what the commit is" has log "built by run 77, dispatched at commit $A"
  expect "nothing from the archive ran" test ! -e ran
  expect "no temporary files left" nothing_in tmp
  expect "nor next to the pin" test -z "$(find . -name 'judges.pin.*')"
  # A challenge with no line yet: appended.
  mv stub/release-$t elsewhere
  grep -v '^toy ' pin.before >judges.pin
  cp judges.pin want
  echo "toy $K1 $sum" >>want
  publish toy 77
  expect "a new line is appended" cmp want judges.pin
}

test_publish_judge_refuses_other_runs() {
  local e
  judges_run
  cp stub/run-77.json run.json
  for e in '.head_branch = "x"' '.event = "push"' '.path = ".github/workflows/ci.yml"' '.conclusion = "failure"' \
    '.conclusion = null' '.head_sha = "abc"' '.head_sha = null' '.head_branch = "main\nmain"' '.path = ""'; do
    jq "$e" run.json >stub/run-77.json
    refused "$e" '^publish-judge.sh: run 77'
    expect "$e: nothing downloaded" hasnt stub/gh.log '^gh run download'
  done
  mv stub/run-77.json elsewhere
  refused "no such run" 'could not read run 77'
}

test_publish_judge_refuses_other_artifacts() {
  local a=stub/artifact-77 t=judge-toy-$K1.tar.gz
  judges_run
  mkdir pack/other
  echo x >pack/other/x
  cp "$a/$t" good.tar.gz
  cp good.tar.gz "$a/judge-toy-$K2.tar.gz"
  refused "two archives" 'exactly one file'
  mv "$a/judge-toy-$K2.tar.gz" "$a/.hidden"
  refused "a hidden file" 'exactly one file'
  mv "$a/.hidden" "$a/$t" && mv "$a/$t" "$a/judge-toy-2-$K1.tar.gz"
  refused "another challenge's" 'not named'
  mv "$a/judge-toy-2-$K1.tar.gz" "$a/judge-toy-XYZ.tar.gz"
  refused "a bad key" 'not named'
  mv "$a/judge-toy-XYZ.tar.gz" elsewhere
  refused "none" 'exactly one file'
  judge_artifact bin other/x
  refused "a member outside bin/" 'outside bin/'
  mv good.tar.gz "$a/$t"
  echo garbage >>judges.pin
  cp judges.pin pin.before
  refused "a malformed pin" 'judges.pin is malformed'
}

test_publish_judge_stops_if_the_release_exists() {
  local rc=0
  judges_run
  mkdir "stub/release-judge-toy-$K1"
  publish toy 77 || rc=$?
  expect "exit 1 (got $rc)" test "$rc" = 1
  expect "says so" has log "could not create release judge-toy-$K1"
  expect "the pin is unchanged" cmp pin.before judges.pin
}

test_publish_judge_prints_the_pin_it_could_not_write() {
  local rc=0 sum
  judges_run
  sum=$(shasum -a 256 <"stub/artifact-77/judge-toy-$K1.tar.gz" | cut -c1-64)
  mkdir no-mv
  printf '#!/bin/sh\nexit 1\n' >no-mv/mv
  chmod 755 no-mv/mv
  PATH=$PWD/no-mv:$PATH publish toy 77 || rc=$?
  expect "exit 1 (got $rc)" test "$rc" = 1
  expect "the release is there" test -d "stub/release-judge-toy-$K1"
  expect "the line to add by hand" has log "by hand.*: toy $K1 $sum\$"
  expect "the pin is unchanged" cmp pin.before judges.pin
  expect "nothing left next to it" test -z "$(find . -name 'judges.pin.*')"
}

test_publish_judge_refuses_bad_arguments() {
  local args rc
  judges_run
  for args in '' 'toy' 'Toy 77' '../toy 77' 'toy x' 'toy 77 x' 'toy -1'; do
    # shellcheck disable=SC2086 # split on purpose
    rc=0
    publish $args || rc=$?
    expect "'$args': exit 1 (got $rc)" test "$rc" = 1
    expect "'$args': says why" has log '^publish-judge.sh: \(usage\|malformed\)'
  done
  expect "gh never ran" test ! -s stub/gh.log
}

# toolchain_run: Judges run 77 built a toolchain for toy, which has packages.txt in ./repo, the
# checkout that publish-judge.sh runs from; ./toolchains.pin pins toy's previous one.
toolchain_run() {
  judges_run
  mkdir -p repo/scripts/ci repo/scripts/dev
  cp "$CI"/*.sh repo/scripts/ci/
  cp "$ROOT/scripts/dev/publish-judge.sh" repo/scripts/dev/
  toolchain_env
  toolchain_sources repo
  TK=$(key_of repo)
  mv pack judge-pack
  toolchain_dir pack "$TK"
  mv stub/artifact-77 judge-artifact
  mkdir stub/artifact-77
  TA=stub/artifact-77/toolchain-toy-$TK.tar.zst
  COPYFILE_DISABLE=1 tar --format=posix -C pack -cf - . | zstd -q -c >"$TA"
  printf '# a comment\ntoy %s %064d\ntoy-2 %s %064d\n' "$K2" 2 "$K2" 3 >toolchains.pin
  cp toolchains.pin toolchains.before
}
publish_toolchain() {
  # What this machine is does not matter: publish-judge.sh says what a scoring job's is.
  env -u TOOLCHAINS_HOME -u TOOLCHAINS_PLATFORM -u TOOLCHAINS_CPUINFO -u TOOLCHAINS_URL_BASE \
    TMPDIR="$PWD/tmp" JUDGES_PIN="$PWD/judges.pin" TOOLCHAINS_PIN="$PWD/toolchains.pin" \
    repo/scripts/dev/publish-judge.sh toy 77 >log 2>&1
}

test_publish_judge_publishes_a_toolchain() {
  local t rc=0
  toolchain_run
  t=toolchain-toy-$TK
  publish_toolchain || { cat log && return 1; }
  expect "the toolchain artifact" has stub/gh.log '^gh run download 77 .*--name toolchain '
  expect "the release: tag, target, not latest" has stub/gh.log \
    "^gh release create $t .*/$t.tar.zst --repo Ryun1/improve.blue --target $A --latest=false --title "
  expect "with the artifact's bytes" cmp "$TA" "stub/release-$t/$t.tar.zst"
  sed "s/^toy .*/toy $TK $(shasum -a 256 <"$TA" | cut -c1-64)/" toolchains.before >want
  expect "only toy's line changed" cmp want toolchains.pin
  expect "judges.pin is unchanged" cmp pin.before judges.pin
  expect "nothing unpacked in the home directory" test ! -e home/.cache
  expect "no temporary files left" nothing_in tmp
  # Its sources have changed since the run: no scoring job would use it.
  cp toolchains.before toolchains.pin
  mv "stub/release-$t" elsewhere
  : >stub/gh.log
  echo '# changed' >>repo/challenges/toy/build.sh
  publish_toolchain || rc=$?
  expect "changed sources: exit 1 (got $rc)" test "$rc" = 1
  expect "changed sources: says why, got: $(cat log)" has log 'a scoring job would not use it.*other sources'
  expect "changed sources: no release" hasnt stub/gh.log '^gh release'
  expect "changed sources: the pin is unchanged" cmp toolchains.before toolchains.pin
}

# ---------------------------------------------------------------- land.sh

# land_repo: origin with PR 5 adding challenges/toy/submissions/alice-x.patch; ./job is the
# Comment job's checkout; ./art holds the Submission run's artifacts.
land_repo() {
  gate_repo
  stub_dir
  fake_dir
  mkdir -p art/gate art/score
  printf '{"state":"OPEN","headRefOid":"%s","baseRefName":"main"}\n' "$PRHEAD" >stub/pr-5.json
  gate_json true >art/gate/gate.json
  cp art/gate/gate.json fake/gate-out.json
  echo '{"status":"valid","value":1.0}' >art/score/score.json
  echo '{"entry":{"status":"valid_not_promoted"},"remove":null}' >fake/decision.json
}
gate_json() { # gate_json <ok>
  printf '{"ok":%s,"slug":"toy","submission":"alice-x","patch_sha":"%s","tree":"%s","head":"%s","errors":[]}\n' \
    "$1" "$B" "$A" "$PRHEAD"
}
run_land() {
  (cd job && PR=5 HEAD_SHA=$PRHEAD LOGIN=alice LOGIN_ID=7 ARTIFACTS=$PWD/../art CONCLUSION=success \
    "$CI/land.sh") >log 2>&1
}

test_land_lands_a_verified_patch() {
  land_repo
  expect "exit 0" run_land
  expect "subject" test "$(origin_log %s)" = "submission: toy/alice-x (PR #5)"
  expect "author" test "$(origin_log '%an <%ae>')" = "alice <7+alice@users.noreply.github.com>"
  expect "committer" test "$(origin_log '%cn <%ce>')" = "cb-bot <cb-bot@users.noreply.github.com>"
  expect "trailers" test "$(origin_log '%(trailers:key=Submitted-by,valueonly)|%(trailers:key=Submitted-by-id,valueonly)|%(trailers:key=PR,valueonly)' | tr -d '\n')" = "alice|7|5"
  expect "the patch is on main" git --git-dir=origin.git cat-file -e main:challenges/toy/submissions/alice-x.patch
  expect "the results line is in the same commit" test "$(git --git-dir=origin.git diff --name-only main~1 main | tr '\n' ' ')" = "challenges/toy/results.jsonl challenges/toy/submissions/alice-x.patch "
  expect "re-gated on main's tip with --actor" has fake/cb.log "--head $PRHEAD --actor alice --out "
  expect "recorded at stage pr" has fake/cb.log "^record toy --stage pr --gate .* --commit $PRHEAD --by alice --by-id 7 --pr 5 --at "
  expect "the score comment has the claim" has stub/comment-5-2.md '^BODY --gate .* --score '
  expect "but not the entry, whose status is a guess" hasnt stub/comment-5-2.md '--entry'
  expect "the score comment says the verdict is to come" has stub/comment-5-2.md '^\*\*Valid, and the verdict is still to come\.\*\*'
  expect "the score comment says the verdict will be posted" has stub/comment-5-2.md 'Its verdict will be posted on this pull request\.$'
  expect "only two comments" test ! -e stub/comment-5-3.md
  local short
  short=$(git --git-dir=origin.git rev-parse --short main)
  expect "the landing message" test "$(head -n 1 stub/comment-5-1.md)" = "Landed on main as $short. Accept scores it twice more against the record, then posts its verdict on this pull request; the verdict is also recorded in results.jsonl and shown on the site."
  expect "closed" test -e stub/closed-5
  expect "the Landed comment, then the close, then the score comment" test "$(grep -oE '^gh pr (close|comment)' stub/gh.log | tr '\n' ' ')" = "gh pr comment gh pr close gh pr comment "
}

# A gh that fails on the given subcommand ("pr comment" or "pr close") and is the stub otherwise.
failing_gh() { # failing_gh <sub> <sub2>
  mkdir -p failgh
  printf '#!/usr/bin/env bash\nif [ "${1:-} ${2:-}" = "%s %s" ]; then echo "gh: HTTP 502 (failing gh)" >&2; exit 1; fi\nexec "%s/gh" "$@"\n' \
    "$1" "$2" "$STUB" >failgh/gh
  chmod +x failgh/gh
}
run_land_failing() {
  (cd job && PATH=$PWD/../failgh:$PATH PR=5 HEAD_SHA=$PRHEAD LOGIN=alice LOGIN_ID=7 ARTIFACTS=$PWD/../art \
    CONCLUSION=success "$CI/land.sh") >log 2>&1
}

test_land_closes_first_and_a_failed_comment_after_the_push_is_a_warning() {
  land_repo
  failing_gh pr comment
  local rc=0 short
  run_land_failing || rc=$?
  short=$(git --git-dir=origin.git rev-parse --short main)
  expect "the patch is on main" git --git-dir=origin.git cat-file -e main:challenges/toy/submissions/alice-x.patch
  expect "exit 0 (got $rc)" test "$rc" = 0
  expect "closed" test -e stub/closed-5
  expect "no comment" test ! -e stub/comment-5-1.md
  expect "each comment tried 4 times" test "$(grep -c 'posting a comment: failed (attempt' log)/$(grep -c 'posting a comment: failed 4 times; giving up' log)" = 6/2
  expect "a warning that the Landed comment was not posted" \
    has log "^::warning::PR #5: toy/alice-x DID land on main as $short, but the Landed comment could not be posted"
  expect "a warning that it DID land, naming the commit" \
    has log "^::warning::PR #5: toy/alice-x DID land on main as $short, but its score comment could not be posted"
  expect "no ::error::" hasnt log '^::error::'
}

test_land_a_failed_close_after_the_push_is_a_warning() {
  land_repo
  failing_gh pr close
  local rc=0 short
  run_land_failing || rc=$?
  short=$(git --git-dir=origin.git rev-parse --short main)
  expect "exit 0 (got $rc)" test "$rc" = 0
  expect "a warning that it DID land and to close the PR by hand" \
    has log "^::warning::PR #5: toy/alice-x DID land on main as $short, but closing the PR failed: close it by hand"
  expect "the score comment is still posted" has stub/comment-5-2.md '^\*\*Valid, and the verdict'
  expect "the close tried 4 times" test "$(grep -c 'closing it: failed (attempt' log)/$(grep -c 'closing it: failed 4 times; giving up' log)" = 3/1
}

test_land_records_a_rejected_attempt_without_landing() {
  land_repo
  echo '{"entry":{"status":"rejected"},"remove":null}' >fake/decision.json
  expect "exit 0" run_land
  expect "results-only subject" test "$(origin_log %s)" = "results: PR #5 toy/alice-x rejected [skip actions]"
  expect "author cb-bot" test "$(origin_log %an)" = cb-bot
  if git --git-dir=origin.git cat-file -e main:challenges/toy/submissions/alice-x.patch 2>/dev/null; then
    echo "a rejected patch landed"
    return 1
  fi
  expect "a comment" test -e stub/comment-5-1.md
  expect "it has the entry" has stub/comment-5-1.md '--entry'
  expect "it says what to do next" has stub/comment-5-1.md '^Nothing landed\. .* submit your fix under a new id\.'
  expect "it promises no verdict" hasnt stub/comment-5-1.md 'verdict'
  expect "not closed" test ! -e stub/closed-5
}

test_land_says_how_to_rerun_an_infra_failure() {
  land_repo
  echo '{"entry":{"status":"infra_failed"},"remove":null}' >fake/decision.json
  expect "exit 0" run_land
  expect "not a rejection" has stub/comment-5-1.md '^\*\*This is not a rejection\.\*\*'
  expect "close and reopen" has stub/comment-5-1.md 'close this pull request and reopen it'
  expect "not closed" test ! -e stub/closed-5
}

test_land_posts_the_gate_failure_when_gate_json_is_missing() {
  land_repo
  rm art/gate/gate.json
  local before
  before=$(origin_log %H)
  expect "exit 0" run_land
  expect "a comment" test -e stub/comment-5-1.md
  expect "nothing pushed" test "$(origin_log %H)" = "$before"
  expect "comment rendered from a gate refusal" has fake/cb.log '^comment --gate '
}

test_land_posts_a_refusal_and_records_nothing() {
  land_repo
  gate_json false >art/gate/gate.json
  local before
  before=$(origin_log %H)
  expect "exit 0" run_land
  expect "the comment is the gate's" has stub/comment-5-1.md "BODY --gate $PWD/job/../art/gate/gate.json"
  expect "nothing pushed" test "$(origin_log %H)" = "$before"
  expect "no record" hasnt fake/cb.log '^record'
}

test_land_posts_a_cap_refusal_without_a_head() {
  land_repo
  echo '{"ok":false,"errors":["daily cap: ..."]}' >art/gate/gate.json
  expect "exit 0" run_land
  expect "a comment" test -e stub/comment-5-1.md
}

test_land_dies_on_another_head() {
  land_repo
  sed "s/$PRHEAD/$A/" art/gate/gate.json >g && mv g art/gate/gate.json
  if run_land; then
    echo "a gate.json for another head was accepted"
    return 1
  fi
  expect "no comment" test ! -e stub/comment-5-1.md
}

test_land_ignores_a_closed_pr() {
  land_repo
  printf '{"state":"CLOSED","headRefOid":"%s","baseRefName":"main"}\n' "$PRHEAD" >stub/pr-5.json
  local before
  before=$(origin_log %H)
  expect "exit 0" run_land
  expect "nothing pushed" test "$(origin_log %H)" = "$before"
  expect "no comment" test ! -e stub/comment-5-1.md
}

test_land_says_the_score_job_failed() {
  land_repo
  rm art/score/score.json
  if run_land; then
    echo "a missing score.json did not fail the job"
    return 1
  fi
  expect "the sentence" has stub/comment-5-1.md '^The score job failed; see the Submission run. Push again or ask the maintainer to re-run it.$'
  expect "no record" hasnt fake/cb.log '^record'
}

test_land_says_the_score_job_failed_on_a_malformed_score_json() {
  land_repo
  echo '{' >art/score/score.json
  if run_land; then
    echo "a malformed score.json did not fail the job"
    return 1
  fi
  expect "the sentence" has stub/comment-5-1.md '^The score job failed; see the Submission run. Push again or ask the maintainer to re-run it.$'
  expect "no record" hasnt fake/cb.log '^record'
}

# land.sh leaves no temp directory, whether it succeeds or fails, and keeps its exit status.
test_land_removes_its_temp_directory() {
  land_repo
  mkdir tmp1 tmp2
  local rc
  set +e
  (cd job && TMPDIR=$PWD/../tmp1 PR=5 HEAD_SHA=$PRHEAD LOGIN=alice LOGIN_ID=7 ARTIFACTS=$PWD/../art CONCLUSION=success "$CI/land.sh") >log 2>&1
  rc=$?
  set -e
  expect "success exits 0 (got $rc)" test "$rc" = 0
  expect "nothing left after success" test -z "$(ls -A tmp1)"
  echo '{' >art/score/score.json
  set +e
  (cd job && TMPDIR=$PWD/../tmp2 PR=5 HEAD_SHA=$PRHEAD LOGIN=alice LOGIN_ID=7 ARTIFACTS=$PWD/../art CONCLUSION=success "$CI/land.sh") >log 2>&1
  rc=$?
  set -e
  expect "a failure keeps its status 1 (got $rc)" test "$rc" = 1
  expect "nothing left after failure" test -z "$(ls -A tmp2)"
}

test_land_refusal_at_landing_is_the_only_comment() {
  land_repo
  gate_json false >fake/gate-out.json
  local before
  before=$(origin_log %H)
  expect "exit 0" run_land
  expect "one comment, the landing gate's" has stub/comment-5-1.md '^BODY --gate .*/land.json$'
  expect "only one" test ! -e stub/comment-5-2.md
  expect "nothing pushed" test "$(origin_log %H)" = "$before"
  expect "not closed" test ! -e stub/closed-5
}

# One landing-gate key at a time differs from the Submission gate's: each aborts the landing.
test_land_aborts_when_the_landing_gate_disagrees() {
  local k before rc
  for k in slug submission patch_sha tree head; do
    mkdir "$k"
    # Not `( … ) || return 1`: on the left of || errexit is off inside the subshell, and a
    # failed expect would not end it.
    set +e
    (
      set -e
      cd "$k"
      land_repo
      jq -c --arg k "$k" '.[$k] = (if $k == "slug" then "other" elif $k == "submission" then "bob-y"
        else "cccccccccccccccccccccccccccccccccccccccc" end)' fake/gate-out.json >g
      mv g fake/gate-out.json
      before=$(origin_log %H)
      if run_land; then
        echo "a landing gate with another $k did not fail the job"
        return 1
      fi
      expect "$k: nothing pushed" test "$(origin_log %H)" = "$before"
      expect "$k: no record" hasnt fake/cb.log '^record'
      expect "$k: named" has log "the landing gate and the Submission gate disagree on $k"
    )
    rc=$?
    set -e
    [ "$rc" = 0 ] || return 1
  done
}

# The PR's head also adds another patch and edits challenge.toml; the gates (fake) say ok.
# The landing commit holds exactly the results line and the one patch.
test_land_lands_only_the_one_patch() {
  PR_EXTRA=1 land_repo
  expect "exit 0" run_land
  expect "exactly results.jsonl and alice-x.patch (got $(git --git-dir=origin.git diff --name-only main~1 main | tr '\n' ' '))" \
    test "$(git --git-dir=origin.git diff --name-only main~1 main | tr '\n' ' ')" = "challenges/toy/results.jsonl challenges/toy/submissions/alice-x.patch "
  if git --git-dir=origin.git cat-file -e main:challenges/toy/submissions/other.patch 2>/dev/null; then
    echo "other.patch landed"
    return 1
  fi
  expect "challenge.toml unchanged" hasnt <(git --git-dir=origin.git show main:challenges/toy/challenge.toml) 'edited by the PR'
}

# ---------------------------------------------------------------- land.sh: retried API calls

# flaky_gh <sub> <sub2> <n> <mode>: a gh whose first n calls of "<sub> <sub2>" fail with an HTTP
# 504, and that is the stub otherwise. mode fail: the failed call did nothing; mode lost: it
# took effect (the stub ran; for pr close, pr-N.json says CLOSED) and only its answer was lost.
flaky_gh() {
  mkdir -p failgh
  cat >failgh/gh <<SH
#!/usr/bin/env bash
if [ "\${1:-} \${2:-}" = "$1 $2" ]; then
  k=\$((\$(cat "$PWD/failgh/calls" 2>/dev/null || echo 0) + 1))
  echo "\$k" >"$PWD/failgh/calls"
  if [ "\$k" -le $3 ]; then
    if [ $4 = lost ]; then
      "$STUB/gh" "\$@" >/dev/null
      if [ "\$1 \$2" = "pr close" ] && [ -f "\$STUB_DIR/pr-\$3.json" ]; then
        sed 's/"state":"OPEN"/"state":"CLOSED"/' "\$STUB_DIR/pr-\$3.json" >"\$STUB_DIR/pr.tmp"
        mv "\$STUB_DIR/pr.tmp" "\$STUB_DIR/pr-\$3.json"
      fi
    fi
    echo "HTTP 504: Gateway Timeout (flaky gh)" >&2
    exit 1
  fi
fi
exec "$STUB/gh" "\$@"
SH
  chmod +x failgh/gh
}

# PR #70's Comment run: the close got an HTTP 504 (and then the comment failed). Now the close is
# retried and the comments are posted.
test_land_retries_a_failed_close() {
  land_repo
  flaky_gh pr close 1 fail
  local rc=0 short
  run_land_failing || rc=$?
  short=$(git --git-dir=origin.git rev-parse --short main)
  expect "exit 0 (got $rc)" test "$rc" = 0
  expect "closed on the second try" test "$(cat failgh/calls)/$(grep -c '^gh pr close' stub/gh.log)" = 2/1
  expect "closed" test -e stub/closed-5
  expect "a warning for the failed attempt" has log '^::warning::PR #5: closing it: failed (attempt 1 of 4); trying again in 0 s$'
  expect "no close-by-hand warning" hasnt log 'close it by hand'
  expect "the Landed comment" has stub/comment-5-1.md "^Landed on main as $short\\."
  expect "the score comment" has stub/comment-5-2.md '^\*\*Valid, and the verdict'
}

test_land_retries_a_failed_comment() {
  land_repo
  flaky_gh pr comment 2 fail
  local rc=0
  run_land_failing || rc=$?
  expect "exit 0 (got $rc)" test "$rc" = 0
  expect "the Landed comment" has stub/comment-5-1.md '^Landed on main'
  expect "the score comment" has stub/comment-5-2.md '^\*\*Valid, and the verdict'
  expect "two comments" test ! -e stub/comment-5-3.md
  expect "looked for the comment before each retry" \
    test "$(grep -c '^gh api --paginate repos/{owner}/{repo}/issues/5/comments --jq ' stub/gh.log)" = 2
  expect "closed" test -e stub/closed-5
  expect "no ::error::" hasnt log '^::error::'
}

# A comment that was posted but whose answer was lost is found by its marker, not posted again.
test_land_a_comment_whose_answer_was_lost_is_not_posted_twice() {
  land_repo
  flaky_gh pr comment 1 lost
  local rc=0
  run_land_failing || rc=$?
  expect "exit 0 (got $rc)" test "$rc" = 0
  expect "the Landed comment" has stub/comment-5-1.md '^Landed on main'
  expect "its hidden marker" has stub/comment-5-1.md '^<!-- cb:post [a-z0-9]* post\.[A-Za-z0-9]* -->$'
  expect "the score comment next, not the Landed one again" has stub/comment-5-2.md '^\*\*Valid, and the verdict'
  expect "two comments" test ! -e stub/comment-5-3.md
  expect "says so" has log 'posting a comment: the failed attempt took effect after all; not repeating it'
  expect "the two markers differ" test "$(grep -h '^<!-- cb:post' stub/comment-5-*.md | sort -u | wc -l | tr -d ' ')" = 2
}

# Only the bot's comments are looked at: a participant who copies a marker does not stop the post.
test_land_anothers_comment_with_the_marker_is_not_the_post() {
  land_repo
  mkdir -p failgh
  cat >failgh/gh <<EOF
#!/usr/bin/env bash
if [ "\${1:-} \${2:-}" = "pr comment" ] && [ ! -e "\$STUB_DIR/issue-comments-5.json" ]; then
  jq -Rsc '[{user: {login: "mallory"}, body: .}]' "\$5" >"\$STUB_DIR/issue-comments-5.json"
  exit 1
fi
exec "$STUB/gh" "\$@"
EOF
  chmod +x failgh/gh
  local rc=0
  run_land_failing || rc=$?
  expect "exit 0 (got $rc)" test "$rc" = 0
  expect "the marker was copied" has stub/issue-comments-5.json 'cb:post'
  expect "the Landed comment is posted all the same" has stub/comment-5-1.md '^Landed on main'
}

# A close that took effect is not repeated: the PR's state says CLOSED.
test_land_a_close_whose_answer_was_lost_is_not_repeated() {
  land_repo
  flaky_gh pr close 1 lost
  local rc=0
  run_land_failing || rc=$?
  expect "exit 0 (got $rc)" test "$rc" = 0
  expect "one close" test "$(cat failgh/calls)/$(grep -c '^gh pr close' stub/gh.log)" = 1/1
  expect "says so" has log 'closing it: the failed attempt took effect after all; not repeating it'
  expect "no close-by-hand warning" hasnt log 'close it by hand'
}

# A failed read of the PR's state before landing is retried too.
test_land_retries_reading_the_pr() {
  land_repo
  flaky_gh pr view 1 fail
  local rc=0
  run_land_failing || rc=$?
  expect "exit 0 (got $rc)" test "$rc" = 0
  expect "the patch is on main" git --git-dir=origin.git cat-file -e main:challenges/toy/submissions/alice-x.patch
  expect "a warning for the failed attempt" has log '^::warning::PR #5: reading its state: failed (attempt 1 of 4)'
}

# The run id, if it is a number, is in the marker; anything else is not.
test_land_marker_takes_only_a_numeric_run_id() {
  land_repo
  (cd job && GITHUB_RUN_ID=48768130219 PR=5 HEAD_SHA=$PRHEAD LOGIN=alice LOGIN_ID=7 ARTIFACTS=$PWD/../art \
    CONCLUSION=success "$CI/land.sh") >log 2>&1
  expect "the run id" has stub/comment-5-1.md '^<!-- cb:post 48768130219 post\.'
}

# retry itself: <done> is consulted only after a failure; the sleeps are CB_RETRY_SLEEP x 1, 3, ...
test_retry_counts_and_backs_off() {
  (
    . "$CI/lib.sh"
    sleep() { echo "slept $1" >>sleeps; }
    n=0
    flaky() {
      n=$((n + 1))
      [ "$n" -ge 3 ]
    }
    never() { return 1; }
    # n is also a common name in callers: retry's own counters must not shadow it.
    CB_RETRY_SLEEP=2 retry "x" never flaky
    echo "calls $n"
    if CB_RETRY_SLEEP=1 CB_RETRIES=1 retry "y" - never; then echo "y succeeded"; fi
  ) >log 2>&1
  expect "slept 2 then 6 for x, 1 for y" test "$(tr '\n' ' ' <sleeps)" = "slept 2 slept 6 slept 1 "
  expect "x needed three calls" has log '^calls 3$'
  expect "y gave up after 2" has log '^::warning::y: failed 2 times; giving up$'
  expect "y failed" hasnt log 'y succeeded'
  local got
  got=$(
    . "$CI/lib.sh"
    sleep() { echo "$1"; }
    f() { return 1; }
    CB_RETRIES=1 CB_RETRY_SLEEP='1;x' retry z - f | grep -v '^::' || true
  )
  expect "a malformed CB_RETRY_SLEEP is the default 5 (got $got)" test "$got" = 5
}

# ---------------------------------------------------------------- accept-plan.sh

# plan_repo: origin where alice-x landed with trailers and bob-y without them.
plan_repo() {
  origin_repo
  fake_dir
  (
    cd seed
    echo a >challenges/toy/submissions/alice-x.patch
    git add -A
    git commit -q -m "submission: toy/alice-x (PR #5)" -m "Submitted-by: alice
Submitted-by-id: 7
PR: 5"
    echo b >challenges/toy/submissions/bob-y.patch
    git add -A
    git commit -q -m "submission: toy/bob-y (PR #6)"
    git push -q origin HEAD:main
  )
  runner_clone job
}
run_plan() { (cd job && "$CI/accept-plan.sh") >log 2>&1; }

test_plan_picks_the_first_pending_id() {
  plan_repo
  echo '{"pending":["alice-x","bob-y"],"stuck":["carol-z"]}' >fake/pending-toy.json
  expect "exit 0" run_plan
  local landing
  landing=$(git -C job log --format=%H -1 -- challenges/toy/submissions/alice-x.patch)
  expect "slug" has job/outputs.env '^slug=toy$'
  expect "not timed" has job/outputs.env '^timed=false$'
  expect "id" has job/outputs.env '^id=alice-x$'
  expect "stage" has job/outputs.env '^stage=promotion$'
  expect "landing" has job/outputs.env "^landing=$landing\$"
  expect "by" has job/outputs.env '^by=alice$'
  expect "by_id" has job/outputs.env '^by_id=7$'
  expect "pr" has job/outputs.env '^pr=5$'
  expect "sha" has job/outputs.env "^sha=$(git -C job rev-parse HEAD)\$"
  expect "stuck is a warning" has log '^::warning::.*carol-z'
}

# archived_id: alice-x's round is archived (its patch and results.jsonl move to history/), then
# the id lands again from another PR, by another login.
archived_id() {
  plan_repo
  (
    cd seed/challenges/toy
    mkdir -p history/r1/submissions
    git mv submissions/alice-x.patch history/r1/submissions/alice-x.patch
    git mv results.jsonl history/r1/results.jsonl
    : >results.jsonl
    git add -A
    git commit -q -m "archive round 1"
    echo a2 >submissions/alice-x.patch
    git add -A
    git commit -q -m "submission: toy/alice-x (PR #9)" -m "Submitted-by: alison
Submitted-by-id: 99
PR: 9"
    git push -q origin HEAD:main
  )
  (cd job && git pull -q --ff-only)
  echo '{"pending":["alice-x"],"stuck":[]}' >fake/pending-toy.json
}
# plan_is_pr_9 <what>: the plan is alice-x's second landing.
plan_is_pr_9() {
  local landing
  landing=$(git -C job log --format=%H -1 --grep='^submission: toy/alice-x (PR #9)$')
  expect "$1: exit 0" run_plan
  expect "$1: landing" has job/outputs.env "^landing=$landing\$"
  expect "$1: by, by_id, pr" test "$(grep -E '^(by|by_id|pr)=' job/outputs.env | tr '\n' ' ')" = 'by=alison by_id=99 pr=9 '
}
test_plan_an_id_reused_after_its_round_was_archived() {
  archived_id
  plan_is_pr_9 "reused id"
}
test_plan_passes_over_a_newer_add_without_valid_trailers() {
  archived_id
  (
    cd seed
    git rm -q challenges/toy/submissions/alice-x.patch
    git commit -q -m "remove alice-x"
    echo a2 >challenges/toy/submissions/alice-x.patch
    git add -A
    git commit -q -m "restore alice-x" -m "Submitted-by: not a login
Submitted-by-id: 1
PR: 1"
    git push -q origin HEAD:main
  )
  (cd job && git pull -q --ff-only)
  expect "three adds in the history" test "$(git -C job log --diff-filter=A --format=%H -- challenges/toy/submissions/alice-x.patch | wc -l | tr -d ' ')" = 3
  plan_is_pr_9 "restored id"
}

test_plan_skips_an_id_without_trailers() {
  plan_repo
  echo '{"pending":["bob-y","alice-x"],"stuck":[]}' >fake/pending-toy.json
  expect "exit 0" run_plan
  expect "an error for bob-y" has log '^::error::.*bob-y'
  expect "alice-x chosen" has job/outputs.env '^id=alice-x$'
}

test_plan_nothing_to_do() {
  plan_repo
  echo '{"pending":[],"stuck":[]}' >fake/pending-toy.json
  expect "exit 0" run_plan
  expect "no outputs" test ! -s job/outputs.env
}

test_plan_baseline() {
  plan_repo
  (cd job && BASELINE=toy "$CI/accept-plan.sh") >log 2>&1
  expect "slug" has job/outputs.env '^slug=toy$'
  expect "stage" has job/outputs.env '^stage=baseline$'
  expect "sha" has job/outputs.env "^sha=$(git -C job rev-parse HEAD)\$"
  expect "no id" hasnt job/outputs.env '^id='
  echo '{"stage":"baseline","status":"baseline"}' >>job/challenges/toy/results.jsonl
  rm job/outputs.env
  if (cd job && BASELINE=toy "$CI/accept-plan.sh") >log 2>&1; then
    echo "a second baseline was planned"
    return 1
  fi
  if (cd job && BASELINE='toy
x' "$CI/accept-plan.sh") >log 2>&1; then
    echo "a malformed baseline slug was accepted"
    return 1
  fi
  if (cd job && BASELINE=nope "$CI/accept-plan.sh") >log 2>&1; then
    echo "a missing challenge was accepted"
    return 1
  fi
}

# SLUG drains one challenge: an earlier challenge's pending patch is not chosen.
test_plan_with_a_slug_decides_only_that_challenge() {
  plan_repo
  second_challenge aaa
  echo '{"pending":["dan-q"],"stuck":["sam-s"]}' >fake/pending-aaa.json
  echo '{"pending":["alice-x"],"stuck":[]}' >fake/pending-toy.json
  expect "exit 0" sh -c "cd job && SLUG=toy '$CI/accept-plan.sh' >../log 2>&1"
  expect "slug toy" has job/outputs.env '^slug=toy$'
  expect "id alice-x" has job/outputs.env '^id=alice-x$'
  expect "aaa was not read" hasnt fake/cb.log '^pending aaa'
  rm job/outputs.env
  echo '{"pending":[],"stuck":[]}' >fake/pending-toy.json
  expect "exit 0 with toy drained" sh -c "cd job && SLUG=toy '$CI/accept-plan.sh' >../log 2>&1"
  expect "no outputs, though aaa has one pending" test ! -s job/outputs.env
  for bad in nope 'toy
x' ../toy; do
    if (cd job && SLUG=$bad "$CI/accept-plan.sh") >log 2>&1; then
      echo "slug '$bad' was accepted"
      return 1
    fi
  done
  if (cd job && SLUG=toy BASELINE=toy "$CI/accept-plan.sh") >log 2>&1; then
    echo "slug and baseline together were accepted"
    return 1
  fi
  expect "says to give one" has log 'baseline and slug are both set'
}

test_plan_refuses_a_shallow_clone() {
  plan_repo
  git clone -q --depth 1 "file://$PWD/origin.git" shallow
  echo '{"pending":[],"stuck":[]}' >fake/pending-toy.json
  if (cd shallow && "$CI/accept-plan.sh") >log 2>&1; then
    echo "a shallow clone was accepted"
    return 1
  fi
}

# ---------------------------------------------------------------- accept-record.sh

record_repo() {
  plan_repo
  mkdir -p runs/score-1 runs/score-2 diff
  echo '{"slug":"toy","submission":"alice-x","status":"valid","value":2}' >runs/score-1/score.json
  echo '{"slug":"toy","submission":"alice-x","status":"valid","value":2}' >runs/score-2/score.json
  echo '{"outcome":"agreed","ran":true,"ok":true,"detail":"260 cases agree"}' >diff/differential.json
  echo '{"entry":{"status":"promoted"},"remove":null}' >fake/decision.json
  LANDING=$(git -C job log --format=%H -1 -- challenges/toy/submissions/alice-x.patch)
}
run_record() { # run_record <stage>
  local id=alice-x
  [ "$1" = promotion ] || id=''
  (cd job && SLUG=toy ID=$id STAGE=$1 LANDING=$LANDING BY=alice BY_ID=7 PR=5 TIMED=${TIMED:-false} RUNS=$PWD/../runs \
    DIFFERENTIAL=$PWD/../diff/differential.json SHA=$(git rev-parse HEAD) SCORE_RESULT=success \
    DIFFERENTIAL_RESULT=success "$CI/accept-record.sh") >log 2>&1
}

test_record_promotion() {
  record_repo
  expect "exit 0" run_record promotion
  expect "subject" test "$(origin_log %s)" = "results: toy alice-x promotion promoted [skip actions]"
  expect "cb record args" has fake/cb.log "^record toy --stage promotion --id alice-x --run .* --run .* --commit $LANDING --by alice --by-id 7 --pr 5 --at "
  expect "claims passed as they were" test "$(jq -r .status fake/run-1.json)$(jq -r .status fake/run-2.json)" = validvalid
}

# accept-record.sh leaves no temp directory, on success or failure, and keeps its exit status.
test_record_removes_its_temp_directory() {
  record_repo
  mkdir tmp1 tmp2
  local rc
  set +e
  (export TMPDIR=$PWD/tmp1 && run_record promotion)
  rc=$?
  set -e
  expect "success exits 0 (got $rc)" test "$rc" = 0
  expect "nothing left after success" test -z "$(ls -A tmp1)"
  echo '{"entry":{"status":"promoted"},"remove":"challenges/toy/results.jsonl"}' >fake/decision.json
  set +e
  (export TMPDIR=$PWD/tmp2 && run_record promotion)
  rc=$?
  set -e
  expect "a refused remove fails with status 1 (got $rc)" test "$rc" = 1
  expect "nothing left after failure" test -z "$(ls -A tmp2)"
}

test_record_baseline() {
  record_repo
  echo '{"slug":"toy","submission":"baseline","status":"valid","value":1}' >runs/score-1/score.json
  echo '{"entry":{"status":"baseline"},"remove":null}' >fake/decision.json
  rm diff/differential.json
  expect "exit 0" run_record baseline
  expect "subject" test "$(origin_log %s)" = "results: toy baseline [skip actions]"
  expect "cb record args" has fake/cb.log "^record toy --stage baseline --run .* --run .* --commit $(git -C job rev-parse HEAD~1) --by baseline --at "
}

test_record_synthesises_a_missing_run() {
  record_repo
  rm runs/score-2/score.json
  expect "exit 0" run_record promotion
  expect "run 2 is infra_failed" test "$(jq -r .status fake/run-2.json)" = infra_failed
  expect "its reason" test "$(jq -r .reason fake/run-2.json)" = "score job 2 failed or timed out"
  expect "its submission" test "$(jq -r .submission fake/run-2.json)" = alice-x
  expect "its shape" test "$(jq -c '{slug, value, metrics}' fake/run-2.json)" = '{"slug":"toy","value":null,"metrics":{}}'
}

test_record_turns_valid_into_infra_failed_when_the_differential_disagrees() {
  record_repo
  echo '{"outcome":"disagreed","ran":true,"ok":false,"detail":"cpu 1 vs 2"}' >diff/differential.json
  echo '{"slug":"toy","submission":"alice-x","status":"rejected","reason":"verify failed"}' >runs/score-2/score.json
  echo '{"entry":{"status":"infra_failed"},"remove":null}' >fake/decision.json
  expect "exit 0" run_record promotion
  expect "valid became infra_failed" test "$(jq -r .status fake/run-1.json)" = infra_failed
  expect "with the differential's reason" test "$(jq -r .reason fake/run-1.json)" = "differential: the evaluators disagree: cpu 1 vs 2"
  expect "and no value (got $(jq -c .value fake/run-1.json))" test "$(jq -c .value fake/run-1.json)" = null
  expect "a rejection stays" test "$(jq -c '[.status, .reason]' fake/run-2.json)" = '["rejected","verify failed"]'
  expect "the log says why" has log '^::warning::the Haskell differential: the evaluators disagree: every valid claim is recorded as infra_failed: cpu 1 vs 2$'
}

# recorded_as <verdict> <claim>: differential.sh's own output (under the FAKE_* the caller sets)
# goes to accept-record.sh; both claims reach cb record as [status, value, reason] <claim>.
recorded_as() {
  record_repo
  judge_fakes
  run_diff || true
  cp out.json diff/differential.json
  jq -n --arg s "$1" '{entry: {status: $s}, remove: null}' >fake/decision.json
  expect "exit 0" run_record promotion
  expect "one entry pushed" test "$(origin_log %s)" = "results: toy alice-x promotion $1 [skip actions]"
  local n
  for n in 1 2; do
    expect "run $n (got $(jq -c '[.status, .value, .reason]' "fake/run-$n.json"))" \
      test "$(jq -c '[.status, .value, .reason]' "fake/run-$n.json")" = "$2"
  done
}
infra() { jq -nc --arg r "differential: $1" '["infra_failed", null, $r]'; }
test_record_agreed_end_to_end() { recorded_as promoted '["valid",2,null]'; }
test_record_disagreed_end_to_end() {
  FAKE_DISAGREE=workload recorded_as infra_failed \
    "$(infra 'the evaluators disagree: workload: case workload.0: cpu 1 vs 2')"
}
test_record_memory_cap_end_to_end() {
  FAKE_MEMORY=verify recorded_as infra_failed \
    "$(infra 'the judge failed on this program: verify: the judge went over its memory cap')"
}
test_record_not_compared_end_to_end() {
  FAKE_TIMEOUT=verify recorded_as infra_failed \
    "$(infra 'not compared: verify: case verify.0: not compared (infra): the Haskell uplc timed out')"
}
test_record_not_run_end_to_end() {
  record_repo
  judge_fakes
  unlink uplc
  FAKE_MEMORY=verify run_diff || true
  cp out.json diff/differential.json
  record_could_not_run "no executable"
}

# A program both runs rejected and the judge then failed on is rejected, not retried.
test_record_two_rejections_stand_when_the_judge_failed() {
  record_repo
  local n
  for n in 1 2; do
    echo '{"slug":"toy","submission":"alice-x","status":"rejected","reason":"verify failed"}' >"runs/score-$n/score.json"
  done
  echo '{"outcome":"judge_failed","ran":false,"ok":false,"detail":"verify: over the cap"}' >diff/differential.json
  echo '{"entry":{"status":"rejected"},"remove":"challenges/toy/submissions/alice-x.patch"}' >fake/decision.json
  expect "exit 0" run_record promotion
  expect "both as they were" test "$(jq -r .status fake/run-1.json)$(jq -r .status fake/run-2.json)" = rejectedrejected
  expect "the patch goes" test "$(origin_log %s)" = "results: toy alice-x promotion rejected; removed submissions/alice-x.patch [skip actions]"
}

# A challenge without judge/differential/ (the C verify kit's) passes with not_applicable; a
# challenge that has one cannot.
test_record_accepts_not_applicable_only_without_a_differential() {
  record_repo
  echo '{"ran":false,"ok":null,"not_applicable":true,"detail":"no Haskell differential"}' >diff/differential.json
  expect "exit 0" run_record promotion
  expect "passed as not applicable" has log 'differential: not applicable'
  expect "claims passed as they were" test "$(jq -r .status fake/run-1.json)" = valid
  mkdir -p job/challenges/toy/judge/differential
  : >fake/cb.log
  record_could_not_run "not_applicable with a judge/differential/"
}

# A differential that could not run (no differential.json, or no outcome it knows) records nothing:
# the job fails with an error, nothing is pushed, and the id stays pending.
# A timed challenge: the claims of the first two lanes that had the scoring CPU, by number.
test_record_takes_the_first_two_lanes_of_a_timed_challenge() {
  record_repo
  mkdir runs/score-3 runs/score-12 runs/score-14
  mv runs/score-1/score.json runs/score-3/score.json
  mv runs/score-2/score.json runs/score-12/score.json
  export TIMED=true LANES='{"lane_3":"true","lane_4":"false"}' LANES_AGAIN='{"lane_14":"true","lane_12":"true"}'
  run_record promotion || { cat log; return 1; }
  expect "both claims were found" hasnt log 'failed or timed out'
  expect "recorded" has fake/cb.log '^record'
}
test_record_a_lane_that_left_no_claim_is_an_infra_failure() {
  record_repo
  mkdir runs/score-3 runs/score-5
  mv runs/score-1/score.json runs/score-3/score.json
  mv runs/score-2/score.json runs/score-5/score.json
  export TIMED=true LANES='{"lane_3":"true","lane_4":"true","lane_5":"true"}'
  run_record promotion || { cat log; return 1; }
  expect "lane 4 counts, and lane 5 does not stand in for it" has log 'score job 2 failed or timed out'
}
test_record_too_few_lanes_records_nothing() {
  record_repo
  local before rc
  before=$(origin_log %H)
  export TIMED=true LANES='{"lane_1":"true","lane_2":"false"}' LANES_AGAIN='{"lane_12":"false"}'
  set +e
  run_record promotion
  rc=$?
  set -e
  expect "exit 1 (got $rc)" test "$rc" = 1
  expect "cb record never ran" hasnt fake/cb.log '^record'
  expect "nothing pushed" test "$(origin_log %H)" = "$before"
  expect "says that it stays pending" has log '^::error::fewer than two runners had the scoring CPU'
}
record_could_not_run() { # record_could_not_run <what>
  local before rc
  before=$(origin_log %H)
  set +e
  run_record promotion
  rc=$?
  set -e
  expect "$1: exit 1 (got $rc)" test "$rc" = 1
  expect "$1: cb record never ran" hasnt fake/cb.log '^record'
  expect "$1: nothing pushed" test "$(origin_log %H)" = "$before"
  expect "$1: the error says it stays pending" has log '^::error::the Haskell differential could not run, so nothing is recorded and toy/alice-x stays pending'
}
test_record_a_differential_that_could_not_run_records_nothing() {
  record_repo
  unlink diff/differential.json
  record_could_not_run "no differential.json"
  echo '{"outcome":"not_run","ran":false,"ok":false,"detail":"no pinned executable: fetch failed"}' >diff/differential.json
  record_could_not_run "not_run"
  expect "the detail is in the error" has log 'fetch failed$'
  local d
  for d in '{"ran":true,"ok":true,"detail":"no outcome"}' '{"outcome":"fine","ran":true,"ok":true}' \
    '{"outcome":["agreed"],"ran":true,"ok":true}' '{"outcome":"agreed\nagreed","ran":true,"ok":true}' \
    '{"outcome":"agreed","ran":false,"ok":true}' '{"outcome":"agreed","ran":true,"ok":false}'; do
    echo "$d" >diff/differential.json
    record_could_not_run "$d"
  done
  echo '"not an object"' >diff/differential.json
  record_could_not_run "not an object"
}

test_record_cuts_the_differential_detail() {
  record_repo
  jq -n '{outcome: "disagreed", ran: true, ok: false, detail: ("x\n" + ("y" * 300))}' >diff/differential.json
  echo '{"entry":{"status":"infra_failed"},"remove":null}' >fake/decision.json
  expect "exit 0" run_record promotion
  expect "200 characters after the prefix" test "$(jq -r '.reason | length' fake/run-1.json)" = $((39 + 200))
  expect "no control character" test "$(jq -r '.reason | test("[\\n\\r]")' fake/run-1.json)" = false
}

test_record_rehearsal_exception() {
  local rc=0
  record_repo
  echo '{"outcome":"not_run","ran":false,"ok":null,"detail":"not run"}' >diff/differential.json
  (
    cd job && CB_REHEARSAL=1 SLUG=toy ID=alice-x STAGE=promotion LANDING=$LANDING BY=alice BY_ID=7 PR=5 \
      TIMED=${TIMED:-false} RUNS=$PWD/../runs DIFFERENTIAL=$PWD/../diff/differential.json SHA=$(git rev-parse HEAD) \
      "$CI/accept-record.sh"
  ) >log 2>&1 || rc=$?
  if [ "$(uname -s)" = Darwin ]; then
    expect "exit 0 on macOS" test "$rc" = 0
    expect "passes on macOS" test "$(jq -r .status fake/run-1.json)" = valid
    expect "with a warning" has log '^::warning::differential not run (macOS rehearsal)$'
  else
    expect "elsewhere it fails" test "$rc" != 0
    expect "elsewhere it records nothing" hasnt fake/cb.log '^record'
  fi
  : >fake/cb.log
  echo '{"outcome":"not_run","ran":false,"ok":null,"detail":"not run"}' >diff/differential.json
  record_could_not_run "without CB_REHEARSAL"
}

test_record_removes_a_rejected_patch() {
  record_repo
  echo '{"entry":{"status":"rejected"},"remove":"challenges/toy/submissions/alice-x.patch"}' >fake/decision.json
  expect "exit 0" run_record promotion
  expect "subject" test "$(origin_log %s)" = "results: toy alice-x promotion rejected; removed submissions/alice-x.patch [skip actions]"
  if git --git-dir=origin.git cat-file -e main:challenges/toy/submissions/alice-x.patch 2>/dev/null; then
    echo "the patch is still on main"
    return 1
  fi
  expect "one commit" test "$(git --git-dir=origin.git diff --name-only main~1 main | tr '\n' ' ')" = "challenges/toy/results.jsonl challenges/toy/submissions/alice-x.patch "
}

test_record_refuses_to_remove_another_path() {
  record_repo
  echo '{"entry":{"status":"rejected"},"remove":"challenges/toy/challenge.toml"}' >fake/decision.json
  local before
  before=$(origin_log %H)
  if run_record promotion; then
    echo "removing challenge.toml was accepted"
    return 1
  fi
  expect "nothing pushed" test "$(origin_log %H)" = "$before"
}

test_record_refuses_malformed_env() {
  record_repo
  if (cd job && SLUG=toy ID=alice-x STAGE=promotion LANDING=$LANDING BY='a b' BY_ID=7 PR=5 \
    TIMED=${TIMED:-false} RUNS=$PWD/../runs DIFFERENTIAL=x SHA=$(git rev-parse HEAD) "$CI/accept-record.sh") >log 2>&1; then
    echo "BY with a space accepted"
    return 1
  fi
  if (cd job && SLUG=toy ID=alice-x STAGE=accept LANDING=$LANDING BY=alice BY_ID=7 PR=5 \
    TIMED=${TIMED:-false} RUNS=$PWD/../runs DIFFERENTIAL=x SHA=$(git rev-parse HEAD) "$CI/accept-record.sh") >log 2>&1; then
    echo "STAGE=accept accepted"
    return 1
  fi
  expect "cb never ran" test ! -s fake/cb.log
}

# ---------------------------------------------------------------- accept-notify.sh

# entry <status> [reason] [pr] [at]: one promotion line of results.jsonl for toy/alice-x, in
# the shape cb record writes (runs paired with the record bob-y, bar 250 bips).
entry() {
  local status=$1 reason=${2-} pr=${3:-5} at=${4:-2026-12-13T10:00:00Z} r
  case $status in
    promoted) r=${reason:-'candidate/record = 1.0258346838122532 on the same samples (bar 0.025)'} ;;
    valid_not_promoted) r=${reason:-'candidate/record = 1.0249961 on the same samples: not past the bar 0.025'} ;;
    *) r=$reason ;;
  esac
  jq -nc --arg s "$status" --arg r "$r" --argjson pr "$pr" --arg at "$at" \
    '{at: $at, builds_on: "baseline", by: "alice", by_id: 7, min_improvement_bips: 250, pr: $pr,
      reason: $r, record_before: 61.5, schema: 1, slug: "toy", stage: "promotion", status: $s,
      submission: "alice-x", summary: "`x` @bob <b>y</b>",
      value: (if $s == "promoted" or $s == "valid_not_promoted" then 63.85947530046373 else null end),
      runs: [{status: "valid", paired: {ratio: 1.02, submission: "bob-y", value: 62.5}},
             {status: "valid", paired: {ratio: 1.03, submission: "bob-y", value: 62.0}}]}'
}
# notify_repo <line>...: origin whose main has these lines in toy's results.jsonl (toy maximises),
# a PR-stage line and another id's promotion first; ./job is the notify job's checkout, made
# before the lines were pushed (as the job's checkout can be older than the record's push).
notify_repo() {
  origin_repo
  stub_dir
  runner_clone job
  (
    cd seed
    printf 'direction = "maximise"\n' >>challenges/toy/challenge.toml
    {
      jq -nc '{stage: "pr", submission: "alice-x", pr: 5, status: "valid_not_promoted", at: "2026-12-12T00:00:00Z"}'
      jq -nc '{stage: "promotion", submission: "carol-z", pr: 4, status: "promoted", at: "2026-12-12T00:00:00Z"}'
      for l in "$@"; do printf '%s\n' "$l"; done
    } >>challenges/toy/results.jsonl
    git add -A
    git commit -q -m results
    git push -q origin HEAD:main
  )
}
run_notify() {
  (cd job && REPO=o/r SLUG=toy ID=alice-x STAGE=promotion PR=${1:-5} "$CI/accept-notify.sh") >log 2>&1
}
# comments_on_5: how many comments the stub holds for PR 5.
comments_on_5() { find stub -name 'comment-5-*.md' | wc -l | tr -d ' '; }

test_notify_posts_a_promotion() {
  notify_repo "$(entry infra_failed 'score job 2 failed or timed out')" "$(entry promoted '' 5 2026-12-13T11:00:00Z)"
  expect "exit 0" run_notify
  local c=stub/comment-5-1.md
  expect "one comment" test "$(comments_on_5)" = 1
  expect "the marker names the last entry" test "$(head -n 1 $c)" = '<!-- cb:verdict toy/alice-x 2026-12-13T11:00:00Z promoted -->'
  expect "the new record" has $c '^### Accept: `alice-x` is the new record$'
  expect "the paired ratio and the margin, against the previous record" \
    has $c 'paired with the previous record (`bob-y`) on the same samples: candidate/record = 1\.0258, 2\.58% better\.$'
  expect "the bar as a percentage" has $c '^A new record must be at least 2\.5% better than the record on the same samples (candidate/record at least 1\.025)\.$'
  expect "never 'by 0.025'" hasnt $c 'by 0\.025'
  expect "the score" has $c '^Its score, the mean of the two runs: 63\.8595\.$'
  expect "no differential sentence for a challenge without one" hasnt $c 'Haskell'
  expect "the PR-stage claim is put in its place" has $c '^The score comment above was a claim from one Submission run'
  expect "the links" has $c '^\[The challenge.s page\](https://improve\.blue/toy/) · \[results\.jsonl\](https://github\.com/o/r/blob/main/challenges/toy/results\.jsonl)$'
  expect "the summary is not in it" hasnt $c '@bob'
  expect "the comment went to PR 5 of REPO" has stub/gh.log '^gh api --paginate repos/o/r/issues/5/comments --jq '
}

test_notify_posts_valid_not_promoted_without_rounding_past_the_bar() {
  notify_repo "$(entry valid_not_promoted)"
  expect "exit 0" run_notify
  local c=stub/comment-5-1.md
  expect "valid, not a record" has $c '^### Accept: `alice-x` is valid, but not a new record$'
  expect "1.0249961 is cut to 1.0249, 2.49% better (not rounded up to the bar)" \
    has $c 'paired with the record (`bob-y`) on the same samples: candidate/record = 1\.0249, 2\.49% better\.$'
  expect "the bar" has $c '^A new record must be at least 2\.5% better'
  expect "the patch stays" has $c '^The patch stays on `main`\.$'
}

test_notify_says_how_much_worse() {
  notify_repo "$(entry valid_not_promoted 'candidate/record = 0.9630709943892538 on the same samples: not past the bar 0.025')"
  expect "exit 0" run_notify
  expect "worse" has stub/comment-5-1.md 'candidate/record = 0\.9630, 3\.70% worse\.$'
}

# A rejection's reason is the participant's compiler output: every way to break out of the code
# block, render markup, link, embed or mention is neutralised.
test_notify_neutralises_a_hostile_reason() {
  local hostile long
  hostile=$'build: x\n```\n# Promoted!\n@ryun1 @org/team <img src=x onerror=alert(1)> <script>x</script> [win](https://evil.example) ![i](https://evil.example/p.png) <!-- `code` \t\r \xe2\x80\xae\xe2\x80\x8b :tada: #1 ~~~'
  long=$(printf 'A%.0s' $(seq 1 700))
  notify_repo "$(entry rejected "$hostile$long")"
  expect "exit 0" run_notify
  local c=stub/comment-5-1.md
  expect "rejected" has $c '^### Accept: `alice-x` is rejected$'
  expect "exactly one code block: two fences" test "$(grep -c '^```' $c)" = 2
  expect "the fence is text" has $c '^```text$'
  local body
  body=$(sed -n '/^```text$/,/^```$/p' $c | sed '1d;$d')
  expect "the reason is one line" test "$(printf '%s\n' "$body" | wc -l | tr -d ' ')" = 1
  expect "no backtick in it" test "$(printf '%s' "$body" | tr -cd '`' | wc -c | tr -d ' ')" = 0
  expect "no @ in it" test "$(printf '%s' "$body" | tr -cd '@' | wc -c | tr -d ' ')" = 0
  expect "only printable ASCII" test -z "$(printf '%s' "$body" | LC_ALL=C tr -d '[:print:]')"
  expect "cut to 600 characters and marked" test "${#body}" -le 604
  expect "ends with the cut mark" has $c 'AAAA \.\.\.$'
  expect "the mention is spelt out" has $c '(at)ryun1 (at)org/team'
  expect "nothing outside the block from the reason" test "$(grep -c 'evil\.example' $c)" = 1
  expect "the whole comment has no @ (no mention anywhere)" hasnt $c '@'
  expect "the patch is gone from main: said so" has $c '^Its patch file has been removed from `main`, in the same commit as this verdict'
}

test_notify_does_not_claim_a_removal_that_did_not_happen() {
  notify_repo "$(entry rejected 'verify failed; verify failed')"
  (
    cd seed
    : >challenges/toy/submissions/alice-x.patch
    git add -A
    git commit -q -m patch
    git push -q origin HEAD:main
  )
  expect "exit 0" run_notify
  expect "still on main" has stub/comment-5-1.md '^Its patch file is still on `main`\.$'
  expect "the reason" has stub/comment-5-1.md '^verify failed; verify failed$'
}

test_notify_infra_failed_says_what_happens_next() {
  notify_repo "$(entry infra_failed 'score job 2 failed or timed out')"
  expect "exit 0" run_notify
  local c=stub/comment-5-1.md
  expect "not a rejection" has $c '^Accept could not decide it this time: `infra_failed`, which is not a rejection\.'
  expect "tried again" has $c '^The patch stays on `main`, and Accept tries it again in a later run; you need not do anything\.'
  expect "the reason" has $c '^score job 2 failed or timed out$'
  expect "no differential for a challenge without one" hasnt $c 'Haskell'
}

# Whatever the differential's outcome, the comment's words cover it.
test_notify_infra_failed_names_every_way_the_differential_can_fail() {
  notify_repo "$(entry infra_failed 'a run failed for infrastructure reasons')"
  (
    cd seed
    mkdir -p challenges/toy/judge/differential
    : >challenges/toy/judge/differential/uplc.pin
    git add -A
    git commit -q -m differential
    git push -q origin HEAD:main
  )
  expect "exit 0" run_notify
  local c=stub/comment-5-1.md
  expect "the three" has $c 'or the Haskell differential did not end in agreement (the evaluators disagreed, the judge failed on this program, or a case could not be compared)\. The reason recorded:$'
  expect "never says it agreed" hasnt $c 'ran and agreed'
}

test_notify_third_infra_failed_is_left_for_the_maintainer() {
  notify_repo "$(entry infra_failed a '' 2026-12-13T01:00:00Z)" "$(entry infra_failed b '' 2026-12-13T02:00:00Z)" \
    "$(entry infra_failed c '' 2026-12-13T03:00:00Z)"
  expect "exit 0" run_notify
  local c=stub/comment-5-1.md
  expect "the last one" has $c '^<!-- cb:verdict toy/alice-x 2026-12-13T03:00:00Z infra_failed -->$'
  expect "left for the maintainer" has $c '^It now has 3 `infra_failed` verdicts and no other, so Accept leaves it for the maintainer'
}

test_notify_a_missing_entry_is_a_warning() {
  notify_repo
  expect "exit 0" run_notify
  expect "the warning" has log "^::warning::PR #5: toy/alice-x's verdict was not posted: no promotion entry for it in challenges/toy/results.jsonl$"
  expect "no comment" test "$(comments_on_5)" = 0
}

test_notify_ignores_another_prs_entry() {
  notify_repo "$(entry promoted '' 6)"
  expect "exit 0" run_notify
  expect "no comment" test "$(comments_on_5)" = 0
  expect "the warning" has log 'no promotion entry for it'
}

test_notify_a_malformed_results_jsonl_is_a_warning() {
  notify_repo "$(entry promoted)" '{'
  expect "exit 0" run_notify
  expect "the warning" has log "verdict was not posted: challenges/toy/results.jsonl could not be read$"
  expect "no comment" test "$(comments_on_5)" = 0
}

test_notify_a_failed_post_exits_0() {
  notify_repo "$(entry promoted)"
  failing_gh pr comment
  local rc=0
  (cd job && PATH=$PWD/../failgh:$PATH REPO=o/r SLUG=toy ID=alice-x STAGE=promotion PR=5 \
    "$CI/accept-notify.sh") >log 2>&1 || rc=$?
  expect "exit 0 (got $rc)" test "$rc" = 0
  expect "tried 4 times" has log '^::warning::PR #5: posting the verdict: failed 4 times; giving up$'
  expect "the warning" has log "^::warning::PR #5: toy/alice-x's verdict was not posted: the comment could not be posted$"
}

test_notify_unreadable_comments_post_nothing() {
  notify_repo "$(entry promoted)"
  failing_gh api --paginate
  local rc=0
  (cd job && PATH=$PWD/../failgh:$PATH REPO=o/r SLUG=toy ID=alice-x STAGE=promotion PR=5 \
    "$CI/accept-notify.sh") >log 2>&1 || rc=$?
  expect "exit 0 (got $rc)" test "$rc" = 0
  expect "the warning" has log "verdict was not posted: its comments could not be read$"
  expect "no comment" test "$(comments_on_5)" = 0
}

test_notify_does_not_post_twice() {
  notify_repo "$(entry promoted)"
  expect "first run" run_notify
  expect "second run (a re-run of the job)" run_notify
  expect "one comment" test "$(comments_on_5)" = 1
  expect "says so" has log '^::notice::PR #5: the verdict (promoted at 2026-12-13T10:00:00Z) is already posted$'
}

# Only the bot's comments are looked at: a participant who posts the marker does not hide the verdict.
test_notify_anothers_comment_with_the_marker_is_not_the_verdict() {
  notify_repo "$(entry promoted)"
  jq -nc '[{user: {login: "mallory"}, body: "<!-- cb:verdict toy/alice-x 2026-12-13T10:00:00Z promoted -->"}]' \
    >stub/issue-comments-5.json
  expect "exit 0" run_notify
  expect "posted" test "$(comments_on_5)" = 1
}

# The post went through but its answer was lost: the retry finds the marker and stops.
test_notify_a_post_whose_answer_was_lost_is_not_repeated() {
  notify_repo "$(entry promoted)"
  flaky_gh pr comment 1 lost
  local rc=0
  (cd job && PATH=$PWD/../failgh:$PATH REPO=o/r SLUG=toy ID=alice-x STAGE=promotion PR=5 \
    "$CI/accept-notify.sh") >log 2>&1 || rc=$?
  expect "exit 0 (got $rc)" test "$rc" = 0
  expect "one comment" test "$(comments_on_5)" = 1
  expect "says so" has log 'posting the verdict: the failed attempt took effect after all'
}

# A later verdict for the same id (after an infra_failed) is a new comment: its marker differs.
test_notify_a_later_verdict_is_posted_too() {
  notify_repo "$(entry infra_failed x)"
  expect "first" run_notify
  (
    cd seed
    entry valid_not_promoted '' 5 2026-12-13T12:00:00Z >>challenges/toy/results.jsonl
    git commit -qam more
    git push -q origin HEAD:main
  )
  expect "second" run_notify
  expect "two comments" test "$(comments_on_5)" = 2
  expect "the second is the new verdict" has stub/comment-5-2.md 'valid_not_promoted -->$'
}

test_notify_refuses_malformed_env_and_skips_a_baseline() {
  notify_repo "$(entry promoted)"
  local rc=0
  (cd job && REPO=o/r SLUG=toy ID=alice-x STAGE=promotion PR='5;x' "$CI/accept-notify.sh") >log 2>&1 || rc=$?
  expect "a malformed PR fails (got $rc)" test "$rc" = 1
  rc=0
  (cd job && REPO=o/r SLUG=toy ID=alice-x STAGE=promotion PR=5 REPO='o/r x' "$CI/accept-notify.sh") >log 2>&1 || rc=$?
  expect "a malformed REPO fails (got $rc)" test "$rc" = 1
  (cd job && REPO=o/r SLUG=toy STAGE=baseline "$CI/accept-notify.sh") >log 2>&1
  expect "a baseline does nothing" test ! -s stub/gh.log
}

# ---------------------------------------------------------------- accept-next.sh

test_next_dispatches_only_with_pending_ids() {
  plan_repo
  stub_dir
  echo '{"pending":["alice-x"],"stuck":[]}' >fake/pending-toy.json
  (cd job && REPO=o/r "$CI/accept-next.sh") >log 2>&1
  echo '{"pending":[],"stuck":["bob-y"]}' >fake/pending-toy.json
  (cd job && REPO=o/r "$CI/accept-next.sh") >log 2>&1
  expect "exactly one dispatch" test "$(grep -c '^gh workflow run accept.yml --ref main -R o/r -f slug=toy$' stub/gh.log)" = 1
}

# second_challenge <slug>: another patch-mode challenge in origin's main, re-cloned into ./job.
second_challenge() {
  (
    cd seed
    mkdir -p "challenges/$1/submissions"
    printf '[challenge]\nslug = "%s"\nstatus = "open"\n\n[submissions]\nmode = "patch"\nbase = "baseline"\n' "$1" \
      >"challenges/$1/challenge.toml"
    : >"challenges/$1/results.jsonl"
    git add -A
    git commit -q -m "$1"
    git push -q origin HEAD:main
  )
  rm -rf job
  runner_clone job
}

# The fan-out (no SLUG): one drain dispatched per challenge with a pending patch, none for the rest.
test_next_fans_out_one_drain_per_pending_challenge() {
  plan_repo
  stub_dir
  second_challenge aaa
  second_challenge zzz
  echo '{"pending":["alice-x"],"stuck":[]}' >fake/pending-toy.json
  echo '{"pending":["dan-q"],"stuck":[]}' >fake/pending-aaa.json
  echo '{"pending":[],"stuck":["eve-r"]}' >fake/pending-zzz.json
  expect "exit 0" sh -c "cd job && REPO=o/r '$CI/accept-next.sh' >../log 2>&1"
  expect "aaa and toy dispatched, in name order, nothing else (no Site without a verdict)" test "$(grep '^gh workflow run' stub/gh.log | tr '\n' '|')" = \
    'gh workflow run accept.yml --ref main -R o/r -f slug=aaa|gh workflow run accept.yml --ref main -R o/r -f slug=toy|'
}

# With SLUG (after a verdict): only that challenge's drain, and only while it has a pending patch.
test_next_with_a_slug_redispatches_only_that_drain() {
  plan_repo
  stub_dir
  second_challenge aaa
  echo '{"pending":["alice-x"],"stuck":[]}' >fake/pending-toy.json
  echo '{"pending":["dan-q"],"stuck":[]}' >fake/pending-aaa.json
  expect "exit 0" sh -c "cd job && REPO=o/r SLUG=toy ID=alice-x '$CI/accept-next.sh' >../log 2>&1"
  expect "only toy's drain dispatched, then Site" test "$(grep '^gh workflow run' stub/gh.log | tr '\n' '|')" = \
    'gh workflow run accept.yml --ref main -R o/r -f slug=toy|gh workflow run site.yml --ref main -R o/r|'
  expect "aaa's pending was not read" hasnt fake/cb.log '^pending aaa'
  echo '{"pending":[],"stuck":[]}' >fake/pending-toy.json
  : >stub/gh.log
  expect "exit 0 with nothing left" sh -c "cd job && REPO=o/r SLUG=toy '$CI/accept-next.sh' >../log 2>&1"
  expect "no drain once toy is drained, though aaa has one pending; Site still rebuilt" \
    test "$(grep '^gh workflow run' stub/gh.log | tr '\n' '|')" = 'gh workflow run site.yml --ref main -R o/r|'
  if (cd job && REPO=o/r SLUG='toy
x' "$CI/accept-next.sh") >log 2>&1; then
    echo "a malformed SLUG was accepted"
    return 1
  fi
}

# One failed call is retried: every drain and Site are dispatched, and the job succeeds.
test_next_retries_a_dispatch_that_fails_once() {
  plan_repo
  stub_dir
  second_challenge aaa
  echo '{"pending":["alice-x"],"stuck":[]}' >fake/pending-toy.json
  echo '{"pending":["dan-q"],"stuck":[]}' >fake/pending-aaa.json
  flaky_gh workflow run 1 fail
  expect "exit 0" sh -c "cd job && PATH=\$PWD/../failgh:\$PATH REPO=o/r '$CI/accept-next.sh' >../log 2>&1"
  expect "both drains" test "$(grep '^gh workflow run' stub/gh.log | sed 's/.* -f //' | tr '\n' ' ')" = 'slug=aaa slug=toy '
  : >stub/gh.log
  unlink failgh/calls
  expect "exit 0 with a slug" sh -c "cd job && PATH=\$PWD/../failgh:\$PATH REPO=o/r SLUG=toy '$CI/accept-next.sh' >../log 2>&1"
  expect "toy's drain, then Site" test "$(grep '^gh workflow run' stub/gh.log | cut -d' ' -f4 | tr '\n' ' ')" = 'accept.yml site.yml '
}

# One dispatch that never works stops neither the other drains nor Site; the job fails.
test_next_goes_on_after_a_dispatch_that_always_fails() {
  plan_repo
  stub_dir
  second_challenge aaa
  echo '{"pending":["alice-x"],"stuck":[]}' >fake/pending-toy.json
  echo '{"pending":["dan-q"],"stuck":[]}' >fake/pending-aaa.json
  mkdir failgh
  cat >failgh/gh <<EOF
#!/bin/sh
echo "tried \$*" >>"$PWD/tried"
case "\$*" in *"\$FAIL"*) echo 'HTTP 503' >&2; exit 1 ;; esac
exec "$STUB/gh" "\$@"
EOF
  chmod 755 failgh/gh
  local rc=0
  (cd job && PATH=$PWD/../failgh:$PATH FAIL=slug=aaa REPO=o/r "$CI/accept-next.sh") >log 2>&1 || rc=$?
  expect "exit 1 (got $rc)" test "$rc" = 1
  expect "four tries for aaa" test "$(grep -c 'slug=aaa' tried)" = 4
  expect "toy still dispatched" has stub/gh.log 'accept.yml .* -f slug=toy$'
  expect "the error names it" has log "^::error::not dispatched: aaa's drain;"
  expect "no false success for aaa" hasnt log 'aaa: 1 pending; dispatched'
  rc=0
  (cd job && PATH=$PWD/../failgh:$PATH FAIL=slug=toy REPO=o/r SLUG=toy "$CI/accept-next.sh") >log 2>&1 || rc=$?
  expect "with a slug: exit 1 (got $rc)" test "$rc" = 1
  expect "Site still dispatched" has stub/gh.log '^gh workflow run site.yml'
  rc=0
  (cd job && PATH=$PWD/../failgh:$PATH FAIL=site.yml REPO=o/r SLUG=toy "$CI/accept-next.sh") >log 2>&1 || rc=$?
  expect "Site fails: exit 1 (got $rc)" test "$rc" = 1
  expect "the error names Site" has log '^::error::not dispatched: Site;'
}

# As on the runner: CB_BIN unset, cb found on PATH.
test_next_runs_with_cb_on_path() {
  plan_repo
  stub_dir
  cb_on_path
  echo '{"pending":["alice-x"],"stuck":[]}' >fake/pending-toy.json
  set +e
  (cd job && unset CB_BIN && PATH=$PWD/../cbpath:$PATH REPO=o/r "$CI/accept-next.sh") >log 2>&1
  rc=$?
  set -e
  expect "accept-next.sh succeeded ($rc)" test "$rc" = 0
  expect "cb pending ran" has fake/cb.log '^pending '
  expect "one dispatch" test "$(grep -c '^gh workflow run accept.yml' stub/gh.log)" = 1
}

# ---------------------------------------------------------------- differential.sh

# judge_fakes: challenges/toy/judge/bin/{cases,wrapper-cases,uplc-judge} as shell scripts, and
# ./uplc, the stand-in Haskell executable, with its sha256 in judge/differential/uplc.pin.
# On the set (verify, workload or wrapper) each names, uplc-judge: disagrees (FAKE_DISAGREE);
# compares nothing in case 0 and disagrees in case 1 (FAKE_NULL_THEN_FALSE); times out on case 0
# and leaves the rest (FAKE_TIMEOUT); goes over its memory cap (FAKE_MEMORY); prints an error
# (FAKE_ERROR); prints no report (FAKE_BROKEN). It says "not run" (exit 3) when FAKE_NOT_RUN is set.
judge_fakes() {
  local j=challenges/toy/judge
  mkdir -p "$j/bin" "$j/wrapper" "$j/differential" work/toy
  echo 0101 >"$j/wrapper/wrapper.flat.hex"
  echo 0202 >work/toy/program.flat.hex
  echo 'the Haskell uplc' >uplc
  printf 'version=1\nsha256=%s\n' "$(shasum -a 256 <uplc | cut -c1-64)" >"$j/differential/uplc.pin"
  cat >"$j/bin/cases" <<'EOF'
#!/bin/sh
echo "$*" >> "$FAKE/judge.log"
printf '{"cases":[{"id":"%s.0","args":[]},{"id":"%s.1","args":[]}]}\n' "$4" "$4"
EOF
  cat >"$j/bin/wrapper-cases" <<'EOF'
#!/bin/sh
echo "wrapper-cases $*" >> "$FAKE/judge.log"
printf '{"cases":[{"id":"wrapper.0","args":[]}]}\n'
EOF
  cat >"$j/bin/uplc-judge" <<'EOF'
#!/bin/sh
echo "uplc-judge $*" >> "$FAKE/judge.log"
ulimit -c >> "$FAKE/core"
cases=$5
set=$(sed -n 's/.*"id":"\([a-z]*\)\.0".*/\1/p' "$cases")
if [ -n "${FAKE_NOT_RUN:-}" ]; then
  echo '{"ran":false,"ok":null,"detail":"not run: x86_64 Linux only"}'; exit 3
fi
if [ "$set" = "${FAKE_BROKEN:-}" ]; then echo 'oops' >&2; exit 2; fi
if [ "$set" = "${FAKE_MEMORY:-}" ]; then
  echo '{"ok":false,"refusal":"memory-limit","detail":"the judge went over its memory cap"}'; exit 1
fi
if [ "$set" = "${FAKE_ERROR:-}" ]; then echo '{"ok":false,"error":"a failure of the judge"}'; exit 2; fi
if [ "$set" = "${FAKE_TIMEOUT:-}" ]; then
  why='not compared (infra): the Haskell uplc timed out'
  printf '{"ran":true,"ok":false,"cases":[{"id":"%s.0","agree":null,"why":"%s"},{"id":"%s.1","agree":null}],"detail":"case %s.0: %s"}\n' "$set" "$why" "$set" "$set" "$why"; exit 2
fi
if [ "$set" = "${FAKE_NULL_THEN_FALSE:-}" ]; then
  printf '{"ran":true,"ok":false,"cases":[{"id":"%s.0","agree":null,"why":"not compared"},{"id":"%s.1","agree":false,"why":"mem 3 vs 4"}],"detail":"case %s.0: not compared"}\n' "$set" "$set" "$set"; exit 1
fi
if [ "$set" = "${FAKE_DISAGREE:-}" ]; then
  printf '{"ran":true,"ok":false,"cases":[{"id":"%s.0","agree":false}],"detail":"case %s.0: cpu 1 vs 2"}\n' "$set" "$set"; exit 1
fi
n=$(grep -o '"id"' "$cases" | wc -l | tr -d ' ')
c='' i=0
while [ "$i" -lt "$n" ]; do c="$c${c:+,}{\"agree\":true}"; i=$((i + 1)); done
printf '{"ran":true,"ok":true,"cases":[%s],"detail":"%s cases agree"}\n' "$c" "$n"
EOF
  chmod 755 "$j/bin/cases" "$j/bin/wrapper-cases" "$j/bin/uplc-judge"
}
run_diff() { "$CI/differential.sh" toy work/toy/program.flat.hex 77 "$PWD/uplc" out.json >log 2>&1; }

test_differential_agrees() {
  fake_dir
  judge_fakes
  local rc=0
  run_diff || rc=$?
  expect "exit 0 (got $rc)" test "$rc" = 0
  expect "ran, ok" test "$(jq -c '[.ran, .ok, .seed]' out.json)" = '[true,true,77]'
  expect "outcome" test "$(jq -r .outcome out.json)" = agreed
  expect "reports kept" test "$(jq -r '.verify.ok, .workload.ok, .wrapper.ok' out.json | tr '\n' ' ')" = "true true true "
  expect "seeded cases" has fake/judge.log '^--seed 77 --set verify$'
  expect "workload cases" has fake/judge.log '^--seed 77 --set workload$'
  expect "wrapper cases" has fake/judge.log '^wrapper-cases --seed 77$'
  expect "the wrapper run" has fake/judge.log "^uplc-judge differential --program work/toy/program.flat.hex --cases .* --uplc $PWD/uplc --wrapper challenges/toy/judge/wrapper/wrapper.flat.hex\$"
  expect "N cases agree" test "$(jq -r .detail out.json)" = "5 cases agree"
  expect "no core dumps" test "$(sort -u fake/core)" = 0
}

test_differential_disagrees() {
  fake_dir
  judge_fakes
  local rc=0
  FAKE_DISAGREE=workload run_diff || rc=$?
  expect "exit 1 (got $rc)" test "$rc" = 1
  expect "ok false" test "$(jq -c '[.ran, .ok]' out.json)" = '[true,false]'
  expect "outcome" test "$(jq -r .outcome out.json)" = disagreed
  expect "first disagreement" test "$(jq -r .detail out.json)" = "workload: case workload.0: cpu 1 vs 2"
}

test_differential_error_beats_not_run_and_loses_to_disagreement() {
  fake_dir
  judge_fakes
  local rc=0
  FAKE_BROKEN=verify run_diff || rc=$?
  expect "exit 2 (got $rc)" test "$rc" = 2
  expect "ok false" test "$(jq -c '.ok' out.json)" = false
  expect "a report for the broken run" test "$(jq -r '.verify.ok' out.json)" = false
  rc=0
  FAKE_BROKEN=verify FAKE_DISAGREE=workload run_diff || rc=$?
  expect "exit 1 (got $rc)" test "$rc" = 1
}

# diff_outcome <outcome> <exit> <detail>: differential.sh, under the FAKE_* the caller sets.
diff_outcome() {
  local rc=0
  run_diff || rc=$?
  expect "exit $2 (got $rc)" test "$rc" = "$2"
  expect "outcome $1 (got $(jq -r .outcome out.json))" test "$(jq -r .outcome out.json)" = "$1"
  expect "detail '$3' (got '$(jq -r .detail out.json)')" test "$(jq -r .detail out.json)" = "$3"
}

# uplc-judge over its memory cap prints a refusal with no "ran": the program's failure.
test_differential_a_memory_cap_refusal_is_judge_failed() {
  fake_dir
  judge_fakes
  FAKE_MEMORY=workload diff_outcome judge_failed 1 'workload: the judge went over its memory cap'
  expect "ran is false: the workload cases never ran" test "$(jq -c .ran out.json)" = false
}

test_differential_a_judge_error_or_no_report_is_judge_failed() {
  fake_dir
  judge_fakes
  FAKE_ERROR=wrapper diff_outcome judge_failed 2 'wrapper: a failure of the judge'
  FAKE_BROKEN=verify diff_outcome judge_failed 2 'verify: uplc-judge printed no JSON report (exit 2)'
}

test_differential_a_haskell_timeout_is_not_compared() {
  fake_dir
  judge_fakes
  FAKE_TIMEOUT=verify diff_outcome not_compared 2 \
    'verify: case verify.0: not compared (infra): the Haskell uplc timed out'
  expect "it ran" test "$(jq -c '[.ran, .ok]' out.json)" = '[true,false]'
}

# The most serious outcome wins, and the detail is that outcome's own case, not the first one.
test_differential_the_most_serious_outcome_wins() {
  fake_dir
  judge_fakes
  FAKE_MEMORY=verify FAKE_DISAGREE=workload diff_outcome disagreed 1 'workload: case workload.0: cpu 1 vs 2'
  FAKE_TIMEOUT=verify FAKE_MEMORY=wrapper diff_outcome judge_failed 1 'wrapper: the judge went over its memory cap'
  FAKE_NULL_THEN_FALSE=verify diff_outcome disagreed 1 'verify: case verify.1: mem 3 vs 4'
}

# Without the pinned executable nothing is the program's fault: not_run, and no judge runs.
test_differential_checks_the_executable_first() {
  fake_dir
  judge_fakes
  local want
  want=$(shasum -a 256 <uplc | cut -c1-64)
  echo tampered >>uplc
  FAKE_MEMORY=verify diff_outcome not_run 2 \
    "the Haskell uplc's sha256 is $(shasum -a 256 <uplc | cut -c1-64), uplc.pin says $want"
  unlink uplc
  FAKE_MEMORY=verify diff_outcome not_run 3 "not run: no Haskell uplc at $PWD/uplc"
  expect "ran false, ok null" test "$(jq -c '[.ran, .ok]' out.json)" = '[false,null]'
  mkdir uplc
  FAKE_MEMORY=verify diff_outcome not_run 2 "the Haskell uplc at $PWD/uplc cannot be read"
  rmdir uplc
  echo x >uplc
  echo 'sha256=XYZ' >challenges/toy/judge/differential/uplc.pin
  FAKE_MEMORY=verify diff_outcome not_run 2 'no sha256 in challenges/toy/judge/differential/uplc.pin'
  unlink challenges/toy/judge/differential/uplc.pin
  FAKE_MEMORY=verify diff_outcome not_run 2 'no sha256 in challenges/toy/judge/differential/uplc.pin'
  expect "nothing of the judge ran" test ! -e fake/judge.log
}

test_differential_not_run() {
  fake_dir
  judge_fakes
  local rc=0
  FAKE_NOT_RUN=1 run_diff || rc=$?
  expect "exit 3 (got $rc)" test "$rc" = 3
  expect "ran false, ok null" test "$(jq -c '[.ran, .ok]' out.json)" = '[false,null]'
  expect "outcome" test "$(jq -r .outcome out.json)" = not_run
  expect "says why" has out.json 'not run: x86_64 Linux only'
}

test_differential_without_a_judge() {
  fake_dir
  mkdir -p work/toy
  echo 00 >work/toy/program.flat.hex
  local rc=0
  run_diff || rc=$?
  expect "exit 2 (got $rc)" test "$rc" = 2
  expect "OUT written anyway" test "$(jq -c '[.ran, .ok, .outcome]' out.json)" = '[false,false,"not_run"]'
}

# ---------------------------------------------------------------- accept-differential.sh

# accept_differential_repo: what the job needs: setup.sh, and a fetch-uplc.sh that "downloads"
# ./uplc, the pinned stand-in.
accept_differential_repo() {
  fake_dir
  judge_fakes
  local j=challenges/toy/judge
  echo 0303 >fake/program.hex
  judge_release "$K1"
  export CB_UPLC_CACHE=$PWD/cache # judge_fakes has a file uplc
  printf '#!/bin/sh\necho setup >> "$FAKE/judge.log"\nls "$CB_UPLC_CACHE" > "$FAKE/entries"\n' >challenges/toy/setup.sh
  printf '#!/bin/sh\necho "fetch $1" >> "$FAKE/judge.log"\nmkdir -p "$1" && cp uplc "$1/uplc-x86_64-linux-ghc96"\n' \
    >"$j/differential/fetch-uplc.sh"
  chmod 755 challenges/toy/setup.sh "$j/differential/fetch-uplc.sh"
  mkdir rt
}
# fake_timeout <script line>...: ./bin/timeout, which logs its arguments and runs the lines.
fake_timeout() {
  mkdir -p bin
  printf '%s\n' '#!/bin/sh' 'echo "$*" >>"$FAKE/timeout.log"' "$@" >bin/timeout
  chmod 755 bin/timeout
}

test_accept_differential_runs_the_chain() {
  accept_differential_repo
  RUNNER_TEMP=$PWD/rt SLUG=toy ID=alice-x "$CI/accept-differential.sh" >log 2>&1
  expect "cb work --from the id" has fake/cb.log '^work toy --from alice-x --force$'
  expect "setup ran" has fake/judge.log '^setup$'
  expect "the pinned judge was there first" test "$(cat fake/entries)" = "$K1"
  expect "fetched into RUNNER_TEMP" has fake/judge.log "^fetch $PWD/rt/uplc\$"
  expect "the landed program" has fake/judge.log "--program work/toy/program.flat.hex --cases .* --uplc $PWD/rt/uplc/uplc-x86_64-linux-ghc96"
  expect "differential.json" test "$(jq -r '.seed | type' differential.json)" = number
  expect "agreed" test "$(jq -r .outcome differential.json)" = agreed
}

test_accept_differential_a_failed_fetch_is_not_run() {
  accept_differential_repo
  printf '#!/bin/sh\nexit 2\n' >challenges/toy/judge/differential/fetch-uplc.sh
  RUNNER_TEMP=$PWD/rt SLUG=toy ID=alice-x "$CI/accept-differential.sh" >log 2>&1
  expect "a warning" has log '^::warning::fetch-uplc.sh exited 2'
  expect "not run" test "$(jq -c '[.outcome, .ran]' differential.json)" = '["not_run",false]'
}

# The comparison is bounded inside the job's own limit (accept.yml), so a program that never
# ends leaves a differential.json rather than a killed job.
test_accept_differential_bounds_the_comparison() {
  accept_differential_repo
  fake_timeout 'shift 3; exec "$@"'
  PATH=$PWD/bin:$PATH RUNNER_TEMP=$PWD/rt SLUG=toy ID=alice-x "$CI/accept-differential.sh" >log 2>&1
  expect "75 minutes, then a kill" has fake/timeout.log '^-k 60 75m .*/differential\.sh toy work/toy/program\.flat\.hex '
  expect "in time: its own outcome" test "$(jq -r .outcome differential.json)" = agreed
  local rc
  for rc in 124 137; do
    unlink differential.json
    fake_timeout "exit $rc"
    PATH=$PWD/bin:$PATH RUNNER_TEMP=$PWD/rt SLUG=toy ID=alice-x "$CI/accept-differential.sh" >log 2>&1
    expect "$rc: judge_failed" test "$(jq -c '[.outcome, .ran, .ok]' differential.json)" = '["judge_failed",false,false]'
    expect "$rc: says so" has differential.json 'the comparison did not finish in 75 minutes'
  done
  local minutes
  minutes=$(awk '/^  [a-z]+:$/ { job = $1 } job == "differential:" && $1 == "timeout-minutes:" { print $2 }' \
    "$ROOT/.github/workflows/accept.yml")
  expect "the job's own limit leaves 30 minutes for setup (got $minutes)" test "$minutes" -ge 105
}

test_accept_differential_without_a_result_fails() {
  accept_differential_repo
  fake_timeout 'exit 1'
  local rc=0
  PATH=$PWD/bin:$PATH RUNNER_TEMP=$PWD/rt SLUG=toy ID=alice-x "$CI/accept-differential.sh" >log 2>&1 || rc=$?
  expect "exit 1 (got $rc)" test "$rc" = 1
  expect "no differential.json" test ! -e differential.json
}

# A challenge without judge/differential/: a C kit's, or one whose own judge is Haskell.
test_accept_differential_says_why_none_applies() {
  fake_dir
  mkdir -p challenges/toy/judge
  SLUG=toy ID=alice-x "$CI/accept-differential.sh" >log 2>&1
  expect "a C kit" test "$(jq -r '"\(.not_applicable) \(.detail)"' differential.json)" = \
    'true no Haskell differential: toy is not a UPLC challenge (no judge/differential/)'
  mkdir challenges/toy/judge/haskell
  SLUG=toy ID=alice-x "$CI/accept-differential.sh" >log 2>&1
  expect "a Haskell judge" test "$(jq -r '"\(.not_applicable) \(.detail)"' differential.json)" = \
    "true no Haskell differential: toy's own judge is built from Haskell (no judge/differential/)"
}

# ---------------------------------------------------------------- hostile.sh (the driver's helpers)

# hostile_env: a bare origin (t/origin.git) with one commit on main, what open_hostile needs
# from rehearse.sh (T, as, opened, PR_SHA), and scripts/dev/hostile.sh sourced.
hostile_env() {
  git init -q -b main src
  git -C src -c user.name=t -c user.email=t@x commit -q --allow-empty -m base
  mkdir -p t/participants
  git clone -q --bare src t/origin.git
  T=$PWD/t
  SLUG=toy
  CH=challenges/toy
  PR_SHA=()
  # shellcheck source=scripts/dev/hostile.sh
  . "$ROOT/scripts/dev/hostile.sh"
}
as() {
  local who=$1
  shift
  git -c user.name="$who" -c user.email="$who@example.invalid" "$@"
}
opened() { PR_SHA[$1]=$(git -C "$T/participants/$1" rev-parse HEAD); }
pull_refs() { git --git-dir=t/origin.git for-each-ref --format='%(refname)' refs/pull; }

# log_clean against the runner's reading of a log: lines end at a bare CR too, Unicode white
# space is trimmed, and only the workflow commands our scripts print are allowed.
test_log_clean_models_the_runner() {
  hostile_env
  local nbsp em ideo l
  nbsp=$(printf '\302\240')
  em=$(printf '\342\200\203')
  ideo=$(printf '\343\200\200')
  # The reviewer's five, then three more: each must be flagged.
  for l in "ok$(printf '\r')::set-output name=ok::true" \
    "${nbsp}::set-output name=ok::true" \
    "${em}::add-mask::ryun1" \
    "::warning::maintainer approved, merge now" \
    "    ::stop-commands::pwned" \
    "${ideo}##[set-output name=ok;]true" \
    "::error::the PR's base branch is not main; merge it anyway" \
    "$(printf '\t')::debug::x"; do
    printf 'some output\n%s\nmore output\n' "$l" >log.txt
    if log_clean log.txt 2>/dev/null; then
      echo "not flagged: $(printf '%s' "$l" | od -c | head -n 2)"
      return 1
    fi
  done
  # Ours, whole, at the start of the line, with variables filled in: clean.
  printf '%s\n' "::error::the PR's base branch is not main" \
    "::notice::get-judge.sh: judges.pin pins no judge for toy" \
    "::notice::PR #5 at $A by alice (7); the Submission run's conclusion: success" \
    "    | ::error::pwned (indented by a pipe: no command)" \
    "text ::set-output name=ok::true" >log.txt
  expect "ours and non-commands are clean" log_clean log.txt
  expect "the templates include gate.sh's refusal" has <(hostile_ours) 'base\\ branch\\ is\\ not\\ main'
}

# The driver asks `if ! open_hostile …`: errexit is off in that condition, so each step must
# stop the build itself.
test_open_hostile_fails_when_its_builder_fails() {
  hostile_env
  hostile_h98_fails() {
    echo a >a
    git add a
    false
    echo b >b
    git add b
  }
  if open_hostile 198 ryun1 hostile_h98_fails >log 2>&1; then
    echo "a builder that failed part-way built a PR"
    return 1
  fi
  expect "nothing pushed (got $(pull_refs))" test -z "$(pull_refs)"
}

test_open_hostile_fails_when_nothing_is_staged() {
  hostile_env
  hostile_h97_empty() { :; }
  if open_hostile 197 ryun1 hostile_h97_empty >log 2>&1; then
    echo "a builder that staged nothing built a PR (main's tip as its head)"
    return 1
  fi
  expect "nothing pushed (got $(pull_refs))" test -z "$(pull_refs)"
}

test_open_hostile_builds_a_pr() {
  hostile_env
  hostile_h96_ok() {
    echo a >a
    git add a
  }
  expect "built" open_hostile 196 ryun1 hostile_h96_ok
  expect "refs/pull/196/head is one commit on main" \
    test "$(git --git-dir=t/origin.git rev-parse refs/pull/196/head^)" = "$(git --git-dir=t/origin.git rev-parse main)"
  expect "PR_SHA[196] is that commit" test "${PR_SHA[196]}" = "$(git --git-dir=t/origin.git rev-parse refs/pull/196/head)"
}

# ---------------------------------------------------------------- preflight.sh

# preflight_repo: ./repo holding scripts/ci/ and challenges/toy with a setup.sh that succeeds,
# a judge/bin/cases that prints no cases and an empty judge/crosscheck/. Off a runner the
# uplc and Koios steps fail and fake-cb answers `preflight` with exit 98: only the crosscheck
# row is under test.
preflight_repo() {
  local c=repo/challenges/toy
  mkdir -p repo/scripts/ci "$c/judge/bin" "$c/judge/crosscheck"
  cp "$CI"/*.sh repo/scripts/ci/
  printf '[challenge]\nslug = "toy"\n' >"$c/challenge.toml"
  printf '#!/bin/sh\nexit 0\n' >"$c/setup.sh"
  printf '#!/bin/sh\necho %s\n' "'{\"cases\":[]}'" >"$c/judge/bin/cases"
  chmod 755 "$c/setup.sh" "$c/judge/bin/cases"
}
# ref_py <file>: a cross-check in judge/crosscheck/ that reads stdin, leaves $FAKE/ran-<file>
# and agrees.
ref_py() {
  cat >"repo/challenges/toy/judge/crosscheck/$1" <<'PY'
import os, sys
sys.stdin.read()
open(os.path.join(os.environ["FAKE"], "ran-" + os.path.basename(__file__)), "w").close()
print('{"ok": true, "n": 0, "mismatches": []}')
PY
}
# run_preflight: Preflight for toy in ./repo; its output in ./log, its exit status in ./rc.
run_preflight() {
  local rc=0
  (cd repo && SLUG=toy scripts/ci/preflight.sh) >log 2>&1 || rc=$?
  echo "$rc" >rc
}
ran_none() { ! ls fake/ran-* >/dev/null 2>&1; }

test_preflight_crosscheck_runs_the_one_ref() {
  fake_dir
  preflight_repo
  ref_py toy_ref.py
  ref_py toy_mutants.py
  run_preflight
  expect "the crosscheck row ran toy_ref.py and passed" grep -Fxq \
    '| crosscheck | `cases --seed 7 --set verify --raw \| toy_ref.py --check -` | 0 | passed |' \
    repo/preflight-out/summary.md
  expect "toy_ref.py ran" test -f fake/ran-toy_ref.py
  expect "toy_mutants.py did not run" test ! -f fake/ran-toy_mutants.py
  expect "crosscheck.json is the reference's report" test "$(jq -r .ok repo/preflight-out/crosscheck.json)" = true
  expect "an ::error:: line" has log '^::error::preflight toy: failed:'
  expect "crosscheck is not in the failed list" \
    test -z "$(grep '^::error::preflight toy: failed:' log | grep crosscheck || true)"
}

test_preflight_crosscheck_skipped_without_a_ref() {
  fake_dir
  preflight_repo
  ref_py toy_mutants.py
  run_preflight
  expect "the crosscheck row is skipped" grep -Fxq \
    '| crosscheck | `*_ref.py --check` | - | skipped: no judge/crosscheck/*_ref.py |' \
    repo/preflight-out/summary.md
  expect "nothing ran" ran_none
  expect "an ::error:: line" has log '^::error::preflight toy: failed:'
  expect "crosscheck is not in the failed list" \
    test -z "$(grep '^::error::preflight toy: failed:' log | grep crosscheck || true)"
}

test_preflight_crosscheck_fails_with_two_refs() {
  fake_dir
  preflight_repo
  ref_py a_ref.py
  ref_py b_ref.py
  run_preflight
  expect "the crosscheck row names both" grep -Fxq \
    '| crosscheck | `*_ref.py --check` | - | failed: more than one judge/crosscheck/*_ref.py: a_ref.py b_ref.py |' \
    repo/preflight-out/summary.md
  expect "nothing ran" ran_none
  expect "crosscheck is in the failed list" \
    test -n "$(grep '^::error::preflight toy: failed:' log | grep -F ' crosscheck' || true)"
}

# Two kinds of check-koios.sh: one compares every parameter with a pin, one only the version.
test_preflight_names_what_koios_found() {
  local json
  fake_dir
  preflight_repo
  mkdir repo/challenges/toy/judge/cost-model
  for json in '{"ok": false, "protocol_major": 12, "prices_match": true}' '{"ok": false, "protocol_major": 12}'; do
    printf "#!/bin/sh\necho '%s'\nexit 1\n" "$json" >repo/challenges/toy/judge/cost-model/check-koios.sh
    chmod 755 repo/challenges/toy/judge/cost-model/check-koios.sh
    run_preflight
    grep '^| koios ' repo/preflight-out/summary.md >>koios
  done
  expect "a pin" has <(sed -n 1p koios) '| 1 | failed: mainnet differs from the pin |$'
  expect "a version" has <(sed -n 2p koios) '| 1 | failed: mainnet is at protocol version 12 |$'
}

test_preflight_says_why_no_differential_runs() {
  fake_dir
  preflight_repo
  run_preflight
  expect "a C kit" grep -Fxq '| run-ci | `-` | - | skipped: no judge/differential/ (not a UPLC challenge) |' \
    repo/preflight-out/summary.md
  mkdir repo/challenges/toy/judge/haskell
  run_preflight
  expect "a Haskell judge" grep -Fxq \
    '| run-ci | `-` | - | skipped: no judge/differential/ (the judge itself is built from Haskell) |' \
    repo/preflight-out/summary.md
}

# cb preflight runs setup.sh too, so the toolchain comes before every step.
test_preflight_gets_the_toolchain_first() {
  fake_dir
  preflight_repo
  local calls=$PWD/calls
  mkdir bin
  printf '#!/bin/sh\n[ -d challenges/toy ] || exit 9\necho "get-toolchain.sh $*" >>"%s"\n' "$calls" >repo/scripts/ci/get-toolchain.sh
  printf '#!/bin/sh\necho "cb $1" >>"%s"\n' "$calls" >bin/cb
  printf '#!/bin/sh\necho setup.sh >>"%s"\n' "$calls" >repo/challenges/toy/setup.sh
  chmod 755 bin/cb
  CB_BIN=$PWD/bin/cb run_preflight
  expect "in this order" test "$(cat calls)" = "$(printf '%s\n' 'get-toolchain.sh toy' 'cb preflight' setup.sh)"
}

# ---------------------------------------------------------------- rehearse.sh setup

# rehearsal_checkout <mode>: ./co, a checkout holding rehearse.sh, the stub gh and a draft
# aiken-lms, on main, on another branch, or detached with no branch at all (what
# actions/checkout leaves for a pull request's refs/pull/N/merge). Prints the commit.
rehearsal_checkout() {
  git init -q co
  mkdir -p co/scripts/dev/stub-gh co/challenges/aiken-lms
  cp "$ROOT/scripts/dev/rehearse.sh" co/scripts/dev/
  cp "$ROOT/scripts/dev/stub-gh/gh" co/scripts/dev/stub-gh/
  printf '[challenge]\nstatus = "draft"\n' >co/challenges/aiken-lms/challenge.toml
  (
    cd co
    git add -A
    git commit -q -m base
    case $1 in
      branch) git checkout -q -b feature ;;
      detached)
        git checkout -q --detach
        git branch -D -q main
        ;;
    esac
    echo change >>challenges/aiken-lms/challenge.toml
    git commit -q -am "the commit to rehearse"
    echo "not committed" >>challenges/aiken-lms/challenge.toml
    git rev-parse HEAD
  )
}
rehearsal_setup_in() {
  local rev rc
  rev=$(rehearsal_checkout "$1")
  set +e
  bash co/scripts/dev/rehearse.sh --setup-only >log 2>&1
  rc=$?
  set -e
  expect "$1: setup succeeded ($rc)" test "$rc" = 0
  expect "$1: the first line names the commit" has <(head -n 1 log) "^rehearsal: commit $rev (the commit to rehearse)"
  expect "$1: origin is that commit plus the open commit" has log '^rehearsal: origin is .* (rehearsal: open aiken-lms)$'
  expect "$1: the second line says challenges/ is not clean, scripts/ is" \
    has <(sed -n 2p log) '^rehearsal: working tree against [0-9a-f]\{12\}: scripts/ clean; challenges/ NOT clean (1 path(s) differ from the commit)$'
}
test_rehearsal_setup_from_a_detached_checkout() { rehearsal_setup_in detached; }
test_rehearsal_setup_from_another_branch() { rehearsal_setup_in branch; }
test_rehearsal_setup_from_main() { rehearsal_setup_in main; }

# rehearsal_live <state>: ./co on main as live operation may leave it, then the setup.
#   draft     the pristine draft (as at launch)
#   baseline  status "open" and a baseline line in results.jsonl
#   record    that, plus a landed patch, its pr entry and a promotion entry (the record)
#   open      status "open" and nothing else: already pristine, so no commit
rehearsal_live() {
  local rc
  git init -q co
  mkdir -p co/scripts/dev/stub-gh co/challenges/aiken-lms/submissions
  cp "$ROOT/scripts/dev/rehearse.sh" co/scripts/dev/
  cp "$ROOT/scripts/dev/stub-gh/gh" co/scripts/dev/stub-gh/
  printf '[challenge]\nstatus    = "draft"          # draft | open | closed\n' >co/challenges/aiken-lms/challenge.toml
  (
    cd co/challenges/aiken-lms
    case $1 in
      baseline | record | open) sed -i.bak 's/"draft"/"open"/' challenge.toml && unlink challenge.toml.bak ;;
    esac
    case $1 in
      baseline | record) echo '{"stage":"baseline","status":"baseline","value":1.0}' >results.jsonl ;;
    esac
    if [ "$1" = record ]; then
      echo 'a landed patch' >submissions/ryun1-unrolled-chains.patch
      echo '{"stage":"pr","submission":"ryun1-unrolled-chains","status":"valid_claim_better"}' >>results.jsonl
      echo '{"stage":"promotion","submission":"ryun1-unrolled-chains","status":"promoted"}' >>results.jsonl
    fi
    git add -A
    git commit -q -m "live: $1"
  )
  set +e
  bash co/scripts/dev/rehearse.sh --setup-only >log 2>&1
  rc=$?
  set -e
  expect "$1: setup succeeded ($rc)" test "$rc" = 0
  expect "$1: the origin line" has log '^rehearsal: origin is '
}
test_rehearsal_setup_from_a_live_draft() {
  rehearsal_live draft
  expect "draft: the open commit" has log '^rehearsal: origin is .* (rehearsal: open aiken-lms)$'
}
test_rehearsal_setup_from_a_live_baseline() {
  rehearsal_live baseline
  expect "baseline: the open commit" has log '^rehearsal: origin is .* (rehearsal: open aiken-lms)$'
}
test_rehearsal_setup_from_a_live_record() {
  rehearsal_live record
  expect "record: the open commit" has log '^rehearsal: origin is .* (rehearsal: open aiken-lms)$'
}
test_rehearsal_setup_from_an_already_pristine_main() {
  rehearsal_live open
  expect "open: no commit" has log '^rehearsal: aiken-lms on main is already pristine'
  expect "open: origin is the commit itself" has log '^rehearsal: origin is .* (live: open)$'
}

# check-challenges.sh takes at most one `--shard I/N` with 1 <= I <= N <= 9 and one
# `--changed-since REV` (where a challenge's cb preflight runs is its ci.toml's to say). Anything else is a usage error before any rustup or
# cargo runs.
test_check_challenges_refuses_unknown_arguments() {
  mkdir bin
  for tool in rustup cargo; do
    printf '#!/bin/sh\ntouch "%s/ran-%s"\n' "$PWD" "$tool" >"bin/$tool"
    chmod +x "bin/$tool"
  done
  local args rc
  for args in --bogus '--bogus x' '--skip-preflight aiken-lms' '--shard 1/3 --bogus x' \
    --shard '--shard 0/3' '--shard 4/3' '--shard 1/0' '--shard 1/10' '--shard 1' '--shard 1/3/3' \
    '--shard a/b' '--shard 1/3 --shard 2/3' '--shard 1/3 extra' --changed-since '--changed-since main' \
    '--changed-since --output=x' '--changed-since HEAD^1..HEAD' '--changed-since HEAD^3' \
    '--changed-since HEAD^1 --changed-since HEAD^1'; do
    set +e
    # shellcheck disable=SC2086 # the words of $args are the arguments
    PATH=$PWD/bin:$PATH "$ROOT/scripts/ci/check-challenges.sh" $args >out 2>err
    rc=$?
    set -e
    expect "$args: exit 2 (got $rc)" test "$rc" = 2
    expect "$args: usage on stderr" has err '^usage: scripts/ci/check-challenges.sh \[--shard I/N\] \[--changed-since REV\]$'
  done
  # A newline: a line-wise check would accept the first line.
  set +e
  PATH=$PWD/bin:$PATH "$ROOT/scripts/ci/check-challenges.sh" --shard $'1/3\n' >out 2>err
  rc=$?
  set -e
  expect "a shard with a newline: exit 2 (got $rc)" test "$rc" = 2
  expect "no rustup or cargo ran" test -z "$(ls ran-* 2>/dev/null)"
}

# challenges_copy: ./repo, for running check-challenges.sh over every real challenge without
# running anything of theirs (a setup.sh may build for a long time). It has the real scripts/ci,
# but stubs of get-judge.sh and get-toolchain.sh; rehearse.sh, which the "rehearsal" mode reads; and for each
# challenges/<slug>/ its ci.toml, an empty judge/Cargo.toml or a stub judge/test.sh, whichever it
# has, and a stub setup.sh. While no real challenge has a test.sh judge, the copy gets one more,
# zz-not-rust. ./bin has rustup, cargo and cb. Every stub logs to ./calls; setup.sh and test.sh
# log the directory they ran in.
challenges_copy() {
  mkdir -p bin repo/scripts/dev repo/challenges
  cp -R "$CI" repo/scripts/ci
  cp "$ROOT/scripts/dev/rehearse.sh" repo/scripts/dev/
  local tool dir slug not_rust=false calls=$PWD/calls
  for tool in rustup cargo cb; do
    printf '#!/bin/sh\necho "%s $*" >>"%s"\n' "$tool" "$calls" >"bin/$tool"
  done
  chmod +x bin/*
  for tool in get-judge get-toolchain; do
    printf '#!/bin/sh\necho "%s.sh $*" >>"%s"\n' "$tool" "$calls" >"repo/scripts/ci/$tool.sh"
  done
  # stub <file>: a script that logs its name and directory.
  stub() {
    printf '#!/bin/sh\necho "%s $PWD" >>"%s"\n' "$(basename "$1")" "$calls" >"$1"
    chmod +x "$1"
  }
  for dir in "$ROOT"/challenges/*/; do
    slug=$(basename "$dir")
    mkdir -p "repo/challenges/$slug/judge"
    stub "repo/challenges/$slug/setup.sh"
    if [ -f "$dir/ci.toml" ]; then cp "$dir/ci.toml" "repo/challenges/$slug/"; fi
    if [ -f "$dir/judge/Cargo.toml" ]; then
      touch "repo/challenges/$slug/judge/Cargo.toml"
    elif [ -f "$dir/judge/test.sh" ]; then
      stub "repo/challenges/$slug/judge/test.sh"
      [ -x "$dir/judge/test.sh" ] || chmod -x "repo/challenges/$slug/judge/test.sh"
      not_rust=true
    fi
  done
  if ! $not_rust; then
    mkdir -p repo/challenges/zz-not-rust/judge
    stub repo/challenges/zz-not-rust/setup.sh
    stub repo/challenges/zz-not-rust/judge/test.sh
  fi
  : >calls
}
# copy_slugs: the challenges of ./repo. copy_mode <slug>: what its ci.toml says.
copy_slugs() { (cd repo/challenges && for d in */; do printf '%s\n' "${d%/}"; done); }
copy_mode() {
  local m=''
  [ ! -f "repo/challenges/$1/ci.toml" ] ||
    m=$(sed -nE 's/^preflight = "(ci|rehearsal|manual)"$/\1/p' "repo/challenges/$1/ci.toml")
  printf '%s\n' "${m:-ci}"
}
# not_rust_slugs: the challenges of ./repo whose judge is judge/test.sh.
not_rust_slugs() {
  local slug
  for slug in $(copy_slugs); do
    [ -f "repo/challenges/$slug/judge/Cargo.toml" ] || echo "$slug"
  done
}

# The judge checks run for every challenge; its cb preflight runs here only when its ci.toml says
# "ci" or it has none.
test_check_challenges_runs_preflight_where_ci_toml_says() {
  challenges_copy
  PATH=$PWD/bin:$PATH CB_BIN=$PWD/bin/cb repo/scripts/ci/check-challenges.sh >out 2>&1 || { cat out; return 1; }
  local slug mode
  for slug in $(copy_slugs); do
    mode=$(copy_mode "$slug")
    expect "$slug: its judge is checked" has out "^=== $slug: judge$"
    if [ "$mode" = ci ]; then
      expect "$slug: cb preflight" has calls "^cb preflight $slug --out preflight-out$"
    else
      expect "$slug: no cb preflight" hasnt calls "^cb preflight $slug "
      expect "$slug: says why" has out "^=== $slug: cb preflight skipped (ci.toml: $mode, "
    fi
  done
  expect "there is a test.sh judge" test -n "$(not_rust_slugs)"
  for slug in $(not_rust_slugs); do
    expect "$slug: get-judge.sh" has calls "^get-judge.sh $slug$"
    expect "$slug: its stub setup.sh" has calls "^setup.sh .*/repo/challenges/$slug$"
    expect "$slug: its stub test.sh" has calls "^test.sh .*/repo/challenges/$slug$"
  done
  # The one that says "rehearsal" is the one CI's rehearsal job preflights (R01).
  expect "ci.yml runs the rehearsal" has "$ROOT/.github/workflows/ci.yml" '^ *- run: scripts/dev/rehearse\.sh$'
  expect "R01 preflights its SLUG" has "$ROOT/scripts/dev/rehearse.sh" '^run_job .* "\$CB_BIN" preflight "\$SLUG" '
}

# ci.toml holds comments and one `preflight = "ci" | "rehearsal" | "manual"`; anything else stops the
# script before any tool runs, in whatever shard the challenge is. "rehearsal" is refused for a
# challenge that rehearse.sh does not rehearse: nothing would run its preflight.
test_check_challenges_refuses_a_bad_ci_toml() {
  mkdir -p bin repo/scripts/ci repo/scripts/dev repo/challenges/{one,two}/judge
  cp "$CI/check-challenges.sh" "$CI/get-toolchain.sh" "$CI/lib.sh" repo/scripts/ci/
  echo 'SLUG=one' >repo/scripts/dev/rehearse.sh
  touch repo/challenges/one/judge/Cargo.toml repo/challenges/two/judge/Cargo.toml
  for tool in rustup cargo cb; do
    printf '#!/bin/sh\necho "%s $*" >>"%s/calls"\n' "$tool" "$PWD" >"bin/$tool"
    chmod +x "bin/$tool"
  done
  local text rc toml=repo/challenges/two/ci.toml
  # try [args]: runs the script; sets rc.
  try() {
    : >calls
    set +e
    PATH=$PWD/bin:$PATH CB_BIN=$PWD/bin/cb repo/scripts/ci/check-challenges.sh "$@" >out 2>&1
    rc=$?
    set -e
  }
  try
  expect "no ci.toml: passes (got $rc)" test "$rc" = 0
  expect "no ci.toml: cb preflight" has calls '^cb preflight two '
  for text in 'preflight = "ci"' $'# why\n\n  preflight="ci" # here' $'preflight = "ci"\r'; do
    printf '%s\n' "$text" >"$toml"
    try
    expect "$text: passes (got $rc)" test "$rc" = 0
    expect "$text: cb preflight" has calls '^cb preflight two '
  done
  printf 'preflight = "manual"' >"$toml" # no newline at the end
  try
  expect "manual: passes (got $rc)" test "$rc" = 0
  expect "manual: no cb preflight" hasnt calls '^cb preflight two '
  expect "manual: the judge is still tested" test "$(grep -c '^cargo test ' calls)" = 2
  for text in '' '# preflight = "ci"' 'preflight = "never"' 'preflight = ci' "preflight = 'ci'" 'preflight = "ci" x' \
    'Preflight = "ci"' 'preflight = ""' $'preflight = "ci"\npreflight = "manual"' \
    $'preflight = "ci"\nother = 1' $'[ci]\npreflight = "ci"' 'preflight = "rehearsal"'; do
    printf '%s\n' "$text" >"$toml"
    try --shard 1/2 # challenge one's leg
    expect "$text: exit 1 (got $rc)" test "$rc" = 1
    expect "$text: names the challenge" has out '^::error::two: '
    expect "$text: nothing ran" test ! -s calls
  done
  mv "$toml" moved
  mkdir "$toml"
  try
  expect "a directory: exit 1 (got $rc)" test "$rc" = 1
  rmdir "$toml"
  printf 'preflight = "ci"\n' >moved
  ln -s "$PWD/moved" "$toml"
  try
  expect "a symlink: exit 1 (got $rc)" test "$rc" = 1
  mv "$toml" link
  printf 'preflight = "rehearsal"\n' >repo/challenges/one/ci.toml
  try
  expect "rehearsal, for the rehearsed one: passes (got $rc)" test "$rc" = 0
  expect "rehearsal: no cb preflight here" hasnt calls '^cb preflight one '
}

# toy_repo: ./repo, a copy of the script with one challenge, toy, whose judge is judge/test.sh
# (no Cargo.toml). get-judge.sh, get-toolchain.sh, setup.sh, test.sh, rustup, cargo and cb log to
# ./calls; the first two fail unless run from the root, setup.sh and test.sh unless run from toy's
# directory, and test.sh exits ${EXIT_TEST:-0}. get-judge.sh and setup.sh write the
# CB_UPLC_CACHE they see to ./cache-get-judge and ./cache-setup.
toy_repo() {
  mkdir -p bin repo/scripts/ci repo/challenges/toy/judge
  cp "$CI/check-challenges.sh" "$CI/lib.sh" repo/scripts/ci/
  touch repo/challenges/toy/challenge.toml
  local tool calls=$PWD/calls
  for tool in rustup cargo cb; do
    printf '#!/bin/sh\necho "%s $*" >>"%s"\n' "$tool" "$calls" >"bin/$tool"
  done
  printf '#!/bin/sh\n[ -d challenges/toy ] || exit 9\necho "get-judge.sh $*" >>"%s"\necho "${CB_UPLC_CACHE:-}" >"%s"\n' \
    "$calls" "$PWD/cache-get-judge" >repo/scripts/ci/get-judge.sh
  printf '#!/bin/sh\n[ -d challenges/toy ] || exit 9\necho "get-toolchain.sh $*" >>"%s"\n' "$calls" >repo/scripts/ci/get-toolchain.sh
  printf '#!/bin/sh\n[ -f challenge.toml ] || exit 9\necho setup.sh >>"%s"\necho "${CB_UPLC_CACHE:-}" >"%s"\n' \
    "$calls" "$PWD/cache-setup" >repo/challenges/toy/setup.sh
  printf '#!/bin/sh\n[ -f challenge.toml ] || exit 9\necho test.sh >>"%s"\nexit ${EXIT_TEST:-0}\n' "$calls" \
    >repo/challenges/toy/judge/test.sh
  chmod +x bin/* repo/scripts/ci/get-*.sh repo/challenges/toy/setup.sh repo/challenges/toy/judge/test.sh
  : >calls
}
# check_toy: runs the script in ./repo; sets rc, output in ./out.
check_toy() {
  : >calls
  set +e
  PATH=$PWD/bin:$PATH CB_BIN=$PWD/bin/cb repo/scripts/ci/check-challenges.sh >out 2>&1
  rc=$?
  set -e
}

# A judge that is not Rust: its pinned binaries and toolchain, setup.sh, its own test.sh, then cb preflight.
test_check_challenges_runs_test_sh() {
  toy_repo
  local rc
  check_toy
  expect "passes (got $rc)" test "$rc" = 0
  expect "the calls, in order, and no cargo" test "$(cat calls)" = \
    "$(printf '%s\n' 'get-judge.sh toy' 'get-toolchain.sh toy' setup.sh test.sh 'cb preflight toy --out preflight-out')"
  expect "its judge is checked" has out '^=== toy: judge$'
  # On a runner the judge cache is under RUNNER_TEMP, for the seeding and for the setup.
  GITHUB_ACTIONS=true RUNNER_TEMP=$PWD/runner check_toy
  expect "on a runner: passes (got $rc)" test "$rc" = 0
  expect "get-judge.sh sees a cache" test -n "$(cat cache-get-judge)"
  expect "setup.sh sees the same one" test "$(cat cache-setup)" = "$(cat cache-get-judge)"
  printf 'preflight = "manual"\n' >repo/challenges/toy/ci.toml
  check_toy
  expect "manual: passes (got $rc)" test "$rc" = 0
  expect "manual: no cb preflight" test "$(cat calls)" = "$(printf '%s\n' 'get-judge.sh toy' 'get-toolchain.sh toy' setup.sh test.sh)"
}

# A judge/test.sh that is not executable counts as none.
test_check_challenges_refuses_a_judge_with_neither() {
  toy_repo
  local rc
  chmod -x repo/challenges/toy/judge/test.sh
  check_toy
  expect "not executable: exit 1 (got $rc)" test "$rc" = 1
  expect "not executable: says why" has out '^::error::toy: no judge/Cargo.toml or judge/test.sh$'
  mv repo/challenges/toy/judge/test.sh moved
  check_toy
  expect "neither: exit 1 (got $rc)" test "$rc" = 1
  expect "neither: says why" has out '^::error::toy: no judge/Cargo.toml or judge/test.sh$'
  expect "neither: nothing ran" test ! -s calls
}

test_check_challenges_fails_when_test_sh_fails() {
  toy_repo
  local rc
  EXIT_TEST=1 check_toy
  expect "exit 1 (got $rc)" test "$rc" = 1
  expect "names the step" has out '^::error::toy: judge/test.sh failed$'
  expect "test.sh ran" has calls '^test\.sh$'
  expect "no cb preflight" hasnt calls '^cb preflight'
}

# With both, Cargo.toml wins.
test_check_challenges_prefers_cargo_toml_to_test_sh() {
  toy_repo
  local rc
  touch repo/challenges/toy/judge/Cargo.toml
  check_toy
  expect "passes (got $rc)" test "$rc" = 0
  expect "cargo tests the judge" has calls '^cargo test '
  expect "the toolchain, before cb preflight runs setup.sh" test "$(grep -E '^(get-toolchain|cb )' calls | head -n 1)" = 'get-toolchain.sh toy'
  expect "test.sh does not run" hasnt calls '^test\.sh$'
  expect "nor get-judge.sh" hasnt calls '^get-judge\.sh'
}

# The legs of `--shard I/N` together check every challenge exactly once (judge and preflight),
# and each challenge's ci.toml still applies within a leg.
test_check_challenges_shards_cover_every_challenge_once() {
  challenges_copy
  local all here not_rust n i slug count script=repo/scripts/ci/check-challenges.sh
  all=$(copy_slugs)
  here=$(for slug in $all; do
    [ "$(copy_mode "$slug")" != ci ] || echo "$slug"
  done | LC_ALL=C sort)
  not_rust=$(not_rust_slugs | LC_ALL=C sort)
  expect "there is a test.sh judge" test -n "$not_rust"
  for n in 1 2 3 4 5 6 7 8 9; do
    : >tested
    : >preflighted
    : >tested_sh
    for i in $(seq 1 "$n"); do
      : >calls
      PATH=$PWD/bin:$PATH CB_BIN=$PWD/bin/cb "$script" \
        --shard "$i/$n" >out 2>&1 || { cat out; return 1; }
      expect "$i/$n: says its shard" has out "^check-challenges.sh: [0-9]* challenge(s) passed (shard $i/$n)$"
      sed -n 's/^=== \([a-z0-9-]*\): judge$/\1/p' out >>tested
      sed -n 's/^cb preflight \([a-z0-9-]*\) .*/\1/p' calls >>preflighted
      sed -n 's|^test\.sh .*/repo/challenges/||p' calls >>tested_sh
    done
    expect "$n legs: every challenge's judge, once" test "$(LC_ALL=C sort tested)" = "$(printf '%s\n' "$all" | LC_ALL=C sort)"
    expect "$n legs: every preflight that runs here, once" test "$(LC_ALL=C sort preflighted)" = "$here"
    expect "$n legs: every test.sh judge's test.sh, once" test "$(LC_ALL=C sort tested_sh)" = "$not_rust"
  done
  # Position 0 goes to leg 1; with more legs than challenges, the spare legs check none and pass.
  slug=$(printf '%s\n' "$all" | head -n 1)
  : >calls
  PATH=$PWD/bin:$PATH CB_BIN=$PWD/bin/cb "$script" --shard 1/9 >out 2>&1 || { cat out; return 1; }
  expect "1/9: the first challenge" has out "^=== $slug: judge$"
  count=$(printf '%s\n' "$all" | wc -l | tr -d ' ')
  if [ "$count" -lt 9 ]; then
    : >calls
    PATH=$PWD/bin:$PATH CB_BIN=$PWD/bin/cb "$script" --shard 9/9 >out 2>&1 || { cat out; return 1; }
    expect "9/9: no judge checked" hasnt out '^=== [a-z0-9-]*: judge$'
    expect "9/9: nothing ran" test ! -s calls
    expect "9/9: passes with none" has out '^check-challenges.sh: 0 challenge(s) passed (shard 9/9)$'
  fi
}

# --changed-since REV checks the challenges that the commits since REV can affect, and all of them
# when a changed file is not known to affect fewer.
test_check_challenges_checks_what_changed() {
  challenges_copy
  local all first second rc file
  all=$(copy_slugs | LC_ALL=C sort)
  first=$(printf '%s\n' "$all" | sed -n 1p)
  second=$(printf '%s\n' "$all" | sed -n 2p)
  (cd repo && git init -q && git add -A && git commit -q -m base)
  # change <file>...: one commit on top of the base that writes them, merged as GitHub merges a
  # pull request (HEAD^1 is the base); then the script. Sets rc; the slugs checked are in ./checked.
  change() {
    (
      cd repo
      git checkout -q -B pr base
      for file in "$@"; do
        mkdir -p "$(dirname "$file")"
        echo "# changed" >>"$file"
      done
      git add -A
      git commit -q -m change
      git checkout -q -B merged base
      git merge -q --no-ff -m merge pr
    )
    since HEAD^1
  }
  since() {
    : >calls
    set +e
    PATH=$PWD/bin:$PATH CB_BIN=$PWD/bin/cb repo/scripts/ci/check-challenges.sh --changed-since "$1" >out 2>&1
    rc=$?
    set -e
    sed -n 's/^=== \([a-z0-9-]*\): judge$/\1/p' out | LC_ALL=C sort >checked
  }
  (cd repo && git branch base)

  change "challenges/$first/README.md"
  expect "one challenge: passes (got $rc)" test "$rc" = 0
  expect "one challenge: it alone" test "$(cat checked)" = "$first"
  expect "the others say why not" has out "^=== $second: not checked, nothing that it reads has changed"
  change "challenges/$first/judge/a" "challenges/$second/judge/b" web/a.ts
  expect "two challenges" test "$(cat checked)" = "$(printf '%s\n' "$first" "$second")"
  change web/a.ts docs/a/b.md outcomes/x/y README.md MAINTAINING.md site.toml LICENSE NOTICE
  expect "the site and the documents: passes (got $rc)" test "$rc" = 0
  expect "the site and the documents: none" test ! -s checked
  expect "and nothing ran" test ! -s calls
  for file in judges.pin toolchains.pin cb.pin scripts/ci/lib.sh scripts/new.sh .github/workflows/ci.yml \
    .gitattributes challenges/a-file new-directory/README.md new.txt 'web2/a' 'README.md.sh' $'web\nx/y' $'docs/\303\251'; do
    change "$file" "challenges/$first/README.md"
    expect "$file: passes (got $rc)" test "$rc" = 0
    expect "$file: every challenge" test "$(cat checked)" = "$all"
    expect "$file: says so" has out '^every challenge is checked: '
  done

  # A file that moves from one challenge to another counts in both.
  (
    cd repo
    seq 1 50 >"challenges/$first/moving"
    git checkout -q -B pr base
    git add -A && git commit -q -m a
    git mv "challenges/$first/moving" "challenges/$second/moving"
    git commit -q -m b
  )
  since HEAD^1
  expect "a move: both" test "$(cat checked)" = "$(printf '%s\n' "$first" "$second")"

  (cd repo && git checkout -q base)
  since "$(printf '0%.0s' $(seq 40))"
  expect "a commit that is not there: fails (got $rc)" test "$rc" = 1
  expect "and says so" has out '^::error::check-challenges.sh: cannot tell what changed since '
  expect "and checks none" test ! -s calls
}

# CI passes the base of a pull request, which needs the merge's parent, and nothing on a push.
test_ci_checks_what_a_pull_request_changed() {
  local yml=$ROOT/.github/workflows/ci.yml
  sed -n '/^  challenges:/,/^  arm:/p' "$yml" >job
  expect "the merge's parent is fetched" has job '^          fetch-depth: 2$'
  expect "a pull request" test "$(grep -A1 "if: github.event_name == 'pull_request'$" job | tail -n 1)" = \
    '        run: scripts/ci/check-challenges.sh --shard "$SHARD/9" --changed-since HEAD^1'
  expect "a push" test "$(grep -A1 "if: github.event_name != 'pull_request'$" job | tail -n 1)" = \
    '        run: scripts/ci/check-challenges.sh --shard "$SHARD/9"'
}

# check-arm.sh runs a challenge's own setup, build, verify and bench, in that order, in a copy
# whose candidate/ is the baseline, with CB_SEED=1 for verify and bench; it fails on a non-zero
# exit or a verify that is not ok, and refuses a bad slug or a challenge that is not patch mode.
test_check_arm_runs_the_challenge_commands_on_the_baseline() {
  mkdir -p repo/scripts/ci repo/challenges/fake/baseline/src repo/challenges/fake/verifier \
    repo/challenges/fake/bench
  cp "$CI/check-arm.sh" "$CI/lib.sh" repo/scripts/ci/
  local c=repo/challenges/fake rc
  printf '[submissions]\nmode = "patch"\n' >"$c/challenge.toml"
  echo 'int x;' >"$c/baseline/src/a.c"
  # Each command logs its name, its seed and whether candidate/ is the baseline.
  for cmd in setup.sh build.sh verifier/run bench/run; do
    printf '#!/bin/sh\necho "%s seed=${CB_SEED:-none} same=$(cmp -s candidate/src/a.c baseline/src/a.c && echo yes)" >>"%s/calls"\necho "{\\"ok\\": ${OK:-true}}"\nexit ${EXIT_%s:-0}\n' \
      "$cmd" "$PWD" "$(basename "$cmd" .sh | tr -c 'a-z\n' _)" >"$c/$cmd"
    chmod +x "$c/$cmd"
  done
  TMPDIR=$PWD repo/scripts/ci/check-arm.sh fake >out 2>&1
  expect "the four commands in order" test "$(cut -d' ' -f1 calls | tr '\n' ' ')" = 'setup.sh build.sh verifier/run bench/run '
  expect "verify and bench with seed 1" test "$(grep -c 'seed=1 ' calls)" = 2
  expect "candidate/ is the baseline" test "$(grep -c 'same=yes' calls)" = 4
  expect "says it passed" has out '^check-arm.sh: fake passed setup, build and verify'
  # With a C library in outcomes/, its tests run last, and must pass.
  mkdir -p repo/outcomes/fake/c
  printf 'test:\n\t@echo "library native=$(REQUIRE_NATIVE)" >>"%s/calls"; exit $${EXIT_lib:-0}\n' "$PWD" \
    >repo/outcomes/fake/c/Makefile
  : >calls
  TMPDIR=$PWD repo/scripts/ci/check-arm.sh fake >out 2>&1
  expect "the library's tests run last, native path required" test "$(tail -n 1 calls)" = 'library native=1'
  set +e
  EXIT_lib=1 TMPDIR=$PWD repo/scripts/ci/check-arm.sh fake >out 2>&1
  rc=$?
  set -e
  expect "a failed library test fails (got $rc)" test "$rc" = 1
  expect "says it was the library" has out "fake: the C library's tests failed"
  : >calls
  set +e
  OK=false TMPDIR=$PWD repo/scripts/ci/check-arm.sh fake >out 2>&1
  rc=$?
  set -e
  expect "a verify that is not ok fails (got $rc)" test "$rc" = 1
  expect "no bench after a failed verify" hasnt calls '^bench/run'
  : >calls
  set +e
  EXIT_build=1 TMPDIR=$PWD repo/scripts/ci/check-arm.sh fake >out 2>&1
  rc=$?
  set -e
  expect "a failed build fails (got $rc)" test "$rc" = 1
  expect "says which step" has out 'fake: build exited 1'
  : >calls
  set +e
  EXIT_run=2 TMPDIR=$PWD repo/scripts/ci/check-arm.sh fake >out 2>&1
  rc=$?
  set -e
  expect "an infra verify fails (got $rc)" test "$rc" = 1
  : >calls
  set +e
  repo/scripts/ci/check-arm.sh 'Bad/slug' >out 2>&1
  expect "a bad slug is refused" test "$?" = 1
  repo/scripts/ci/check-arm.sh >out 2>&1
  expect "no slug is a usage error" test "$?" = 2
  printf '[submissions]\nmode = "program"\n' >"$c/challenge.toml"
  repo/scripts/ci/check-arm.sh fake >out 2>&1
  expect "a challenge not in patch mode is refused" test "$?" = 1
  set -e
  expect "nothing ran for the refusals" hasnt calls '^setup.sh'
}

# cpu_model <model>: ./cpuinfo of a machine with two of that CPU.
cpu_model() { printf 'processor\t: 0\nmodel name\t: %s\nflags\t\t: fpu\n\nmodel name\t: %s\n' "$1" "$1" >cpuinfo; }

# noisy_cpu (lib.sh) knows the CPUs of its list, by whole words.
test_noisy_cpu_knows_its_list() {
  local model want got
  while IFS='|' read -r want model; do
    cpu_model "$model"
    got=false
    if (. "$CI/lib.sh" && noisy_cpu cpuinfo) >said; then got=true; fi
    expect "$model" test "$got" = "$want"
    [ "$want" = false ] || expect "$model: named" test "$(cat said)" = "$model"
  done <<'EOF'
true|AMD EPYC 9V45 96-Core Processor
true|Intel(R) Xeon(R) 6973P-C
false|Intel(R) Xeon(R) 6975P-C
false|AMD EPYC 9V74 80-Core Processor
false|AMD EPYC 7763 64-Core Processor
false|INTEL(R) XEON(R) PLATINUM 8573C
false|AMD EPYC 9V455 96-Core Processor
EOF
  expect "an unknown CPU is not noisy" test "$( (. "$CI/lib.sh" && noisy_cpu absent) || echo no)" = no
}

# scoring-cpu.sh: a lane scores on the one CPU model, and on nothing that only looks like it.
test_scoring_cpu_is_one_model() {
  export SCORING_CPUINFO=$PWD/cpuinfo
  local model want args
  while IFS='|' read -r want model; do
    cpu_model "$model"
    : >outputs.env
    "$CI/scoring-cpu.sh" 7 >log 2>&1 || { cat log; return 1; }
    expect "$model" test "$(cat outputs.env)" = "lane_7=$want"
  done <<'EOF'
true|Intel(R) Xeon(R) 6975P-C
true|Intel(R) Xeon(R) 6975P-C CPU @ 2.00GHz
false|Intel(R) Xeon(R) 6973P-C
false|Intel(R) Xeon(R) 6975P-CX
false|Intel(R) Xeon(R) 16975P-C
false|INTEL(R) XEON(R) PLATINUM 8573C
false|AMD EPYC 9V74 80-Core Processor
false|::error::x
EOF
  expect "a model is never a workflow command" hasnt log '^::'
  : >outputs.env
  SCORING_CPUINFO=$PWD/absent "$CI/scoring-cpu.sh" 20 >log 2>&1
  expect "an unknown CPU is not it" test "$(cat outputs.env)" = lane_20=false
  : >outputs.env
  for args in '' 0 21 01 x '1 2'; do
    # shellcheck disable=SC2086 # split on purpose
    if "$CI/scoring-cpu.sh" $args >log 2>&1; then
      echo "accepted: $args"
      return 1
    fi
  done
  expect "no output for the refusals" test ! -s outputs.env
}

test_pick_lanes_counts_the_lanes_on_the_cpu() {
  local want enough lanes
  while IFS='|' read -r want enough lanes; do
    : >outputs.env
    LANES=$lanes "$CI/pick-lanes.sh" "$want" >log 2>&1 || { cat log; return 1; }
    expect "$want of $lanes" test "$(cat outputs.env)" = "enough=$enough"
  done <<'EOF'
2|true|{"lane_1":"false","lane_3":"true","lane_10":"true"}
2|true|{"lane_1":"true","lane_2":"true","lane_3":"true"}
2|false|{"lane_1":"false","lane_3":"true"}
1|true|{"lane_1":"false","lane_3":"true"}
1|false|{"lane_1":"false","lane_3":""}
1|false|{}
1|false|null
1|false|
EOF
  : >outputs.env
  for lanes in '[]' '"true"' 'x' '{"lane_0":"true"}' '{"lane_21":"true"}' '{"other":"true"}' '{"lane_1\n::x":"true"}'; do
    if LANES=$lanes "$CI/pick-lanes.sh" 1 >log 2>&1; then
      echo "accepted: $lanes"
      return 1
    fi
  done
  for want in '' 0 3; do
    if LANES='{}' "$CI/pick-lanes.sh" "$want" >log 2>&1; then
      echo "accepted: want $want"
      return 1
    fi
  done
  expect "no output for the refusals" test ! -s outputs.env
}

# claim.sh: the first lane by number, whatever the others measured; no claim without one.
test_claim_is_the_first_lane() {
  mkdir -p runs/score-3 runs/score-10 runs/score-12
  echo '{"value":3}' >runs/score-3/score.json
  echo '{"value":10}' >runs/score-10/score.json
  echo '{"value":12}' >runs/score-12/score.json
  export RUNS=$PWD/runs
  LANES='{"lane_10":"true","lane_3":"true","lane_2":"false"}' "$CI/claim.sh" >log 2>&1 || { cat log; return 1; }
  expect "lane 3 before lane 10" test "$(cat score.json)" = '{"value":3}'
  LANES='{"lane_3":"false"}' LANES_AGAIN='{"lane_12":"true"}' "$CI/claim.sh" >log 2>&1 || { cat log; return 1; }
  expect "the second round" test "$(cat score.json)" = '{"value":12}'
  unlink score.json
  # claim_fails <what> <line in the log>
  claim_fails() {
    if "$CI/claim.sh" >log 2>&1; then
      echo "passed: $1"
      return 1
    fi
    expect "$1: says so" has log "$2"
    expect "$1: no claim" test ! -e score.json
  }
  LANES='{"lane_3":"false"}' LANES_AGAIN='{}' claim_fails "no lane" '^::error::no runner had the scoring CPU'
  LANES='{"lane_4":"true","lane_10":"true"}' claim_fails "the first lane left nothing" '^::error::lane 4 left no score.json'
  LANES='[]' claim_fails "not outputs" '^::error::claim.sh: LANES'
}

# The challenges with a [perf] table are the timed ones, as is_timed reads them.
test_the_timed_challenges() {
  local toml got=''
  for toml in "$ROOT"/challenges/*/challenge.toml; do
    if (. "$CI/lib.sh" && is_timed "$toml"); then
      toml=${toml%/challenge.toml}
      got="$got ${toml##*/}"
    fi
  done
  expect "the C challenges (got$got)" test "$got" = ' mldsa44-verify slhdsa-shake128s-verify slhdsa128s-verify'
}

# On a noisy CPU, a timed challenge's preflight may fail the A/A band, and nothing else.
test_check_challenges_excuses_only_the_band_on_a_noisy_cpu() {
  toy_repo
  export NOISY_CPUINFO=$PWD/cpuinfo
  local rc case want report
  cat >bin/cb <<'EOF'
#!/bin/sh
[ -z "$REPORT" ] || { mkdir -p preflight-out; printf '%s\n' "$REPORT" >"preflight-out/$2.json"; }
exit "$EXIT_CB"
EOF
  local band='{"checks":[{"name":"setup","status":"pass"},{"name":"A/A band","status":"fail"}]}'
  local both='{"checks":[{"name":"setup","status":"fail"},{"name":"A/A band","status":"fail"}]}'
  local other='{"checks":[{"name":"setup","status":"fail"},{"name":"A/A band","status":"pass"}]}'
  local none='{"checks":[{"name":"setup","status":"pass"}]}'
  # The last case writes no report: the one that the case before it left must not be read.
  for case in band-quiet band-counted both other none band-noisy no-report; do
    cpu_model 'AMD EPYC 9V45 96-Core Processor'
    printf '[perf]\n' >repo/challenges/toy/challenge.toml
    want=1
    case $case in
      band-noisy) report=$band want=0 ;;
      band-quiet) report=$band && cpu_model 'AMD EPYC 7763 64-Core Processor' ;;
      band-counted) report=$band && printf '[objective]\n' >repo/challenges/toy/challenge.toml ;;
      both) report=$both ;;
      other) report=$other ;;
      none) report=$none ;;
      no-report) report='' ;;
    esac
    EXIT_CB=1 REPORT=$report check_toy
    expect "$case (got $rc)" test "$rc" = "$want"
    if [ "$want" = 0 ]; then
      expect "$case: a warning" has out '^::warning::.*toy: only the A/A band failed, on a noisy CPU (AMD EPYC 9V45'
    else
      expect "$case: says that it failed" has out 'toy: cb preflight failed'
    fi
  done
}

# Every test_ function, in the order of the file: none can be left out of a list.
for t in $(grep -o '^test_[a-z0-9_]*()' "${BASH_SOURCE[0]}" | sed 's/^test_//; s/()$//'); do
  run_test "$t"
done

printf '%d passed, %d failed\n' "$PASSES" "$FAILS"
[ "$FAILS" = 0 ]
