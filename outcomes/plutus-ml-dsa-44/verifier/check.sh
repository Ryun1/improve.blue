#!/usr/bin/env bash
# Rebuilds the record verifier from the challenge's baseline and its patch,
# and checks that verifier/program.flat.hex holds the same hex digits.
# Exit 0 only if they are equal.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd -P)
repo=$(cd "$here/../../.." && pwd -P)
challenge="$repo/challenges/plutus-ml-dsa-44"
patch="$challenge/submissions/maxalexweber1-try13-20261213.patch"

# git apply refuses paths beyond a symlink, and /tmp is one on macOS, so the
# copy is worked on by its resolved path. It is removed on exit by the
# /tmp/... path that mktemp printed, and nothing else is.
made=$(mktemp -d /tmp/pq-verifier-check.XXXXXX)
trap 'rm -rf -- "$made"' EXIT
tmp=$(cd "$made" && pwd -P)
cp -R "$challenge/baseline" "$tmp/tree"
(cd "$tmp/tree" && git apply --unsafe-paths --directory="$tmp/tree" "$patch")

built=$(tr -cd '0-9a-fA-F' < "$tmp/tree/program.flat.hex")
kept=$(tr -cd '0-9a-fA-F' < "$here/program.flat.hex")
if [ "$built" = "$kept" ]; then
  echo "verifier/program.flat.hex matches maxalexweber1-try13-20261213 ($(( ${#kept} / 2 )) bytes)"
else
  echo "verifier/program.flat.hex differs from the patched baseline" >&2
  exit 1
fi
