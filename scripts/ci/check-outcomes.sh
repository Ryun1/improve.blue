#!/usr/bin/env bash
# Checks outcomes/ (CI's outcomes job; run it locally before a PR that touches it).
#
#   scripts/ci/check-outcomes.sh               every part
#   scripts/ci/check-outcomes.sh --skips FILE  only: are the skips in this TAP file allowed?
#
# 1. The tools. Aiken and the judge binaries (uplc-judge, wrapper-cases) come from setup.sh of
#    each challenge an entry names in its src/entry.ts: aiken-lms's downloads the Aiken release of
#    challenges/aiken-lms/aiken.pin and checks its sha256. cardano-cli is outcomes/cardano-cli.pin's
#    release, checked against its sha256, on x86_64 Linux; elsewhere the one on PATH, which must
#    be that version. A tool that is missing or another version ends the script: no test is
#    skipped for one.
# 2. outcomes/: `npm ci --ignore-scripts` and the type-check.
# 3. aiken-keccak: the Python models check themselves; the generators and the benchmark, run
#    again, must give exactly the committed files (the benchmark's costs come from the cost model,
#    so they are the same on every machine); `aiken check`.
# 4. mldsa44-verify's C library: `make test` in its c/ (where its source comes from, and every case
#    on the native path, which must run here, and on the portable one, also under ASan and UBSan).
# 5. The Node tests, offline (PQ_DEMO_OFFLINE=1, Koios pointed at a closed port, the keys
#    directory an empty one). Most of them need the judge binaries or cardano-cli. Among them:
#    each generated table is the one its evidence makes, mldsa44-verify's comparison too (making
#    that evidence again takes the patched uplc: evaluator.yml). The one test that may be skipped
#    is the live Koios one; every skipped test is printed, and another is a failure.
#
# No demo step is run. Every part of 2 to 5 runs; the script exits 1 if any failed. Needs Node 24,
# Python 3.9 or later, rustup, curl, git, make and a C compiler with the sanitizers; writes the
# judges' binaries to challenges/*/judge/bin/.
set -euo pipefail
here=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ci/lib.sh
. "$here/lib.sh"
MAY_SKIP='^live: the (preview|preprod) tip and protocol parameters$'

# skips_allowed <tap file>: prints every skipped test of a complete `node --test` TAP report;
# fails if one's name does not match MAY_SKIP, or if the report is not complete.
skips_allowed() {
  local line name bad=0
  grep -Eq '^# skipped [0-9]+$' "$1" || {
    echo "check-outcomes.sh: $1 is not a complete TAP report"
    return 1
  }
  while IFS= read -r line; do
    name=${line#* - }
    name=${name%% # SKIP*}
    if [[ $name =~ $MAY_SKIP ]]; then
      echo "skipped, as it should be: $name"
    else
      echo "skipped, but no test may be: $name"
      bad=1
    fi
  done < <(grep -E '^ *ok [0-9]+ - .* # SKIP' "$1" || true)
  return "$bad"
}

if [ "$#" -eq 2 ] && [ "$1" = --skips ]; then
  skips_allowed "$2"
  exit
fi
[ "$#" -eq 0 ] || {
  echo "usage: scripts/ci/check-outcomes.sh [--skips FILE]" >&2
  exit 2
}
runner_hygiene
root=$(CDPATH='' cd -- "$here/../.." && pwd)
cd "$root"
tmp=${RUNNER_TEMP:-${TMPDIR:-/tmp}}
work=$(mktemp -d "${tmp%/}/check-outcomes.XXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir "$work/bin" "$work/keys"

failed=''
# part <name> <command...>: runs it and notes a failure. Not for a function of several commands:
# set -e is off inside a condition.
part() {
  local name=$1
  shift
  echo "=== $name"
  if "$@"; then echo "ok $name"; else
    echo "FAIL $name"
    failed="$failed, $name"
  fi
}

# 1. The tools.
for f in outcomes/*/src/entry.ts; do
  [ "$f" != outcomes/lib/src/entry.ts ] || continue # the library, which defines what an entry is
  slug=$(sed -n "s|^ *challenge: 'challenges/\([^']*\)',\$|\1|p" "$f")
  valid "$slug" "$RE_SLUG" || die "check-outcomes.sh: $f names no challenge"
  echo "=== the judge of $slug"
  "challenges/$slug/setup.sh" || die "check-outcomes.sh: challenges/$slug/setup.sh failed"
done
[ -x challenges/aiken-lms/judge/bin/aiken ] || die "check-outcomes.sh: aiken-lms's setup.sh installed no aiken"
ln -s "$root/challenges/aiken-lms/judge/bin/aiken" "$work/bin/aiken"

pin() { sed -n "s/^$1=//p" outcomes/cardano-cli.pin; }
version=$(pin version)
valid "$version" '^[0-9]+(\.[0-9]+){3}$' || die "check-outcomes.sh: bad version in cardano-cli.pin"
if [ "$(uname -s) $(uname -m)" = 'Linux x86_64' ]; then
  sum=$(pin x86_64-linux)
  valid "$sum" '^[0-9a-f]{64}$' || die "check-outcomes.sh: bad sha256 in cardano-cli.pin"
  url=https://github.com/IntersectMBO/cardano-cli/releases/download/cardano-cli-$version/cardano-cli-$version-x86_64-linux.tar.gz
  curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 --max-time 300 --max-filesize 67108864 \
    -o "$work/cardano-cli.tar.gz" "$url" || die "check-outcomes.sh: cannot download $url"
  got=$(shasum -a 256 "$work/cardano-cli.tar.gz" | cut -c1-64)
  [ "$got" = "$sum" ] || die "check-outcomes.sh: cardano-cli's tarball has sha256 $got, not $sum (cardano-cli.pin)"
  tar -xzf "$work/cardano-cli.tar.gz" -C "$work" cardano-cli-x86_64-linux
  chmod 755 "$work/cardano-cli-x86_64-linux"
  mv "$work/cardano-cli-x86_64-linux" "$work/bin/cardano-cli"
fi
export PATH="$work/bin:$PATH"
got=$(cardano-cli --version 2>/dev/null | head -n 1) || true
case $got in
  "cardano-cli $version "*) ;;
  *) die "check-outcomes.sh: cardano-cli is '$got', not $version (outcomes/cardano-cli.pin)" ;;
esac
echo "tools: $(aiken --version); $got; node $(node --version); $(python3 --version)"

# 2. The package.
part 'npm ci' npm ci --prefix outcomes --ignore-scripts --no-audit --no-fund
part 'type-check' npm run --prefix outcomes typecheck

# 3. aiken-keccak.
keccak=outcomes/aiken-keccak
for f in check_model transpose gen_keccak gen_tests gen_parallel gen_parallel_tests; do
  part "aiken-keccak: $f.py" python3 -B "$keccak/scripts/$f.py"
done
part 'aiken-keccak: aiken fmt' env -C "$keccak" aiken fmt
part 'aiken-keccak: bench/run.py' python3 -B "$keccak/bench/run.py"
part 'aiken-keccak: the generated files are the committed ones' git diff --exit-code --stat -- "$keccak"
part 'aiken-keccak: aiken check' env -C "$keccak" aiken check

# 4. mldsa44-verify's C library.
part 'mldsa44-verify: the C library' make -C outcomes/mldsa44-verify/c -j4 REQUIRE_NATIVE=1 test

# 5. The Node tests.
export PQ_DEMO_OFFLINE=1 PQ_DEMO_KOIOS=http://127.0.0.1:9/api/v1 PQ_DEMO_KEYS="$work/keys"
unset PQ_DEMO_RESULTS PQ_DEMO_JUDGE_BIN
part 'node tests' env -C outcomes node --test --test-reporter=spec --test-reporter-destination=stdout \
  --test-reporter=tap --test-reporter-destination="$work/tests.tap" '*/test/*.test.ts'
part 'skipped tests' skips_allowed "$work/tests.tap"

[ -z "$failed" ] || die "outcomes: failed: ${failed#, }"
echo 'check-outcomes.sh: all passed'
