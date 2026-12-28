#!/usr/bin/env bash
# The two SLH-DSA verify challenges have one judge: slhdsa128s-verify (SHA-256) and
# slhdsa-shake128s-verify (SHAKE256). cb and the workflows take a challenge as one directory, so
# each holds its own copy, and this test keeps the copies the same.
#
#   scripts/test/kit-siblings.test.sh
#
# Every file under judge/ must be in both and byte-identical, except judge/target and judge/bin
# (built), judge/harness/src/family.rs (which hash) and judge/c/include/pqverify.h (the frozen
# interface, which names the parameter set). KIT_VERSION, build.sh, verifier/run and bench/run
# must be identical too, and setup.sh and challenge.toml once the slug is taken out (in setup.sh
# also INSTR_PATH, the path Callgrind counts).
#
# Prints `ok <what>` or `FAIL <what>`, one per line; exits 1 if any failed. With only one of the
# two in the tree there is nothing to compare, and it says so.
set -euo pipefail

ROOT=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
A=slhdsa128s-verify B=slhdsa-shake128s-verify
cd "$ROOT/challenges"

if [ ! -d "$A" ] || [ ! -d "$B" ]; then
  echo "SKIP kit-siblings: $A and $B are not both here"
  exit 0
fi

rc=0
check() { # check WHAT CMD...: CMD prints nothing when the two agree
  local what=$1 out
  shift
  if out=$("$@" 2>&1) && [ -z "$out" ]; then
    echo "ok $what"
  else
    printf '%s\n' "$out" | head -40 >&2
    echo "FAIL $what"
    rc=1
  fi
}
# One file with what may differ taken out.
plain() { sed -e "s/$1/SLUG/g" -e 's/^\( *INSTR_PATH=\)[a-z]*/\1PATH/' "$1/$2"; }
same_but_slug() { diff <(plain "$A" "$1") <(plain "$B" "$1"); }
judges() {
  diff -r --exclude=target --exclude=bin --exclude=family.rs --exclude=pqverify.h "$A/judge" "$B/judge"
}

check "judge/ is the same but for family.rs and pqverify.h" judges
for f in judge/harness/src/family.rs judge/c/include/pqverify.h; do
  if [ -f "$A/$f" ] && [ -f "$B/$f" ]; then echo "ok both have $f"; else echo "FAIL both have $f"; rc=1; fi
done
for f in KIT_VERSION build.sh verifier/run bench/run; do check "$f is the same" diff "$A/$f" "$B/$f"; done
for f in setup.sh challenge.toml; do check "$f is the same but for the slug" same_but_slug "$f"; done
exit "$rc"
