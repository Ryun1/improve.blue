#!/usr/bin/env bash
# Should this score job leave its run to another machine? Timed challenges only.
#
#   noisy-cpu.sh SLUG N    outputs moved_N=true on a noisy CPU, else moved_N=false
#
# A runner's CPU cannot be chosen, and a job cannot change its machine. So Accept's score job asks
# this first, and on a noisy CPU it times nothing: score_again scores run N on a new runner, which
# is taken as it comes (two noisy ones in a row: about 1 run in 30).
#
# Env: NOISY_CPUINFO (for tests; default /proc/cpuinfo). Working directory: the repository root.
set -euo pipefail
here=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ci/lib.sh
. "$here/lib.sh"

[ $# = 2 ] || die "usage: noisy-cpu.sh SLUG N"
valid "$1" "$RE_SLUG" || die "noisy-cpu.sh: malformed slug"
valid "$2" '^[12]$' || die "noisy-cpu.sh: N is 1 or 2"
toml=challenges/$1/challenge.toml
[ -f "$toml" ] || die "noisy-cpu.sh: there is no challenge $1"

moved=false
if is_timed "$toml" && model=$(noisy_cpu "${NOISY_CPUINFO:-/proc/cpuinfo}"); then
  moved=true
  note "$model is a noisy CPU: run $2 of $1 is left to another machine"
fi
out "moved_$2" '^(true|false)$' "$moved"
