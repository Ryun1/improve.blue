#!/usr/bin/env bash
# Accept's record job: decides the planned attempt from its two claims (and, for a promotion,
# the Haskell differential), appends the verdict to results.jsonl and pushes it to main.
#
# Env: SLUG ID STAGE LANDING BY BY_ID PR SHA (the plan job's outputs), RUNS (the score-1/ and
# score-2/ artifacts; for a timed challenge score-<lane>/), TIMED (the plan's: true for a timed
# challenge), LANES and LANES_AGAIN (its two rounds of lanes, lib.sh's lanes_on_cpu), DIFFERENTIAL (the differential job's differential.json),
# SCORE_RESULT DIFFERENTIAL_RESULT (the jobs' results; logged only).
# Working directory: a full checkout of main whose origin can push (the deploy key).
#
# A timed challenge's two claims are those of the first two lanes that found the scoring CPU. With
# fewer than two, NOTHING is recorded and the job fails, as when the differential could not run.
#
# A missing claim is recorded as infra_failed. For a promotion, the Haskell differential's
# "outcome" (differential.sh) decides first:
# - agreed: the claims are recorded as they are;
# - disagreed, judge_failed or not_compared: every valid claim becomes infra_failed with no
#   value (a rejected one stays rejected), so a landed program is never promoted (or its value
#   recorded) unless the Haskell evaluator agreed with ours. The program is the likely cause, and
#   such entries count towards cb pending's strikes: the third leaves the id for the maintainer
#   and lets the queue behind it move. The reason is in the claims and in this job's log
#   (cb record's own entry gives a fixed reason for infra_failed);
# - not_run, or no differential.json, or no outcome this script knows (the executable could not
#   be fetched, say): NOTHING is recorded and the job fails, so the patch stays pending; Accept's
#   next job does not dispatch after a failed record, and the daily run or the next landing
#   tries again. An outage must not give an honest patch strikes.
# Two exceptions pass without a run: a challenge with no judge/differential/ ("not_applicable"),
# and the macOS rehearsal (CB_REHEARSAL=1 on Darwin, "ran": false), where the Haskell executable
# cannot run.
# A rejected promotion's patch is deleted in the same commit as its verdict.
set -euo pipefail
here=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ci/lib.sh
. "$here/lib.sh"

need SLUG "$RE_SLUG"
need STAGE "$RE_STAGE"
need SHA "$RE_SHA"
need TIMED "$RE_FLAG"
if [ "$STAGE" = promotion ]; then
  need ID "$RE_ID"
  need LANDING "$RE_SHA"
  need BY "$RE_LOGIN"
  need BY_ID "$RE_NUM"
  need PR "$RE_NUM"
else
  [ -z "${ID:-}" ] || die "a baseline has no id"
fi
[ -n "${RUNS:-}" ] || die "RUNS is not set"
for r in "${SCORE_RESULT:-}" "${DIFFERENTIAL_RESULT:-}"; do
  valid "$r" '^[a-z_]{0,20}$' || die "SCORE_RESULT or DIFFERENTIAL_RESULT is malformed"
done
note "score jobs: ${SCORE_RESULT:-unknown}; differential job: ${DIFFERENTIAL_RESULT:-unknown}"

T=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/record.XXXXXX")
# The temp directory goes on any exit; the exit status is the script's.
trap 'rm -rf "$T"' EXIT
regular() { [ -f "$1" ] && [ ! -L "$1" ]; }

# The claims.
lanes=$'1\n2'
if [ "$TIMED" = true ]; then
  lanes=$(lanes_on_cpu "${LANES:-}" "${LANES_AGAIN:-}") || die "LANES or LANES_AGAIN is not a round's outputs"
  if [ "$(grep -c . <<<"$lanes" || true)" -lt 2 ]; then
    die "fewer than two runners had the scoring CPU ($SCORING_CPU), so nothing is recorded for $SLUG: a landed patch stays pending (the daily Accept run or the next landing retries it)"
  fi
fi
for n in 1 2; do
  lane=$(sed -n "${n}p" <<<"$lanes")
  f=$RUNS/score-$lane/score.json
  if regular "$f" && jq -e 'type == "object"' "$f" >/dev/null 2>&1; then
    cp "$f" "$T/r$n.json"
  else
    reason="score job $n failed or timed out"
    [ ! -e "$f" ] || reason="score job $n left an unreadable score.json"
    warn "$reason: recorded as infra_failed"
    jq -n --arg slug "$SLUG" --arg sub "${ID:-baseline}" --arg reason "$reason" \
      '{slug: $slug, submission: $sub, status: "infra_failed", reason: $reason, value: null, metrics: {}}' \
      >"$T/r$n.json"
  fi
done

# The differential.
if [ "$STAGE" = promotion ]; then
  f=${DIFFERENTIAL:-}
  pass=false
  failed='' # what the differential found against the program, in words
  passed_as='ran and agreed'
  detail='the differential job left no differential.json'
  if [ -n "$f" ] && regular "$f" && jq -e 'type == "object"' "$f" >/dev/null 2>&1; then
    detail=$(jq -r '.detail // "no detail" | tostring' "$f")
    outcome=$(jq -r '.outcome // "" | tostring' "$f")
    case $outcome in
      disagreed) failed='the evaluators disagree' ;;
      judge_failed) failed='the judge failed on this program' ;;
      not_compared) failed='not compared' ;;
    esac
    if [ -n "$failed" ]; then
      :
    elif [ "$outcome" = agreed ] && [ "$(jq -r '.ran == true and .ok == true' "$f")" = true ]; then
      pass=true
    elif [ "$(jq -r '.not_applicable == true' "$f")" = true ] &&
      [ ! -d "challenges/$SLUG/judge/differential" ]; then
      # Only a challenge that has no differential (accept-differential.sh) may skip it.
      pass=true
      passed_as='not applicable (no judge/differential/)'
    elif [ "${CB_REHEARSAL:-}" = 1 ] && [ "$(uname -s)" = Darwin ] &&
      [ "$(jq -r '.ran == false' "$f")" = true ]; then
      warn "differential not run (macOS rehearsal)"
      pass=true
      passed_as='accepted without a run (macOS rehearsal only)'
    fi
  fi
  if $pass; then
    note "differential: $passed_as"
  elif [ -z "$failed" ]; then
    # The detail is the differential's own text: cut, one line, after fixed words.
    printf '::error::%s\n' "the Haskell differential could not run, so nothing is recorded and $SLUG/$ID stays pending (the daily Accept run or the next landing retries it): $(printf '%s' "$detail" | tr -c '[:print:]' ' ' | cut -c1-200)"
    exit 1
  else
    # As above: the differential's own text, cut to one line, after fixed words.
    warn "the Haskell differential: $failed: every valid claim is recorded as infra_failed: $(printf '%s' "$detail" | tr -c '[:print:]' ' ' | cut -c1-200)"
    for n in 1 2; do
      jq --arg d "$detail" --arg failed "$failed" 'if .status == "valid" then
          .status = "infra_failed"
          | .value = null
          | .reason = ("differential: " + $failed + ": " + ($d | gsub("[[:cntrl:]]"; " ") | .[0:200]))
        else . end' "$T/r$n.json" >"$T/r$n.tmp"
      mv "$T/r$n.tmp" "$T/r$n.json"
    done
  fi
fi

# One attempt: record on origin's main as just fetched, commit (push_main runs it in a subshell).
build() {
  local at status remove suffix='' message
  at=$(date -u +%FT%TZ)
  if [ "$STAGE" = baseline ]; then
    cb record "$SLUG" --stage baseline --run "$T/r1.json" --run "$T/r2.json" --commit "$SHA" \
      --by baseline --at "$at" >"$T/decision.json"
  else
    cb record "$SLUG" --stage promotion --id "$ID" --run "$T/r1.json" --run "$T/r2.json" \
      --commit "$LANDING" --by "$BY" --by-id "$BY_ID" --pr "$PR" --at "$at" >"$T/decision.json"
  fi
  status=$(jq -r '.entry.status // ""' "$T/decision.json")
  valid "$status" "$RE_STATUS" || die "cb record: malformed status"
  remove=$(jq -r '.remove // ""' "$T/decision.json")
  git add -- "challenges/$SLUG/results.jsonl"
  if [ -n "$remove" ]; then
    [ "$STAGE" = promotion ] && [ "$remove" = "challenges/$SLUG/submissions/$ID.patch" ] ||
      die "cb record asked to remove a path other than challenges/$SLUG/submissions/$ID.patch"
    git rm -q -- "$remove"
    suffix="; removed submissions/$ID.patch"
  fi
  if [ "$STAGE" = baseline ]; then
    message="results: $SLUG baseline [skip actions]"
  else
    message="results: $SLUG $ID promotion $status$suffix [skip actions]"
  fi
  bot commit -q -m "$message"
}
set +e
push_main build
rc=$?
set -e
[ "$rc" = 0 ] || die "the verdict was not pushed to main"
jq -c '.entry | {stage, submission, status, value, reason}' "$T/decision.json"
