#!/usr/bin/env bash
# Is this machine one to score a timed challenge on?
#
#   scoring-cpu.sh LANE    outputs lane_LANE=true on the scoring CPU (lib.sh, SCORING_CPU), else false
#
# A runner's CPU cannot be chosen, and a job cannot change its machine. So Submission and Accept
# start a round of jobs, the lanes, and each asks this before it scores. A lane on another CPU
# scores nothing. pick-lanes.sh says whether enough lanes were on it, and a second round runs if not.
#
# Env: SCORING_CPUINFO (for tests; default /proc/cpuinfo).
set -euo pipefail
here=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ci/lib.sh
. "$here/lib.sh"

[ $# = 1 ] || die "usage: scoring-cpu.sh LANE"
valid "$1" "$RE_LANE" || die "scoring-cpu.sh: LANE is 1 to 20"
cpuinfo=${SCORING_CPUINFO:-/proc/cpuinfo}
here_too=false
if scoring_cpu "$cpuinfo"; then here_too=true; fi
# The model is the machine's own text: printed after other words, never as a workflow command.
printf 'lane %s: the scoring CPU is %s; this is %s\n' "$1" "$SCORING_CPU" "$(cpu_name "$cpuinfo" || true)"
out "lane_$1" "$RE_FLAG" "$here_too"
