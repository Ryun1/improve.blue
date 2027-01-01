#!/usr/bin/env bash
# Comment's comment job: records a PR's attempt, posts its comment, and lands a verified patch
# on main.
#
# Env: PR HEAD_SHA LOGIN LOGIN_ID (from the resolve job: the event and the API, never an
# artifact), ARTIFACTS (the Submission run's gate/ and score/ artifacts), CONCLUSION (that
# run's conclusion; logged only), GH_TOKEN; GITHUB_RUN_ID (in each comment's hidden marker;
# optional), CB_RETRIES and CB_RETRY_SLEEP (retry, lib.sh; optional).
# Working directory: a full checkout of main whose origin can push (the deploy key).
#
# Nothing from the PR is executed. Its head is fetched as objects; the one file a landing
# writes is its patch, with `git checkout <head> -- <path>`. The artifacts are data from a
# run that held no secret: cb parses them, and the slug and id are checked before use.
#
# A verified patch lands whether or not it beats the record (Accept decides that). The landing
# re-gates against origin's main in every push attempt, immediately before the commit, so of
# two PRs with one tree only the first lands; the other's refusal is its comment.
#
# Every GitHub API call is retried (retry, lib.sh): a 502 or 504 must not leave a landed patch's
# PR open or without its comments. A comment is not posted twice, nor is a closed PR closed again.
set -euo pipefail
here=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ci/lib.sh
. "$here/lib.sh"

need PR "$RE_NUM"
need HEAD_SHA "$RE_SHA"
need LOGIN "$RE_LOGIN"
need LOGIN_ID "$RE_NUM"
[ -n "${ARTIFACTS:-}" ] || die "ARTIFACTS is not set"
conclusion=${CONCLUSION:-unknown}
valid "$conclusion" '^[a-z_]{1,20}$' || die "CONCLUSION is malformed"
note "PR #$PR at $HEAD_SHA by $LOGIN ($LOGIN_ID); the Submission run's conclusion: $conclusion"

T=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/land.XXXXXX")
# The temp directory goes on any exit; the exit status is the script's.
trap 'rm -rf "$T"' EXIT
gate=$ARTIFACTS/gate/gate.json
score=$ARTIFACTS/score/score.json

regular() { [ -f "$1" ] && [ ! -L "$1" ]; }

# post <file>: posts the file as a comment on the PR, with retries (retry, lib.sh). A hidden
# marker unique to this call is appended first, so before a retry the PR's comments are searched
# for it: a comment whose answer was lost (HTTP 502/504) is not posted twice.
run_id=${GITHUB_RUN_ID:-local}
valid "$run_id" "$RE_NUM" || run_id=local
post_mark=''
post() {
  local tag
  tag=$(mktemp "$T/post.XXXXXX") || return 1
  post_mark="<!-- cb:post $run_id ${tag##*/} -->"
  printf '\n%s\n' "$post_mark" >>"$1" || return 1
  retry "PR #$PR: posting a comment" posted gh pr comment "$PR" --body-file "$1"
}
# posted: a comment of this repository's bot on the PR carries the last post's marker.
posted() {
  gh api --paginate "repos/{owner}/{repo}/issues/$PR/comments" \
    --jq '.[] | select(.user.login == "github-actions[bot]") | .body' >"$T/comments.txt" &&
    grep -qF -- "$post_mark" "$T/comments.txt"
}
# closed: the PR is no longer open (state CLOSED or MERGED; an unreadable state is not closed).
closed() {
  local s
  s=$(gh pr view "$PR" --json state | jq -r '.state // ""') || return 1
  [ "$s" = CLOSED ] || [ "$s" = MERGED ]
}
pr_view() { gh pr view "$PR" --json state,headRefOid,baseRefName >"$T/view.json"; }

# 1. No gate.json: the gate job failed (or was cancelled) before deciding.
if ! regular "$gate"; then
  printf '%s\n' '{"ok":false,"errors":["the gate job failed before deciding; see the Submission run"]}' >"$T/gate-missing.json"
  cb comment --gate "$T/gate-missing.json" >"$T/body.md"
  post "$T/body.md"
  note "no gate.json from the Submission run: posted that the gate failed"
  exit 0
fi
jq -e 'type == "object"' "$gate" >/dev/null || die "gate.json is not a JSON object"
ok=$(jq -r '.ok == true' "$gate")
head=$(jq -r 'if (.head | type) == "string" then .head else "" end' "$gate")

# 2. The gate decided about this head. (The daily cap's refusal names no head: it is posted.)
if [ "$ok" = true ] || [ -n "$head" ]; then
  [ "$head" = "$HEAD_SHA" ] || die "gate.json is about another commit than the PR's head $HEAD_SHA"
fi

# 3. A refusal: post it. Nothing is recorded.
if [ "$ok" != true ]; then
  cb comment --gate "$gate" >"$T/body.md"
  post "$T/body.md"
  note "the gate refused PR #$PR: posted its refusal"
  exit 0
fi
slug=$(jq -r '.slug // ""' "$gate")
id=$(jq -r '.submission // ""' "$gate")
valid "$slug" "$RE_SLUG" || die "gate.json: the slug is malformed"
valid "$id" "$RE_ID" || die "gate.json: the submission id is malformed"

# 4. Still open, into main, at the head that was scored.
retry "PR #$PR: reading its state" - pr_view || die "could not read PR #$PR's state"
view=$(cat "$T/view.json")
if [ "$(jq -r '.state // ""' <<<"$view")" != OPEN ] ||
  [ "$(jq -r '.headRefOid // ""' <<<"$view")" != "$HEAD_SHA" ] ||
  [ "$(jq -r '.baseRefName // ""' <<<"$view")" != main ]; then
  note "PR #$PR is closed, retargeted or pushed again since $HEAD_SHA was scored; nothing to do"
  exit 0
fi

# 5. The head's objects (never checked out).
git fetch -q --no-tags origin "+refs/pull/$PR/head:refs/cb/head"
[ "$(git rev-parse refs/cb/head)" = "$HEAD_SHA" ] || die "refs/pull/$PR/head moved since $HEAD_SHA was scored"

# 6. No claim (no score.json, or one that is not a JSON object): say so on the PR, and fail.
if ! regular "$score" || ! jq -e 'type == "object"' "$score" >/dev/null 2>&1; then
  cb comment --gate "$gate" >"$T/body.md"
  printf '\n%s\n' "The score job failed; see the Submission run. Push again or ask the maintainer to re-run it." >>"$T/body.md"
  post "$T/body.md"
  die "the Submission run left no score.json, or one that is not a JSON object"
fi

# 7. One attempt: re-gate on origin's main as just fetched, record, commit. Runs in a subshell
# (push_main); what the steps below need is left in $T.
build() {
  local base k a b status
  rm -rf "$T/land" "$T/land.json" "$T/entry.json" "$T/landed"
  base=$(git rev-parse HEAD)
  cb gate --base "$base" --head "$HEAD_SHA" --actor "$LOGIN" --out "$T/land" --json "$T/land.json" || true
  regular "$T/land.json" || die "the landing gate wrote no land.json"
  if [ "$(jq -r '.ok == true' "$T/land.json")" != true ]; then
    # Main moved since the Submission gate: another PR landed this tree or this id. The
    # refusal is the PR's only comment.
    cb comment --gate "$T/land.json" >"$T/body.md"
    post "$T/body.md"
    note "the landing gate refused PR #$PR: posted its refusal"
    nothing_to_push
  fi
  for k in slug submission patch_sha tree head; do
    a=$(jq -r --arg k "$k" '.[$k] // "" | tostring' "$gate")
    b=$(jq -r --arg k "$k" '.[$k] // "" | tostring' "$T/land.json")
    [ -n "$a" ] && [ "$a" = "$b" ] || die "the landing gate and the Submission gate disagree on $k"
  done
  cb record "$slug" --stage pr --gate "$T/land.json" --run "$score" --commit "$HEAD_SHA" \
    --by "$LOGIN" --by-id "$LOGIN_ID" --pr "$PR" --at "$(date -u +%FT%TZ)" >"$T/entry.json"
  status=$(jq -r '.entry.status // ""' "$T/entry.json")
  valid "$status" "$RE_STATUS" || die "cb record: malformed status"
  git add -- "challenges/$slug/results.jsonl"
  case $status in
    valid_claim_better | valid_not_promoted)
      git checkout "$HEAD_SHA" -- "challenges/$slug/submissions/$id.patch"
      printf 'submission: %s/%s (PR #%s)\n\nSubmitted-by: %s\nSubmitted-by-id: %s\nPR: %s\n' \
        "$slug" "$id" "$PR" "$LOGIN" "$LOGIN_ID" "$PR" >"$T/message"
      # No [skip actions]: this push starts Accept.
      bot commit -q --author "$LOGIN <$LOGIN_ID+$LOGIN@users.noreply.github.com>" -F "$T/message"
      : >"$T/landed"
      ;;
    *)
      bot commit -q -m "results: PR #$PR $slug/$id $status [skip actions]"
      ;;
  esac
}
set +e
push_main build
rc=$?
set -e
if [ "$rc" = 2 ]; then
  exit 0
fi

# From here the push has either happened (rc 0) or not. Once it has, nothing may fail the job
# or leave a landed patch's PR open: each later step that fails is a ::warning:: that says what
# DID happen (the landing commit is named), and the job still succeeds.
pushed=''
if [ "$rc" = 0 ]; then
  pushed=$(git rev-parse --short HEAD 2>/dev/null) || pushed=unknown
fi
after_push() { # after_push <what failed>: a warning that names what is on main
  if [ -e "$T/landed" ]; then
    warn "PR #$PR: $slug/$id DID land on main as $pushed, but $1"
  else
    warn "PR #$PR: its entry is on main as $pushed, but $1"
  fi
}

# 8. Landed: the "Landed" comment, then close the PR, before the score comment, so nothing after
# the push can leave it open. Two calls, not `gh pr close --comment` (which comments, then
# closes): each is retried on its own, the comment only if its marker is not on the PR yet, the
# close only while the PR is still open.
if [ "$rc" = 0 ] && [ -e "$T/landed" ]; then
  checks="scores it twice more against the record"
  if [ -d "challenges/$slug/judge/differential" ]; then
    checks="$checks and runs the Haskell differential"
  fi
  printf '%s\n' "Landed on main as $pushed. Accept $checks, then posts its verdict on this pull request; the verdict is also recorded in results.jsonl and shown on the site." >"$T/landed.md"
  post "$T/landed.md" || after_push "the Landed comment could not be posted"
  if retry "PR #$PR: closing it" closed gh pr close "$PR"; then
    note "PR #$PR: $slug/$id landed on main as $pushed"
  else
    after_push "closing the PR failed: close it by hand"
  fi
fi

# 9. The comment: the landing gate, the claim and the entry (or, if no entry was made, the
# Submission run's gate and claim).
comment() {
  if [ "$rc" = 0 ] && [ -e "$T/landed" ]; then
    # Without the entry: its status compares one run with the record's stored score, from another
    # machine and other samples, and entries it called "not promoted" have then become the record.
    cb comment --gate "$T/land.json" --score "$score" >"$T/body.md" || return 1
  elif regular "$T/entry.json" && regular "$T/land.json"; then
    cb comment --gate "$T/land.json" --score "$score" --entry "$T/entry.json" >"$T/body.md" || return 1
  else
    cb comment --gate "$gate" --score "$score" >"$T/body.md" || return 1
  fi
  if [ "$rc" != 0 ]; then
    printf '\n%s\n' "This attempt could not be recorded on main; the maintainer will see the failed Comment run." >>"$T/body.md" || return 1
  elif [ -e "$T/landed" ]; then
    local bips bar=" better than the record by the challenge's bar"
    bips=$(jq -r '.entry.min_improvement_bips // "" | tostring' "$T/entry.json" 2>/dev/null) || bips=''
    if valid "$bips" "$RE_NUM"; then
      bar=" at least $(awk -v b="$bips" 'BEGIN { printf "%g", b / 100 }')% better than the record"
    fi
    printf '\n%s\n' "**Valid, and the verdict is still to come.** One run cannot say whether this beats the record, whose score comes from other samples and perhaps another machine. Accept decides: its two more runs, paired with the record on the same samples, must each show it$bar. Its verdict will be posted on this pull request." >>"$T/body.md" || return 1
  else
    local status
    status=$(jq -r '.entry.status // ""' "$T/entry.json" 2>/dev/null) || status=''
    case $status in
      infra_failed)
        printf '\n%s\n' "**This is not a rejection.** The run failed on the judge's side (the runner failed, or the timing was too noisy to rank), and nothing landed. To run it again, close this pull request and reopen it; that counts as one of your 10 judged runs in 24 hours. If it keeps happening, say so here." >>"$T/body.md" || return 1
        ;;
      rejected)
        printf '\n%s\n' "Nothing landed. To try again, close this pull request and submit your fix under a new id. If the reason names something your patch cannot have done, it may be a fault in the judge: SECURITY.md says how to report it." >>"$T/body.md" || return 1
        ;;
    esac
  fi
  post "$T/body.md"
}
if [ "$rc" = 0 ]; then
  comment || after_push "its score comment could not be posted"
  exit 0
fi

# 10. Nothing pushed: the PR has its comment; the job fails.
comment
die "nothing was pushed to main for PR #$PR"
