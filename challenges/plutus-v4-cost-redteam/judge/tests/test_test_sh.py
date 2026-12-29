"""judge/test.sh itself, on a judge with tests of its own.

    python3 judge/tests/test_test_sh.py    (judge/test.sh runs every test file)
"""

import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

TEST_SH = Path(__file__).resolve().parents[1] / "test.sh"

PASSES = "import unittest\nclass T(unittest.TestCase):\n    def test_a(self): pass\n"
SKIPS = PASSES + "    @unittest.skip('needs jq')\n    def test_b(self): pass\n"
FAILS = PASSES + "    def test_b(self): self.fail('no')\n"


class TestSh(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.judge = Path(d.name)
        (self.judge / "tests").mkdir()
        (self.judge / "bin").mkdir()
        shutil.copy(TEST_SH, self.judge)
        self.executable("bin/uplc")
        self.executable("bin/admit")
        self.executable("path/uname", "echo Linux")

    def executable(self, name, body=""):
        path = self.judge / name
        path.parent.mkdir(exist_ok=True)
        path.write_text(f"#!/bin/sh\n{body}\n")
        path.chmod(0o755)

    def run_tests(self, github, **files):
        for name, text in files.items():
            (self.judge / f"tests/test_{name}.py").write_text(text)
        env = {"PATH": f"{self.judge}/path:{os.environ['PATH']}", **({"GITHUB_ACTIONS": "true"} if github else {})}
        r = subprocess.run([self.judge / "test.sh"], env=env, capture_output=True, text=True, timeout=60)
        self.assertEqual(r.returncode == 0, r.stdout.endswith("test.sh: OK\n"), r)
        return r.returncode, r.stdout + r.stderr

    def test_a_skipped_test_fails_on_a_runner_only(self):
        self.assertEqual(self.run_tests(github=False, a=PASSES, b=SKIPS)[0], 0)
        code, said = self.run_tests(github=True)
        self.assertEqual(code, 1)
        self.assertRegex(said, r"test_b\.T\.test_b: needs jq")

    def test_no_skipped_test_passes_on_a_runner(self):
        self.assertEqual(self.run_tests(github=True, a=PASSES)[0], 0)

    def test_a_failure_fails_anywhere(self):
        for github in (False, True):
            self.assertEqual(self.run_tests(github, a=PASSES, b=FAILS)[0], 1)

    def test_missing_binaries_fail_on_a_runner_only(self):
        (self.judge / "bin/admit").unlink()
        code, said = self.run_tests(github=False, a=PASSES, binaries=FAILS)
        self.assertEqual(code, 0)
        self.assertIn("SKIPPED test_binaries.py", said)
        self.assertEqual(self.run_tests(github=True)[0], 1)


if __name__ == "__main__":
    unittest.main()
