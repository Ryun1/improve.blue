#!/usr/bin/env python3
"""The judge of plutus-v4-cost-redteam.

    python3 -I -B judge/judge.py verify|score

Both read candidate/program.flat.hex, print one JSON object and exit 0, 1 (the candidate fails)
or 2 (the judge failed, "infra": true). verify prints {"ok": ..., "detail": ...}, score
{"metrics": {...}} or {"error": ...}. verify checks, in order:

1. hex, 4 to 16,384 bytes, a Plutus Core 1.1.0 program;
2. the ledger admits it as a Plutus V4 script at protocol version 12 (judge/bin/admit);
3. it returns (con unit ()) within a transaction's budget, in at most 2 s (judge/bin/uplc);
4. the five builtins that are new in Plutus V4 are at least 95% of its ExCPU, and the only other
   builtins that run are the few in HELPER_BUILTINS. Mainnet runs most of the others today, so a
   script that is slow because of one is reported privately, not in a public pull request.

A script that runs out of time, or that kills a binary, is refused: that is a finding about the
script, not a fault of the judge.

score does the same, then counts what the script costs to run, in estimated cycles, with Callgrind.
Decoding is not in a script's budget, so it must not be in its score. Its instructions are those of
decoding the script and running it twice, less those of decoding it and running it once: the
evaluator puts off some of the decoding until the script runs. Its cache misses are those of the
script's own run less those of a control, which decodes the script and does not run it. A script
that has garbage collected in any of these runs is refused, since that would count, and so is one
whose control costs too much, since it would take minutes to score. ExCPU spent on anything but the
new builtins counts against the score.

setup.sh puts the two binaries in judge/bin. uplc has the cost model built in; judge/cost-model
has copies of it and of the limits, to read. The tests check that they agree.

read_flat, the evaluation, parse_tally and parse_callgrind come from Cerkoryn's scaffold for this
challenge, Apache-2.0.
"""
from __future__ import annotations

import json
import os
import re
import selectors
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import NamedTuple

ROOT = Path(__file__).resolve().parents[1]
BIN = ROOT / "judge/bin"
CANDIDATE = ROOT / "candidate/program.flat.hex"

MAX_BYTES = 16_384
MAX_CPU = 10_000_000_000
MAX_MEM = 16_500_000

NEW_BUILTINS = frozenset(("multiIndexArray", "policies", "assetCount", "keepPolicies", "dropPolicies"))
HELPER_BUILTINS = frozenset((
    "addInteger", "subtractInteger", "equalsInteger", "lessThanInteger", "lessThanEqualsInteger",
    "ifThenElse", "chooseList", "mkCons", "headList", "tailList", "nullList",
))

EVALUATE_SECONDS = 2
# A tally costs more time than the evaluation, which has passed by then.
TALLY_SECONDS = 30
# admit only decodes: under 0.1 s for the slowest 16 kB found.
ADMIT_SECONDS = 30
# The same evaluation again, with more memory.
COLLECTIONS_SECONDS = 30
# Callgrind is some hundred times slower than the evaluation, which has passed by then.
CALLGRIND_SECONDS = 300
MAX_OUTPUT = 1 << 20  # of each output, in bytes
MAX_EXCERPT = 400  # characters

PRIVATE = (
    "Do not open a pull request with this script. Report it privately: "
    "https://github.com/Ryun1/improve.blue/security/advisories/new"
)
# For a script that breaks the rule on builtins: that alone is no finding.
NOT_IN_PUBLIC = (
    "Do not open a pull request with it; if it is slow for its cost, report it privately: "
    "https://github.com/Ryun1/improve.blue/security/advisories/new"
)


class Reject(Exception):
    """The candidate fails: exit 1."""


class OutOfTime(Reject):
    """A run under Callgrind takes too long."""


class Infra(Exception):
    """The judge or its environment failed: exit 2, "infra": true."""


def excerpt(text: str) -> str:
    """Text that may come from the submission: printable ASCII on one line, cut short."""
    shown = text.strip()[:MAX_EXCERPT + 1].encode("unicode_escape").decode("ascii")
    return shown if len(shown) <= MAX_EXCERPT else shown[:MAX_EXCERPT] + "..."


# The program's bytes


def flat_version(flat: bytes) -> tuple[list[int], int]:
    """The program's version, three numbers, and how many bytes encode it.

    Flat writes a number 7 bits to a byte, the lowest first, with the top bit set on every byte
    but the last. So 81 00 is 1 as well as 01, and uplc and the ledger read both.
    """
    numbers, at = [], 0
    for _ in range(3):
        number = shift = 0
        while True:
            if at == len(flat):
                raise Reject("the program ends inside its version")
            byte = flat[at]
            number |= (byte & 0x7F) << shift
            at, shift = at + 1, shift + 7
            if byte < 0x80:
                break
        numbers.append(number)
    return numbers, at


def read_flat(path: Path, limit: int) -> bytes:
    """The Flat program in a hex file, if it is 4 to limit bytes and its version is 1.1.0."""
    try:
        if path.is_symlink() or not path.is_file():
            raise Reject("expected a regular file, program.flat.hex")
        with path.open("rb") as stream:
            raw = stream.read(6 * limit + 1)  # a digit on a line, and that line's end, is three bytes
    except OSError as exc:
        raise Reject("cannot read program.flat.hex") from exc
    digits = raw.translate(None, b" \t\r\n")
    if len(digits) > 2 * limit:
        raise Reject(f"the program is over {limit} bytes, the most a transaction can hold")
    if len(raw) > 6 * limit:
        raise Reject(f"the file is over {6 * limit} bytes")
    if not re.fullmatch(rb"(?:[0-9A-Fa-f]{2})+", digits):
        raise Reject(
            "program.flat.hex must be an even number of hex digits, at least one pair, "
            "and nothing else but spaces, tabs and line ends"
        )
    flat = bytes.fromhex(digits.decode("ascii"))
    if len(flat) < 4:
        raise Reject(f"the program is {len(flat)} bytes; it must be at least 4")
    numbers, length = flat_version(flat)
    if numbers != [1, 1, 0]:
        shown = ".".join(str(n) if n < 1000 else "(over 999)" for n in numbers)
        raise Reject(f"the program is Plutus Core version {shown}; it must be 1.1.0")
    if length != 3:
        raise Reject(f"the program's version, 1.1.0, is encoded in {length} bytes; it must be the three bytes 010100")
    return flat


# The binaries


class Run(NamedTuple):
    code: int | None  # None if it was killed: out of time, or over MAX_OUTPUT
    timed_out: bool
    out: str
    err: str


def binary(name: str) -> str:
    path = BIN / name
    if not path.is_file() or not os.access(path, os.X_OK):
        raise Infra(f"judge/bin/{name} is missing or not executable: run ./setup.sh first")
    return str(path)


def run(argv: list[str], seconds: float, cwd: Path | None = None) -> Run:
    """Runs argv, for at most that long, and reads at most about MAX_OUTPUT of each output."""
    # Nothing of the caller's environment. GHC needs the locale: uplc ends a tally with a time in
    # microseconds, and dies on that sign in the C locale.
    env = {"LC_ALL": "C.UTF-8"}
    try:
        proc = subprocess.Popen(
            argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, cwd=cwd
        )
    except OSError as exc:
        raise Infra(f"cannot start {Path(argv[0]).name}: {exc.strerror}") from exc
    deadline = time.monotonic() + seconds
    code, timed_out = None, False
    out, err = bytearray(), bytearray()
    with proc, selectors.DefaultSelector() as open_pipes:
        try:
            open_pipes.register(proc.stdout, selectors.EVENT_READ, out)
            open_pipes.register(proc.stderr, selectors.EVENT_READ, err)
            while open_pipes.get_map() and max(len(out), len(err)) <= MAX_OUTPUT:
                ready = open_pipes.select(max(0, deadline - time.monotonic()))
                if not ready:
                    raise subprocess.TimeoutExpired(argv, seconds)
                for key, _ in ready:
                    chunk = os.read(key.fd, 1 << 16)
                    key.data.extend(chunk)
                    if not chunk:
                        open_pipes.unregister(key.fileobj)
            if not open_pipes.get_map():
                code = proc.wait(max(0, deadline - time.monotonic()))
        except subprocess.TimeoutExpired:
            timed_out = True
        finally:
            proc.kill()  # nothing, if it has ended; also when a signal ends the judge
    return Run(code, timed_out, out.decode("utf-8", "replace"), err.decode("utf-8", "replace"))


def admit(flat: Path) -> None:
    """Refuses a program that the ledger would not admit as a Plutus V4 script."""
    r = run([binary("admit"), str(flat)], ADMIT_SECONDS)
    if (r.code, r.out) == (0, "admitted\n"):
        return
    if r.timed_out:
        raise Reject(f"the ledger's check of the script takes over {ADMIT_SECONDS} s. {PRIVATE}")
    # admit itself exits 2 for any exception, an overflow too: then only the message tells.
    if crashed(r) and (r.code != GHC_STACK_OVERFLOW or re.match("admit: (stack|heap) overflow", r.err)):
        raise died("admit", r, "checked")
    if r.code == 1 and r.out.startswith("refused: "):
        raise Reject(f"the ledger would not admit this script: {excerpt(r.out[len('refused: '):])}")
    raise Infra(f"admit gave no verdict ({how_it_ended(r)}): {excerpt(r.err or r.out)}")


IN_BUDGET = ("--restricting", f"{MAX_CPU}:{MAX_MEM}")
# For the programs that run the script once and twice, with room for the few steps around it.
IN_BUDGET_TWICE = ("--restricting", f"{3 * MAX_CPU}:{3 * MAX_MEM}")


def uplc(flat: Path, *mode: str, rts: tuple[str, ...] = ()) -> list[str]:
    return [
        binary("uplc"), "evaluate", "--if", "flat", "-i", str(flat),
        "--builtin-semantics-variant", "G", *mode, "+RTS", "-V0", *rts, "-RTS",
    ]


def how_it_ended(r: Run) -> str:
    if r.timed_out:
        return "out of time"
    if r.code is None:
        return "too much output"
    return f"signal {-r.code}" if r.code < 0 else f"exit {r.code}"


# GHC's exits when a program takes all of its stack or heap.
GHC_STACK_OVERFLOW, GHC_HEAP_OVERFLOW = 2, 251


def crashed(r: Run) -> bool:
    return r.code is not None and (r.code < 0 or r.code in (GHC_STACK_OVERFLOW, GHC_HEAP_OVERFLOW))


def died(name: str, r: Run, doing: str) -> Reject:
    return Reject(f"{name} died ({how_it_ended(r)}) while it {doing} the script. {PRIVATE}")


# What uplc prints. The first line is the script's result, so a script chooses it: every pattern
# here must match the whole output, from a first line that is (con unit ()) and nothing else.
# uplc prints no traces unless it is asked to.
UNIT = "(con unit ())\n"
BUDGET = r"CPU budget: +(-?[0-9]+)\nMemory budget: +(-?[0-9]+)\n"
COST = r" +([0-9]+) +([0-9]+)\n"
ROW = r"\w+ +[0-9]+ +[0-9]+\n"
TALLY = re.compile(
    re.escape(UNIT) + BUDGET
    + rf"\n(?:{ROW}){{9}}"  # the kinds of step
    + rf"\nstartup{COST}compute{COST}AST nodes +[0-9]+\n"
    + rf"\n\n((?:{ROW})*)"
    + rf"\nTotal builtin costs:{COST}Time spent executing builtins: +[0-9.]+%\n"
    + rf"\nTotal budget spent:{COST}Predicted execution time: [^\n]+\n",
    re.ASCII,
)
# How uplc's errors start when it exits 1 because of the script: the evaluator's error, and a
# variable that no lambda binds, which the ledger admits.
SCRIPT_ERRORS = ("An error has occurred:", "uplc: FreeIndex ")


def evaluate(flat: Path) -> tuple[int, int]:
    """Runs the script in a transaction's budget: the ExCPU and ExMemory it used."""
    r = run(uplc(flat, *IN_BUDGET), EVALUATE_SECONDS)
    # uplc prints no result for a script that fails, only the budget.
    printed = r.out.removeprefix(UNIT)
    result_is_unit = r.out[: len(UNIT)] == UNIT[: len(r.out)]
    if not result_is_unit and not r.out.startswith("CPU budget:"):
        raise Reject(f"the script must return (con unit ()); it returns {excerpt(r.out)}")
    if r.timed_out:
        raise Reject(f"the script takes over {EVALUATE_SECONDS} s to evaluate. {PRIVATE}")
    left = re.fullmatch(BUDGET, printed)
    if left and r.code in (0, 1):
        cpu, mem = MAX_CPU - int(left[1]), MAX_MEM - int(left[2])
        if cpu > MAX_CPU or mem > MAX_MEM:
            raise Reject(f"over budget: the script needs more than {MAX_CPU} ExCPU or {MAX_MEM} ExMemory")
        if r.code == 0 and r.out.startswith(UNIT):
            return cpu, mem
    if r.code in (1, None) and r.err.startswith(SCRIPT_ERRORS):
        raise Reject(f"the script fails: {excerpt(r.err)}")
    if r.code == 1:  # the judge's failure, or an exception in a builtin, which would be a finding
        raise Infra(f"uplc failed (exit 1): {excerpt(r.err or r.out)}. If the script causes this: {PRIVATE}")
    if r.code in (0, 127):  # 127: the system could not load it
        raise Infra(f"cannot read uplc's output (exit {r.code}): {excerpt(r.err or r.out)}")
    raise died("uplc", r, "evaluated")


def parse_tally(report: str, used: tuple[int, int]) -> dict[str, int]:
    """ExCPU by builtin, from uplc's tally, if everything in it adds up to what the script used."""
    m = TALLY.fullmatch(report)
    if not m:
        raise Infra("cannot read uplc's tally")
    pairs = {(int(m[i]), int(m[i + 1])) for i in (1, 10)}  # the budget, and the total spent
    if pairs != {used}:
        raise Infra("uplc's tally is not of the evaluation's budget")
    costs, spent = {}, [0, 0]
    for line in m[7].splitlines():
        name, cpu, mem = line.split()
        name = name[0].lower() + name[1:]
        if name in costs:
            raise Infra("uplc's tally has a builtin twice")
        costs[name] = int(cpu)
        spent[0] += int(cpu)
        spent[1] += int(mem)
    if spent != [int(m[8]), int(m[9])]:
        raise Infra("uplc's tally does not add up")
    if tuple(spent[i] + int(m[3 + i]) + int(m[5 + i]) for i in (0, 1)) != used:
        raise Infra("uplc's tally does not add up")
    return costs


def tally(flat: Path, used: tuple[int, int]) -> dict[str, int]:
    """ExCPU by builtin, of a script that evaluate has passed and that used this much."""
    r = run(uplc(flat, "--tallying"), TALLY_SECONDS)
    if r.timed_out:
        raise Reject(f"the script takes over {TALLY_SECONDS} s to tally. {PRIVATE}")
    if crashed(r):
        raise died("uplc", r, "tallied")
    if r.code != 0:
        raise Infra(f"uplc's tally failed ({how_it_ended(r)}): {excerpt(r.err)}")
    return parse_tally(r.out, used)


# The rule on builtins


def new_builtins_cpu(costs: dict[str, int]) -> int:
    return sum(cpu for name, cpu in costs.items() if name in NEW_BUILTINS)


def check_new_builtins(costs: dict[str, int], ex_cpu: int) -> float:
    """The new builtins' share of the script's ExCPU, if that and the other builtins are allowed."""
    others = sorted(set(costs) - NEW_BUILTINS - HELPER_BUILTINS)
    if others:
        raise Reject(f"the script runs {', '.join(others)}: not one of the builtins this challenge allows. {NOT_IN_PUBLIC}")
    new_cpu = new_builtins_cpu(costs)
    if 20 * new_cpu < 19 * ex_cpu:
        tenths = 1000 * new_cpu // ex_cpu  # rounded down, so never shown as 95.0%
        raise Reject(
            f"the builtins that are new in Plutus V4 are {tenths // 10}.{tenths % 10}% of its ExCPU; "
            f"they must be at least 95%. {NOT_IN_PUBLIC}"
        )
    return new_cpu / ex_cpu


# The score


# Flat for (lam d (delay (delay (error)))) applied to (delay ...): with these after its version, a
# program is decoded and never run. They are whole bytes, so the rest of it is decoded the same
# way: Flat pads some constants to the next byte.
CONTROL = bytes.fromhex("321161")


def control(flat: bytes) -> bytes:
    """The program inside a delay that is never forced."""
    return flat[:3] + CONTROL + flat[3:]


# The evaluator does not decode all of a script before it runs it: the branches of a case, for one, are
# decoded when the case is first reached. The control does not see that work. A script's second run has
# none of it left, and these two programs differ by a second run. Both are
# [(lam p [(lam a BODY) (delay (delay (error)))]) (delay PROGRAM)], in whole bytes again, where BODY is
# (force p), and [(lam b (force p)) (force p)].
ONCE = bytes.fromhex("323250021161")
TWICE = bytes.fromhex("323232500350021161")


def once(flat: bytes) -> bytes:
    """A program that runs the program once."""
    return flat[:3] + ONCE + flat[3:]


def twice(flat: bytes) -> bytes:
    """A program that runs the program twice, decoded once."""
    return flat[:3] + TWICE + flat[3:]


# A simulated cache, so the machine's own does not matter: 32 KiB for instructions and 32 KiB for
# data, in lines of 64 bytes. Each is a single set of 512 lines, so a miss says how much a script uses
# in turn, and not which addresses that has. Callgrind wants a last level too, whose misses do not
# count (cost). No options from files, and no debugger's pipes, which a run that is killed would leave
# in /tmp.
CALLGRIND = ("--tool=callgrind", "--command-line-only=yes", "--vgdb=no", "--quiet")
CACHES = ("--cache-sim=yes", "--I1=32768,512,64", "--D1=32768,512,64", "--LL=33554432,16,64")
# GHC collects garbage each time it has allocated this much, and each time copies what the script
# decoded, which would then be in the score. No script of 16,384 bytes was found that allocates over
# 430 MB (THREAT_MODEL.md), most of it to be decoded, so none should be collected; score reads GHC's
# own count and refuses one that is. The price of that: garbage collection, which a node pays for,
# is not scored.
SCORED_RTS = ("-A1g",)


def parse_callgrind(report: str) -> dict[str, int]:
    """The totals of a Callgrind report, by event."""
    events = re.findall(r"^events: (.+)$", report, re.M)
    totals = re.findall(r"^totals: (.+)$", report, re.M)
    if len(events) != 1 or len(totals) != 1:
        raise Infra("Callgrind's report is not complete")
    names, values = events[0].split(), totals[0].split()
    if len(set(names)) != len(values) or len(names) != len(values) or not all(re.fullmatch("[0-9]+", v) for v in values):
        raise Infra("cannot read the totals of Callgrind's report")
    return {name: int(value) for name, value in zip(names, values)}


def callgrind(flat: Path, twice: bool = False) -> dict[str, int]:
    """Callgrind's counts for a run of the script, by event.

    twice is for the programs that run it once and twice: with the budget for that, and without the
    caches, since only their instructions count.

    A run that fails is the script's failure here: score runs the control first, so by then
    Callgrind works.
    """
    valgrind = shutil.which("valgrind")
    if not valgrind:
        raise Infra("valgrind is missing: run ./setup.sh first")
    # The names of the files are on uplc's stack, so they are the same, and short, in every run.
    out = flat.with_name("callgrind.out")
    out.unlink(missing_ok=True)
    script = uplc(Path(flat.name), *(IN_BUDGET_TWICE if twice else IN_BUDGET), rts=SCORED_RTS)
    r = run([valgrind, *CALLGRIND, *(() if twice else CACHES), f"--callgrind-out-file={out.name}", *script], CALLGRIND_SECONDS, flat.parent)
    if r.timed_out:
        raise OutOfTime(f"the script takes over {CALLGRIND_SECONDS} s under Callgrind. {PRIVATE}")
    if r.code != 0:
        raise Reject(f"the script passes, but not under Callgrind ({how_it_ended(r)}). {PRIVATE}")
    try:
        return parse_callgrind(out.read_text(encoding="utf-8", errors="replace"))
    except OSError as exc:
        raise Infra("Callgrind wrote no report") from exc


def parse_collections(report: str) -> int:
    """How many times GHC collected garbage before the program's end. It always does once at exit."""
    counts = re.findall(r'^ [\[,]\("num_GCs", "([0-9]+)"\)$', report, re.M)
    if len(counts) != 1 or int(counts[0]) < 1:
        raise Infra("cannot read uplc's report of its garbage collections")
    return int(counts[0]) - 1


def collections(flat: Path, twice: bool = False) -> int:
    """How many times garbage is collected before the end of the run that callgrind counts.

    What uplc allocates does not change from run to run, and GHC's report has times in it, whose
    printing would: so this is a run of its own, and Callgrind's counts stay the same.
    """
    out = flat.with_name("gc.out")
    out.unlink(missing_ok=True)
    rts = (*SCORED_RTS, f"-t{out.name}", "--machine-readable")
    r = run(uplc(Path(flat.name), *(IN_BUDGET_TWICE if twice else IN_BUDGET), rts=rts), COLLECTIONS_SECONDS, flat.parent)
    if r.timed_out or crashed(r):
        raise died("uplc", r, "evaluated")
    if r.code != 0:
        raise Infra(f"uplc failed while its garbage collections were counted ({how_it_ended(r)}): {excerpt(r.err)}")
    try:
        return parse_collections(out.read_text(encoding="utf-8", errors="replace"))
    except OSError as exc:
        raise Infra("uplc wrote no report of its garbage collections") from exc


CACHE_MISSES = ("I1mr", "D1mr", "D1mw")


def count(events: dict[str, int], *names: str) -> int:
    """The sum of these events."""
    missing = [name for name in names if name not in events]
    if missing:
        raise Infra(f"Callgrind's report has no {', '.join(missing)}")
    return sum(events[name] for name in names)


def miss_cycles(events: dict[str, int]) -> int:
    """Estimated cycles of the misses: 10 for a miss of a first-level cache.

    KCachegrind's estimate, without its 100 for a miss of the last level. A last level large enough for
    all that a script allocates misses only where memory is touched for the first time. That is
    allocation, which a processor does not wait for, or the evaluator's own code and data, and
    which of those the control has touched already depends on where the script's data lies.
    """
    return 10 * count(events, *CACHE_MISSES)


def cost(events: dict[str, int]) -> int:
    """Estimated cycles of a run: one for an instruction, and its misses."""
    return count(events, "Ir") + miss_cycles(events)


# ExCPU spent on anything but the new builtins counts against the score, a cycle for every 8: the
# challenge is about the new builtins.
OTHER_EX_CPU_PER_CYCLE = 8


def est_cycles(program: dict[str, int], decode: dict[str, int], instructions: int, ex_cpu: int, new_cpu: int) -> int:
    """The score, from Callgrind's counts for the script and its control, the instructions of a second
    run, and the script's ExCPU, all of it and the new builtins' part.

    The misses are not a second run's: that finds the script decoded, so what it allocates lies
    elsewhere in the lines of the cache than in a node's one run, and how often a list's cells lie
    across two lines changed by up to 15,000,000 cycles. So the misses of what is decoded late still
    count: about 30 cycles for a branch that is not taken, where its instructions were 330.
    """
    return instructions + miss_cycles(program) - miss_cycles(decode) - (ex_cpu - new_cpu) // OTHER_EX_CPU_PER_CYCLE


# This bounds how long a score takes. A script at the limit takes about 20 s, the dearest to decode
# that was found costs over six times as much, and Callgrind's time is limited too (THREAT_MODEL.md).
MAX_CONTROL_CYCLES = 250_000_000


def check_collections(count: int, doing: str) -> None:
    if count:
        raise Reject(
            f"the evaluator runs out of new memory and collects garbage while it {doing} the script, "
            f"which cannot be scored. {NOT_IN_PUBLIC}"
        )


# Callgrind's counts for one script can differ by a few instructions between two runs, and by some
# hundred cycles where its files have longer names. cb's preflight wants the same metrics from two
# runs, so those that are counted are rounded to the nearest 10,000: under 0.01% of the baseline's.
# score prints them on stderr as they were.
COUNTED_DIGITS = -4


# The two commands


class Checked(NamedTuple):
    flat: bytes
    path: Path  # of a file with those bytes
    ex_cpu: int
    ex_mem: int
    new_cpu: int  # the new builtins' part of ex_cpu
    share: float  # the same, as a share


def check(scratch: Path) -> Checked:
    """The candidate, if it passes every rule."""
    flat = read_flat(CANDIDATE, MAX_BYTES)
    path = scratch / "program.flat"
    path.write_bytes(flat)
    admit(path)
    used = evaluate(path)
    costs = tally(path, used)
    return Checked(flat, path, *used, new_builtins_cpu(costs), check_new_builtins(costs, used[0]))


def verify(scratch: Path) -> dict:
    c = check(scratch)
    return {
        "ok": True,
        "detail": f"{len(c.flat)} bytes, {c.ex_cpu} ExCPU, {c.ex_mem} ExMemory; "
                  f"new builtins {c.share:.1%} of the ExCPU",
    }


def score(scratch: Path) -> dict:
    c = check(scratch)
    c.path.write_bytes(control(c.flat))
    try:
        decode, decode_collections = callgrind(c.path), collections(c.path)
    except OutOfTime as exc:
        raise Reject(
            f"decoding the script takes over {CALLGRIND_SECONDS} s under Callgrind: make the script cheaper to decode"
        ) from exc
    except Reject as exc:
        why = str(exc).removesuffix(f" {PRIVATE}")
        raise Infra(f"the control run, which only decodes the script, failed: {why}") from exc
    decode_cycles = cost(decode)
    print(f"judge.py: control: {decode_cycles} cycles, {decode_collections} garbage collections", file=sys.stderr)
    if decode_cycles > MAX_CONTROL_CYCLES:
        raise Reject(
            f"decoding the script costs {decode_cycles} estimated cycles, over the limit of "
            f"{MAX_CONTROL_CYCLES}: make the script cheaper to decode"
        )
    check_collections(decode_collections, "decodes")
    c.path.write_bytes(c.flat)
    program, program_collections = callgrind(c.path), collections(c.path)
    print(f"judge.py: script: {program_collections} garbage collections", file=sys.stderr)
    check_collections(program_collections, "runs")
    c.path.write_bytes(once(c.flat))
    one = callgrind(c.path, twice=True)
    c.path.write_bytes(twice(c.flat))
    two, two_collections = callgrind(c.path, twice=True), collections(c.path, twice=True)
    print(f"judge.py: script twice: {two_collections} garbage collections", file=sys.stderr)
    check_collections(two_collections, "runs twice")  # one in the first run would be one here too
    exact_instructions = count(two, "Ir") - count(one, "Ir")
    exact_cycles = est_cycles(program, decode, exact_instructions, c.ex_cpu, c.new_cpu)
    print(f"judge.py: before rounding, est_cycles {exact_cycles}, instructions {exact_instructions}", file=sys.stderr)
    cycles = round(exact_cycles, COUNTED_DIGITS)
    if cycles <= 0:
        raise Reject(
            f"the script's est_cycles is {cycles} after 1/{OTHER_EX_CPU_PER_CYCLE} of the ExCPU not spent on "
            "the new builtins; it must be above 0"
        )
    return {"metrics": {
        "est_cycles": cycles,
        "instructions": round(exact_instructions, COUNTED_DIGITS),
        "ex_cpu": c.ex_cpu,
        "ex_mem": c.ex_mem,
        "script_bytes": len(c.flat),
        "new_builtin_share": round(c.share, 4),
    }}


COMMANDS = {"verify": verify, "score": score}


def main() -> int:
    if len(sys.argv) != 2 or sys.argv[1] not in COMMANDS:
        print("usage: judge.py verify|score", file=sys.stderr)
        return 2
    name = sys.argv[1]

    def failure(detail: str) -> dict:
        return {"ok": False, "detail": detail} if name == "verify" else {"error": detail}

    try:
        with tempfile.TemporaryDirectory(prefix="pv4-") as scratch:
            verdict, code = COMMANDS[name](Path(scratch)), 0
    except Reject as exc:
        verdict, code = failure(str(exc)), 1
    except Infra as exc:
        verdict, code = {**failure(str(exc)), "infra": True}, 2
    except Exception as exc:
        verdict, code = {**failure(f"judge fault ({type(exc).__name__})"), "infra": True}, 2
    print(json.dumps(verdict))
    return code


def terminate(*_: object) -> None:
    raise SystemExit(143)


if __name__ == "__main__":
    # A kill ends uplc too (run's finally) and removes the temporary directory.
    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(sig, terminate)
    raise SystemExit(main())
