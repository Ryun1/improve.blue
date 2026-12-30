#!/usr/bin/env bash
# Builds the frozen judge once per source hash into a shared cache and installs
# its programs in judge/bin/: cbuild, verify, bench, play, whatif. Installs the
# pinned Rust with its WebAssembly target, which cbuild needs too. Nothing from
# candidate/ is built here. Then, every run, compiles baseline/ with cbuild, so
# that a compiler that does not work is the machine's failure here, and never
# an entrant's at the build step.
#
# stdout: exactly one JSON object,
#   {"ok": true, "judge": "<key>", "cached": true|false, "secs": <n>}
# or {"ok": false, "detail": "..."} with a non-zero exit, that detail also
# the last line of stderr (cb's reason in score.json). Everything else (rustup,
# cargo, cbuild) goes to stderr.
#
# macOS or Linux. Written for bash 3.2 / BSD tools and bash 5 / GNU tools alike.
set -uo pipefail
# The cache below must not be writable by a group, which is how many Linux
# systems make directories.
umask 022

exec 3>&1 1>&2 # fd 3 is the only way to stdout
start=$(date +%s)
BINS="cbuild verify bench play whatif"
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
private_cache=""
st_dir=""
cleanup() {
    if [ -n "$tmp" ]; then rm -rf "$tmp"; fi
    if [ -n "$lock" ]; then rmdir "$lock" 2>/dev/null; fi
    if [ -n "$private_cache" ]; then rm -rf "$private_cache"; fi
    if [ -n "$st_dir" ]; then rm -rf "$st_dir"; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

has_bins() { # $1 holds every program
    for b in $BINS; do [ -f "$1/bin/$b" ] && [ -x "$1/bin/$b" ] || return 1; done
}

here=$(cd "$(dirname "$0")" && pwd) || fail "cannot find the script's directory"
cd "$here" || fail "cannot enter $here"
[ -d judge ] && [ -d baseline/src ] || fail "no judge/ or baseline/src next to setup.sh"

# A calling `cargo test` (or a developer's shell) must not change the build:
# not the compiler, a wrapper around it, its flags or the release profile
# (judge/Cargo.toml).
unset RUSTUP_TOOLCHAIN CARGO_TARGET_DIR CARGO_BUILD_TARGET RUSTFLAGS \
    CARGO_ENCODED_RUSTFLAGS CARGO_BUILD_RUSTFLAGS CARGO_BUILD_TARGET_DIR \
    RUSTC RUSTC_WRAPPER RUSTC_WORKSPACE_WRAPPER CARGO_BUILD_RUSTC \
    CARGO_BUILD_RUSTC_WRAPPER CARGO_BUILD_RUSTC_WORKSPACE_WRAPPER
# Nor may it point git (the source hash below) at another repository: a
# calling git hook or `git -C` exports these.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_PREFIX
for var in $(compgen -v CARGO_PROFILE_); do unset "$var"; done

command -v cc >/dev/null 2>&1 ||
    fail "no C compiler (cc): cargo links with it (macOS: xcode-select --install; Ubuntu: apt-get install gcc)"

# Toolchain: rustup installs what rust-toolchain.toml names. Either way (with
# rustup or without it), the rustc and cargo that run here must be exactly
# that version: the cached binaries are taken as built by it.
channel=$(sed -n 's/^channel *= *"\([^"]*\)".*/\1/p' judge/rust-toolchain.toml)
[ -n "$channel" ] || fail "no channel in judge/rust-toolchain.toml"
if command -v rustup >/dev/null 2>&1; then
    (cd judge && rustup toolchain install) || fail "rustup toolchain install failed (see stderr)"
fi
for tool in rustc cargo; do
    got=$(cd judge && "$tool" --version 2>/dev/null) ||
        fail "$tool is not on PATH: install rustup, or Rust $channel"
    case "$got" in
    "$tool $channel "*) ;;
    *) fail "$tool here is '$got', not $channel (judge/rust-toolchain.toml)" ;;
    esac
done
sysroot=$(cd judge && rustc --print=sysroot) || fail "rustc --print=sysroot failed (see stderr)"
[ -d "$sysroot/lib/rustlib/wasm32-unknown-unknown/lib" ] ||
    fail "Rust $channel here has no wasm32-unknown-unknown target: rustup target add --toolchain $channel wasm32-unknown-unknown"

# Key: every source file of judge/ that its programs are built from (never
# target/ or bin/, nor the checker in oracle/ and the tests in baseline-tests/)
# and this script (relative path + content), in a fixed order, then the OS and
# machine (`uname -s`, `uname -m`); independent of location, file modes and
# listing order. In a git checkout that tracks judge/, only the files git lists
# count, so an untracked or ignored file (.DS_Store, an editor's swap file)
# never changes the key: `git add` a new file before running setup.sh by hand.
# Anywhere else (a copy, a scoring workspace), every file counts. Both list the
# same files of a clean checkout the same way, so they share a cache entry.
if [ "$(git rev-parse --is-inside-work-tree 2>/dev/null)" = true ] &&
    git ls-files --error-unmatch judge/Cargo.toml judge/Cargo.lock setup.sh >/dev/null 2>&1; then
    sources() {
        git ls-files -z -- judge setup.sh | tr '\0' '\n' | while IFS= read -r f; do
            case "$f" in judge/target/* | judge/shim/target/* | judge/bin/* | judge/oracle/* | judge/baseline-tests/*) continue ;; esac
            if [ -f "$f" ]; then printf './%s\n' "$f"; fi
        done
    }
else
    sources() {
        find ./judge \( -path ./judge/target -o -path ./judge/shim/target -o -path ./judge/bin -o -path ./judge/oracle -o -path ./judge/baseline-tests \) -prune -o -type f -print
        printf './setup.sh\n'
    }
fi
key=$({
    sources | LC_ALL=C sort | tr '\n' '\0' | xargs -0 shasum -a 256 &&
        printf '%s %s\n' "$(uname -s)" "$(uname -m)"
} | shasum -a 256 | cut -c1-16) || fail "cannot hash judge/'s sources"
case "$key" in
[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) ;;
*) fail "bad judge key '$key'" ;;
esac

# The cache that every Rust judge here uses, whence its name
# (scripts/ci/get-judge.sh fills it in CI).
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
# Trust: the cache directory, and its entry if there is one, must be this
# user's (not a link) and writable by no one else; otherwise another local
# user could have published judge binaries there. An untrusted cache is not
# used: this run builds into a private directory of its own and publishes
# nothing.
trusted_dir() { # $1
    [ -d "$1" ] && [ ! -L "$1" ] || return 1
    # Owner and permission bits: GNU stat, else BSD stat.
    # shellcheck disable=SC2046 # stat's two words
    set -- $(stat -c '%u %a' "$1" 2>/dev/null || stat -f '%u %Lp' "$1" 2>/dev/null) || return 1
    [ "${1:-}" = "$(id -u)" ] && [ $((0${2:-777} & 022)) -eq 0 ]
}
if ! trusted_dir "$cache" || { [ -e "$final" ] && ! trusted_dir "$final"; }; then
    echo "setup.sh: $cache (or its entry $key) is not this user's alone; building privately, publishing nothing" >&2
    private_cache=$(mktemp -d) || fail "mktemp -d failed"
    cache=$private_cache
    final=$cache/$key
fi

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
    mkdir "$tmp" && mkdir "$tmp/bin" || fail "cannot create $tmp"
    (cd judge && cargo fetch --locked) || fail "cargo fetch --locked failed (see stderr)"
fi
if [ "$cached" = false ] && has_bins "$final"; then
    echo "setup.sh: $key was published by another run while fetching; using it"
    cached=true
fi
if [ "$cached" = false ]; then
    (cd judge && cargo build --locked --offline --release --target-dir "$tmp/target") ||
        fail "cargo build --locked --offline --release failed (see stderr)"
    for b in $BINS; do
        cp "$tmp/target/release/$b" "$tmp/bin/$b" && chmod 755 "$tmp/bin/$b" ||
            fail "cannot copy $b into the cache"
    done
    rm -rf "$tmp/target" # only the binaries are kept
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

mkdir -p judge/bin && chmod 755 judge/bin || fail "cannot create judge/bin"
for b in $BINS; do
    cp "$src/bin/$b" "judge/bin/$b.tmp.$$" && chmod 755 "judge/bin/$b.tmp.$$" &&
        mv -f "judge/bin/$b.tmp.$$" "judge/bin/$b" || fail "cannot install $b into judge/bin"
done

# The compiler works, and so does what bounds it: baseline/ builds as an entry.
st_dir=$(mktemp -d) || fail "mktemp -d failed"
judge/bin/cbuild baseline "$st_dir/entry.wasm" ||
    fail "judge/bin/cbuild cannot compile baseline/ on this machine (see stderr)"

secs=$(($(date +%s) - start))
printf '{"ok": true, "judge": "%s", "cached": %s, "secs": %s}\n' "$key" "$cached" "$secs" >&3
