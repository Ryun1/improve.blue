#!/usr/bin/env bash
# Builds .bin/candidate, offline, in the toolchain that setup.sh left: the only
# step that compiles submission code. cb runs it from the workspace with
# candidate/ holding the patched copy of baseline/, whose source policy
# ([haskell] in challenge.toml) it has checked.
#
# In CI this runs in the build sandbox: no network, the workspace read-only but
# for .bin/candidate, which cb creates beforehand, and writes to the toolchain
# go to an overlay that is gone afterwards. Elsewhere they stay, which does no
# harm: both editable files are written anew each time.
#
# From Cerkoryn's scaffold for this challenge, Apache-2.0 (NOTICE).
set -euo pipefail
cd "$(dirname "$0")"

D=$HOME/.cache/cb-plutus-v4-value-builtins
src=plutus-core/src/PlutusCore

[ -f "$D/KEY" ] && [ -x .bin/reference ] || {
    echo "build.sh: no toolchain: run ./setup.sh first" >&2
    exit 1
}
exec 9>"$D/build.lock" # one build at a time in this toolchain
flock 9

for f in Value.hs Arrays.hs; do
    [ -f "candidate/$src/$f" ] && [ ! -L "candidate/$src/$f" ] || {
        echo "build.sh: no candidate/$src/$f: the candidate is a patched copy of baseline/" >&2
        exit 1
    }
    # An unchanged file keeps its time, which cabal looks at.
    to=$D/plutus/cand/plutus-core/$src/$f
    cmp -s "candidate/$src/$f" "$to" || cp "candidate/$src/$f" "$to"
done

# in_env <command>...: becomes it, in plutus/ and the environment that setup.sh built in.
# For a subshell, whose process it takes: $(...) or &.
# shellcheck disable=SC2016 # for the inner shell
in_env() { exec env -i HOME="$HOME" bash -c '. "$0" && cd "$1" && shift && exec "$@"' "$D/env" "$D/plutus" "$@"; }

# What GHC may take for a candidate; a change to Value.hs takes it one or two
# minutes. Longer is a refusal here, with its reason, before the scoring job's
# own limit ends the job without one. The variable is for the tests: a patch
# holds two Haskell files and sets no environment.
minutes=${CB_COMPILE_MINUTES:-15}

log=$(mktemp)
trap 'rm -f "$log"' EXIT
# It ends when the last process that writes to it has, not on a signal.
exec 8> >(trap '' INT TERM && exec tee "$log")
tee=$!

# timeout leads a process group of its own, with cabal, GHC and what they start.
# Any of them left would keep the lock, so all are killed: by timeout at the
# limit, by stop on Ctrl-C or TERM. For that the build runs in the background,
# where $! is timeout: a shell that waits for a command in front of it takes a
# signal only when that ends. (The group is killed twice: at first timeout may
# not lead it yet.)
stop() { # <exit status>
    kill -s KILL -- "-$!" "$!" "-$!" 2>/dev/null || :
    exec 8>&-
    wait "$tee" || : # by then they are gone, and the lock is free
    exit "$1"
}
trap 'stop 130' INT
trap 'stop 143' TERM
in_env timeout -s KILL "${minutes}m" \
    cabal build -v1 --offline --project-file=cabal.project.cand --builddir=dist-cand \
    exe:plutus-v4-value-harness >&8 2>&1 8>&- &
exec 8>&-
status=0
{ wait "$!"; } 2>/dev/null || status=$? # bash would print "Killed" there
trap - INT TERM
wait "$tee" # for the end of the log
if [ "$status" = 137 ]; then # 128 + KILL; a GHC that is killed makes cabal exit 1
    echo "build.sh: the candidate did not compile within $minutes minutes" >&2
    exit 1
elif [ "$status" != 0 ]; then
    # cb's reason for a failed build is stderr's last lines: GHC's first error.
    grep -m 1 -A 2 ': error' "$log" >&2 || tail -n 3 "$log" >&2
    exit 1
fi
# Onto the file that is there, which the sandbox has mounted.
cp "$(in_env cabal list-bin -v0 --offline --project-file=cabal.project.cand --builddir=dist-cand exe:plutus-v4-value-harness)" .bin/candidate
chmod 755 .bin/candidate
