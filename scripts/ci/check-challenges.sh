#!/usr/bin/env bash
# Checks every challenge (CI's challenges job; run it locally before a PR that touches one).
#
#   scripts/ci/check-challenges.sh [--shard I/N] [--changed-since REV]
#
# A challenge's judge is one of two kinds. With judge/Cargo.toml it is Rust (that wins when there
# are both). With an executable judge/test.sh and no Cargo.toml it is not: from the repository
# root, scripts/ci/get-judge.sh seeds the pinned prebuilt judge, then, from challenges/<slug>/,
# `./setup.sh` installs its binaries and `./judge/test.sh` tests them (exit 0 passes). A judge
# with neither fails. For either kind, scripts/ci/get-toolchain.sh unpacks a Haskell challenge's
# pinned toolchain before its setup.sh first runs (cb preflight runs it too).
#
# For a Rust judge, in judge/: `rustup toolchain install` (what rust-toolchain.toml
# names), `cargo fmt --all --check`, `cargo clippy --locked --all-targets -- -D warnings`,
# `cargo build --locked --release` and `cargo test --locked --release`, workspace-wide (the
# harness tests run the workspace's own release uplc-judge, which only a workspace-wide build
# makes; the explicit build makes sure it exists before any test runs). Then, for either kind,
# from the repository root, `cb preflight <slug> --out preflight-out`, unless the challenge's
# ci.toml says that it runs elsewhere. A failure of the A/A band alone, for a timed challenge on a
# CPU that lib.sh's noisy_cpu names, is a warning.
#
# challenges/<slug>/ci.toml is for this script alone (cb's challenge.toml refuses keys it does not
# know). It holds comments, which say why, and one line, `preflight = "<mode>"`:
#   ci         `cb preflight` runs here; the same as no ci.toml
#   rehearsal  the rehearsal (scripts/dev/rehearse.sh, R01) runs it in the same CI run and asserts
#              more of its result; only for the one challenge that script rehearses
#   manual     too long for every CI run: only the Preflight workflow runs it, when a maintainer
#              dispatches it (MAINTAINING.md, "More than one challenge")
# Anything else in a ci.toml, in whatever shard, stops the script before it checks anything.
# To run a skipped one locally: `cb preflight <slug>`.
#
# --shard I/N (1 <= I <= N <= 9) checks only the challenges whose position in the sorted list of
# challenges/*/ (counting from 0) is I-1 modulo N. CI's challenges job runs N legs side by side,
# one per I, so together they check every challenge, a new one included, with no list to keep.
# A leg that gets no challenge passes.
#
# --changed-since REV checks only the challenges that the commits from REV to HEAD can affect (CI
# passes a pull request's base). A file in challenges/<slug>/ affects that challenge alone: none
# reads another's files. The site, the documents and outcomes/ (READ_BY_NONE below) affect none.
# Any other file affects them all: scripts/, .github/, the pins, and whatever is not thought of
# here. A push to main checks every challenge.
#
# Stops at the first failure. Needs the pinned cb (CB_BIN, or cb on PATH: scripts/get-cb.sh), for
# a Rust judge rustup and cargo, and for another what its setup.sh and test.sh need.
set -euo pipefail
here=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ci/lib.sh
. "$here/lib.sh"
usage() {
  echo "usage: scripts/ci/check-challenges.sh [--shard I/N] [--changed-since REV]" >&2
  exit 2
}
shard_i=1
shard_n=1
sharded=false
since=''
while [ "$#" -gt 0 ]; do
  [ "$#" -ge 2 ] || usage
  case $1 in
    --shard)
      ! $sharded && valid "$2" '^[1-9]/[1-9]$' || usage
      shard_i=${2%/*}
      shard_n=${2#*/}
      [ "$shard_i" -le "$shard_n" ] || usage
      sharded=true
      ;;
    --changed-since)
      # A commit, or HEAD's parents: never an option or a range for git.
      [ -z "$since" ] && valid "$2" '^(HEAD(\^[12]?)?|[0-9a-f]{40})$' || usage
      since=$2
      ;;
    *) usage ;;
  esac
  shift 2
done
runner_hygiene

root=$(CDPATH='' cd -- "$here/../.." && pwd)
cd "$root"

# in_judge <command...>: runs it in $judge (set by the loop), or dies naming it. Each command is
# checked here: set -e does not apply inside a subshell that is the left side of `||`.
in_judge() {
  (cd "$judge" && "$@") || die "$slug: '$*' failed in $judge"
}

# preflight_mode <slug>: sets mode to what challenges/<slug>/ci.toml says, "ci" without one, or dies.
RE_PREFLIGHT='^[[:space:]]*preflight[[:space:]]*=[[:space:]]*"(ci|rehearsal|manual)"[[:space:]]*(#.*)?$'
preflight_mode() {
  local toml=challenges/$1/ci.toml line
  mode=''
  if [ ! -e "$toml" ] && [ ! -L "$toml" ]; then
    mode=ci
    return
  fi
  [ -f "$toml" ] && [ ! -L "$toml" ] && [ -r "$toml" ] || die "$1: ci.toml is not a readable regular file"
  while IFS= read -r line || [ -n "$line" ]; do
    if [[ $line =~ ^[[:space:]]*(#.*)?$ ]]; then continue; fi
    [ -z "$mode" ] && [[ $line =~ $RE_PREFLIGHT ]] ||
      die "$1: ci.toml: expected one line, preflight = \"ci\", \"rehearsal\" or \"manual\", and comments"
    mode=${BASH_REMATCH[1]}
  done <"$toml"
  [ -n "$mode" ] || die "$1: ci.toml has no \`preflight\` line"
  [ "$mode" != rehearsal ] || grep -qx "SLUG=$1" scripts/dev/rehearse.sh ||
    die "$1: ci.toml says \"rehearsal\", but scripts/dev/rehearse.sh rehearses another challenge"
}
for dir in challenges/*/; do
  slug=$(basename "$dir")
  # The loop below refuses a name that is not a slug.
  if valid "$slug" "$RE_SLUG"; then preflight_mode "$slug"; fi
done

# affected <slug>: the changes since $since can affect it (always, without --changed-since).
# READ_BY_NONE: the files outside challenges/ that no judge, baseline or preflight reads.
READ_BY_NONE='^(web/.+|docs/.+|outcomes/.+|[A-Za-z]+\.md|LICENSE|NOTICE|site\.toml)$'
RE_IN_CHALLENGE='^challenges/([a-z0-9][a-z0-9-]{0,62})/.'
everything=true
touched=' '
if [ -n "$since" ]; then
  everything=false
  # Without renames, so that a file that moved counts in both places. With quotepath, a name that
  # is not plain ASCII is quoted: it matches nothing below, and affects everything.
  changed=$(git -c core.quotepath=true diff --name-only --no-renames "$since" HEAD --) ||
    die "check-challenges.sh: cannot tell what changed since $since"
  while IFS= read -r file; do
    if [[ $file =~ $RE_IN_CHALLENGE ]]; then
      touched="$touched${BASH_REMATCH[1]} "
    elif [ -n "$file" ] && ! [[ $file =~ $READ_BY_NONE ]]; then
      everything=true
      # The name, quoted, on stdout after other text: never the start of a workflow command.
      printf 'every challenge is checked: %q can affect them all\n' "$file"
      break
    fi
  done <<<"$changed"
fi
affected() {
  $everything && return 0
  case $touched in *" $1 "*) return 0 ;; *) return 1 ;; esac
}

n=0
pos=-1
for dir in challenges/*/; do
  [ -d "$dir" ] || continue
  slug=$(basename "$dir")
  if ! valid "$slug" "$RE_SLUG"; then
    # The name, quoted, on stderr only: never inside a workflow command.
    printf 'check-challenges.sh: challenges/%q is not a valid slug (%s)\n' "$slug" "$RE_SLUG" >&2
    die "challenges/: a directory name is not a valid slug"
  fi
  pos=$((pos + 1))
  if [ $((pos % shard_n)) -ne $((shard_i - 1)) ]; then
    echo "=== $slug: in another shard (--shard $shard_i/$shard_n)"
    continue
  fi
  if ! affected "$slug"; then
    echo "=== $slug: not checked, nothing that it reads has changed (--changed-since $since)"
    continue
  fi
  judge=challenges/$slug/judge
  if [ -f "$judge/Cargo.toml" ]; then
    echo "=== $slug: judge"
    "$here/get-toolchain.sh" "$slug" || die "$slug: get-toolchain.sh failed"
    in_judge rustup toolchain install
    in_judge cargo fmt --all --check
    in_judge cargo clippy --locked --all-targets -- -D warnings
    in_judge cargo build --locked --release
    in_judge cargo test --locked --release
  elif [ -f "$judge/test.sh" ] && [ -x "$judge/test.sh" ]; then
    echo "=== $slug: judge"
    "$here/get-judge.sh" "$slug" || die "$slug: get-judge.sh failed"
    "$here/get-toolchain.sh" "$slug" || die "$slug: get-toolchain.sh failed"
    (cd "challenges/$slug" && ./setup.sh) || die "$slug: setup.sh failed"
    (cd "challenges/$slug" && ./judge/test.sh) || die "$slug: judge/test.sh failed"
  else
    die "$slug: no judge/Cargo.toml or judge/test.sh"
  fi
  preflight_mode "$slug"
  if [ "$mode" != ci ]; then
    case $mode in
      rehearsal) where='the rehearsal runs it' ;;
      *) where='the Preflight workflow runs it, when dispatched' ;;
    esac
    echo "=== $slug: cb preflight skipped (ci.toml: $mode, $where)"
    n=$((n + 1))
    continue
  fi
  echo "=== $slug: cb preflight"
  # An old report is emptied, so that the one read below can only be this run's.
  if [ -f "preflight-out/$slug.json" ]; then : >"preflight-out/$slug.json"; fi
  # Not lib.sh's cb(): with CB_BIN unset (cb on PATH from get-cb.sh), "${CB_BIN:-cb}" inside a
  # function named cb calls the function again. `command` skips functions.
  if ! command "${CB_BIN:-cb}" preflight "$slug" --out preflight-out; then
    # On a CPU known to be noisy, identical programs can differ by more than the bar. If that is
    # all that failed, it says something of the machine and nothing of the change.
    if is_timed "challenges/$slug/challenge.toml" && model=$(noisy_cpu "${NOISY_CPUINFO:-/proc/cpuinfo}") &&
      jq -e '[.checks[] | select(.status == "fail") | .name] == ["A/A band"]' "preflight-out/$slug.json" >/dev/null 2>&1; then
      warn "$slug: only the A/A band failed, on a noisy CPU ($model): not counted"
    else
      die "$slug: cb preflight failed"
    fi
  fi
  n=$((n + 1))
done
[ "$pos" -ge 0 ] || die "no challenges/*/ found"
echo "check-challenges.sh: $n challenge(s) passed (shard $shard_i/$shard_n)"
