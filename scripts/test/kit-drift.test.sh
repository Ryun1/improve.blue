#!/usr/bin/env bash
# Tests for scripts/ci/check-kit-drift.sh: this repository passes, and a copy of what it compares
# fails once it is changed in any way the list does not name.
set -euo pipefail

HERE=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
REPO=$(CDPATH='' cd -- "$HERE/../.." && pwd)
CHECK="$REPO/scripts/ci/check-kit-drift.sh"

BASE=$(mktemp -d "${TMPDIR:-/tmp}/kit-drift-test.XXXXXX")
trap 'rm -rf "$BASE"' EXIT
C="$BASE/copy"
LIST=scripts/ci/kit-drift.txt

FAILS=0
ok() { printf 'ok %s\n' "$1"; }
fail() {
  printf 'FAIL %s: %s\n' "$1" "$2"
  FAILS=$((FAILS + 1))
}
# run <root>: sets RC and OUT (both streams).
run() {
  set +e
  OUT=$("$CHECK" "$1" 2>&1)
  RC=$?
  set -e
}

run "$REPO"
if [ "$RC" = 0 ]; then ok this_repository; else fail this_repository "rc=$RC $OUT"; fi

# The copy: the four challenges without their patches, trees and vectors, as one commit to go back to.
mkdir -p "$C/scripts/ci"
cp "$REPO/$LIST" "$C/$LIST"
(cd "$REPO" && git ls-files -z -- 'challenges/*/KIT_VERSION' 'challenges/*/setup.sh' \
  'challenges/*/bench/*' 'challenges/*/verifier/*' 'challenges/*/judge/*' |
  while IFS= read -r -d '' f; do [ ! -f "$f" ] || printf '%s\0' "$f"; done |
  tar -cf - --null -T -) | tar -xf - -C "$C"
g() { git -C "$C" -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false "$@"; }
g init -q
g add -Af
g commit -qm copy

A=challenges/aiken-lms
B=challenges/plutus-slh-dsa
M=challenges/plutus-ml-dsa-44
F=challenges/plutus-falcon-512

# refused <name> <text the output must hold>, after the copy was changed; puts the copy back.
refused() {
  run "$C"
  if [ "$RC" = 1 ] && [[ $OUT == *"$2"* ]]; then ok "$1"; else fail "$1" "rc=$RC $OUT"; fi
  g reset -q --hard
  g clean -qfd
}
# passes <name>
passes() {
  run "$C"
  if [ "$RC" = 0 ]; then ok "$1"; else fail "$1" "rc=$RC $OUT"; fi
  g reset -q --hard
  g clean -qfd
}
# list <sed script>: edits the copy's list.
list() { sed "$1" "$C/$LIST" >"$C/list.new" && mv "$C/list.new" "$C/$LIST"; }

passes the_copy

# A file that must be the same everywhere.
echo '// drift' >>"$C/$F/judge/kit/src/program.rs"
refused one_kit_edited judge/kit/src/program.rs
echo ' ' >>"$C/$B/judge/cost-model/mainnet.json"
refused one_cost_model_edited judge/cost-model/mainnet.json
echo '# drift' >>"$C/$A/bench/run"
refused one_runner_edited bench/run
echo '// drift' >>"$C/$M/judge/harness/src/bin/bench.rs"
refused one_harness_copy_edited judge/harness/src/bin/bench.rs
chmod a-x "$C/$M/bench/run"
refused one_mode_changed bench/run
mv "$C/$M/judge/differential/uplc.pin" "$BASE/gone"
refused one_file_missing judge/differential/uplc.pin
echo x >"$C/$M/judge/kit/src/extra.rs"
refused one_file_added judge/kit/src/extra.rs
mv "$C/$M/judge/differential/uplc.pin" "$BASE/pin"
ln -s ../uplc.pin "$C/$M/judge/differential/uplc.pin"
refused a_symlink 'not a regular file'

# The same edit in every copy is not drift.
for c in $A $B $M $F; do echo '// same' >>"$C/$c/judge/kit/src/program.rs"; done
passes every_kit_edited_alike

# Groups: an edit made to both of a group passes with no change to the list; to one of them, fails.
for c in $M $F; do echo '// same' >>"$C/$c/judge/kit/src/eval.rs"; done
passes a_group_edited_alike
echo '// drift' >>"$C/$F/judge/kit/src/eval.rs"
refused a_group_split judge/kit/src/eval.rs

# A new difference shared by two challenges takes one line, for as many files as it touches.
for c in $M $F; do
  for f in judge/kit/src/program.rs judge/kit/src/data.rs judge/harness/src/bin/verify.rs; do echo '// new' >>"$C/$c/$f"; done
done
echo 'differs judge/kit/src/program.rs,judge/kit/src/data.rs,judge/harness/src/bin/verify.rs aiken-lms,plutus-slh-dsa plutus-ml-dsa-44,plutus-falcon-512 : a test' >>"$C/$LIST"
passes one_line_for_one_change

# A file that only some challenges have: the line says which lack it, and the copies are compared.
absent() {
  for c in "$@"; do echo '// new' >"$C/$c/judge/kit/src/extra.rs"; done
  echo 'differs judge/kit/src/extra.rs absent:aiken-lms,plutus-slh-dsa plutus-ml-dsa-44,plutus-falcon-512 : a test' >>"$C/$LIST"
}
absent $M $F
passes a_file_some_lack
absent $M $F
echo '// drift' >>"$C/$F/judge/kit/src/extra.rs"
refused a_file_some_lack_split judge/kit/src/extra.rs
absent $B $M $F
refused a_file_said_absent_is_there judge/kit/src/extra.rs
absent $M
refused a_file_said_there_is_absent judge/kit/src/extra.rs
absent $M $F
list 's/ absent:aiken-lms,/ aiken-lms,/'
refused a_file_not_said_absent judge/kit/src/extra.rs

# A listed difference that is gone.
cp "$C/$A/judge/kit/src/costs.rs" "$C/$M/judge/kit/src/costs.rs"
cp "$C/$A/judge/kit/src/costs.rs" "$C/$F/judge/kit/src/costs.rs"
refused a_listed_difference_gone 'judge/kit/src/costs.rs: listed as different, but it is the same in every challenge'
echo 'differs judge/kit/src/nothing.rs aiken-lms,plutus-slh-dsa plutus-ml-dsa-44,plutus-falcon-512 : a test' >>"$C/$LIST"
refused a_listed_file_gone judge/kit/src/nothing.rs
for c in $B $M $F; do cp "$C/$A/judge/differential/toy-cases.json" "$C/$c/judge/differential/toy-cases.json"; done
refused an_own_file_that_is_the_same judge/differential/toy-cases.json
sed 's/^pub mod lms;$/mod lms;/' "$C/$A/judge/harness/src/lib.rs" >"$BASE/lib" && cat "$BASE/lib" >"$C/$A/judge/harness/src/lib.rs"
refused an_ignored_line_gone 'judge/harness/src/lib.rs'

# lib.rs is compared but for its module line.
echo '// drift' >>"$C/$B/judge/harness/src/lib.rs"
refused lib_edited judge/harness/src/lib.rs

# A UPLC challenge the list does not name, and one it names that is not there.
mkdir -p "$C/challenges/plutus-new"
cp -R "$C/$M/judge" "$C/challenges/plutus-new/judge"
refused a_new_challenge plutus-new
mv "$C/$F" "$BASE/falcon"
refused a_challenge_gone plutus-falcon-512

# The list itself.
list 's/^\(differs KIT_VERSION,.*\) : .*$/\1 :/'
refused no_reason 'no reason'
list 's/^\(differs KIT_VERSION,.*\),plutus-falcon-512 : /\1 : /'
refused a_challenge_not_named plutus-falcon-512
echo 'allow judge/kit/ : everything' >>"$C/$LIST"
refused an_unknown_line 'unknown'
echo 'compare judge/nothing/' >>"$C/$LIST"
refused compare_finds_nothing judge/nothing/
grep '^differs KIT_VERSION,' "$C/$LIST" >"$BASE/dup"
cat "$BASE/dup" >>"$C/$LIST"
refused listed_twice twice
mv "$C/$LIST" "$BASE/list"
refused no_list kit-drift.txt

if [ "$FAILS" != 0 ]; then
  printf '%s failed\n' "$FAILS"
  exit 1
fi
echo "all passed"
