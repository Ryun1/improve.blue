#!/usr/bin/env bash
# Did enough lanes of a timed challenge's score find the scoring CPU (scoring-cpu.sh)?
#
#   pick-lanes.sh WANT    outputs enough=true when at least WANT (1 or 2) did, else false
#
# Env: LANES (the round's outputs, as toJSON prints them).
set -euo pipefail
here=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ci/lib.sh
. "$here/lib.sh"

[ $# = 1 ] || die "usage: pick-lanes.sh WANT"
valid "$1" '^[12]$' || die "pick-lanes.sh: WANT is 1 or 2"
lanes=$(lanes_on_cpu "${LANES:-}") || die "pick-lanes.sh: LANES is not a round's outputs"
found=$(grep -c . <<<"$lanes" || true)
enough=false
if [ "$found" -ge "$1" ]; then enough=true; fi
note "$found lane(s) on the scoring CPU ($SCORING_CPU), $1 wanted"
out enough "$RE_FLAG" "$enough"
