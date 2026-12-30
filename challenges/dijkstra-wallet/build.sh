#!/usr/bin/env bash
# Builds the entry: the only step that compiles submission code. `cb` runs it
# from the workspace after setup.sh, with candidate/ holding the patched copy of
# baseline/. judge/bin/cbuild checks candidate/ against the source rules
# (RULES.md), runs the pinned rustc on it, and writes .bin/entry.wasm.
#
# In CI this runs in the build sandbox: the workspace is read-only except that
# one file, which cb makes beforehand and cbuild writes in place. Scratch work
# goes to $TMPDIR (or /tmp).
#
# stdout: cbuild's one JSON line, {"ok": true, "wasm_bytes": n} or
# {"ok": false, "detail": "..."}; exit 0 built, 1 refused, 2 the judge itself
# failed ("infra": true). cb (0.6.5) reads only the exit status and the last
# three lines of stderr, so it counts 2 as a failed build too; the detail is on
# stderr as well. setup.sh compiles baseline/ first, so that a compiler that
# does not work fails there, as the infrastructure's failure.
set -uo pipefail
fail() {
    printf 'build.sh: %s\n' "$1" >&2
    printf '{"ok": false, "infra": true, "detail": "build.sh: %s"}\n' "$1"
    exit 2
}
CDPATH='' cd -- "$(dirname -- "$0")" 2>/dev/null || fail "cannot enter the challenge directory"
[ -f judge/bin/cbuild ] && [ -x judge/bin/cbuild ] ||
    fail "judge/bin/cbuild is missing or not executable: run ./setup.sh first"
[ -d candidate/src ] || fail "no candidate/src: the candidate is a patched copy of baseline/"
exec ./judge/bin/cbuild
