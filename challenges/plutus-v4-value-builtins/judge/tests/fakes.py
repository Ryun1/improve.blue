"""Fake binaries for the judge: no GHC, no Valgrind, any POSIX machine.

`install` writes a reference, a candidate and a `valgrind` that runs its program
with UNDER_CALLGRIND=1 and reports a made-up count: 1000 to load the workload,
and 100 (reference) or 50 (candidate) for each repetition. A binary's behaviour is named when it is installed; every other thing
it does is what a good one does.
"""
from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import os
import pathlib
import tempfile
from unittest import mock

CHALLENGE = pathlib.Path(__file__).resolve().parents[2]

HARNESS = r"""#!/bin/sh
behaviour='@BEHAVIOUR@'
# lines SCORED PACK COINS [LAST]: one of them for each op, in each of the three passes,
# and then SCORED for each scored op in each other repetition, or LAST in the last one
lines() {
    for l in "$1" "$2" "$3"; do grep '^OP ' "$workload" | sed "s/.*/$l/"; done
    awk -v other="$1" -v last="${4:-$1}" '
        /^NAMES / { n++ } /^ONCE$/ { exit } /^OP / { ops++ }
        END { while (n--) for (i = 0; i < ops; i++) print n ? other : last }' "$workload"
}
workload=$2
if [ -n "${UNDER_CALLGRIND:-}" ]; then
    case $behaviour in
    callgrind-fails) echo "no luck" >&2; exit 1 ;;
    callgrind-hangs) exec sleep 60 ;;
    esac
    exit 0
fi
# bench WORKLOAD REPS +RTS ... -tFILE --machine-readable -RTS: 1500 bytes to load
# the workload, and 150 (reference) or 350 (candidate) for each repetition.
for a in "$@"; do case $a in -t*)
    case $0 in */reference) n=$((1500 + 150 * $3)) ;; *) n=$((1500 + 350 * $3)) ;; esac
    case $behaviour in
    allocates-nothing) n=1500 ;;
    allocates-without-a-figure) exit 0 ;;
    allocates-an-odd-figure) n=many ;;
    says-it-allocates-1) echo ' [("bytes allocated", "1")' >&2 ;;
    esac
    printf ' [("bytes allocated", "%s")\n ,("num_GCs", "0")]\n' "$n" >"${a#-t}" ;;
esac; done
case $1:$behaviour in
time:time-fails | digest:digest-fails) echo "no luck" >&2; exit 1 ;;
time:time-hangs | digest:digest-hangs) exec sleep 60 ;;
time:writes-without-end) exec cat /dev/zero >&2 ;;
time:time-prints-*) printf -- "${behaviour#time-prints-}\\n" ;;
digest:wrong-digest) lines "ok 00" "ok 00" "ok 00" ;;
digest:wrong-digest-by-pack) lines "ok aa" "ok 00" "ok aa" ;;
digest:wrong-digest-by-insertCoin) lines "ok aa" "ok aa" "ok 00" ;;
digest:wrong-digest-at-the-end) lines "ok aa" "ok aa" "ok aa" "ok 00" ;;
digest:*) lines "ok aa" "ok aa" "ok aa" ;;
nf:lazy) lines "nf 3 0" "nf 3 0" "nf 3 0" ;;
nf:lazy-by-pack) lines "nf 0 0" "nf 3 0" "nf 0 0" ;;
nf:lazy-by-insertCoin) lines "nf 0 0" "nf 0 0" "nf 3 0" ;;
nf:lazy-at-the-end) lines "nf 0 0" "nf 0 0" "nf 0 0" "nf 3 0" ;;
nf:*) lines "nf 0 0" "nf 0 0" "nf 0 0" ;;
time:*) echo 0.25 ;;
esac
"""

VALGRIND = r"""#!/bin/sh
# valgrind --tool=callgrind --callgrind-out-file=FILE EXE bench WORKLOAD REPS [BUILTIN] +RTS ...
# A BUILTIN's operations, which run twice then, are a tenth of the count.
is() { grep -q "^behaviour='$1'" "$exe"; }
exe=$3 ops=50
case $exe in */reference) ops=100 ;; esac
case $7 in +RTS) ;; *) ops=$((ops + ops / 10)) ;; esac
if is no-work; then ops=0; fi
if ! is callgrind-no-total; then echo "summary: $((1000 + ops * $6))"; fi >"${2#*=}"
shift 2
UNDER_CALLGRIND=1 exec "$@"
"""


def load_judge():
    spec = importlib.util.spec_from_file_location("judge", CHALLENGE / "judge" / "judge.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@contextlib.contextmanager
def installed(judge, reference: str = "good", candidate: str = "good"):
    with tempfile.TemporaryDirectory() as td:
        d = pathlib.Path(td)
        texts = {"valgrind": VALGRIND}
        texts["reference"] = HARNESS.replace("@BEHAVIOUR@", reference)
        texts["candidate"] = HARNESS.replace("@BEHAVIOUR@", candidate)
        for name, text in texts.items():
            (d / name).write_text(text, encoding="utf-8")
            (d / name).chmod(0o755)
        path = {"PATH": f"{d}{os.pathsep}{os.environ['PATH']}", "CB_SEED": "11"}
        with (
            mock.patch.dict(os.environ, path),
            mock.patch.object(judge, "REF_BIN", d / "reference"),
            mock.patch.object(judge, "CAND_BIN", d / "candidate"),
        ):
            yield


@contextlib.contextmanager
def impatient(judge, role: str, program: str):
    """Waits 1 s for that role's runs by `program` ("valgrind", or the binary
    itself), not what the judge gives them. Yields the list of what it gave."""
    real_run = judge.subprocess.run
    given: list[float] = []

    def run(cmd, **options):
        by = "valgrind" if cmd[0] == "valgrind" else "binary"
        exe = cmd[3] if by == "valgrind" else cmd[0]
        if by == program and exe.endswith(f"/{role}"):
            given.append(options["timeout"])
            options["timeout"] = 1
        return real_run(cmd, **options)

    with mock.patch.object(judge.subprocess, "run", run):
        yield given


@contextlib.contextmanager
def recorded(judge):
    """Yields the list of the commands that the judge runs."""
    real_run = judge.subprocess.run
    seen: list[list[str]] = []

    def run(cmd, **options):
        seen.append(list(cmd))
        return real_run(cmd, **options)

    with mock.patch.object(judge.subprocess, "run", run):
        yield seen


def run_all(judge, command: str) -> tuple[int, dict, str]:
    """The exit code, the JSON and the stderr of `judge.py <command>`."""
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = judge.main(["judge.py", command])
    return code, json.loads(out.getvalue()), err.getvalue()


def run(judge, command: str) -> tuple[int, dict]:
    """The exit code and the JSON of `judge.py <command>`."""
    return run_all(judge, command)[:2]
