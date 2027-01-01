"""The baseline, the broken patches of cb's preflight, and check-koios.sh.

    python3 judge/tests/test_baseline.py    (judge/test.sh runs every test file)
"""

import contextlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

TESTS = Path(__file__).resolve().parent
sys.path.insert(0, str(TESTS))
sys.path.insert(0, str(TESTS.parent))

import judge
from test_rules import CHALLENGE, COST_MODEL, Scratch, Scripts, needs_binaries

BASELINE = CHALLENGE / "baseline"
PROGRAM = BASELINE / "program.flat.hex"
SOURCE = BASELINE / "src/baseline.uplc"
BROKEN = CHALLENGE / "preflight/broken"

# What verify says to each of preflight/broken/*.patch. cb's preflight wants a refusal, whatever the reason.
REASONS = {
    "constant": r"version 1\.0\.0",
    "live-builtin": r"runs blake2b_256: not one of the builtins this challenge allows",
    "not-admitted": r"the ledger would not admit .*type header size of 32",
    "off-by-one": r"over 16384 bytes",
    "over-budget": r"over budget",
    "partial": r"even number of hex digits",
    "steps-only": r" 0\.0% of its ExCPU",
}


class Files(Scratch):
    def test_generate_writes_the_source(self):
        r = subprocess.run([sys.executable, "-I", BASELINE / "src/generate.py"], capture_output=True, check=True)
        self.assertEqual(r.stdout, SOURCE.read_bytes())

    def test_the_program_is_in_lines_of_80_digits(self):
        lines = PROGRAM.read_text().splitlines()
        self.assertEqual({len(line) for line in lines[:-1]}, {80})
        self.assertLessEqual(len(judge.read_flat(PROGRAM, judge.MAX_BYTES)), judge.MAX_BYTES)

    def test_there_is_a_reason_for_every_broken_patch(self):
        self.assertEqual({p.name.removesuffix(".patch") for p in BROKEN.iterdir()}, set(REASONS))


@needs_binaries
class Verified(Scripts):
    def patched(self, name):
        """The program of a broken patch."""
        shutil.copytree(BASELINE, self.dir / name)
        subprocess.run(["git", "apply", BROKEN / f"{name}.patch"], cwd=self.dir / name, check=True,
                       env={"PATH": os.environ["PATH"], "GIT_CEILING_DIRECTORIES": str(self.dir)})
        return self.dir / name / "program.flat.hex"

    def verify(self, program):
        with mock.patch.object(judge, "CANDIDATE", program):
            return judge.check(self.dir)

    def test_the_program_is_the_source(self):
        subprocess.run([judge.BIN / "uplc", "convert", "--if", "textual", "--of", "flat", "-i", SOURCE, "-o", self.flat],
                       check=True, env={}, timeout=30)
        self.assertEqual(judge.read_flat(PROGRAM, judge.MAX_BYTES), self.flat.read_bytes())

    def test_the_baseline_fills_a_transaction_with_new_builtins(self):
        checked = self.verify(PROGRAM)
        self.assertGreaterEqual(checked.ex_cpu, 9_900_000_000)
        self.assertLessEqual(checked.ex_cpu, judge.MAX_CPU)
        self.assertGreaterEqual(checked.share, 0.98)

    def test_the_baseline_scores(self):
        stderr = io.StringIO()
        with mock.patch.object(judge, "CANDIDATE", PROGRAM), contextlib.redirect_stderr(stderr):
            metrics = judge.score(self.dir)["metrics"]
        exact = re.fullmatch(
            r"judge\.py: control: ([0-9]+) cycles, 0 garbage collections\n"
            r"judge\.py: script: 0 garbage collections\n"
            r"judge\.py: script twice: 0 garbage collections\n"
            r"judge\.py: before rounding, est_cycles ([0-9]+), instructions ([0-9]+)\n", stderr.getvalue())
        self.assertTrue(exact, stderr.getvalue())
        # For the log: preflight fails if two runs fall on two sides of a rounding step.
        print(f"baseline: control {exact[1]} cycles, no garbage collections; before rounding, "
              f"est_cycles {exact[2]}, instructions {exact[3]}", file=sys.stderr)
        self.assertLess(int(exact[1]), judge.MAX_CONTROL_CYCLES / 3)
        for name, value in (("est_cycles", int(exact[2])), ("instructions", int(exact[3]))):
            self.assertEqual(metrics[name] % 10_000, 0)
            self.assertLessEqual(abs(metrics[name] - value), 5_000)

    def test_every_broken_patch_is_refused_for_its_own_reason(self):
        for name, reason in REASONS.items():
            with self.subTest(name), self.assertRaisesRegex(judge.Reject, reason):
                self.verify(self.patched(name))


@unittest.skipUnless(shutil.which("jq"), "needs jq")
class Koios(Scratch):
    """check-koios.sh on saved responses: no network."""

    def check(self, response):
        saved = self.dir / "response.json"
        saved.write_text(response)
        r = subprocess.run([COST_MODEL / "check-koios.sh"], capture_output=True, text=True, timeout=30,
                           env={"PATH": os.environ["PATH"], "CHECK_KOIOS_RESPONSE": str(saved)})
        verdict = json.loads(r.stdout)
        self.assertEqual(verdict["ok"], r.returncode == 0)
        return r.returncode, verdict

    def test_koios_refuses_pv12(self):
        for major, code in ((11, 0), (12, 1), (13, 1)):
            response = {"protocolVersion": {"major": major, "minor": 0}, "maxTxSize": 16384}
            self.assertEqual(self.check(json.dumps(response)), (code, {"ok": code == 0, "protocol_major": major}))

    def test_a_response_that_does_not_tell_is_exit_2(self):
        good = json.dumps({"protocolVersion": {"major": 11}})
        for response in ("", "<html>", "[]", "{}", good + good, f"[{good}]", good.replace("11", '"11"'),
                         good.replace("11", "11.5"), good.replace("11", "null"), good.replace("11", "-1")):
            code, verdict = self.check(response)
            self.assertEqual((code, list(verdict)), (2, ["ok", "detail"]), response)

    def test_no_response_is_exit_2(self):
        r = subprocess.run([COST_MODEL / "check-koios.sh"], capture_output=True, text=True, timeout=30,
                           env={"PATH": os.environ["PATH"], "CHECK_KOIOS_RESPONSE": "/nonexistent"})
        self.assertEqual((r.returncode, json.loads(r.stdout)["ok"]), (2, False))


if __name__ == "__main__":
    unittest.main()
