#!/usr/bin/env bash
# Runs the pinned cb in an x86_64 Linux container, for a challenge whose judge does not run on
# this machine, such as plutus-v4-cost-redteam on a Mac. From the root of your clone:
#
#   scripts/cb-in-docker.sh score plutus-v4-cost-redteam
#   scripts/cb-in-docker.sh score plutus-v4-cost-redteam --against-record
#   scripts/cb-in-docker.sh submit plutus-v4-cost-redteam --no-pr --summary "what you changed"
#
# Only plutus-v4-cost-redteam: its score counts instructions in Valgrind, so emulation does not
# change it. The C challenges time real CPU instructions, which emulation lacks or distorts.
#
# The container gets this clone and nothing else: no GitHub login, no SSH keys. So submit only
# works with --no-pr, which writes and scores the patch; you commit, push and open the pull request.
# cb and the prebuilt judge are kept in .cb/docker/, both checked by the sha256 pinned here.
#
# Exit codes: cb's own; 1 a check failed; 5 bad usage.
set -euo pipefail

die() { # message [code]
  printf 'cb-in-docker.sh: %s\n' "$1" >&2
  exit "${2:-1}"
}

usage='usage: scripts/cb-in-docker.sh score|submit plutus-v4-cost-redteam [cb options]'
[ $# -ge 2 ] || die "$usage" 5
sub=$1
slug=$2
case $sub in score | submit) ;; *) die "$usage" 5 ;; esac
[ "$slug" = plutus-v4-cost-redteam ] ||
  die "only plutus-v4-cost-redteam can be scored under emulation: for $slug, see challenges/$slug/SUBMITTING.md" 5
if [ "$sub" = submit ]; then
  no_pr=false
  for a in "$@"; do [ "$a" != --no-pr ] || no_pr=true; done
  $no_pr || die "submit needs --no-pr here: the container has no GitHub login" 5
fi

ROOT=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"
[ -d .git ] || die "$ROOT is a git worktree, whose history the container cannot see: use an ordinary clone"
command -v docker >/dev/null 2>&1 || die "docker is missing: install Docker Desktop, or use a Linux x86_64 machine"
docker info >/dev/null 2>&1 || die "docker is not running: start it first"

login=''
if [ "$sub" = submit ]; then
  login=${CB_LOGIN:-$(gh api user --jq .login)} || die "gh api user failed: is gh signed in? (gh auth status)"
  login=$(printf '%s' "$login" | tr '[:upper:]' '[:lower:]')
fi

image=improve-blue-cb:amd64
docker build -q --platform linux/amd64 -t "$image" - >/dev/null <<'DOCKERFILE' || die "could not build the container image (see above)"
FROM ubuntu:24.04
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates curl git jq libffi8 libgmp10 libncurses6 perl python3 valgrind xxd zlib1g
DOCKERFILE

mkdir -p .cb/docker
# get-judge.sh fetches nothing on a CPU without ADX, because blst's code may use it. An emulated
# CPU does not list ADX, and this challenge's scripts cannot call blst, so it is told otherwise.
exec docker run --rm --platform linux/amd64 --user "$(id -u):$(id -g)" \
  -v "$ROOT:/work" -w /work -e HOME=/tmp -e LC_ALL=C.UTF-8 -e "CB_LOGIN=$login" \
  -e CB_DEST=/work/.cb/docker/cb -e CB_UPLC_CACHE=/work/.cb/docker/judge \
  -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e GIT_CONFIG_VALUE_0=/work \
  "$image" bash -c '
    set -euo pipefail
    umask 022
    echo "flags : adx bmi2" >/tmp/cpuinfo
    cb=$(scripts/get-cb.sh)
    JUDGES_CPUINFO=/tmp/cpuinfo scripts/ci/get-judge.sh "$2"
    exec "$cb" "$@"' cb-in-docker "$@"
