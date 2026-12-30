#!/usr/bin/env bash
# Tests of scripts/ci/check-outcomes.sh that need none of its tools: the rule on skipped tests,
# on reports `node --test` writes here, and what the job's pins must look like.
set -euo pipefail
root=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
script=$root/scripts/ci/check-outcomes.sh
work=$(mktemp -d "${TMPDIR:-/tmp}/check-outcomes-test.XXXXXX")
trap 'rm -rf "$work"' EXIT
failed=0
# As lint.sh does for web/: without node the test is skipped locally and fails in CI.
command -v node >/dev/null 2>&1 || {
  echo 'check-outcomes.test.sh: skipped: node not found (needs node 24 or newer)'
  [ -z "${CI:-}" ]
  exit
}
# check <name> <expected exit> <text its output must have> <TAP file>
check() {
  local rc=0 out
  out=$("$script" --skips "$4" 2>&1) || rc=$?
  if [ "$rc" -eq "$2" ] && printf '%s\n' "$out" | grep -qF -- "$3"; then echo "ok $1"; else
    printf 'FAIL %s: exit %s, output:\n%s\n' "$1" "$rc" "$out"
    failed=1
  fi
}
# report <name> <test file text>: the TAP report of one test file.
report() {
  printf "import { test } from 'node:test';\n%s\n" "$2" >"$work/$1.test.mjs"
  node --test --test-reporter=tap "$work/$1.test.mjs" >"$work/$1.tap" || true
}
LIVE="test('live: the preview tip and protocol parameters', { skip: 'PQ_DEMO_OFFLINE=1' }, () => {});"
report live "$LIVE test('a', () => {});"
check 'the live test may be skipped, and is named' 0 'skipped, as it should be: live: the preview tip' "$work/live.tap"
PREPROD=${LIVE/preview/preprod}
report both "$LIVE $PREPROD"
check 'so may the one of the other network' 0 'skipped, as it should be: live: the preprod tip' "$work/both.tap"
report third "$LIVE ${LIVE/preview/mainnet}"
check 'a live test of no known network may not' 1 'no test may be: live: the mainnet tip' "$work/third.tap"
report tool "$LIVE test('builds a transaction', { skip: 'no cardano-cli' }, () => {});"
check 'another skipped test fails, and is named' 1 'no test may be: builds a transaction' "$work/tool.tap"
report nested "test('outer', async (t) => { await t.test('inner', { skip: true }, () => {}); });"
check 'so does a skipped subtest' 1 'no test may be: inner' "$work/nested.tap"
head -n 3 "$work/live.tap" >"$work/cut.tap"
check 'a report that ends early fails' 1 'not a complete TAP report' "$work/cut.tap"
check 'no report fails' 1 'not a complete TAP report' "$work/none.tap"

# The demos ask for the major version of the same cardano-cli, and the pin has one good sha256.
if grep -Eq '^version=11\.[0-9]+\.[0-9]+\.[0-9]+$' "$root/outcomes/cardano-cli.pin" &&
  [ "$(grep -Ec '^x86_64-linux=[0-9a-f]{64}$' "$root/outcomes/cardano-cli.pin")" = 1 ] &&
  grep -q '^x86_64-unknown-linux-musl=[0-9a-f]\{64\}$' "$root/challenges/aiken-lms/aiken.pin"; then
  echo 'ok the pins parse'
else
  echo 'FAIL the pins parse'
  failed=1
fi
exit "$failed"
