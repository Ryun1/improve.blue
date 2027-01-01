#!/usr/bin/env bash
# Scores one claim into ./score.json.
#
#   score.sh pr SLUG DIR          the gate's export (Submission's score job)
#   score.sh baseline SLUG ['']   the baseline (Accept, baseline run)
#   score.sh promotion SLUG ID    a landed patch against the record (Accept)
#
# Sandboxed (--sandbox: as nobody, no network) on Linux. An infra_failed claim is scored once more
# from scratch: one infrastructure failure should not decide a drain, nor cost a participant
# another of the day's runs. A PR's claim is not, if its first run took over PR_RETRY_SECS: two
# such runs may not fit in Submission's 45 minutes, and then there is no claim at all.
# Prints {status, value, reason}. Exits non-zero only when there is no score.json: a rejection is
# a claim like any other (cb score exits 0 for it).
set -euo pipefail
here=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ci/lib.sh
. "$here/lib.sh"
runner_hygiene

[ $# -ge 2 ] && [ $# -le 3 ] || die "usage: score.sh pr|baseline|promotion SLUG [DIR|ID]"
mode=$1
slug=$2
arg=${3-}
valid "$slug" "$RE_SLUG" || die "score.sh: malformed slug"
case $mode in
  pr)
    case $arg in '' | -*) die "score.sh pr: no submission directory" ;; esac
    [ -d "$arg" ] || die "score.sh pr: $arg is not a directory"
    args=(--submission "$arg")
    ;;
  baseline)
    [ -z "$arg" ] || die "score.sh baseline takes no third argument"
    args=(--baseline)
    ;;
  promotion)
    valid "$arg" "$RE_ID" || die "score.sh promotion: malformed id"
    args=(--id "$arg" --against-record)
    ;;
  *) die "usage: score.sh pr|baseline|promotion SLUG [DIR|ID]" ;;
esac
if [ "$(uname -s)" = Linux ]; then
  args+=(--sandbox)
fi

# The phase timeline, on stderr only (never in score.json): `cb score` prints nothing until it is
# done, so the log alone cannot say where a job's minutes went (fetching the prebuilt
# judge, installing packages, the judge's build, a C submission's build, verify, bench, the
# record's bench). Every 5 s, the set of the judge's processes running is sampled from ps, and
# a line `score.sh: +<secs>s <names>` is printed whenever that set changes, and `+<secs>s done`
# when scoring ends. It reads process names only, and stops with the script.
timeline_start=$SECONDS
PR_RETRY_SECS=${PR_RETRY_SECS:-900} # overridden in tests only
valid "$PR_RETRY_SECS" '^(0|[1-9][0-9]{0,4}|-1)$' || die "score.sh: PR_RETRY_SECS is malformed"
timeline() {
  local start=$timeline_start last='' now
  while sleep 5; do
    now=$(ps -e -o comm= 2>/dev/null | sed 's#.*/##' |
      grep -xE 'curl|setup\.sh|build\.sh|apt-get|dpkg|rustup|cargo|rustc|zstd|tar|cc|cc1|gcc|gcc-[0-9]+|clang|clang-[0-9]+|ld|valgrind.*|memcheck.*|verify|bench|uplc-judge|wrapper-cases|cases' |
      LC_ALL=C sort -u | tr '\n' ' ') || now=''
    if [ "$now" != "$last" ]; then
      printf 'score.sh: +%ss %s\n' "$((SECONDS - start))" "${now:-(no judge process)}" >&2
      last=$now
    fi
  done
}
timeline_pid=''
stop_timeline() {
  if [ -n "$timeline_pid" ]; then
    kill "$timeline_pid" 2>/dev/null || true
    wait "$timeline_pid" 2>/dev/null || true
    timeline_pid=''
    printf 'score.sh: +%ss done\n' "$((SECONDS - timeline_start))" >&2
  fi
}
trap stop_timeline EXIT

score() {
  rm -f score.json
  cb score "$slug" "${args[@]}" --out score.json || true
}
timeline &
timeline_pid=$!
"$here/get-judge.sh" "$slug" # the pinned prebuilt judge, if there is one; else setup.sh builds
"$here/get-toolchain.sh" "$slug" # and a Haskell challenge's pinned toolchain, likewise
score
retry=true
if [ "$mode" = pr ] && [ "$((SECONDS - timeline_start))" -gt "$PR_RETRY_SECS" ]; then retry=false; fi
if $retry && [ -f score.json ] && [ "$(jq -r '.status' score.json)" = infra_failed ]; then
  warn "infra_failed; scoring once more from scratch"
  jq -c '{status, value, reason}' score.json || true
  mv score.json score-infra.json
  # The sandbox leaves files that only root may delete.
  if [ "$(uname -s)" = Linux ]; then
    sudo rm -rf "${TMPDIR:-/tmp}"/cb-score-*
  fi
  score
fi
stop_timeline
[ -f score.json ] || die "cb score wrote no score.json"
jq -c '{status, value, reason}' score.json
