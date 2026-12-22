#!/usr/bin/env bash
# differential.sh SLUG PROGRAM SEED UPLC_EXE OUT
#
# The Haskell differential for one landed submission, at Accept: the program run by the judge
# and by the pinned Haskell uplc on fresh cases (SEED), compared budget for budget and result
# for result by the kit's `uplc-judge differential`. Three runs: the verify cases, the
# workload cases, and the wrapper cases with the program inside judge/wrapper/wrapper.flat.hex.
#
# The judge's own differential check on fixed inputs (toy programs, probes, divergence probes)
# is judge/differential/run-ci.sh, which CI runs on judge changes. This script calls
# uplc-judge the same way, without --raw, on this submission's program only.
#
# Paths resolve from the working directory: challenges/SLUG/judge/bin/ must hold the judge
# (setup.sh). Writes OUT:
#   {"outcome": <below>, "ran": bool, "ok": bool|null, "seed": SEED, "verify": <report>,
#    "workload": <report>, "wrapper": <report>,
#    "detail": "<the first run and case with that outcome, or N cases agree>"}
# "ran" is true when all three ran; "ok" is null when none failed but one did not run.
# "outcome", the most serious of the three runs' (in this order), is what Accept decides on:
#   disagreed     a case where the two evaluators differ;
#   judge_failed  uplc-judge refused the program (its memory cap included), crashed, or printed
#                 an error or no report;
#   not_compared  no case differs, but one could not be compared (a Haskell timeout, say);
#   not_run       there was nothing to run it with, whatever the program;
#   agreed        every case agrees.
# The executable's sha256 is checked against judge/differential/uplc.pin before uplc-judge runs:
# if it is missing, unreadable or another, the outcome is not_run and uplc-judge never runs. So
# what fails after that is put down to the program.
# Exit (the most serious wins, 1 > 2 > 3 > 0): 0 every case agrees; 1 a case disagrees or the
# program was refused; 2 an error (I/O, judge, a case not compared, the executable is not the
# pinned one); 3 not run (no executable, or none for this platform).
set -euo pipefail
here=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ci/lib.sh
. "$here/lib.sh"
runner_hygiene

[ $# -eq 5 ] || die "usage: differential.sh SLUG PROGRAM SEED UPLC_EXE OUT"
slug=$1 program=$2 seed=$3 exe=$4 result=$5
valid "$slug" "$RE_SLUG" || die "differential.sh: malformed slug"
valid "$seed" '^[0-9]{1,19}$' || die "differential.sh: the seed is not a number"
j=challenges/$slug/judge
wrapper=$j/wrapper/wrapper.flat.hex

tmp=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/differential.XXXXXX")
trap 'rm -rf "$tmp"' EXIT

# early <detail> [exit]: could not even start; OUT says why, exit 2 (or 3: "ok" is then null).
early() {
  jq -n --arg seed "$seed" --arg d "$1" --arg rc "${2:-2}" \
    '{outcome: "not_run", ran: false, ok: (if $rc == "3" then null else false end), seed: ($seed | tonumber),
      verify: null, workload: null, wrapper: null, detail: $d}' \
    >"$result"
  jq -c '{outcome, ran, ok, seed, detail}' "$result"
  exit "${2:-2}"
}
[ -f "$program" ] || early "no program file at $program"
for b in cases wrapper-cases uplc-judge; do
  [ -x "$j/bin/$b" ] || early "$j/bin/$b is missing: run challenges/$slug/setup.sh first"
done
[ -f "$wrapper" ] || early "no $wrapper"
# The executable, before anything that depends on the program.
pin=$j/differential/uplc.pin
want=$(sed -n 's/^sha256=//p' "$pin" 2>/dev/null) || want=''
valid "$want" '^[0-9a-f]{64}$' || early "no sha256 in $pin"
[ -e "$exe" ] || early "not run: no Haskell uplc at $exe" 3
got=''
if [ -f "$exe" ] && [ -r "$exe" ]; then got=$(shasum -a 256 <"$exe" | cut -c1-64) || got=''; fi
valid "$got" '^[0-9a-f]{64}$' || early "the Haskell uplc at $exe cannot be read"
[ "$got" = "$want" ] || early "the Haskell uplc's sha256 is $got, uplc.pin says $want"
"$j/bin/cases" --seed "$seed" --set verify >"$tmp/verify-cases.json" || early "cases --set verify failed"
"$j/bin/cases" --seed "$seed" --set workload >"$tmp/workload-cases.json" || early "cases --set workload failed"
"$j/bin/wrapper-cases" --seed "$seed" >"$tmp/wrapper-cases.json" || early "wrapper-cases failed"

# compare <name> [--wrapper FILE]: one uplc-judge run on <name>'s cases; its report in
# $tmp/<name>.json, its exit status (0-3) in $tmp/<name>.rc.
compare() {
  local name=$1 rc=0
  shift
  "$j/bin/uplc-judge" differential --program "$program" --cases "$tmp/$name-cases.json" \
    --uplc "$exe" "$@" >"$tmp/$name.json" 2>"$tmp/$name.err" || rc=$?
  if ! jq -e 'type == "object"' "$tmp/$name.json" >/dev/null 2>&1; then
    jq -n --arg rc "$rc" '{ran: false, ok: false, error: ("uplc-judge printed no JSON report (exit " + $rc + ")")}' \
      >"$tmp/$name.json"
    rc=2
  fi
  case $rc in
    0)
      # Exit 0 always means it ran and agreed; checked anyway, so success cannot be faked.
      [ "$(jq -r '.ran == true and .ok == true' "$tmp/$name.json")" = true ] || rc=2
      ;;
    1 | 2 | 3) ;;
    *) rc=2 ;;
  esac
  echo "$rc" >"$tmp/$name.rc"
  echo "-- $name: exit $rc"
  # The judge's stderr may quote the program: indented, so no line can start a workflow command.
  if [ -s "$tmp/$name.err" ]; then
    head -c 4000 "$tmp/$name.err" | sed 's/^/   | /'
    echo
  fi
}
compare verify
compare workload
compare wrapper --wrapper "$wrapper"

worst=0
for name in verify workload wrapper; do
  rc=$(cat "$tmp/$name.rc")
  case $rc in
    1) worst=1 ;;
    2) [ "$worst" = 1 ] || worst=2 ;;
    3) [ "$worst" != 0 ] || worst=3 ;;
  esac
done

# The outcome comes from the reports, not from the exit statuses: uplc-judge exits 1 for a
# refusal as for a disagreement, and 2 for its own error as for a case it could not compare.
jq -n --arg seed "$seed" --arg worst "$worst" \
  --arg rv "$(cat "$tmp/verify.rc")" --arg rw "$(cat "$tmp/workload.rc")" --arg rx "$(cat "$tmp/wrapper.rc")" \
  --slurpfile v "$tmp/verify.json" --slurpfile w "$tmp/workload.json" --slurpfile x "$tmp/wrapper.json" '
  def cases: if (.cases | type) == "array" then .cases else [] end;
  def outcome($rc):
    if .ran == true and any(cases[]; .agree == false) then "disagreed"
    elif $rc == "3" and .ran == false then "not_run"
    elif $rc == "0" and (cases | length > 0 and all(.agree == true)) then "agreed"
    elif .ran == true and any(cases[]; .agree == null) then "not_compared"
    else "judge_failed" end;
  # The first case with that outcome, in its own words; else what the report says.
  def why($outcome):
    first((if $outcome == "disagreed" then cases[] | select(.agree == false)
           elif $outcome == "not_compared" then cases[] | select(.agree == null)
           else empty end) | select(.why) | "case \(.id): \(.why)")
      // .detail // .error // "no detail" | tostring;
  ($v[0]) as $v | ($w[0]) as $w | ($x[0]) as $x
  | [{name: "verify", report: $v, outcome: ($v | outcome($rv))},
     {name: "workload", report: $w, outcome: ($w | outcome($rw))},
     {name: "wrapper", report: $x, outcome: ($x | outcome($rx))}] as $runs
  | first(("disagreed", "judge_failed", "not_compared", "not_run", "agreed") as $o
      | $runs[] | select(.outcome == $o)) as $first
  | {
      outcome: $first.outcome,
      ran: ([$v, $w, $x] | all(.ran == true)),
      ok: (if $worst == "0" then true elif $worst == "3" then null else false end),
      seed: ($seed | tonumber),
      verify: $v, workload: $w, wrapper: $x,
      detail: (if $first.outcome == "agreed"
        then "\([$v, $w, $x] | map(.cases | length) | add) cases agree"
        else "\($first.name): \($first.outcome as $o | $first.report | why($o))" end)
    }' >"$result"
jq -c '{outcome, ran, ok, seed, detail}' "$result"
exit "$worst"
