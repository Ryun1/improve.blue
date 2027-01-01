#!/usr/bin/env bash
# Accept's plan job: what this run decides. One thing per run.
#
# Env: BASELINE, SLUG (workflow_dispatch inputs; either may be empty, not both set).
# Working directory: a full-history checkout of main (cb pending reads landing order from git).
#
# With BASELINE: that challenge's baseline, once. Outputs slug, stage=baseline, timed, sha.
# With SLUG: the first pending landed patch of that challenge only. Accept runs one drain per
# challenge (concurrency group accept-<slug>), so challenges are decided side by side.
# With neither (off a runner): the first pending landed patch, over the patch-mode challenges
# in name order. The workflow never plans with neither: that run fans out in its next job.
# Its author, their id and the PR come from the landing commit's trailers, which only
# Comment's land.sh writes. The landing commit is the newest commit that added the patch and has
# one valid trailer of each: an id can land again once its round is archived, and a file put back
# by hand carries no trailers. Outputs slug id stage=promotion timed landing by by_id pr sha.
# Nothing to do: no outputs (the other jobs are skipped).
set -euo pipefail
here=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ci/lib.sh
. "$here/lib.sh"

[ "$(git rev-parse --is-shallow-repository)" != true ] ||
  die "accept-plan.sh needs the full history (actions/checkout with fetch-depth: 0)"
sha=$(git rev-parse HEAD)
valid "$sha" "$RE_SHA" || die "cannot read HEAD"

if [ -n "${BASELINE:-}" ] && [ -n "${SLUG:-}" ]; then
  die "baseline and slug are both set; give one"
fi
# out_timed <challenge.toml>: whether its runs must be on the scoring CPU.
out_timed() {
  local timed=false
  if is_timed "$1"; then timed=true; fi
  out timed "$RE_FLAG" "$timed"
}
only=''
if [ -n "${SLUG:-}" ]; then
  valid "$SLUG" "$RE_SLUG" || die "slug: not a challenge slug"
  [ -f "challenges/$SLUG/challenge.toml" ] || die "slug: there is no challenge $SLUG"
  is_patch_mode "challenges/$SLUG/challenge.toml" || die "slug: $SLUG is not a patch-mode challenge"
  only=$SLUG
fi

if [ -n "${BASELINE:-}" ]; then
  valid "$BASELINE" "$RE_SLUG" || die "baseline: not a challenge slug"
  slug=$BASELINE
  toml=challenges/$slug/challenge.toml
  [ -f "$toml" ] || die "baseline: there is no challenge $slug"
  is_patch_mode "$toml" || die "baseline: $slug is not a patch-mode challenge"
  results=challenges/$slug/results.jsonl
  if [ -f "$results" ] &&
    [ "$(jq -s '[.[] | select(.stage == "baseline")] | length' "$results")" != 0 ]; then
    die "baseline: $slug already has a baseline entry in results.jsonl"
  fi
  out slug "$RE_SLUG" "$slug"
  out stage "$RE_STAGE" baseline
  out_timed "$toml"
  out sha "$RE_SHA" "$sha"
  note "recording the baseline of $slug at $sha"
  exit 0
fi

# trailer <key> <commit>: the trailer's value(s), one per line.
trailer() { git log -1 --format="%(trailers:key=$1,valueonly)" "$2"; }

for toml in challenges/*/challenge.toml; do
  [ -f "$toml" ] || continue
  slug=${toml#challenges/}
  slug=${slug%/challenge.toml}
  valid "$slug" "$RE_SLUG" || continue
  [ -z "$only" ] || [ "$slug" = "$only" ] || continue
  is_patch_mode "$toml" || continue
  pending=$(cb pending "$slug") || die "cb pending $slug failed"
  jq -e '(.pending | type) == "array" and (.stuck | type) == "array"' <<<"$pending" >/dev/null ||
    die "cb pending $slug: unexpected output"
  stuck=$(jq -r '.stuck[]' <<<"$pending")
  while IFS= read -r id; do
    [ -n "$id" ] || continue
    valid "$id" "$RE_ID" || id='(malformed id)'
    warn "$slug/$id: three infra_failed promotion runs; left for the maintainer"
  done <<<"$stuck"
  ids=$(jq -r '.pending[]' <<<"$pending")
  while IFS= read -r id; do
    [ -n "$id" ] || continue
    if ! valid "$id" "$RE_ID"; then
      echo "::error::$slug: cb pending listed a malformed id; skipped"
      continue
    fi
    adds=$(git log --diff-filter=A --format=%H -- "challenges/$slug/submissions/$id.patch")
    landing=''
    while IFS= read -r commit; do
      valid "$commit" "$RE_SHA" || continue
      by=$(trailer Submitted-by "$commit")
      by_id=$(trailer Submitted-by-id "$commit")
      pr=$(trailer PR "$commit")
      if valid "$by" "$RE_LOGIN" && valid "$by_id" "$RE_NUM" && valid "$pr" "$RE_NUM"; then
        landing=$commit
        break
      fi
    done <<<"$adds"
    if [ -z "$landing" ]; then
      echo "::error::$slug/$id: no landing commit with one valid Submitted-by, Submitted-by-id and PR trailer each; skipped (the maintainer decides it)"
      continue
    fi
    out slug "$RE_SLUG" "$slug"
    out id "$RE_ID" "$id"
    out stage "$RE_STAGE" promotion
    out_timed "$toml"
    out landing "$RE_SHA" "$landing"
    out by "$RE_LOGIN" "$by"
    out by_id "$RE_NUM" "$by_id"
    out pr "$RE_NUM" "$pr"
    out sha "$RE_SHA" "$sha"
    note "deciding $slug/$id (landed in $landing, PR #$pr by $by)"
    exit 0
  done <<<"$ids"
done
note "nothing pending"
