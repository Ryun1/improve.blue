#!/usr/bin/env bash
# Submission's claim job, for a timed challenge: leaves the claim of the first lane that found the
# scoring CPU in ./score.json, which is what Comment reads. Without one it fails and leaves nothing,
# as when a score job fails: Comment says so on the pull request.
#
# Env: LANES, LANES_AGAIN (the two rounds' outputs, as toJSON prints them; empty for a round that
# did not run), RUNS (the score-<lane>/ artifacts).
set -euo pipefail
here=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ci/lib.sh
. "$here/lib.sh"

[ -n "${RUNS:-}" ] || die "RUNS is not set"
lanes=$(lanes_on_cpu "${LANES:-}" "${LANES_AGAIN:-}") || die "claim.sh: LANES or LANES_AGAIN is not a round's outputs"
lane=$(sed -n 1p <<<"$lanes")
[ -n "$lane" ] || die "no runner had the scoring CPU ($SCORING_CPU), so nothing was scored: run this workflow again"
f=$RUNS/score-$lane/score.json
[ -f "$f" ] && [ ! -L "$f" ] || die "lane $lane left no score.json"
cp "$f" score.json
note "the claim is lane $lane's"
