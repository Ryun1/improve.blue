#!/usr/bin/env python3
"""Temporary: how steady judge.py's score is on a CI runner, now that the scored
operations form chains and everything in a repetition is counted. judge/test.sh
runs it there after the tests; it is removed once its log has been read. It only
reports: whatever it finds, it exits 0.

The candidate is the unchanged baseline, so every score should be 1.

  1. six full scores by judge.score, on the first six seeds: the wall guard, and
     the seconds that each took. One at a time, with nothing beside it.
  2. on all 41 seeds (12, 35, 106 and 0 to 39), RUNS at a time: the score, by
     judge.py's own _cost, and in the reference's counted part the bytes allocated
     and the collections, which must be none
  3. the split by builtin on the first seed

No run starts after LIMIT seconds: what is not complete by then is left out, and
the log says how much is in.
"""
from __future__ import annotations

import concurrent.futures as cf
import os
import pathlib
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable
from typing import Any

CHALLENGE = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(CHALLENGE / "judge"))
import judge  # noqa: E402

CANDIDATE = CHALLENGE / "candidate"
LIMIT = float(os.environ.get("SPIKE_LIMIT", "320"))
SPECIAL = [12, 35, 106]
SEEDS = [int(s) for s in os.environ.get("SPIKE_SEEDS", "").split()] or [*SPECIAL, *sorted({*range(40)} - {*SPECIAL})]
RUNS = int(os.environ.get("SPIKE_RUNS", "4"))
SCORES = int(os.environ.get("SPIKE_SCORES", "6"))
FAR = 0.0005
START = time.monotonic()


def say(*words: object) -> None:
    print(f"gc.py: {time.monotonic() - START:4.0f}s", *words, flush=True)


def machine() -> None:
    info = pathlib.Path("/proc/cpuinfo").read_text(encoding="utf-8", errors="replace")
    model = re.search(r"^model name\s*:\s*(.*)$", info, re.M)
    load = " ".join(f"{x:.2f}" for x in os.getloadavg())
    say(f"cpu {model.group(1) if model else 'unnamed'!r}, {os.cpu_count()} cores, {os.uname().machine}, load {load}")


def build() -> None:
    shutil.rmtree(CANDIDATE, ignore_errors=True)
    shutil.copytree(CHALLENGE / "baseline", CANDIDATE)
    proc = subprocess.run(["./build.sh"], cwd=CHALLENGE, capture_output=True, text=True, errors="replace", timeout=240)
    say(f"build.sh on the baseline: exit {proc.returncode} {proc.stderr[-300:] if proc.returncode else ''}")
    proc.check_returncode()


def scores() -> dict[int, tuple[int, int]]:
    """For each seed: the reference's instructions, and the candidate's."""
    got = {}
    for s in SEEDS[:SCORES]:
        start = time.monotonic()
        if start - START > LIMIT - 140:  # the rest is for part 2
            break
        m = judge.score(s)["metrics"]
        got[s] = m["reference_instructions"], m["instructions"]
        shown = " ".join(f"{k} {m[k]}" for k in m if k == "speedup" or k == "guard" or k.startswith("wall_"))
        say(f"1. seed {s}: {time.monotonic() - start:.1f} s, {shown}")
    say(f"1. {len(got)} of {SCORES} scores in the time")
    return got


def instructions(path: pathlib.Path) -> Callable[..., int]:
    return lambda exe, reps, is_ref: judge._callgrind_ir(exe, path, reps, is_ref=is_ref)


def grown(path: pathlib.Path, name: str) -> int:
    """What the repetitions add to one of GHC's figures."""
    load, work = (judge._rts_figure(judge.REF_BIN, path, r, name, is_ref=True) for r in (0, judge.CALLGRIND_REPS))
    return work - load


def spread(name: str, xs: list[float], form: str = ",") -> None:
    say(f"2. {name}: lowest {min(xs):{form}}, median {statistics.median(xs):{form}}, highest {max(xs):{form}}")


def seeds(root: pathlib.Path, got: dict[int, tuple[int, int]]) -> None:
    paths = {s: root / f"{s:03}.wl" for s in SEEDS}
    for s, path in paths.items():
        judge.write_workload_file(judge.generate_workload(s, include_adversarial=False), path)

    def one(call: Callable[[], Any]) -> Any:
        if time.monotonic() - START > LIMIT:
            return None
        try:
            return call()
        except Exception as exc:  # reports, and goes on
            say(f"a run failed: {exc!r}")
            return None

    left = [s for s in SEEDS if s not in got]
    with cf.ThreadPoolExecutor(RUNS) as pool:
        sizes = list(pool.map(one, [lambda p=p: (grown(p, "bytes allocated"), grown(p, "num_GCs")) for p in paths.values()]))
        counts = list(pool.map(one, [lambda s=s: judge._cost("instructions", instructions(paths[s])) for s in left]))
    sizes = [x for x in sizes if x]
    got = got | {s: c for s, c in zip(left, counts, strict=True) if c}
    say(f"2. {len(got)} of {len(SEEDS)} seeds counted, {len(sizes)} run without Callgrind")
    spread("score", [ref / cand for ref, cand in got.values()], ".6f")
    spread("reference's count", [ref for ref, _ in got.values()])
    spread("bytes allocated in the counted part", [b for b, _ in sizes])
    spread("collections there", [n for _, n in sizes])
    far = {s: c for s, c in got.items() if abs(c[0] / c[1] - 1) > FAR}
    say(f"2. {len(far)} seeds further than {FAR} from 1: {far}")

    def alone(builtin: str) -> int:
        once, more = (judge._callgrind_ir(judge.REF_BIN, paths[SEEDS[0]], n, builtin, is_ref=True) for n in (0, judge.CALLGRIND_REPS))
        return more - once

    whole = got[SEEDS[0]][0]
    with cf.ThreadPoolExecutor(RUNS) as pool:
        parts = dict(zip(judge.BUILTINS_ALL, pool.map(one, [lambda b=b: alone(b) for b in judge.BUILTINS_ALL]), strict=True))
    shown = " ".join(f"{b} {(n - whole) / whole:.1%}" for b, n in parts.items() if n)
    say(f"3. seed {SEEDS[0]}: {shown}")


def main() -> None:
    machine()
    build()
    got = scores()
    with tempfile.TemporaryDirectory(prefix="pv4-score-") as td:
        seeds(pathlib.Path(td), got)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # reports, and never fails the job
        say(f"stopped: {exc!r}")
    finally:
        shutil.rmtree(CANDIDATE, ignore_errors=True)
        say("done")
