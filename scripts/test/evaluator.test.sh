#!/usr/bin/env bash
# Tests of scripts/ci/evaluator.sh and of the Haskell package's cabal file that need no GHC, no
# judge and no network: the judge step on a small made-up challenge, the uplc step on made-up builds,
# the search for instructions an old CPU lacks on made-up disassemblies, and the cabal file's lists and flags against c/Makefile's.
# Runs on macOS bash 3.2 and Linux bash 5.
set -euo pipefail
root=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
base=$(mktemp -d "${TMPDIR:-/tmp}/evaluator-test.XXXXXX")
trap 'rm -rf "$base"' EXIT
unset GITHUB_ACTIONS RUNNER_TEMP CB_SEED CB_PQV_CACHE EVALUATOR_ANY_CPU GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
export TMPDIR=$base
failed=0
expect() { # <what> <command...>
  local what=$1
  shift
  if "$@"; then echo "ok $what"; else
    echo "FAIL $what"
    failed=1
  fi
}

### The judge step

repo=$base/repo
c=$repo/challenges/mldsa44-verify
lib=$repo/outcomes/mldsa44-verify/c
mkdir -p "$repo/scripts/ci" "$c/baseline/src" "$c/submissions" "$c/verifier" "$c/bench" "$lib/patches" "$lib/src"
cp "$root/scripts/ci/evaluator.sh" "$root/scripts/ci/lib.sh" "$repo/scripts/ci/"
patch() { # <from> <to>: a patch of src/a.c
  printf 'diff --git a/src/a.c b/src/a.c\n--- a/src/a.c\n+++ b/src/a.c\n@@ -1 +1 @@\n-%s\n+%s\n' "$1" "$2"
}
echo baseline >"$c/baseline/src/a.c"
patch baseline record >"$c/submissions/lisicky-seamless.patch"
patch record ours >"$lib/patches/any-length.patch"
echo ours >"$lib/src/a.c"
# Each command logs its name, its seed and what candidate/ holds. Variables set the answers.
command_of() { # <path> <JSON, in which $tree is what candidate/ holds>
  cat >"$c/$1" <<SH
#!/bin/sh
tree=\$(cat candidate/src/a.c)
echo "$1 seed=\${CB_SEED:-none} \$tree" >>"$base/calls"
eval "printf '%s\\\\n' \"$2\""
exit \$(eval echo "\\\${EXIT_$(basename "$1" .sh | tr -c 'a-z\n' _)_\$tree:-0}")
SH
  chmod +x "$c/$1"
}
command_of setup.sh '{\\\"ok\\\": true}'
command_of build.sh '{\\\"ok\\\": true}'
command_of verifier/run '{\\\"ok\\\": \${OK:-true}}'
command_of bench/run '{\\\"metrics\\\": {\\\"speedup\\\": \$(eval echo \\\$SPEED_\$tree), \\\"guard\\\": \\\"\${GUARD:-pass}\\\"}}'
# run <name>: the judge step in an empty directory; sets rc.
run() {
  : >"$base/calls"
  mkdir "$base/$1"
  rc=0
  (cd "$base/$1" && SPEED_ours=${SPEED_ours-2} SPEED_record=${SPEED_record-2.5} "$repo/scripts/ci/evaluator.sh" judge) >"$base/$1.log" 2>&1 || rc=$?
  result=$base/$1/evaluator-out/judge.json
}
in_log() { grep -qF -- "$2" "$base/$1.log"; }
field() { [ "$(jq -c "$1" "$result")" = "$2" ]; }
calls() { cut -d' ' -f1,3 "$base/calls" | tr '\n' ','; }
# What someone left of an entry of their own; it is not what is judged.
mkdir -p "$c/candidate/src"
echo stale >"$c/candidate/src/a.c"

run good
expect "a good run passes (got $rc)" test "$rc" = 0
expect "the commands in order, ours and then the record's" test "$(calls)" = \
  'setup.sh ours,build.sh ours,verifier/run ours,bench/run ours,setup.sh record,build.sh record,bench/run record,'
expect "every command with seed 1" test "$(grep -c 'seed=1 ' "$base/calls")" = 7
expect "both speeds and their ratio are kept" field '[.ours.speedup, .unpatched.speedup, .ours_over_unpatched, .verify.ok]' '[2,2.5,0.8,true]'
expect "and printed" in_log good 'patched over unpatched 0.8'
SPEED_ours=0.01 GUARD=regressed run slow
expect "a slow tree passes: speed is no condition (got $rc)" test "$rc" = 0
expect "and its speed is kept" field '.ours.speedup' 0.01
OK=false run refused
expect "a verify that says ok: false fails (got $rc)" test "$rc" = 1
expect "with no bench after it" test "$(calls)" = 'setup.sh ours,build.sh ours,verifier/run ours,'
OK='"true"' run string
expect "so does an ok that is not true itself (got $rc)" test "$rc" = 1
EXIT_run_ours=2 run infra
expect "so does a verify that exits 2 (got $rc)" test "$rc" = 1
EXIT_build_ours=1 run nobuild
expect "so does a failed build (got $rc)" test "$rc" = 1
expect "which it names" in_log nobuild 'ours: build exited 1'
EXIT_run_record=1 run norecord
expect "so does a bench of the record that fails (got $rc)" test "$rc" = 1
expect "which it names too" in_log norecord 'record: bench exited 1'
SPEED_record=null run nospeed
expect "so does a bench without a speed (got $rc)" test "$rc" = 1
echo other >"$lib/src/a.c"
run differs
expect "a src/ that the patches do not make fails (got $rc)" test "$rc" = 1
expect "before anything ran" test ! -s "$base/calls"
echo ours >"$lib/src/a.c"
echo more >"$lib/src/b.c"
run extra
expect "so does a file too many in src/ (got $rc)" test "$rc" = 1
unlink "$lib/src/b.c"
patch nothing ours >"$lib/patches/any-length.patch"
run noapply
expect "so does a patch that does not apply (got $rc)" test "$rc" = 1
rc=0
"$repo/scripts/ci/evaluator.sh" something >/dev/null 2>&1 || rc=$?
expect "another word is a usage error (got $rc)" test "$rc" = 2

### The timings step

# Only the JSON of `make bench` is kept: make prints lines of its own when it is given a directory.
mkdir "$base/bin"
printf '#!/bin/sh\necho installed\n' >"$base/bin/dpkg-query"
chmod +x "$base/bin/dpkg-query"
printf 'bench:\n\t@echo building >&2; echo "$$BENCH"\n' >"$lib/Makefile"
timings() { # <name> <what make bench prints>
  mkdir "$base/$1"
  rc=0
  (cd "$base/$1" && PATH=$base/bin:$PATH BENCH=$2 "$repo/scripts/ci/evaluator.sh" timings) >"$base/$1.log" 2>&1 || rc=$?
  result=$base/$1/evaluator-out/timings.json
}
timings times '{"cpu": "x", "arch": "y", "rows": [{"path": "portable", "msglen": 32, "us": 9.5}], "ed25519_us": {"32": 4}}'
expect "the timings pass (got $rc)" test "$rc" = 0
expect "and are kept as JSON alone" field '.rows[0].us' 9.5
timings notimes '{"rows": [], "ed25519_us": {}}'
expect "a bench without a row fails (got $rc)" test "$rc" = 1

### The uplc step

# Each script logs its arguments, but for the directory they are in; FAIL names the call that fails.
mkdir "$lib/../plutus"
for f in build test; do
  cat >"$lib/../plutus/$f.sh" <<SH
#!/bin/sh
call="$f"
for a; do case \$a in --*) call="\$call \$a" ;; *) call="\$call \${a#"\${a%/*/*}"/}" ;; esac; done
echo "\$call" | sed 's|evaluator\.[A-Za-z0-9]*/||g' >>"$base/calls"
[ "\$(tail -n 1 "$base/calls")" != "\$FAIL" ]
SH
  chmod +x "$lib/../plutus/$f.sh"
done
# npm and node are made up too: they log their arguments that are not options.
mkdir "$base/fake"
for f in npm node; do
  cat >"$base/fake/$f" <<SH
#!/bin/sh
call="$f"
for a; do case \$a in --*) ;; */*/*) call="\$call \${a#"\${a%/*/*}"/}" ;; *) call="\$call \$a" ;; esac; done
echo "\$call" | sed 's|evaluator\.[A-Za-z0-9]*/||g' >>"$base/calls"
[ "\$(tail -n 1 "$base/calls")" != "\$FAIL" ]
SH
  chmod +x "$base/fake/$f"
done
uplc() { # <name> <the call that fails>
  : >"$base/calls"
  mkdir "$base/$1"
  rc=0
  (cd "$base/$1" && PATH=$base/fake:$PATH FAIL=${2:-} "$repo/scripts/ci/evaluator.sh" uplc) >"$base/$1.log" 2>&1 || rc=$?
}
npm='npm ci repo/outcomes'
builds="$npm,build patched plutus,build --unpatched unpatched plutus,"
compare='node src/compare.ts patched/uplc'
uplc tools
expect "the uplc step passes (got $rc)" test "$rc" = 0
expect "both builds in one WORK, then the tests, then the comparison" test "$(tr '\n' ',' <"$base/calls")" = "${builds}test patched/uplc unpatched/uplc,$compare,"
expect "it leaves nothing for an upload" test ! -e "$base/tools/evaluator-out"
uplc nopatched 'build patched plutus'
expect "a failed build fails it (got $rc)" test "$rc" = 1
expect "with nothing after it" test "$(tail -n 1 "$base/calls")" = 'build patched plutus'
uplc nounpatched 'build --unpatched unpatched plutus'
expect "so does the other build (got $rc)" test "$rc" = 1
expect "with no test after it" test "$(tr '\n' ',' <"$base/calls")" = "$builds"
uplc notests 'test patched/uplc unpatched/uplc'
expect "so do failed tests (got $rc)" test "$rc" = 1
uplc nocompare "$compare"
expect "so does a comparison that comes out otherwise (got $rc)" test "$rc" = 1
uplc nonpm "$npm"
expect "without its packages nothing is built (got $rc)" test "$rc $(cat "$base/calls")" = "1 $npm"

### The search for instructions of AVX and later

for f in newer_instructions only_old_instructions; do
  sed -n "/^$f() {\$/,/^}\$/p" "$root/scripts/ci/evaluator.sh"
done >"$base/functions.sh"
# shellcheck source=/dev/null
. "$base/functions.sh"
found() { printf '0000000000000000 <vector_of>:\n   0:\t%s\n' "$1" | newer_instructions; }
for i in 'vmovdqu (%rdi),%ymm0' 'vzeroupper' 'vpaddd %xmm0,%xmm1,%xmm2' 'mulx   %rax,%rbx,%rcx' 'rorx   $0x3,%rax,%rbx' \
  'shlx   %rax,%rbx,%rcx' 'andn   %rax,%rbx,%rcx' 'adcx   %rax,%rbx' 'adox   (%rdi),%rbx' 'popcnt %rax,%rbx' 'popcntq (%rdi),%rbx'; do
  expect "found: $i" test "$(found "$i")" = "${i%% *}"
done
for i in 'movdqu (%rdi),%xmm0' 'andnps %xmm0,%xmm1' 'pandn  %xmm0,%xmm1' 'shl    $0x3,%rax' 'tzcnt  %rax,%rbx' 'call   10 <vector_of+0x10>' \
  'xgetbv' 'mul    %rdx'; do
  expect "not found: $i" test -z "$(found "$i")"
done

### The objects of a cabal build, made up: an objdump that prints the file it is given

printf '#!/bin/sh\nfor f; do :; done\ncat "$f"\n' >"$base/bin/objdump"
chmod +x "$base/bin/objdump"
object() { # <path> <instruction>...: a disassembly, as objdump writes one
  local f=$1 i
  shift
  mkdir -p "${f%/*}"
  printf '\n%s:     file format elf64-x86-64\n\n' "$f" >"$f"
  for i in "$@"; do printf '   0:\t%s\n' "$i" >>"$f"; done
}
MAIN=build/x86_64-linux/pkg/build/cbits
NATIVE=build/x86_64-linux/pkg/l/native/build/native/cbits
AVX2='vpaddd %ymm0,%ymm1,%ymm2'
objects() { # <name>: the step on $base/<name>; sets rc.
  rc=0
  PATH=$base/bin:$PATH bash -c '. "$1"; . "$2"; only_old_instructions "$3"' - \
    "$root/scripts/ci/lib.sh" "$base/functions.sh" "$base/$1" >"$base/$1.log" 2>&1 || rc=$?
}
good_objects() { # <name>
  object "$base/$1/$MAIN/dispatch.o" 'xgetbv'
  object "$base/$1/$MAIN/src/pqverify.o" 'movdqa %xmm0,%xmm1'
  object "$base/$1/$NATIVE/src/x86_64/verify.o" "$AVX2"
}
good_objects o-good
objects o-good
expect "AVX2 in the native code alone passes (got $rc)" test "$rc" = 0
good_objects o-main
object "$base/o-main/$MAIN/src/pqverify.o" "$AVX2"
objects o-main
expect "AVX2 in the portable code fails (got $rc)" test "$rc" = 1
for f in dispatch.o src/pqverify.o; do
  n=o-native-$(basename "$f" .o)
  good_objects "$n"
  unlink "$base/$n/$MAIN/$f"
  object "$base/$n/$NATIVE/$f" "$AVX2"
  objects "$n"
  expect "so does $f with AVX2 in the native library (got $rc)" test "$rc" = 1
done
for f in "$MAIN/dispatch.o" "$MAIN/src/pqverify.o" "$NATIVE/src/x86_64/verify.o"; do
  n=o-empty-$(basename "$f" .o)
  good_objects "$n"
  object "$base/$n/$f"
  objects "$n"
  expect "so does ${f##*/} without an instruction (got $rc)" test "$rc" = 1
done
good_objects o-missing
unlink "$base/o-missing/$MAIN/dispatch.o"
objects o-missing
expect "so does a missing object (got $rc)" test "$rc" = 1

### The cabal file

cabal=$root/outcomes/mldsa44-verify/haskell/mldsa44-verify.cabal
c=$root/outcomes/mldsa44-verify/c
expect "haskell/cbits is a link to ../c" test "$(readlink "${cabal%/*}/cbits")" = ../c
# What the Makefile compiles, each with the component and the condition cabal must have it under.
units() {
  (cd "$c" && printf 'library||cbits/%s\n' dispatch.c src/pqverify.c
    for a in x86_64 aarch64; do printf "library native|if arch($a)|cbits/%s\n" src/"$a"/*.[cS]; done) | LC_ALL=C sort
}
# in_parts <cabal file> <pattern>: the lines that match, each after its component and condition.
in_parts() {
  awk -v want="$2" '/^[a-z]/ { part = $0; cond = "" } /^  if / { cond = $0; sub(/^ +/, "", cond) }
    /^  [a-z]/ && !/^  if / { cond = "" }
    !/^ *--/ && $0 ~ want { sub(/^ +/, ""); gsub(/ +/, " "); print part "|" cond "|" $0 }' "$1"
}
listed() { in_parts "$1" 'cbits/.*[.][cS]$' | sed 's/|c-sources: /|/' | LC_ALL=C sort; }
want=$(sed -n 's/^NATIVE_FLAGS = //p' "$c/Makefile")
expect "the Makefile has native flags" test -n "$want"
same_units() { diff <(units) <(listed "$1"); }
same_flags() {
  [ "$(in_parts "$1" ' -m')" = "library native|if arch(x86_64)|cc-options: $want
library native|if arch(x86_64)|asm-options: $want" ]
}
expect "it compiles what the Makefile does, each file in its component" same_units "$cabal"
expect "the same flags, on the native library's x86_64 code alone" same_flags "$cabal"
is_refused() { ! "$@" >/dev/null; }
for f in cbits/dispatch.c cbits/src/pqverify.c; do
  # The file, moved from the main library to the native one's x86_64 c-sources.
  awk -v f="$f" '$1 == f { next } { print } $2 == "cbits/src/x86_64/verify.c" { print "      " f }' "$cabal" >"$base/moved.cabal"
  expect "$f in the native library is refused" is_refused same_units "$base/moved.cabal"
done
sed 's/^  cc-options:      -std=c99/& -mavx2/' "$cabal" >"$base/flags.cabal"
expect "a -m flag on the main library is refused" is_refused same_flags "$base/flags.cabal"

if [ "$failed" != 0 ]; then
  echo 'evaluator.test.sh: failed'
  for f in "$base"/*.log; do sed "s|^|    ${f##*/}: |" "$f"; done
  exit 1
fi
echo 'evaluator.test.sh: all passed'
