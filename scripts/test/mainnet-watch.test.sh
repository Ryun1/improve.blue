#!/usr/bin/env bash
# scripts/ci/mainnet-watch.sh on saved responses. No network.
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 1
ROOT=$PWD
tmp=$(mktemp -d "${TMPDIR:-/tmp}/mainnet-watch.XXXXXX") || exit 1
trap 'rm -rf "$tmp"' EXIT
failed=0
C=$tmp/repo/challenges/plutus-v4-cost-redteam
mkdir -p "$C/judge/cost-model"
cp "$ROOT/challenges/plutus-v4-cost-redteam/judge/cost-model/check-koios.sh" "$C/judge/cost-model/"

# proposal <major> <ratified> <dropped> <expired>: one of Koios's rows
proposal() {
  printf '{"proposal_id":"gov_action1v%s","ratified_epoch":%s,"dropped_epoch":%s,"expired_epoch":%s,"proposal_description":{"tag":"HardForkInitiation","contents":[{"txId":"00","govActionIx":0},{"major":%s,"minor":0}]}}' \
    "$1" "$2" "$3" "$4" "$1"
}
OLD="$(proposal 11 643 null null),$(proposal 10 536 null null | sed 's/{"txId":"00","govActionIx":0}/null/')"

# check <name> <exit> <text> <status> <mainnet's version> <proposals>
check() {
  local out rc=0
  printf '[challenge]\nstatus    = "%s"          # draft | open | closed\n' "$4" >"$C/challenge.toml"
  printf '{"protocolVersion":{"major":%s,"minor":0}}' "$5" >"$tmp/version.json"
  printf '%s' "$6" >"$tmp/proposals.json"
  out=$(WATCH_ROOT=$tmp/repo CHECK_KOIOS_RESPONSE=$tmp/version.json WATCH_PROPOSALS=$tmp/proposals.json \
    scripts/ci/mainnet-watch.sh 2>&1) || rc=$?
  if [ "$rc" = "$2" ] && grep -qF -- "$3" <<<"$out"; then
    echo "ok   $1"
  else
    echo "FAIL $1: exit $rc, expected $2 and \"$3\""
    printf '     %s\n' "$out"
    failed=1
  fi
}

check "nothing proposed" 0 "no hard fork to version 12" open 11 "[$OLD]"
check "a draft is watched too" 1 "is ratified" draft 11 "[$OLD,$(proposal 12 700 null null)]"
check "proposed: a warning" 0 "::warning::" open 11 "[$(proposal 12 null null null),$OLD]"
check "ratified: close it" 1 "::error::a hard fork to version 12 or later is ratified (gov_action1v12)" open 11 "[$(proposal 12 700 null null),$OLD]"
check "a later version counts" 1 "is ratified" open 11 "[$(proposal 13 700 null null),$OLD]"
check "ratified beside one that is only proposed" 1 "gov_action1v13" open 11 "[$(proposal 12 null null null),$(proposal 13 700 null null),$OLD]"
check "dropped: nothing to do" 0 "no hard fork" open 11 "[$(proposal 12 null 699 null),$OLD]"
check "expired: nothing to do" 0 "no hard fork" open 11 "[$(proposal 12 null null 699),$OLD]"
check "mainnet is there" 1 "close plutus-v4-cost-redteam now" open 12 "[$OLD]"
check "closed: nothing to watch" 0 "is closed" closed 12 "[]"
check "an empty list is no answer" 2 "cannot tell" open 11 "[]"
check "an error page is no answer" 2 "cannot tell" open 11 "<html>"
check "a proposal without a version" 2 "cannot tell" open 11 "[$OLD,{\"proposal_id\":\"x\",\"proposal_description\":{\"contents\":[null]}}]"
check "a proposal without an id" 2 "cannot tell" open 11 "[$OLD,{\"proposal_description\":{\"contents\":[{\"major\":12}]}}]"
check "a version that cannot be read" 2 "cannot tell" open '"x"' "[$OLD]"
check "a status that cannot be read" 2 "cannot tell" "" 11 "[$OLD]"

if [ "$failed" = 0 ]; then echo "mainnet-watch.test.sh: all passed"; fi
exit "$failed"
