#!/usr/bin/env bash
# Runs the judge's tests: every judge/tests/test_*.py.
#
#   judge/test.sh
#
# Some need the two binaries that setup.sh puts in judge/bin, which run on Linux only. Without
# them this script runs the rest and says what it skipped. On a GitHub runner everything that a
# test needs is there, so any skipped test is a failure.
# scripts/ci/check-challenges.sh runs this after setup.sh.
set -euo pipefail
CDPATH='' cd -- "$(dirname -- "$0")/tests"

missing=''
if [ "$(uname -s)" != Linux ]; then
    missing="judge/bin's binaries run on Linux only"
elif [ ! -x ../bin/uplc ] || [ ! -x ../bin/admit ]; then
    missing='judge/bin has no uplc and admit: run ./setup.sh'
fi
if [ -n "$missing" ] && [ -n "${GITHUB_ACTIONS:-}" ]; then
    echo "test.sh: FAIL: $missing" >&2
    exit 1
fi

modules=()
for file in test_*.py; do
    # Every test in test_binaries.py runs the binaries. The other files skip theirs one by one.
    if [ -n "$missing" ] && [ "$file" = test_binaries.py ]; then continue; fi
    modules+=("${file%.py}")
done
python3 -B - "${modules[@]}" <<'PY'
import os, sys, unittest

result = unittest.main(module=None, argv=["test.sh", *sys.argv[1:]], exit=False).result
if not result.wasSuccessful():
    sys.exit(1)
if result.testsRun == 0:
    sys.exit("test.sh: FAIL: no test ran")
if result.skipped and os.environ.get("GITHUB_ACTIONS"):
    for test, reason in result.skipped:
        print(f"test.sh: FAIL: skipped on a runner: {test.id()}: {reason}", file=sys.stderr)
    sys.exit(1)
PY
if [ -n "$missing" ]; then
    echo "test.sh: SKIPPED test_binaries.py and every test of the real binaries: $missing"
fi
echo "test.sh: OK"
