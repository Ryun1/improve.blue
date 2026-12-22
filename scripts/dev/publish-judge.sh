#!/usr/bin/env bash
# Publish the judge that a Judges run built, and pin it in judges.pin.
#
#   scripts/dev/publish-judge.sh <slug> <run id>
#
# For a maintainer, with their own gh login (it creates a release). In order, stopping at the
# first thing that is not as expected:
#  1. The run is a successful dispatch of judges.yml on main, so the archive was built by main's
#     scripts on the image that scores.
#  2. Its artifact `judge` is exactly one file, judge-<slug>-<key>.tar.gz.
#  3. scripts/ci/get-judge.sh, which a scoring job will run on it, accepts the archive with the
#     new judges.pin: the sha256, the archive's members and every line of the pin file. It
#     extracts into a temporary directory; nothing from the archive is ever run.
#  4. Release judge-<slug>-<key> is created with the archive, its tag on the commit the
#     run was dispatched at (the run built main as it was when its job started; its log names that
#     commit). If there is a release already, this stops.
#  5. Only then judges.pin is replaced: <slug>'s line, or a new last line. The rest is kept.
#     If that fails, the line to add by hand is printed.
# Open a pull request with that diff.
#
# Everything read from the API and the artifact is untrusted: each value is checked against a
# strict pattern before it is used, and never printed if it does not match.
# Override for tests: JUDGES_PIN (default <repo>/judges.pin).
set -euo pipefail
root=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=scripts/ci/lib.sh
. "$root/scripts/ci/lib.sh"
die() { # not lib.sh's, which writes a workflow command for a runner's log
  printf 'publish-judge.sh: %s\n' "$1" >&2
  exit 1
}

REPO=Ryun1/improve.blue

[ $# = 2 ] || die "usage: scripts/dev/publish-judge.sh <slug> <run id>"
slug=$1
run=$2
valid "$slug" "$RE_SLUG" || die "malformed slug"
valid "$run" "$RE_NUM" || die "malformed run id"
pin=${JUDGES_PIN:-$root/judges.pin}
[ -f "$pin" ] || die "no $pin"

tmp=$(mktemp -d "${TMPDIR:-/tmp}/publish-judge.XXXXXX")
tmp=$(CDPATH='' cd -- "$tmp" && pwd) # absolute, for the file:// URL below
new=$pin.new.$$
trap 'rm -rf "$tmp"; rm -f "$new"' EXIT

# 1. The run. @tsv escapes tabs and newlines, so one value cannot spill into another.
gh api "repos/$REPO/actions/runs/$run" \
  --jq '[.path, .head_branch, .event, .conclusion, .head_sha] | map(. // "none") | @tsv' >"$tmp/run" ||
  die "could not read run $run"
IFS=$'\t' read -r path branch event conclusion sha rest <"$tmp/run" ||
  die "run $run: unexpected answer from the API"
[ -z "$rest" ] || die "run $run: unexpected answer from the API"
[ "$path" = .github/workflows/judges.yml ] || die "run $run is not a run of judges.yml"
[ "$branch" = main ] || die "run $run is not on main"
[ "$event" = workflow_dispatch ] || die "run $run was not dispatched"
[ "$conclusion" = success ] || die "run $run has not succeeded"
valid "$sha" "$RE_SHA" || die "run $run has no commit id"

# 2. The artifact.
mkdir "$tmp/artifact"
gh run download "$run" --repo "$REPO" --name judge --dir "$tmp/artifact" ||
  die "could not download the artifact of run $run"
[ "$(find "$tmp/artifact" -mindepth 1 | wc -l | tr -d ' ')" = 1 ] ||
  die "the artifact of run $run is not exactly one file"
file=$(find "$tmp/artifact" -mindepth 1 -type f)
key=${file##*/"judge-$slug-"}
key=${key%.tar.gz}
name=judge-$slug-$key
valid "$key" "$RE_KEY" && [ "$file" = "$tmp/artifact/$name.tar.gz" ] ||
  die "the artifact of run $run is not named judge-$slug-<key>.tar.gz"
sum=$(sha256_of "$file")
valid "$sum" "$RE_HASH" || die "no sha256 for the archive"

# 3. What a scoring job will do with it, and with the new pin file.
awk -v slug="$slug" -v line="$slug $key $sum" '
  $1 == slug { if (!done) print line; done = 1; next }
  { print }
  END { if (!done) print line }' "$pin" >"$new"
# This machine's CPU does not matter here, so the script gets one that passes.
echo 'flags : adx bmi2' >"$tmp/cpuinfo"
JUDGES_PIN=$new JUDGES_CPUINFO=$tmp/cpuinfo JUDGES_URL_BASE=file://$tmp/artifact JUDGES_PLATFORM='Linux x86_64' \
  CB_UPLC_CACHE=$tmp/cache CB_PQV_CACHE=$tmp/cache \
  "$root/scripts/ci/get-judge.sh" "$slug" >"$tmp/log" || true
[ -d "$tmp/cache/$key/bin" ] || die "a scoring job would not use it: $(cat "$tmp/log")"

# 4. The release.
gh release create "$name" "$file" --repo "$REPO" --target "$sha" --latest=false \
  --title "Judge $key for $slug" \
  --notes "Prebuilt judge for challenges/$slug, built by Judges run $run; sha256 $sum. Scoring jobs use it while judges.pin pins it." ||
  die "could not create release $name (is there one already?); judges.pin is unchanged"

# 5. The pin.
mv -f -- "$new" "$pin" ||
  die "$name is published, but $pin could not be written: put this line there by hand, in place of $slug's if it has one: $slug $key $sum"
echo "published $name, built by run $run, dispatched at commit $sha"
echo "judges.pin: $slug $key $sum"
echo "now open a pull request with the judges.pin diff"
