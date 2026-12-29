#!/usr/bin/env bash
# Builds the judge's two Haskell binaries (judge/build.sh: uplc and admit)
# once per source hash into a shared cache and copies them to judge/bin/.
# Nothing is built inside the challenge. Every run, cached or not, also sees
# to Valgrind, which bench needs and the ubuntu-24.04 image does not have.
#
# stdout: exactly one JSON object,
#   {"ok": true, "judge": "<key>", "cached": true|false, "secs": <n>}
# or {"ok": false, "detail": "..."} with a non-zero exit, that detail also
# the last line of stderr (cb's reason in score.json). Everything else
# (apt-get, ghcup, cabal) goes to stderr.
#
# Linux only, on x86_64 or aarch64. Written for bash 3.2 / BSD tools and
# bash 5 / GNU tools alike, like the other challenges' setup.sh, so it fails
# cleanly anywhere else.
set -uo pipefail

exec 3>&1 1>&2 # fd 3 is the only way to stdout
start=$(date +%s)
BINS="uplc admit"
tmp=""

json_str() { # a shell string as a JSON string literal
    printf '"%s"' "$(printf '%s' "$1" | tr '\n\r\t' '   ' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')"
}
fail() {
    # The detail also goes to stderr, as its last line: cb builds score.json's
    # reason for a failed setup from the exit status and the last three lines
    # of stderr, never from this JSON.
    printf 'setup.sh: %s\n' "$(printf '%s' "$1" | tr '\n\r\t' '   ')" >&2
    printf '{"ok": false, "detail": %s}\n' "$(json_str "setup.sh: $1")" >&3
    exit 1
}
lock=""
cleanup() {
    if [ -n "$tmp" ]; then rm -rf "$tmp"; fi
    if [ -n "$lock" ]; then rmdir "$lock" 2>/dev/null; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

has_bins() { # $1/bin holds every binary
    for b in $BINS; do [ -f "$1/bin/$b" ] && [ -x "$1/bin/$b" ] || return 1; done
}

here=$(cd "$(dirname "$0")" && pwd) || fail "cannot find the script's directory"
cd "$here/judge" || fail "no judge/ directory next to setup.sh"

case "$(uname -s) $(uname -m)" in
"Linux x86_64" | "Linux aarch64") ;;
*) fail "the plutus-v4-cost-redteam judge needs Linux on x86_64 or aarch64 (its scores come from Valgrind); this is $(uname -s) $(uname -m), where cb score cannot run it. Use a Linux x86_64 machine, VM or container" ;;
esac

# Nothing in the caller's environment may point git (the source hash below)
# at another repository: a calling git hook or `git -C` exports these.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_PREFIX

# Valgrind: install it where passwordless sudo works (GitHub runners);
# anywhere else, say that it is missing.
if ! command -v valgrind >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    echo "setup.sh: installing valgrind"
    export DEBIAN_FRONTEND=noninteractive
    sudo -n apt-get install -y --no-install-recommends valgrind ||
        { sudo -n apt-get update && sudo -n apt-get install -y --no-install-recommends valgrind; } ||
        fail "apt-get install valgrind failed (see stderr)"
fi
command -v valgrind >/dev/null 2>&1 ||
    fail "missing: valgrind (on Ubuntu 24.04: apt-get install valgrind)"

# Key: what the binaries are built from (relative path + content), build.sh
# and haskell/, in a fixed order, then the OS and machine (`uname -s`,
# `uname -m`); independent of location, file modes and listing order. The
# rest of judge/ (tests, scripts) is not built, so it does not count. In a
# git checkout that tracks them, only the files git lists count, so an
# untracked or ignored file (.DS_Store, an editor's swap file) never changes
# the key: `git add` a new file before running setup.sh by hand. Anywhere
# else (a copy, a scoring workspace), every file counts. Both list the same
# files of a clean checkout the same way, so they share a cache entry.
if [ "$(git rev-parse --is-inside-work-tree 2>/dev/null)" = true ] &&
    git ls-files --error-unmatch build.sh haskell/admit.cabal >/dev/null 2>&1; then
    sources() {
        git ls-files -z -- build.sh haskell | tr '\0' '\n' | while IFS= read -r f; do
            if [ -f "$f" ]; then printf './%s\n' "$f"; fi
        done
    }
else
    sources() { find ./build.sh ./haskell -type f -print; }
fi
key=$({
    sources | LC_ALL=C sort | tr '\n' '\0' | xargs -0 shasum -a 256 &&
        printf '%s %s\n' "$(uname -s)" "$(uname -m)"
} | shasum -a 256 | cut -c1-16) || fail "cannot hash judge/ sources"
case "$key" in
[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) ;;
*) fail "bad judge key '$key'" ;;
esac

if [ -n "${CB_UPLC_CACHE:-}" ]; then
    cache=$CB_UPLC_CACHE
elif [ -n "${XDG_CACHE_HOME:-}" ]; then
    cache=$XDG_CACHE_HOME/cb-uplc-judge
elif [ -n "${HOME:-}" ]; then
    cache=$HOME/.cache/cb-uplc-judge
else
    fail "no cache directory: set CB_UPLC_CACHE, XDG_CACHE_HOME or HOME"
fi
mkdir -p "$cache" || fail "cannot create cache directory $cache"
final=$cache/$key

# Cache protocol (as plutus-ml-dsa-44's setup.sh). Runs may race on one key
# (preflight runs workspaces concurrently), so:
# - <key>/ is published only by an atomic rename(2) of a complete directory,
#   and a complete <key>/ is never deleted, moved or replaced by any run;
#   a run that finds one (before or after building) installs from it.
# - rename(2) refuses to replace a non-empty directory, so the first run to
#   publish wins and later ones use its entry.
# - A non-empty <key>/ without the binaries can only come from outside
#   interference (never from this script). One run at a time, holding the
#   <key>.repair lock, moves it aside and publishes over it; a run that
#   cannot take the lock installs from its own build instead.
rename() { perl -e 'rename($ARGV[0], $ARGV[1]) or exit 1' "$1" "$2" 2>/dev/null; }

cached=true
src=$final
if ! has_bins "$final"; then
    cached=false
    tmp=$cache/$key.tmp.$$.$RANDOM
    mkdir "$tmp" || fail "cannot create $tmp"
    ./build.sh "$tmp/bin" "$tmp/work" || fail "judge/build.sh failed (see stderr)"
    has_bins "$tmp" || fail "judge/build.sh left no binaries"
    rm -rf "$tmp/work" # only the binaries are kept
    if rename "$tmp" "$final"; then
        echo "setup.sh: published $key"
        tmp=""
    elif has_bins "$final"; then
        echo "setup.sh: $key was published by another run; using it"
    elif mkdir "$final.repair" 2>/dev/null; then
        lock=$final.repair
        # Under the lock an incomplete <key>/ stays incomplete (no plain
        # rename can replace a non-empty directory), so what is moved aside
        # here is never a published entry.
        trash=$cache/$key.trash.$$.$RANDOM
        if ! has_bins "$final" && rename "$final" "$trash"; then
            if rename "$tmp" "$final"; then
                echo "setup.sh: replaced an incomplete $key"
                tmp=""
            fi
            rm -rf "$trash"
        fi
        rmdir "$lock"
        lock=""
    fi
    if [ -n "$tmp" ] && ! has_bins "$final"; then
        echo "setup.sh: $key is incomplete and being repaired elsewhere; using this run's build"
        src=$tmp
    fi
fi

mkdir -p bin && chmod 755 bin || fail "cannot create judge/bin"
for b in $BINS; do
    cp "$src/bin/$b" "bin/$b.tmp.$$" && chmod 755 "bin/$b.tmp.$$" &&
        mv -f "bin/$b.tmp.$$" "bin/$b" || fail "cannot install $b into judge/bin"
done

secs=$(($(date +%s) - start))
printf '{"ok": true, "judge": "%s", "cached": %s, "secs": %s}\n' "$key" "$cached" "$secs" >&3
