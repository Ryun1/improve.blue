#!/usr/bin/env bash
# The jobs of .github/workflows/evaluator.yml: what outcomes/mldsa44-verify needs checked that is
# too long, or needs too much installed, for CI's outcomes job.
#
#   scripts/ci/evaluator.sh haskell   the Haskell package: build it, run its tests, and look for
#                                     instructions that an old x86_64 CPU lacks in the code that
#                                     must run there
#   scripts/ci/evaluator.sh judge     the challenge's own judge on our patched copy of the record
#   scripts/ci/evaluator.sh timings   `make bench` of the C library
#   scripts/ci/evaluator.sh uplc      Plutus's uplc with our builtin, and without it: build both, run
#                                     the tests that compare them, and then the demo's contracts with
#                                     the on-chain verifier and with the builtin, which must give
#                                     results/bench.json again (src/compare.ts)
#
# judge and timings write evaluator-out/<name>.json in the working directory, for the upload, and
# print it.
#
# judge runs mldsa44-verify's unmodified setup.sh, build.sh, verifier/run and bench/run, as cb
# does, on the baseline with the record's patch and our any-length.patch, once that tree is found
# to be the C library's src/. Then build.sh and bench/run on the record alone, on the same machine.
# It does not use cb: cb draws a new seed for each score, takes the record from results.jsonl, and
# has no binary for aarch64 Linux, where this can be tried too. It fails unless verify says
# "ok": true, and if a bench gives no number. What the numbers are never fails it.
#
# Linux. haskell needs GHC 9.6.7 and cabal 3.16.0.0, which it installs with ghcup, and packages,
# which it installs with apt-get, where passwordless sudo works (GitHub's runners); elsewhere it
# says what is missing. uplc needs the same and more; its build.sh installs or names it. It also needs Node 24. A machine
# that cannot run its native path fails haskell, unless EVALUATOR_ANY_CPU=1.
set -euo pipefail
here=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ci/lib.sh
. "$here/lib.sh"
GHC_VERSION=9.6.7
CABAL_VERSION=3.16.0.0
RECORD=lisicky-seamless

root=$(CDPATH='' cd -- "$here/../.." && pwd)
challenge=$root/challenges/mldsa44-verify
outcome=$root/outcomes/mldsa44-verify

can_install() { sudo -n true 2>/dev/null; }

# packages <name>...: installs what is missing of them, or says so.
packages() {
  local p need=()
  for p in "$@"; do
    [ "$(dpkg-query -W -f='${db:Status-Status}' "$p" 2>/dev/null)" = installed ] || need+=("$p")
  done
  [ "${#need[@]}" -gt 0 ] || return 0
  can_install || die "evaluator.sh: missing packages: ${need[*]}"
  export DEBIAN_FRONTEND=noninteractive
  sudo -n apt-get install -y --no-install-recommends "${need[@]}" ||
    { sudo -n apt-get update && sudo -n apt-get install -y --no-install-recommends "${need[@]}"; } ||
    die "evaluator.sh: apt-get install ${need[*]} failed"
}

# tool <ghc|cabal> <version>: its path: the one on PATH if it is that version, else ghcup's.
# As in challenges/plutus-v4-cost-redteam/judge/build.sh; the machine's default stays as it is.
tool() {
  local path
  path=$(command -v "$1-$2" || command -v "$1" || true)
  if [ -z "$path" ] || [ "$("$path" --numeric-version 2>/dev/null)" != "$2" ]; then
    command -v ghcup >/dev/null 2>&1 || return 1
    if ! ghcup whereis "$1" "$2" >/dev/null 2>&1; then
      can_install || return 1
      ghcup install "$1" "$2" >&2 || return 1
    fi
    path=$(ghcup whereis "$1" "$2" 2>/dev/null) || return 1
  fi
  [ "$("$path" --numeric-version 2>/dev/null)" = "$2" ] || return 1
  printf '%s\n' "$path"
}

# newer_instructions: of a disassembly on stdin (objdump -d --no-show-raw-insn, AT&T), prints the
# instructions of AVX and later (all of them start with v), BMI1, BMI2, ADX and POPCNT. Not tzcnt:
# compilers write it for every x86_64, since an old CPU runs it as bsf.
newer_instructions() {
  awk '$1 ~ /^[0-9a-f]+:$/ && $2 ~ /^(v[a-z0-9]+|(mulx|rorx|sarx|shlx|shrx|pdep|pext|bzhi|andn|bextr|blsi|blsr|blsmsk|adcx|adox|popcnt|lzcnt)[lqw]?)$/ { print $2 }'
}

# only_old_instructions <cabal's build directory>: the portable code and the choice of path, as
# cabal compiled them, hold none of those; the native code does, or this would look for nothing.
# The file says which it is, not cabal's component: a portable file moved to the native library
# would get its flags.
only_old_instructions() {
  local f code found n=0
  while IFS= read -r f; do
    code=$(objdump -d --no-show-raw-insn "$f")
    printf '%s\n' "$code" | awk '$1 ~ /^[0-9a-f]+:$/ && NF > 1 { n++ } END { exit !n }' ||
      die "evaluator.sh: objdump shows no instruction in ${f##*/build/}"
    found=$(printf '%s\n' "$code" | newer_instructions | sort | uniq -c)
    case $f in
      */x86_64/verify.o)
        [ -n "$found" ] || die "evaluator.sh: no AVX2 in ${f##*/build/}: the search is broken"
        echo "native, $(printf '%s\n' "$found" | awk '{ s += $1 } END { print s }') instructions of AVX and later: ${f##*/build/}"
        ;;
      *)
        [ -z "$found" ] || die "evaluator.sh: ${f##*/build/} would crash an old CPU: $(printf '%s' "$found" | tr -s ' \n' ' ')"
        echo "for every x86_64, none: ${f##*/build/}"
        ;;
    esac
    n=$((n + 1))
  done < <(find "$1" \( -name dispatch.o -o -name pqverify.o -o -path '*/x86_64/verify.o' \) | LC_ALL=C sort)
  [ "$n" -eq 3 ] || die "evaluator.sh: $n objects of the C library in cabal's build, not 3"
}

haskell() {
  local ghc cabal
  packages build-essential libffi-dev libgmp-dev libncurses-dev
  ghc=$(tool ghc "$GHC_VERSION") || die "evaluator.sh: missing GHC $GHC_VERSION (ghcup install ghc $GHC_VERSION)"
  cabal=$(tool cabal "$CABAL_VERSION") || die "evaluator.sh: missing cabal $CABAL_VERSION (ghcup install cabal $CABAL_VERSION)"
  echo "evaluator.sh: $ghc, $cabal"
  # The package needs only what comes with GHC, so there is no `cabal update`. A new build
  # directory: cabal does not see a change in a file that a C file includes.
  export CABAL_DIR=$work/cabal LC_ALL=C.UTF-8
  [ "${EVALUATOR_ANY_CPU:-}" = 1 ] || export MLDSA44_REQUIRE_NATIVE=1
  (cd "$outcome/haskell" && "$cabal" test --with-compiler="$ghc" --builddir="$work/dist" --test-show-details=direct) ||
    die "evaluator.sh: the Haskell package's build or tests failed"
  if [ "$(uname -m)" = x86_64 ]; then only_old_instructions "$work/dist"; fi
}

# workspace <name> <patch>...: a copy of the challenge in $work/<name> whose candidate/ is the
# baseline with the patches applied. `git apply` must not take it for a part of some repository
# around it: there it would apply nothing and still say it did.
workspace() {
  local ws=$work/$1 patch
  shift
  mkdir "$ws"
  (cd "$challenge" && tar --exclude=./judge/target --exclude=./judge/bin --exclude=./candidate -cf - .) | (cd "$ws" && tar -xf -)
  cp -R "$ws/baseline" "$ws/candidate"
  for patch in "$@"; do
    (cd "$ws/candidate" && unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE &&
      GIT_CEILING_DIRECTORIES=$ws git apply --whitespace=nowarn "$patch") ||
      die "evaluator.sh: ${patch##*/} does not apply"
  done
}

# step <workspace> <name> <command>: runs one of the challenge's commands there and prints its
# JSON, which stays in $work/<workspace>-<name>.json. A non-zero exit ends the script.
step() {
  local out=$work/$1-$2.json rc=0
  echo "=== $1: $2"
  (cd "$work/$1" && CB_SEED=1 "$3") >"$out" || rc=$?
  cat "$out"
  [ "$rc" -eq 0 ] || die "evaluator.sh: $1: $2 exited $rc"
}

judge() {
  local patches=("$challenge/submissions/$RECORD.patch" "$outcome/c/patches/any-length.patch")
  workspace ours "${patches[@]}"
  diff -r "$work/ours/candidate/src" "$outcome/c/src" ||
    die "evaluator.sh: the baseline, the record and any-length.patch do not make outcomes/mldsa44-verify/c/src"
  workspace record "${patches[0]}"

  step ours setup ./setup.sh
  step ours build ./build.sh
  step ours verify ./verifier/run
  jq -se 'length == 1 and .[0].ok == true' "$work/ours-verify.json" >/dev/null ||
    die "evaluator.sh: verify did not say \"ok\": true"
  step ours bench ./bench/run
  step record setup ./setup.sh
  step record build ./build.sh
  step record bench ./bench/run

  jq -n --slurpfile verify "$work/ours-verify.json" --slurpfile ours "$work/ours-bench.json" \
    --slurpfile record "$work/record-bench.json" --arg id "$RECORD" '
    {record: $id, seed: 1, verify: $verify[0], ours: $ours[0].metrics, unpatched: $record[0].metrics}
    | if [.ours.speedup, .unpatched.speedup] | all(type == "number") then . else error("no speedup") end
    | .ours_over_unpatched = .ours.speedup / .unpatched.speedup' >"$out/judge.json" ||
    die "evaluator.sh: a bench gave no speedup"
  echo "=== the two benches"
  jq -r '"speedup over the reference: the patched record \(.ours.speedup) (guard \(.ours.guard)), the record \(.unpatched.speedup) (guard \(.unpatched.guard)); patched over unpatched \(.ours_over_unpatched)"' \
    "$out/judge.json"
}

timings() {
  packages build-essential libsodium-dev pkg-config
  make --no-print-directory -C "$outcome/c" bench >"$out/timings.json" || die "evaluator.sh: make bench failed"
  jq -e '(.rows | length > 0) and (.ed25519_us | length > 0)' "$out/timings.json" >/dev/null ||
    die "evaluator.sh: make bench printed no timings"
  cat "$out/timings.json"
}

# One WORK for both, so that the second build finds the packages of the first.
uplc() {
  local plutus=$outcome/plutus
  npm ci --prefix "$root/outcomes" --ignore-scripts --no-audit --no-fund || die "evaluator.sh: npm ci failed"
  "$plutus/build.sh" "$work/patched" "$work/plutus" || die "evaluator.sh: the build of the patched uplc failed"
  "$plutus/build.sh" --unpatched "$work/unpatched" "$work/plutus" || die "evaluator.sh: the build of the unpatched uplc failed"
  df -h "$work" # how near the builds came to the runner's disk
  "$plutus/test.sh" "$work/patched/uplc" "$work/unpatched/uplc" || die "evaluator.sh: the tests of the patched uplc failed"
  node "$outcome/src/compare.ts" "$work/patched/uplc" || die "evaluator.sh: the comparison does not come out as committed"
}

case "$#:${1:-}" in
  1:haskell | 1:judge | 1:timings | 1:uplc) ;;
  *)
    echo 'usage: scripts/ci/evaluator.sh haskell|judge|timings|uplc' >&2
    exit 2
    ;;
esac
runner_hygiene
tmp=${RUNNER_TEMP:-${TMPDIR:-/tmp}}
work=$(mktemp -d "${tmp%/}/evaluator.XXXXXX")
export CB_PQV_CACHE=$work/judge-cache
out=$PWD/evaluator-out
case "$1" in judge | timings) mkdir -p "$out" ;; esac
"$1"
echo "evaluator.sh: $1 passed on $(uname -m)"
