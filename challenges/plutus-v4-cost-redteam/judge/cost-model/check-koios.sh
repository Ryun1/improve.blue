#!/usr/bin/env bash
# Is mainnet still below protocol version 12? Asks Koios (cli_protocol_params).
# Read-only: one GET. This challenge publishes scripts, so it must be closed
# before mainnet can run its builtins, which come with version 12.
#
# stdout: exactly one JSON object,
#   {"ok": bool, "protocol_major": n}
# with exit 0 when the major version is below 12 and exit 1 when it is 12 or
# more (close the challenge); or
#   {"ok": false, "detail": "..."} with exit 2 when it cannot tell (Koios
# unreachable, no jq, or a response that is not exactly one JSON object with
# an integer protocolVersion.major of 0 or more).
#
# CHECK_KOIOS_RESPONSE=<file> reads a saved response instead of fetching
# (used by the tests; no network).
#
# Needs curl and jq. Runs on macOS bash 3.2 / BSD tools and on ubuntu bash 5.
# From plutus-ml-dsa-44's check-koios.sh, which compares every parameter.
set -uo pipefail

exec 3>&1 1>&2 # fd 3 is the only way to stdout
FIRST_MAJOR=12
tmp=""

json_str() { # a shell string as a JSON string literal
    printf '"%s"' "$(printf '%s' "$1" | tr '\n\r\t' '   ' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')"
}
cannot() {
    printf '{"ok": false, "detail": %s}\n' "$(json_str "check-koios.sh: $1")" >&3
    exit 2
}
cleanup() { if [ -n "$tmp" ]; then rm -f "$tmp"; fi; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

command -v jq >/dev/null 2>&1 || cannot "jq is not on PATH"

if [ -n "${CHECK_KOIOS_RESPONSE:-}" ]; then
    resp=$CHECK_KOIOS_RESPONSE
    [ -f "$resp" ] && [ -r "$resp" ] || cannot "cannot read $resp"
else
    here=$(cd "$(dirname "$0")" && pwd) || cannot "cannot find the script's directory"
    limits=$here/limits.json
    url=$(jq -er '.pv11.source | strings' "$limits") || cannot "no pv11.source in $limits"
    command -v curl >/dev/null 2>&1 || cannot "curl is not on PATH"
    tmp=$(mktemp "${TMPDIR:-/tmp}/check-koios.XXXXXX") || cannot "mktemp failed"
    resp=$tmp
    curl -fsS --max-time 60 -H 'accept: application/json' -o "$resp" "$url" ||
        cannot "Koios cannot be reached at $url"
fi

# Exactly one JSON object whose major version is a whole number, or nothing.
major=$(jq -ser '
    select(length == 1) | .[0] | objects | .protocolVersion | objects | .major
    | numbers | tojson | select(test("^[0-9]{1,9}$"))
' "$resp" 2>/dev/null) ||
    cannot "the response is not one protocol-parameters object with a protocolVersion.major"

if [ "$major" -ge "$FIRST_MAJOR" ]; then
    printf '{"ok": false, "protocol_major": %s}\n' "$major" >&3
    exit 1
fi
printf '{"ok": true, "protocol_major": %s}\n' "$major" >&3
