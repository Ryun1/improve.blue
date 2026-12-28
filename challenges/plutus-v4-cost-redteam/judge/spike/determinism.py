#!/usr/bin/env python3
"""Does the score repeat, and does it rank scripts as native time does? Temporary: it goes, with its
directory, once THREAT_MODEL.md has its numbers.

    python3 judge/spike/determinism.py [RUNS] [RTS_OPTION...]

Counts six scripts RUNS times each (5), side by side, then times them. Exits 1 if one script's
scores are over 0.2% apart. RTS_OPTIONs replace judge.SCORED_RTS; "default" is none.
The scripts are the design's, from the same generator and seeds.
"""
import hashlib
import os
import platform
import random
import re
import resource
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import judge

NATIVE_RUNS = 60
COUNTS = ("Ir", *judge.CACHE_MISSES)


def loop(rounds, call, copies, binds):
    """A loop that makes copies of the call each round, inside the bindings."""
    body = "[[f f] [[(builtin subtractInteger) n] (con integer 1)]]"
    for _ in range(copies):
        body = f"[(lam w {body}) {call}]"
    term = (f"[(lam f [[f f] (con integer {rounds})]) (lam f (lam n (force [[[(force (builtin ifThenElse)) "
            f"[[(builtin equalsInteger) n] (con integer 0)]] (delay (con unit ()))] (delay {body})])))]")
    for name, value in binds:
        term = f"[(lam {name} {term}) {value}]"
    return f"(program 1.1.0 {term})"


def scripts():
    def constant(kind, values):
        return f"(con {kind} [{','.join(values)}])"

    def value(policies, length):
        ids = sorted({"#" + bytes(random.randrange(256) for _ in range(length)).hex() for _ in range(policies)})
        return ids, constant("value", (f"({i}, [(#00, 1)])" for i in ids))

    def indices(count, below):
        return constant("(list integer)", (str(random.randrange(below)) for _ in range(count)))

    random.seed(1)
    ids, of_256 = value(256, 4)
    _, of_900 = value(900, 3)
    random.seed(2)
    ids = constant("(list bytestring)", ids[:256])
    integers = constant("(array integer)", (str(i % 64) for i in range(1024)))
    units = constant("(array unit)", ["()"] * 100_000)
    index = "[[(force (builtin multiIndexArray)) a] i]"
    return {
        "multiIndexArray 1024 of 1024": loop(82, index, 8, [("a", integers), ("i", indices(1024, 1024))]),
        "multiIndexArray 1024 of 100k": loop(82, index, 8, [("a", units), ("i", indices(1024, 100_000))]),
        "multiIndexArray 0..1023 of 100k": loop(
            82, index, 8, [("a", units), ("i", constant("(list integer)", map(str, range(1024))))]),
        "keepPolicies 256x256": loop(30, "[[(builtin keepPolicies) p] v]", 2, [("v", of_256), ("p", ids)]),
        "dropPolicies 256x256": loop(30, "[[(builtin dropPolicies) p] v]", 2, [("v", of_256), ("p", ids)]),
        "policies 900": loop(90, "[(builtin policies) v]", 8, [("v", of_900)]),
    }


def machine():
    """What could make another machine count otherwise, and what Callgrind shows to libc of it."""
    model = ""
    for line in Path("/proc/cpuinfo").read_text().splitlines():
        if re.match(r"model name|CPU part", line):
            model = line.split(":")[1].strip()
            break
    with tempfile.TemporaryDirectory() as d:
        seen = subprocess.run(
            ["valgrind", "--tool=none", "--command-line-only=yes", "--quiet",
             next(str(p) for p in Path("/lib64" if platform.machine() == "x86_64" else "/lib").glob("ld-linux-*.so.*")),
             "--list-diagnostics"], env={"LC_ALL": "C.UTF-8"}, cwd=d, capture_output=True, text=True).stdout
    cpu = "\n".join(line for line in seen.splitlines() if line.startswith(("x86.", "dl_hwcap", "dl_platform")))
    print(f"{platform.machine()}, {model or 'unknown CPU'}, {os.cpu_count()} CPUs, {' '.join(platform.libc_ver())}, "
          f"kernel {platform.release()}")
    print(f"CPU features that libc sees under Valgrind: {len(cpu.splitlines())} lines, "
          f"sha256 {hashlib.sha256(cpu.encode()).hexdigest()[:16]}")


def cpu_ms(argv):
    before = resource.getrusage(resource.RUSAGE_CHILDREN)
    subprocess.run(argv, env={"LC_ALL": "C.UTF-8"}, stdout=subprocess.DEVNULL, check=True)
    after = resource.getrusage(resource.RUSAGE_CHILDREN)
    return 1000 * (after.ru_utime + after.ru_stime - before.ru_utime - before.ru_stime)


def main():
    runs = int(sys.argv[1]) if sys.argv[1:] else 5
    if sys.argv[2:]:
        judge.SCORED_RTS = () if sys.argv[2] == "default" else tuple(sys.argv[2:])
    machine()
    with tempfile.TemporaryDirectory() as d:
        root, flats = Path(d), {}
        for i, (name, text) in enumerate(scripts().items()):
            source, flat = root / f"{i}.uplc", root / f"{i}.flat"
            source.write_text(text)
            subprocess.run([judge.binary("uplc"), "convert", "--if", "textual", "--of", "flat", "-i", source, "-o", flat],
                           env={"LC_ALL": "C.UTF-8"}, check=True)
            flats[name] = flat.read_bytes()

        def count(job):
            name, kind, i = job
            place = Path(tempfile.mkdtemp(dir=root))  # one length of path for every run
            (place / "program.flat").write_bytes(flats[name] if kind == "program" else judge.control(flats[name]))
            return judge.callgrind(place / "program.flat")

        jobs = [(name, kind, i) for i in range(runs) for name in flats for kind in ("program", "control")]
        with ThreadPoolExecutor(os.cpu_count()) as pool:
            events = dict(zip(jobs, pool.map(count, jobs)))

        files = {}
        for i, (name, flat) in enumerate(flats.items()):
            files[name] = (root / f"{i}.flat", root / f"{i}.control")
            files[name][1].write_bytes(judge.control(flat))
        native = {}
        for _ in range(NATIVE_RUNS):
            for name, pair in files.items():
                for rts in ((), judge.SCORED_RTS):
                    for which, path in enumerate(pair):
                        ms = cpu_ms(judge.uplc(path, *judge.IN_BUDGET, rts=rts))
                        native.setdefault((name, rts, which), []).append(ms)

    def quartile(values):  # below the median: other work on the machine only ever adds
        return sorted(values)[len(values) // 4]

    print(f"RTS options {judge.SCORED_RTS or 'default'}; {runs} runs each; native: CPU time less the control's, "
          f"lower quartile of {NATIVE_RUNS}")
    print(f"{'script':33}{'sha256':>10}{'est_cycles':>13}{'apart':>9}{'net Ir':>13}{'native ms':>11}{'as scored':>11}")
    good, rows = True, []
    for name, flat in flats.items():
        scores = [judge.cost(events[name, "program", i]) - judge.cost(events[name, "control", i]) for i in range(runs)]
        instructions = events[name, "program", 0]["Ir"] - events[name, "control", 0]["Ir"]
        apart = max(scores) / min(scores) - 1
        good = good and apart <= 0.002
        ms = [quartile(native[name, rts, 0]) - quartile(native[name, rts, 1]) for rts in ((), judge.SCORED_RTS)]
        rows.append((min(scores), *ms, name))
        print(f"{name:33}{hashlib.sha256(flat).hexdigest()[:8]:>10}{min(scores):13d}{apart:9.4%}{instructions:13d}"
              f"{ms[0]:11.2f}{ms[1]:11.2f}")
    print("counts of the first run, for another formula:")
    print(f"{'':42}" + "".join(f"{e:>12}" for e in COUNTS))
    for name in flats:
        for kind in ("program", "control"):
            print(f"{name:33}{kind:9}" + "".join(f"{events[name, kind, 0][e]:12d}" for e in COUNTS))
    for column, title in enumerate(("est_cycles", "native ms", "native ms as scored")):
        print(f"order by {title}: " + " > ".join(row[3] for row in sorted(rows, key=lambda r: -r[column])))
    print("determinism: " + ("OK" if good else "FAIL: a script's scores are over 0.2% apart"))
    return 0 if good else 1


if __name__ == "__main__":
    raise SystemExit(main())
