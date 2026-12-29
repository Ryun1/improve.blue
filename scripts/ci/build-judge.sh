#!/usr/bin/env bash
# Builds one challenge's judge from source and packs it, for the Judges workflow. Writes
# judge-out/judge-<slug>-<key>.tar.gz and prints the key, the commit it built
# and the archive's sha256.
#
# Env: SLUG. Working directory: a checkout of main.
#
# It must run on the image that scores (ubuntu-24.04: submission.yml, accept.yml). setup.sh's key
# names the OS and `uname -m`, not the C library: a judge built on a newer image would be taken
# from the cache by a scoring job and then not start there, with no fall-back to a build. Nor does
# it name the CPU, which decides the code blst compiles in: get-judge.sh checks that before it uses
# the judge.
#
# It always builds: the cache is an empty directory of its own, never one that a pinned judge or
# an earlier build may have filled. The archive holds bin/, as in a cache entry (get-judge.sh).
#
# A challenge with a toolchain (a packages.txt) has no judge archive, and this exits 0: what its
# setup.sh builds is in the toolchain, which build-toolchain.sh packs.
set -euo pipefail
here=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ci/lib.sh
. "$here/lib.sh"

need SLUG "$RE_SLUG"
runner_hygiene
[ -x "challenges/$SLUG/setup.sh" ] || die "no challenges/$SLUG/setup.sh"

if has_toolchain "challenges/$SLUG"; then
  note "$SLUG has a toolchain, for build-toolchain.sh to pack, and no judge archive"
  exit 0
fi

commit=$(git rev-parse HEAD) || die "not in a git checkout"
valid "$commit" "$RE_SHA" || die "git gave no commit id"

umask 022
rt=${RUNNER_TEMP:-${TMPDIR:-/tmp}}
tmp=$(mktemp -d "${rt%/}/build-judge.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/cache"
export CB_UPLC_CACHE=$tmp/cache CB_PQV_CACHE=$tmp/cache

(cd "challenges/$SLUG" && ./setup.sh) >"$tmp/setup.json" || die "$SLUG's setup.sh failed"
jq -se 'length == 1 and (.[0] | .ok == true and .cached == false)' "$tmp/setup.json" >/dev/null 2>&1 ||
  die "$SLUG's setup.sh did not report a fresh build"
key=$(jq -r '.judge' "$tmp/setup.json")
valid "$key" "$RE_KEY" || die "$SLUG's setup.sh reported a malformed key"
[ -d "$tmp/cache/$key/bin" ] || die "$SLUG's setup.sh left no cache entry for its key"

# The same files give the same archive: names sorted, no owner, no times. Only GNU tar has these
# options; on macOS (this script's tests) the bytes differ from one build to the next.
fixed=()
case $(tar --version) in
  *'GNU tar'*) fixed=(--sort=name --owner=0 --group=0 --numeric-owner --mtime=@0) ;;
esac
mkdir -p judge-out
archive=judge-out/judge-$SLUG-$key.tar.gz
tar -C "$tmp/cache/$key" ${fixed[@]+"${fixed[@]}"} -cf - bin | gzip -n >"$archive"
note "judge $key for $SLUG, built from commit $commit: sha256 $(sha256_of "$archive")"
