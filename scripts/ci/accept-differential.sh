#!/usr/bin/env bash
# Accept's differential job: the Haskell differential on a landed submission, before its
# verdict (no promotion unless the Haskell evaluator agrees with ours). Writes ./differential.json
# (scripts/ci/differential.sh). The record job decides on its "outcome": it records the claims
# if the evaluators agreed, turns every valid claim into infra_failed if they disagreed, the
# judge failed on the program or a case could not be compared, and records nothing (the patch
# stays pending) if the differential could not run.
#
# The comparison gets 75 minutes, inside the job's 105 (accept.yml; the rest is for setup.sh and
# the download), where there is a `timeout` (Ubuntu; macOS has none): a program that takes longer
# ends in "judge_failed", not in a killed job that leaves no file and is retried for ever.
#
# Env: SLUG ID (the plan job's outputs). RUNNER_TEMP (falls back to TMPDIR, for the rehearsal).
# Working directory: a checkout of the planned commit of main. The judge is built from that
# checkout by the challenge's setup.sh, or is the prebuilt one its judges.pin pins (trusted
# either way); the participant's program is data that the judge and the Haskell executable
# evaluate. This job holds no secret.
set -euo pipefail
here=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ci/lib.sh
. "$here/lib.sh"
runner_hygiene

need SLUG "$RE_SLUG"
need ID "$RE_ID"
rt=${RUNNER_TEMP:-${TMPDIR:-/tmp}}
rt=${rt%/}

# A challenge without judge/differential/ has no Haskell evaluator to compare with: the C verify
# kit's verify already runs a frozen reference and an independent oracle on every case, and a
# judge built from Haskell (judge/haskell/) has no other evaluator. Say so; accept-record.sh
# accepts this only for such a challenge.
if [ ! -d "challenges/$SLUG/judge/differential" ]; then
  note "$SLUG has no judge/differential/: no Haskell differential applies"
  why="$SLUG is not a UPLC challenge"
  [ ! -d "challenges/$SLUG/judge/haskell" ] || why="$SLUG's own judge is built from Haskell"
  jq -n --arg why "$why" \
    '{ran: false, ok: null, not_applicable: true, detail: ("no Haskell differential: " + $why + " (no judge/differential/)")}' \
    >differential.json
  exit 0
fi

cb work "$SLUG" --from "$ID" --force
"$here/get-judge.sh" "$SLUG"
(cd "challenges/$SLUG" && ./setup.sh)
# fetch-uplc.sh refuses anywhere but a Linux x86_64 runner; differential.sh then reports
# what happened (not run, or an executable that is not the pinned one) in differential.json.
fetched=0
"challenges/$SLUG/judge/differential/fetch-uplc.sh" "$rt/uplc" || fetched=$?
[ "$fetched" = 0 ] || warn "fetch-uplc.sh exited $fetched: the differential cannot run"

seed=$(od -An -N4 -tu4 /dev/urandom | tr -d ' ')
valid "$seed" "$RE_NUM" || die "could not draw a seed"
note "differential for $SLUG/$ID with seed $seed"
bound=''
if command -v timeout >/dev/null 2>&1; then bound='timeout -k 60 75m'; fi
rc=0
$bound "$here/differential.sh" "$SLUG" "work/$SLUG/program.flat.hex" "$seed" \
  "$rt/uplc/uplc-x86_64-linux-ghc96" differential.json || rc=$?
# timeout exits 124, or 137 if it had to kill. differential.sh checks the executable before the
# program runs, so the time went on the program.
if [ -n "$bound" ] && { [ "$rc" = 124 ] || [ "$rc" = 137 ]; }; then
  detail='the comparison did not finish in 75 minutes'
  [ "$rc" = 124 ] || detail="$detail, or was killed"
  jq -n --arg seed "$seed" --arg d "$detail" \
    '{outcome: "judge_failed", ran: false, ok: false, seed: ($seed | tonumber), detail: $d}' >differential.json
fi
[ -f differential.json ] || die "differential.sh wrote no differential.json"
