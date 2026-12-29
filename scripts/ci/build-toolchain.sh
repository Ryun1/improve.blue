#!/usr/bin/env bash
# Builds one Haskell challenge's toolchain from source and packs it, for the Judges workflow.
# Writes toolchain-out/toolchain-<slug>-<key>.tar.zst and prints the key, the commit it built and
# the archive's sha256. A challenge without packages.txt has no toolchain: writes nothing, exits 0.
#
# Env: SLUG. Working directory: a checkout of main.
#
# It must run on the image that scores (ubuntu-24.04: submission.yml, accept.yml) and in a
# runner's home directory: a toolchain needs the C library of the one and holds the absolute
# paths of the other.
#
# The toolchain is what the challenge's setup.sh leaves in $HOME/.cache/cb-<slug>/. A job starts
# with none there, and the Judges workflow never fetches the pinned one, so setup.sh builds it.
# setup.sh writes KEY last: if that is not lib.sh's toolchain_key, nothing is packed. Modes,
# symlinks and times go in as they are, times in full (--format=posix), since cabal looks again at
# whatever has another time; so two builds never give the same archive.
#
# Override, for tests only: TOOLCHAINS_MAX_BYTES (and lib.sh's TOOLCHAINS_HOME).
set -euo pipefail
here=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ci/lib.sh
. "$here/lib.sh"

need SLUG "$RE_SLUG"
runner_hygiene
[ -x "challenges/$SLUG/setup.sh" ] || die "no challenges/$SLUG/setup.sh"
if ! has_toolchain "challenges/$SLUG"; then
  note "$SLUG has no packages.txt, so no toolchain"
  exit 0
fi
toolchain_home || die "a toolchain built in this home directory would not work on a runner"

commit=$(git rev-parse HEAD) || die "not in a git checkout"
valid "$commit" "$RE_SHA" || die "git gave no commit id"
key=$(toolchain_key "challenges/$SLUG") && valid "$key" "$RE_KEY" || die "$SLUG's sources give no key"

umask 022
dir=$HOME/.cache/cb-$SLUG
[ ! -e "$dir" ] || die "there is a toolchain in ~/.cache/cb-$SLUG already: this builds a fresh one"
(cd "challenges/$SLUG" && ./setup.sh) || die "$SLUG's setup.sh failed"
for d in ghc cabal lib plutus; do
  [ -d "$dir/$d" ] || die "$SLUG's setup.sh left no $d/ in its toolchain"
done
[ -f "$dir/KEY" ] && [ "$(cat "$dir/KEY")" = "$key" ] || die "$SLUG's setup.sh left another KEY than $key, or none"

mkdir -p toolchain-out
archive=toolchain-out/toolchain-$SLUG-$key.tar.zst
# --long=27: the widest window that zstd -d takes without being asked. The reference's build and
# the candidate's are nearly the same files.
if ! tar --format=posix -C "$dir" -cf - . | zstd -q -T0 -19 --long=27 -c >"$archive"; then
  rm -f "$archive"
  die "could not pack $SLUG's toolchain"
fi
bytes=$(wc -c <"$archive" | tr -d ' ')
if [ "$bytes" -gt "${TOOLCHAINS_MAX_BYTES:-2147483647}" ]; then
  rm -f "$archive"
  die "$SLUG's toolchain packs to $bytes bytes, and a GitHub release asset must be smaller than 2 GiB: setup.sh has to leave less in ~/.cache/cb-$SLUG"
fi
note "toolchain $key for $SLUG, built from commit $commit: $bytes bytes, sha256 $(sha256_of "$archive")"
