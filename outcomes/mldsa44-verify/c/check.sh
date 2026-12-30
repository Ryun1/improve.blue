#!/usr/bin/env bash
# Checks where src/ comes from: the baseline of challenges/mldsa44-verify, plus the final record's
# patch (lisicky-seamless), plus our patches/any-length.patch, is src/, byte for byte, with no file
# more or less. include/pqverify.h must be the challenge's frozen header. Needs git (for `git apply`).
#
#   ./check.sh            from anywhere
set -euo pipefail
here=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
challenge=$(CDPATH='' cd -- "$here/../../../challenges/mldsa44-verify" && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/mldsa44-check.XXXXXX")
trap 'rm -rf "$work"' EXIT
cp -R "$challenge/baseline/." "$work/"
# `git apply` must not take $work for a part of some repository around it: there it would apply
# nothing and still say it did.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
export GIT_CEILING_DIRECTORIES=${work%/*}
for patch in "$challenge/submissions/lisicky-seamless.patch" "$here/patches/any-length.patch"; do
  (cd "$work" && git apply --whitespace=nowarn "$patch") || {
    echo "check.sh: ${patch##*/} does not apply" >&2
    exit 1
  }
done
if diff -r "$work/src" "$here/src" && cmp "$work/include/pqverify.h" "$here/include/pqverify.h"; then
  echo 'ok src/ is the baseline, the record lisicky-seamless and any-length.patch'
else
  echo 'check.sh: src/ or include/pqverify.h is not what the patches make' >&2
  exit 1
fi
