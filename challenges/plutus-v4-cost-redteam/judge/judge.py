#!/usr/bin/env python3
"""The judge of plutus-v4-cost-redteam.

    python3 -I -B judge/judge.py verify

verify reads candidate/program.flat.hex, prints one JSON object, {"ok": ..., "detail": ...}, and
exits 0 (it passes), 1 (the candidate fails) or 2 (the judge failed, "infra": true). In order:

1. hex, 4 to 16,384 bytes, a Plutus Core 1.1.0 program;
2. the ledger admits it as a Plutus V4 script at protocol version 12 (judge/bin/admit);
3. it returns (con unit ()) within a transaction's budget, in at most 2 s (judge/bin/uplc);
4. the five builtins that are new in Plutus V4 are at least 95% of its ExCPU, and the only other
   builtins that run are the few in HELPER_BUILTINS. Mainnet runs most of the others today, so a
   script that is slow because of one is reported privately, not in a public pull request.

A script that is slow, or that kills a binary, is refused: that is a finding about the script,
not a fault of the judge.

setup.sh puts the two binaries in judge/bin. uplc has the cost model built in; judge/cost-model
has copies of it and of the limits, to read. The tests check that they agree.

read_flat, the evaluation and parse_tally come from Cerkoryn's scaffold for this challenge,
Apache-2.0.
"""
from __future__ import annotations

import json
import os
import re
import selectors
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
MAX_OUTPUT = 1 << 20  # of each output, in bytes
MAX_EXCERPT = 400  # characters

PRIVATE = (
    "Do not open a pull request with this script. Report it privately: "
    "https://github.com/Ryun1/improve.blue/security/advisories/new"
)


class Reject(Exception):
    """The candidate fails: exit 1."""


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
            raw = stream.read(2 * limit + 3)
    except OSError as exc:
        raise Reject("cannot read program.flat.hex") from exc
    raw = raw.removesuffix(b"\n").removesuffix(b"\r")
    if len(raw) > 2 * limit:
        raise Reject(f"the program is over {limit} bytes, the most a transaction can hold")
    if not re.fullmatch(rb"(?:[0-9A-Fa-f]{2})+", raw):
        raise Reject("program.flat.hex must be an even number of hex digits, at least one pair, and nothing else")
    flat = bytes.fromhex(raw.decode("ascii"))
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


def run(argv: list[str], seconds: float) -> Run:
    """Runs argv, for at most that long, and reads at most about MAX_OUTPUT of each output."""
    # Nothing of the caller's environment. GHC needs the locale: uplc ends a tally with a time in
    # microseconds, and dies on that sign in the C locale.
    env = {"LC_ALL": "C.UTF-8"}
    try:
        proc = subprocess.Popen(
            argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env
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
    if r.code == 1 and r.out.startswith("refused: "):
        raise Reject(f"the ledger would not admit this script: {excerpt(r.out[len('refused: '):])}")
    raise Infra(f"admit gave no verdict ({how_it_ended(r)}): {excerpt(r.err or r.out)}")


def uplc(flat: Path, *mode: str) -> list[str]:
    return [
        binary("uplc"), "evaluate", "--if", "flat", "-i", str(flat),
        "--builtin-semantics-variant", "G", *mode, "+RTS", "-V0", "-RTS",
    ]


def how_it_ended(r: Run) -> str:
    if r.timed_out:
        return "out of time"
    if r.code is None:
        return "too much output"
    return f"signal {-r.code}" if r.code < 0 else f"exit {r.code}"


def died(r: Run, doing: str) -> Reject:
    return Reject(f"uplc died ({how_it_ended(r)}) while it {doing} the script. {PRIVATE}")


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
# GHC's exits when the script takes all of its stack or heap.
GHC_OVERFLOWS = (2, 251)


def evaluate(flat: Path) -> tuple[int, int]:
    """Runs the script in a transaction's budget: the ExCPU and ExMemory it used."""
    r = run(uplc(flat, "--restricting", f"{MAX_CPU}:{MAX_MEM}"), EVALUATE_SECONDS)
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
    if r.code in (0, 1, 127):  # 127: the system could not load it
        raise Infra(f"cannot read uplc's output (exit {r.code}): {excerpt(r.err or r.out)}")
    raise died(r, "evaluated")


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
    if r.code is not None and (r.code < 0 or r.code in GHC_OVERFLOWS):
        raise died(r, "tallied")
    if r.code != 0:
        raise Infra(f"uplc's tally failed ({how_it_ended(r)}): {excerpt(r.err)}")
    return parse_tally(r.out, used)


# The rule on builtins


def check_new_builtins(costs: dict[str, int], ex_cpu: int) -> float:
    """The new builtins' share of the script's ExCPU, if that and the other builtins are allowed."""
    others = sorted(set(costs) - NEW_BUILTINS - HELPER_BUILTINS)
    if others:
        raise Reject(f"the script runs {', '.join(others)}: not one of the builtins this challenge allows. {PRIVATE}")
    new_cpu = sum(cpu for name, cpu in costs.items() if name in NEW_BUILTINS)
    if 20 * new_cpu < 19 * ex_cpu:
        tenths = 1000 * new_cpu // ex_cpu  # rounded down, so never shown as 95.0%
        raise Reject(
            f"the builtins that are new in Plutus V4 are {tenths // 10}.{tenths % 10}% of its ExCPU; "
            f"they must be at least 95%. {PRIVATE}"
        )
    return new_cpu / ex_cpu


def verify() -> dict:
    flat = read_flat(CANDIDATE, MAX_BYTES)
    with tempfile.TemporaryDirectory(prefix="pv4-") as scratch:
        path = Path(scratch) / "program.flat"
        path.write_bytes(flat)
        admit(path)
        used = evaluate(path)
        share = check_new_builtins(tally(path, used), used[0])
    return {
        "ok": True,
        "detail": f"{len(flat)} bytes, {used[0]} ExCPU, {used[1]} ExMemory; new builtins {share:.1%} of the ExCPU",
    }


def main() -> int:
    if sys.argv[1:] != ["verify"]:
        print("usage: judge.py verify", file=sys.stderr)
        return 2
    try:
        verdict, code = verify(), 0
    except Reject as exc:
        verdict, code = {"ok": False, "detail": str(exc)}, 1
    except Infra as exc:
        verdict, code = {"ok": False, "infra": True, "detail": str(exc)}, 2
    except Exception as exc:
        verdict, code = {"ok": False, "infra": True, "detail": f"judge fault ({type(exc).__name__})"}, 2
    print(json.dumps(verdict))
    return code


def terminate(*_: object) -> None:
    raise SystemExit(143)


if __name__ == "__main__":
    # A kill ends uplc too (run's finally) and removes the temporary directory.
    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(sig, terminate)
    raise SystemExit(main())
