#!/usr/bin/env bash
# Must plutus-v4-cost-redteam close? It publishes scripts that spend their budget on
# builtins that mainnet runs from protocol version 12 on, so it closes before that.
# The Mainnet workflow runs this every day; a failed run is the notice.
#
#   scripts/ci/mainnet-watch.sh
#
# Asks Koios two things: the version mainnet is at (the challenge's check-koios.sh),
# and whether a hard fork to version 12 or later is ratified. A ratified one is
# enacted at the end of its epoch, so that is up to five days' notice. One that is only
# proposed is printed, as a warning.
#
# exit 0: nothing to do, or the challenge is closed; 1: close it now; 2: cannot tell.
#
# WATCH_ROOT=<dir> is the repository to read, WATCH_PROPOSALS=<file> a saved response
# (for the tests, with CHECK_KOIOS_RESPONSE; no network).
set -uo pipefail
ROOT=${WATCH_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}
CHALLENGE=$ROOT/challenges/plutus-v4-cost-redteam
FIRST_MAJOR=12
URL='https://api.koios.rest/api/v1/proposal_list?proposal_type=eq.HardForkInitiation'

cannot() { echo "::error::mainnet-watch.sh: cannot tell: $1"; exit 2; }

status=$(sed -nE 's/^status[[:space:]]*=[[:space:]]*"([a-z]+)".*/\1/p' "$CHALLENGE/challenge.toml") ||
  cannot "no challenge.toml"
case $status in
closed) echo "plutus-v4-cost-redteam is closed: nothing to watch"; exit 0 ;;
draft | open) ;;
*) cannot "no status in challenge.toml" ;;
esac

for wait in 10 30 0; do # Koios can be away for a moment
  rc=0
  version=$("$CHALLENGE/judge/cost-model/check-koios.sh") || rc=$?
  if [ "$rc" -le 1 ] || [ -n "${CHECK_KOIOS_RESPONSE:-}" ]; then break; fi
  sleep "$wait"
done
echo "version: $version"
case $rc in
0) ;;
1) echo "::error::mainnet runs protocol version $FIRST_MAJOR or later: close plutus-v4-cost-redteam now"; exit 1 ;;
*) cannot "$version" ;;
esac

if [ -n "${WATCH_PROPOSALS:-}" ]; then
  proposals=$(cat "$WATCH_PROPOSALS") || cannot "cannot read $WATCH_PROPOSALS"
else
  proposals=$(curl -fsS --max-time 60 --retry 3 --retry-delay 10 -H 'accept: application/json' "$URL") ||
    cannot "Koios cannot be reached at $URL"
fi
# Every proposal must be readable: one that is not could be the one that matters. The list is
# never empty, since mainnet got to its present version through it.
found=$(jq -er --argjson first "$FIRST_MAJOR" '
  if type != "array" or length == 0 then error("not a list of proposals") else . end
  | map({id: (.proposal_id | strings), ratified: .ratified_epoch, gone: (.dropped_epoch // .expired_epoch),
         major: ([.proposal_description.contents[] | objects | .major | numbers] | first)}
        | if .major == null then error("a proposal without a version") else . end) as $all
  | if ($all | length) != length then error("a proposal without an id") else $all end
  | map(select(.major >= $first and (.ratified != null or .gone == null)))
  | if any(.ratified != null) then "ratified " + (map(select(.ratified != null))[0].id)
    elif length > 0 then "proposed " + .[0].id
    else "none" end' <<<"$proposals" 2>/dev/null) || cannot "the list of proposals is not as expected"

case $found in
ratified\ *)
  echo "::error::a hard fork to version $FIRST_MAJOR or later is ratified (${found#* }): close plutus-v4-cost-redteam now"
  exit 1 ;;
proposed\ *) echo "::warning::a hard fork to version $FIRST_MAJOR or later is proposed (${found#* }): get ready to close plutus-v4-cost-redteam" ;;
*) echo "no hard fork to version $FIRST_MAJOR or later is proposed" ;;
esac
