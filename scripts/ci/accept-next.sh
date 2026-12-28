#!/usr/bin/env bash
# Accept's next job. Each challenge has its own drain: `accept.yml -f slug=<slug>`, one run at
# a time per challenge (concurrency group accept-<slug>), each run deciding one id. Drains of
# different challenges run side by side; each verdict touches only its own results.jsonl and
# push_main rebuilds it on the main it fetched, so they do not conflict.
#
# With SLUG (after a verdict for that challenge): dispatches its drain again if it still has a
# pending patch, then dispatches Site: the verdict's push is [skip actions] and outside Site's
# push paths, and a run this job's token dispatched never fires Site's workflow_run, so nothing
# else would rebuild the site with it (a token's dispatch does start a run). Without SLUG (a landing push, the daily run or a dispatch with no input: the
# fan-out): dispatches one drain for every patch-mode challenge with a pending patch.
#
# A dispatch that fails is retried (retry, lib.sh). One that still fails does not stop the others
# or Site's; the job then exits 1, naming what was not dispatched. A dispatch whose answer was
# lost is sent twice, which does no harm: a drain plans from main as it is when it starts.
#
# Env: REPO (owner/name), GH_TOKEN (actions: write); SLUG ID (what this run decided; may be
# empty); CB_RETRIES and CB_RETRY_SLEEP (retry; optional).
# Working directory: a full-history checkout of main.
set -euo pipefail
here=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ci/lib.sh
. "$here/lib.sh"

need REPO "$RE_REPO"
only=''
if [ -n "${SLUG:-}" ]; then
  need SLUG "$RE_SLUG"
  only=$SLUG
  if valid "${ID:-}" "$RE_ID"; then note "this run decided $SLUG/$ID"; fi
fi

# The verdict was pushed after this job's checkout was made.
git fetch -q origin +refs/heads/main:refs/remotes/origin/main
git reset -q --hard origin/main

left=0
missed=''
# dispatch <what> <gh workflow run arguments...>: true if it was dispatched.
dispatch() {
  local what=$1
  shift
  if retry "dispatching $what" - gh workflow run "$@"; then return 0; fi
  missed="$missed${missed:+, }$what"
  return 1
}
for toml in challenges/*/challenge.toml; do
  [ -f "$toml" ] || continue
  slug=${toml#challenges/}
  slug=${slug%/challenge.toml}
  valid "$slug" "$RE_SLUG" || continue
  [ -z "$only" ] || [ "$slug" = "$only" ] || continue
  is_patch_mode "$toml" || continue
  n=$(cb pending "$slug" | jq '.pending | length')
  valid "$n" "$RE_NUM" || die "cb pending $slug: unexpected output"
  [ "$n" != 0 ] || continue
  if dispatch "$slug's drain" accept.yml --ref main -R "$REPO" -f "slug=$slug"; then
    note "$slug: $n pending; dispatched its drain"
  fi
  left=$((left + n))
done
[ "$left" -gt 0 ] || note "nothing pending"
if [ -n "$only" ]; then
  if dispatch Site site.yml --ref main -R "$REPO"; then
    note "dispatched Site for $only's verdict"
  fi
fi
[ -z "$missed" ] || die "not dispatched: $missed; the daily run starts every pending drain again, and Site can be dispatched by hand"
