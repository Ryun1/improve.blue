#!/usr/bin/env bash
# Accept's notify job: posts a promotion's verdict as a comment on the entry's pull request
# (closed by then: Comment closed it when the patch landed), after the record job pushed it.
#
# Env: REPO (owner/name), GH_TOKEN (pull-requests: write), SLUG ID STAGE PR (the plan job's
# outputs); CB_RETRIES and CB_RETRY_SLEEP (retry, lib.sh; optional).
# Working directory: a checkout of main. It holds no secret and runs nothing from main but
# this script: it reads challenges/<slug>/results.jsonl as data.
#
# The verdict is read from main's results.jsonl (fetched again: the record job pushed it after
# this job's checkout was made): the last line with stage promotion for this id and PR. Never
# from an artifact. Every value put in the comment is checked against a regex, except the
# entry's reason (for a rejection, the compiler's or the judge's words about the participant's
# code), which is cut to one line of printable ASCII, without backticks or @, at most 600
# characters, and shown only inside a fenced code block: no Markdown, HTML, link, image or
# mention in it is rendered.
#
# Idempotent: the comment carries a hidden marker naming the slug, id, verdict time and status,
# and is not posted if a comment of the repository's bot on the PR already has it (a re-run of
# this job, or a post whose answer was lost and is retried).
#
# Never fails Accept for want of a comment: a missing entry, an unreadable results.jsonl or a
# GitHub API failure (after retries) is a ::warning:: and exit 0. Only malformed env fails it.
# The next job does not wait for this one.
set -euo pipefail
here=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ci/lib.sh
. "$here/lib.sh"

need REPO "$RE_REPO"
need SLUG "$RE_SLUG"
need STAGE "$RE_STAGE"
if [ "$STAGE" != promotion ]; then
  note "stage $STAGE: no pull request to tell"
  exit 0
fi
need ID "$RE_ID"
need PR "$RE_NUM"
export GH_REPO=$REPO

T=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/notify.XXXXXX")
# The temp directory goes on any exit; the exit status is the script's.
trap 'rm -rf "$T"' EXIT
regular() { [ -f "$1" ] && [ ! -L "$1" ]; }
# skip <why>: the verdict stays in results.jsonl and on the site; the job still succeeds.
skip() {
  warn "PR #$PR: $SLUG/$ID's verdict was not posted: $1"
  exit 0
}

# The verdict: main as it is now.
fetch_main() { git fetch -q origin +refs/heads/main:refs/remotes/origin/main; }
retry "fetching main" - fetch_main || skip "main could not be fetched"
git reset -q --hard origin/main || skip "main could not be checked out"
results=challenges/$SLUG/results.jsonl
regular "$results" || skip "there is no $results"
jq -c --arg id "$ID" --arg pr "$PR" \
  'select(type == "object" and .stage == "promotion" and .submission == $id
          and (.pr | tostring) == $pr)' "$results" >"$T/entries" 2>/dev/null ||
  skip "$results could not be read"
[ -s "$T/entries" ] || skip "no promotion entry for it in $results"
tail -n 1 "$T/entries" >"$T/entry.json"

# field <jq filter> <regex>: the entry's value, or empty if it does not match.
field() {
  local v
  v=$(jq -r "$1 // \"\" | tostring" "$T/entry.json")
  if valid "$v" "$2"; then printf '%s' "$v"; fi
}
RE_NUMBER='^[0-9]{1,15}(\.[0-9]{1,20})?([eE][-+]?[0-9]{1,3})?$'
RE_AT='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'
status=$(field .status "$RE_STATUS")
at=$(field .at "$RE_AT")
[ -n "$status" ] && [ -n "$at" ] || skip "the entry's status or time is malformed"
bips=$(field .min_improvement_bips "$RE_NUM")
value=$(field .value "$RE_NUMBER")
record=$(field '[.runs[]?.paired.submission? // empty] | first' "$RE_ID")
# The paired ratio, from cb's own words in a promoted or valid_not_promoted entry's reason
# ("candidate/record = R on the same samples ..."); nothing else is read from the reason here.
ratio=$(jq -r '.reason // "" | tostring
  | capture("^candidate/record = (?<r>[0-9.eE+-]{1,40}) on the same samples").r // ""' \
  "$T/entry.json" 2>/dev/null) || ratio=''
valid "$ratio" "$RE_NUMBER" || ratio=''
direction=$(sed -n 's/^[[:space:]]*direction[[:space:]]*=[[:space:]]*"\([a-z]*\)".*/\1/p' \
  "challenges/$SLUG/challenge.toml" 2>/dev/null | head -n 1) || direction=''

marker="<!-- cb:verdict $SLUG/$ID $at $status -->"
# comments: the bodies of the bot's comments on the PR, into comments.txt (only if gh succeeded).
comments() {
  gh api --paginate "repos/$REPO/issues/$PR/comments" \
    --jq '.[] | select(.user.login == "github-actions[bot]") | .body' >"$T/comments.tmp" &&
    mv "$T/comments.tmp" "$T/comments.txt"
}
# posted: a comment of the bot on the PR already carries the marker.
posted() { comments && grep -qF -- "$marker" "$T/comments.txt"; }
retry "PR #$PR: reading its comments" - comments || skip "its comments could not be read"
if grep -qF -- "$marker" "$T/comments.txt"; then
  note "PR #$PR: the verdict ($status at $at) is already posted"
  exit 0
fi

# untrusted: stdin as one line of printable ASCII, no backticks or @, at most 600 characters.
untrusted() {
  local s
  s=$(tr -c '[:print:]' ' ' | tr -d '`' | sed 's/@/(at)/g' | tr -s ' ')
  s=${s# }
  s=${s% }
  if [ "${#s}" -gt 600 ]; then s="${s:0:600} ..."; fi
  printf '%s' "${s:-(no reason recorded)}"
}
reason=$(jq -r '.reason // "" | tostring' "$T/entry.json" | untrusted)

# The bar as a percentage (250 bips: 2.5) and as a ratio (1.025).
bar_pct='' bar_ratio=''
if [ -n "$bips" ]; then
  bar_pct=$(awk -v b="$bips" 'BEGIN { printf "%g", b / 100 }')
  bar_ratio=$(awk -v b="$bips" 'BEGIN { printf "%.10g", 1 + b / 10000 }')
fi
# The ratio cut (not rounded) to 4 decimals, so it never shows past the bar when it is not, and
# for a challenge that maximises, how much better or worse that is.
paired=''
if [ -n "$ratio" ]; then
  r4=$(printf '%s' "$ratio" | sed -E 's/^([0-9]+)(\.([0-9]{0,4}))?[0-9]*$/\1.\3/')
  if valid "$r4" '^[0-9]+\.[0-9]{0,4}$'; then
    r4=$(awk -v r="${r4}0000" 'BEGIN { printf "%.4f", r }')
  else
    r4=$(awk -v r="$ratio" 'BEGIN { printf "%.4f", r }')
  fi
  paired="candidate/record = $r4"
  if [ "$direction" = maximise ]; then
    paired="$paired, $(awk -v r="$r4" 'BEGIN { d = (r - 1) * 100
      if (d >= 0) printf "%.2f%% better", d; else printf "%.2f%% worse", -d }')"
  fi
fi
against="the record"
[ -z "$record" ] || against="the record (\`$record\`)"
bar_line=''
[ -z "$bar_pct" ] || bar_line="A new record must be at least $bar_pct% better than the record on the same samples (candidate/record at least $bar_ratio)."
runs="Accept scored it twice more, each time with a fresh seed and paired with $against on the same samples"
if [ -d "challenges/$SLUG/judge/differential" ]; then
  differential=" The Haskell differential ran and agreed with the judge."
else
  differential=''
fi
claim="The score comment above was a claim from one Submission run, compared with the record's stored score; this verdict, from Accept's paired runs, is the one that counts."
page="https://improve.blue/$SLUG/index.html"
log="https://github.com/$REPO/blob/main/challenges/$SLUG/results.jsonl"

{
  printf '%s\n' "$marker"
  case $status in
    promoted)
      printf '### Accept: `%s` is the new record\n\n' "$ID"
      printf '`%s` is the new record for `%s`.\n\n' "$ID" "$SLUG"
      runs=${runs/the record/the previous record}
      if [ -n "$paired" ]; then
        printf '%s: %s.\n' "$runs" "$paired"
      else
        printf '%s.\n' "$runs"
      fi
      [ -z "$bar_line" ] || printf '%s\n' "$bar_line"
      [ -z "$differential" ] || printf '%s\n' "${differential# }"
      [ -z "$value" ] || printf '\nIts score, the mean of the two runs: %s.\n' \
        "$(awk -v v="$value" 'BEGIN { printf "%.6g", v }')"
      printf '\n%s\n' "$claim"
      ;;
    valid_not_promoted)
      printf '### Accept: `%s` is valid, but not a new record\n\n' "$ID"
      if [ -n "$paired" ]; then
        printf '%s: %s.\n' "$runs" "$paired"
      else
        printf '%s.\n' "$runs"
      fi
      [ -z "$bar_line" ] || printf '%s\n' "$bar_line"
      printf '\nThe patch stays on `main`.\n\n%s\n' "$claim"
      ;;
    rejected)
      printf '### Accept: `%s` is rejected\n\n' "$ID"
      printf 'Accept scored it twice more, each time with a fresh seed, and a run rejected it. The reason recorded:\n\n'
      printf '```text\n%s\n```\n\n' "$reason"
      if [ -e "challenges/$SLUG/submissions/$ID.patch" ]; then
        printf 'Its patch file is still on `main`.\n'
      else
        printf 'Its patch file has been removed from `main`, in the same commit as this verdict, and the id `%s` cannot be used again: to try again, submit a fix under a new id.\n' "$ID"
      fi
      ;;
    infra_failed)
      # Three infra_failed promotion entries and no other verdict leave an id for the maintainer
      # (cb pending; MAINTAINING.md, "A stuck patch").
      strikes=$(jq -s '[.[] | select(.status == "infra_failed")] | length' "$T/entries" 2>/dev/null) ||
        strikes=''
      printf '### Accept: no verdict yet for `%s`\n\n' "$ID"
      # Only a challenge with a differential can fail on it. Which way it failed is not in the
      # entry (cb record gives infra_failed a fixed reason), so all three are named.
      disagreed=''
      [ ! -d "challenges/$SLUG/judge/differential" ] ||
        disagreed=', or the Haskell differential did not end in agreement (the evaluators disagreed, the judge failed on this program, or a case could not be compared)'
      printf 'Accept could not decide it this time: `infra_failed`, which is not a rejection. It means a scoring run failed on the judge'"'"'s side (a runner failed or timed out, or the timing was too noisy to rank)%s. The reason recorded:\n\n' "$disagreed"
      printf '```text\n%s\n```\n\n' "$reason"
      if valid "$strikes" "$RE_NUM" && [ "$strikes" -ge 3 ]; then
        printf 'It now has %s `infra_failed` verdicts and no other, so Accept leaves it for the maintainer (MAINTAINING.md, "A stuck patch"). The patch stays on `main`; you need not do anything.\n' "$strikes"
      else
        printf 'The patch stays on `main`, and Accept tries it again in a later run; you need not do anything. After three `infra_failed` verdicts with no other, it is left for the maintainer.\n'
      fi
      ;;
    *)
      printf '### Accept: `%s` is recorded as `%s`\n' "$ID" "$status"
      ;;
  esac
  printf '\n[The challenge'"'"'s page](%s) · [results.jsonl](%s)\n' "$page" "$log"
} >"$T/body.md"

post() { gh pr comment "$PR" --body-file "$T/body.md"; }
retry "PR #$PR: posting the verdict" posted post || skip "the comment could not be posted"
note "PR #$PR: posted $SLUG/$ID's verdict ($status at $at)"
