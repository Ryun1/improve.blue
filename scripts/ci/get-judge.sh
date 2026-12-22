#!/usr/bin/env bash
# Seeds a challenge's judge cache with the prebuilt judge pinned in judges.pin, if there is one,
# so that its setup.sh installs from the cache instead of building (about 50 s).
#
#   scripts/ci/get-judge.sh SLUG
#
# Working directory: the checkout that holds challenges/SLUG. Writes <cache>/<key>/bin/, where
# <cache> is $CB_PQV_CACHE for a C kit (challenges/SLUG/judge/ckit/) and $CB_UPLC_CACHE otherwise;
# with that unset, nothing (never a home directory's cache).
#
# Trust: judges.pin is trusted as it is on `main`. The download is not: nothing reads it before
# its sha256 is the pinned one, and even then only plain files and directories under bin/ are
# extracted. setup.sh computes the key from the sources itself, so a pin left behind by a change
# to the judge seeds an entry that setup.sh never looks at. The key does not name what else a
# judge takes from the machine that built it: the image's C library (judges.yml builds on the image
# that scores) and its CPU. blst's build compiles its ADX code alone when the build machine has
# ADX, with no other path at run time, so on a CPU without ADX or BMI2 nothing is seeded: that
# judge would die there, and setup.sh would not build another.
#
# This only saves time. A bad SLUG is an error; anything else that goes wrong is a warning, leaves
# nothing in the cache and exits 0, and setup.sh builds the judge from source.
#
# Overrides, for tests and scripts/dev/publish-judge.sh only: JUDGES_PIN, JUDGES_URL_BASE,
# JUDGES_PLATFORM, JUDGES_CPUINFO.
set -euo pipefail
here=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ci/lib.sh
. "$here/lib.sh"

RELEASES=https://github.com/Ryun1/improve.blue/releases/download
MAX_BYTES=67108864 # 64 MiB
RE_MEMBER='^bin/([A-Za-z0-9._-]+/?)*$'

[ $# = 1 ] || die "usage: get-judge.sh SLUG"
slug=$1
valid "$slug" "$RE_SLUG" || die "get-judge.sh: malformed slug"

skip() {
  note "get-judge.sh: $1"
  exit 0
}
give_up() { # fixed text: nothing from the pin or the archive
  warn "get-judge.sh: $1; building $slug's judge from source"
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

# read_pin <file>: sets key and expected from SLUG's line (empty if there is none). Fails on any
# line that is not blank, a comment or a pin, and on a second line for SLUG.
key='' expected=''
read_pin() {
  local line s k h
  while IFS= read -r line || [ -n "$line" ]; do
    case $line in '' | '#'*) continue ;; esac
    s=${line%% *}
    h=${line##* }
    k=${line#* }
    k=${k%% *}
    [ "$line" = "$s $k $h" ] && valid "$s" "$RE_SLUG" && valid "$k" "$RE_KEY" && valid "$h" "$RE_HASH" || return 1
    [ "$s" = "$slug" ] || continue
    [ -z "$key" ] || return 1
    key=$k
    expected=$h
  done <"$1"
}

# cpu_has <flag>...: the CPU's flags, in the file below, list each of them as a word.
cpu_has() {
  local flags f
  flags=$(grep -m 1 '^flags[[:space:]]*:' "$cpuinfo" 2>/dev/null) || return 1
  for f in "$@"; do
    case " ${flags#*:} " in *" $f "*) ;; *) return 1 ;; esac
  done
}

platform=${JUDGES_PLATFORM:-$(uname -s) $(uname -m)}
[ "$platform" = 'Linux x86_64' ] || skip "prebuilt judges are for Linux x86_64 only"
cpuinfo=${JUDGES_CPUINFO:-/proc/cpuinfo}
cpu_has adx bmi2 || skip "this CPU lacks ADX or BMI2, which a prebuilt judge may use"
pin=${JUDGES_PIN:-$here/../../judges.pin}
[ -f "$pin" ] || skip "no judges.pin"
read_pin "$pin" || give_up "judges.pin is malformed"
[ -n "$key" ] || skip "judges.pin pins no judge for $slug"

if [ -d "challenges/$slug/judge/ckit" ]; then
  root=${CB_PQV_CACHE:-}
else
  root=${CB_UPLC_CACHE:-}
fi
[ -n "$root" ] || skip "no judge cache directory is set"
valid "$root" '^/' || give_up "the judge cache directory is not an absolute path"
[ ! -e "$root/$key" ] || skip "judge $key is already in the cache"

# 1. Download into a directory of its own inside the cache, so that the last step is a rename.
# umask: setup.sh refuses a cache that others can write to.
umask 022
mkdir -p "$root" || give_up "cannot create the judge cache directory"
tmp=$(mktemp -d "$root/.get-judge.XXXXXXXX") || give_up "cannot write to the judge cache directory"
name=judge-$slug-$key
archive=$tmp/$name.tar.gz
# --max-time starts again at each retry; --retry-max-time stops retrying after 60 s. A stalled
# download thus costs about two minutes at most.
curl -fsSL --proto '=https,file' --proto-redir '=https' --connect-timeout 10 --max-time 60 \
  --retry 3 --retry-max-time 60 --max-filesize "$MAX_BYTES" -o "$archive" \
  "${JUDGES_URL_BASE:-$RELEASES/$name}/$name.tar.gz" ||
  give_up "download failed"

# 2. The pinned bytes, before anything reads them.
got=$(sha256_of "$archive") || got=''
[ "$got" = "$expected" ] || give_up "the archive's sha256 is not the pinned one"

# 3. Its members, before anything is extracted: names (-P: as stored, a leading / included), then
# types. Both tars escape a newline in a name, so a member is one line in each list. Their errors
# are not shown: they may quote a name.
tar -tPzf "$archive" >"$tmp/names" 2>/dev/null && tar -tvPzf "$archive" >"$tmp/types" 2>/dev/null ||
  give_up "the archive cannot be read"
while IFS= read -r member; do
  valid "$member" "$RE_MEMBER" || give_up "the archive has a member outside bin/ or with a bad name"
  case "/$member/" in */./* | */../*) give_up "the archive has a member outside bin/ or with a bad name" ;; esac
done <"$tmp/names"
if grep -qv '^[-d]' "$tmp/types" ||
  [ "$(wc -l <"$tmp/names")" -ne "$(wc -l <"$tmp/types")" ]; then
  give_up "the archive has a member that is neither a file nor a directory"
fi

# 4. Extract, and publish complete or not at all.
mkdir "$tmp/entry" &&
  tar -xzf "$archive" -C "$tmp/entry" --no-same-owner --no-same-permissions &&
  chmod -R 755 "$tmp/entry" ||
  give_up "the archive cannot be extracted"
[ -d "$tmp/entry/bin" ] || give_up "the archive has no bin/"
# rename(2), as in setup.sh: mv would move into an entry that another run has just published.
perl -e 'rename($ARGV[0], $ARGV[1]) or exit 1' "$tmp/entry" "$root/$key" ||
  give_up "cannot put the judge in the cache"
note "get-judge.sh: judge $key for $slug is in the cache, from its pinned archive"
