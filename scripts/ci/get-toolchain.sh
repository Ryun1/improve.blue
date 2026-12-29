#!/usr/bin/env bash
# Unpacks a Haskell challenge's prebuilt toolchain, pinned in toolchains.pin, if there is one, so
# that its setup.sh finds GHC, the built dependencies and a warm build instead of making them
# (more than a scoring job has time for).
#
#   scripts/ci/get-toolchain.sh SLUG
#
# Working directory: the checkout that holds challenges/SLUG. Without a packages.txt there, the
# challenge has no toolchain: nothing is done or said. Writes $HOME/.cache/cb-SLUG/, which holds
# ghc/, cabal/, lib/ (static C libraries), plutus/ (the clone and its builds) and KEY. The path is
# fixed, since GHC's package database holds absolute paths, so any home directory other than a
# runner's gets nothing.
#
# Trust: toolchains.pin is trusted as it is on `main`. The download is not: nothing reads it
# before its sha256 is the pinned one. Unlike a judge's archive (get-judge.sh), whose members are
# checked too, this one holds symlinks, GHC's own: it is trusted by that hash alone. A pin whose
# key is not that of the sources here is not used. As with a judge, the key names neither the
# image's C library (judges.yml builds on the image that scores) nor the CPU: lib/ holds blst,
# whose build may leave only ADX code, so a CPU without ADX or BMI2 gets nothing.
#
# The files belong to the user who runs this, with the modes and times they were packed with: cb's
# build sandbox runs as that same user, over a throwaway overlay of the directory, and cabal looks
# again at whatever has another time.
#
# This only saves time. A bad SLUG is an error; anything else that goes wrong is a warning, leaves
# no toolchain and exits 0, and setup.sh builds one from source. A directory that is there already
# is never touched.
#
# Overrides, for tests and scripts/dev/publish-judge.sh only: TOOLCHAINS_PIN, TOOLCHAINS_URL_BASE,
# TOOLCHAINS_PLATFORM, TOOLCHAINS_CPUINFO, TOOLCHAINS_HOME, TOOLCHAINS_STALL_SECS.
set -euo pipefail
here=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ci/lib.sh
. "$here/lib.sh"

RELEASES=https://github.com/Ryun1/improve.blue/releases/download
MAX_BYTES=2147483647   # a release asset is smaller than 2 GiB
SPARE_BYTES=2147483648 # 2 GiB that must stay free: file system overhead, and the job itself

[ $# = 1 ] || die "usage: get-toolchain.sh SLUG"
slug=$1
valid "$slug" "$RE_SLUG" || die "get-toolchain.sh: malformed slug"

skip() {
  note "get-toolchain.sh: $1"
  exit 0
}
give_up() { # fixed text: nothing from the pin or the archive
  warn "get-toolchain.sh: $1; going on without $slug's pinned toolchain"
  exit 0
}

tmp=''
# shellcheck disable=SC2317,SC2329 # called by the trap
cleanup() {
  if [ -n "$tmp" ]; then
    chmod -R u+rwx "$tmp" 2>/dev/null || true # an archive's directories may be read-only
    rm -rf "$tmp" || true
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

has_toolchain "challenges/$slug" || exit 0
platform=${TOOLCHAINS_PLATFORM:-$(uname -s) $(uname -m)}
[ "$platform" = 'Linux x86_64' ] || skip "prebuilt toolchains are for Linux x86_64 only"
toolchain_home || skip "prebuilt toolchains work in a runner's home directory only"
cpu_has "${TOOLCHAINS_CPUINFO:-/proc/cpuinfo}" adx bmi2 ||
  skip "this CPU lacks ADX or BMI2, which a prebuilt toolchain may use"
key=$(toolchain_key "challenges/$slug") && valid "$key" "$RE_KEY" || give_up "the challenge's sources give no key"

cache=$HOME/.cache
target=$cache/cb-$slug
# has_key <dir>: its KEY is that of the sources here.
has_key() { [ -f "$1/KEY" ] && [ "$(head -c 100 "$1/KEY" | tr -d '\0')" = "$key" ]; }
if [ -e "$target" ] || [ -L "$target" ]; then
  ! has_key "$target" || skip "toolchain $key is already there"
  give_up "there is a toolchain with another key or none, which is left alone"
fi

pin=${TOOLCHAINS_PIN:-$here/../../toolchains.pin}
[ -f "$pin" ] || skip "no toolchains.pin"
pin_key='' pin_sha256='' # read_pin sets them
read_pin "$pin" "$slug" || give_up "toolchains.pin is malformed"
[ -n "$pin_key" ] || skip "toolchains.pin pins no toolchain for $slug"
[ "$pin_key" = "$key" ] || give_up "the pinned toolchain was built from other sources"
command -v zstd >/dev/null 2>&1 || give_up "there is no zstd"

# 1. Download into a directory of its own beside the target, so that the last step is a rename.
umask 022
mkdir -p "$cache" || give_up "cannot create the cache directory"
tmp=$(mktemp -d "$cache/.get-toolchain.XXXXXXXX") || give_up "cannot write to the cache directory"
name=toolchain-$slug-$key
archive=$tmp/$name.tar.zst
# A try ends when it has run below 1 MB/s for 20 s (a stall), or after 300 s in any case: enough
# for 2 GiB at 7.2 MB/s. --max-time starts again at each retry, and none starts later than 300 s
# after the first try did, so the whole takes about ten minutes at most, and one that only stalls
# about a minute and a half.
curl -fsSL --proto '=https,file' --proto-redir '=https' --connect-timeout 10 --max-time 300 \
  --speed-limit 1000000 --speed-time "${TOOLCHAINS_STALL_SECS:-20}" \
  --retry 3 --retry-max-time 300 --max-filesize "$MAX_BYTES" -o "$archive" \
  "${TOOLCHAINS_URL_BASE:-$RELEASES/$name}/$name.tar.zst" ||
  give_up "download failed"

# 2. The pinned bytes, before anything reads them.
got=$(sha256_of "$archive") || got=''
[ "$got" = "$pin_sha256" ] || give_up "the archive's sha256 is not the pinned one"

# 3. Room for what it unpacks to. Counting takes seconds, and also finds an archive cut short.
bytes=$(zstd -q -dc "$archive" 2>/dev/null | wc -c | tr -d ' ') || give_up "the archive cannot be read"
# df -P: one line per file system, whose name may hold spaces; the free KiB come before the use in %.
free=$(df -Pk "$tmp" | awk 'NR == 2 { for (i = 2; i <= NF; i++) if ($i ~ /^[0-9]+%$/) { print $(i - 1); exit } }') || free=''
valid "$bytes" '^[0-9]{1,15}$' && valid "$free" '^[0-9]{1,15}$' || give_up "cannot tell the free disk space"
[ $((free * 1024)) -ge $((bytes + SPARE_BYTES)) ] || give_up "not enough free disk space to unpack it"

# 4. Unpack, and publish complete or not at all.
mkdir "$tmp/entry" && zstd -q -dc "$archive" | tar -xf - -C "$tmp/entry" --no-same-owner ||
  give_up "the archive cannot be unpacked"
for d in ghc cabal lib plutus; do
  [ -d "$tmp/entry/$d" ] || give_up "the archive is not a toolchain"
done
has_key "$tmp/entry" || give_up "the archive is not a toolchain with the pinned key"
# rename(2): mv would move into a directory that another run has just put there.
perl -e 'rename($ARGV[0], $ARGV[1]) or exit 1' "$tmp/entry" "$target" ||
  give_up "cannot put the toolchain in place"
note "get-toolchain.sh: toolchain $key for $slug is in place, from its pinned archive"
