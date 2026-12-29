"""verify's rules: judge/judge.py and verifier/run.

    python3 judge/tests/test_rules.py    (judge/test.sh runs every test file)

Most tests put shell scripts in the place of judge/bin's binaries, so they run anywhere. The
last class uses the real ones, where judge/bin has them.
"""

import hashlib
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

TESTS = Path(__file__).resolve().parent
CHALLENGE = TESTS.parents[1]
COST_MODEL = CHALLENGE / "judge/cost-model"
sys.path.insert(0, str(TESTS))
sys.path.insert(0, str(TESTS.parent))

import judge
from judge import Infra, Reject, admit, check_new_builtins, evaluate, read_flat, tally
from test_binaries import TYPE_HEADER_OVER_LIMIT, UNIT, UNIT_SCRIPT, flat

REAL = sys.platform == "linux" and all((judge.BIN / b).is_file() for b in ("uplc", "admit"))
PRIVATE = (
    "Do not open a pull request with this script. Report it privately: "
    "https://github.com/Ryun1/improve.blue/security/advisories/new"
)
# The rule on builtins does not call every script it refuses a finding.
NOT_IN_PUBLIC = (
    "Do not open a pull request with it; if it is slow for its cost, report it privately: "
    "https://github.com/Ryun1/improve.blue/security/advisories/new"
)
MAX_CPU, MAX_MEM = 10_000_000_000, 16_500_000


def budget(cpu, mem, result="(con unit ())\n"):
    """What `uplc evaluate` prints: the result, then the budget."""
    return f"{result}CPU budget:    {cpu}\nMemory budget: {mem}\n"


def report(builtins, steps=(100_000, 700), total=None):
    """What `uplc evaluate --tallying` prints for {Name: (ExCPU, ExMemory)}, and its total."""
    def row(name, width, cost):
        return f"{name:<{width}} {cost[0]:>15}  {cost[1]:>15}\n"

    spent = tuple(sum(c[i] for c in builtins.values()) for i in (0, 1))
    used = total or (100 + steps[0] + spent[0], 100 + steps[1] + spent[1])
    kinds = "Const Var LamAbs Apply Delay Force Builtin Constr Case".split()
    return (
        budget(*used) + "\n"
        + "".join(row(k, 10, steps if k == "Const" else (0, 0)) for k in kinds) + "\n"
        + row("startup", 10, (100, 100)) + row("compute", 10, steps) + "AST nodes  " + f"{52:>15}\n\n\n"
        + "".join(row(n, 22, c) for n, c in builtins.items()) + "\n"
        + "Total builtin costs:   " + row("", 0, spent)[1:]
        + "Time spent executing builtins:  99.77%\n\n"
        + "Total budget spent:    " + row("", 0, used)[1:]
        + "Predicted execution time: 7.936 \N{GREEK SMALL LETTER MU}s\n"
    ), used


def setUpModule():
    """One executable stands in for every binary: it runs what its own name plus .sh holds. macOS
    takes seconds to check a new executable, on its first run, so that is here."""
    global FAKE
    d = tempfile.TemporaryDirectory()
    unittest.addModuleCleanup(d.cleanup)
    FAKE = Path(d.name) / "fake"
    FAKE.write_text('#!/bin/sh\n. "$0.sh"\n')
    FAKE.chmod(0o755)
    FAKE.with_name("fake.sh").write_text("exit 0\n")
    subprocess.run([FAKE], check=True)


class Scratch(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.dir = Path(d.name)
        self.flat = self.dir / "program.flat"
        self.flat.write_bytes(UNIT_SCRIPT)


class Fakes(Scratch):
    """Tests whose binaries are shell scripts."""

    def setUp(self):
        super().setUp()
        self.bin = self.dir / "bin"
        self.bin.mkdir()
        patch = mock.patch.object(judge, "BIN", self.bin)
        patch.start()
        self.addCleanup(patch.stop)

    def fake(self, name, out="", err="", code=0, then=""):
        (self.bin / f"{name}.out").write_text(out, encoding="utf-8")
        (self.bin / f"{name}.err").write_text(err, encoding="utf-8")
        at = f"{self.bin}/{name}"
        (self.bin / f"{name}.sh").write_text(
            f"/bin/cat '{at}.out'\n/bin/cat '{at}.err' >&2\n{then}\nexit {code}\n"
        )
        if not (self.bin / name).exists():
            (self.bin / name).symlink_to(FAKE)


class NewBuiltins(unittest.TestCase):
    def test_share_is_95_percent_of_the_whole_script(self):
        self.assertEqual(check_new_builtins({"policies": 95}, 100), 0.95)
        with self.assertRaisesRegex(Reject, "94.9% of its ExCPU"):
            check_new_builtins({"policies": 949}, 1000)

    def test_share_is_compared_exactly(self):
        nine_and_a_half = 9_500_000_000
        check_new_builtins({"policies": nine_and_a_half}, MAX_CPU)
        # Rounded, this share is 95.0% too: the message must not say so.
        with self.assertRaisesRegex(Reject, r" 94\.9% of its ExCPU"):
            check_new_builtins({"policies": nine_and_a_half - 1}, MAX_CPU)

    def test_all_five_new_builtins_count_together(self):
        five = ("multiIndexArray", "policies", "assetCount", "keepPolicies", "dropPolicies")
        self.assertEqual(check_new_builtins({name: 19 for name in five}, 100), 0.95)

    def test_another_builtin_is_refused_by_name(self):
        # The judge does not know which of them mainnet has, so it does not say.
        with self.assertRaisesRegex(Reject, "blake2b_256.*not one of the builtins this challenge allows") as refusal:
            check_new_builtins({"policies": 99, "blake2b_256": 1}, 100)
        self.assertNotIn("mainnet", str(refusal.exception))

    def test_every_other_builtin_is_named(self):
        with self.assertRaisesRegex(Reject, "sha3_256, unionValue"):
            check_new_builtins({"unionValue": 1, "policies": 98, "sha3_256": 1}, 100)

    def test_helper_builtins_may_run(self):
        check_new_builtins({"multiIndexArray": 98, "subtractInteger": 1, "ifThenElse": 1}, 100)
        helpers = ("addInteger subtractInteger equalsInteger lessThanInteger lessThanEqualsInteger ifThenElse "
                   "chooseList mkCons headList tailList nullList").split()
        self.assertEqual(judge.HELPER_BUILTINS, set(helpers))

    def test_no_builtins_at_all(self):
        with self.assertRaisesRegex(Reject, r" 0\.0% of its ExCPU"):
            check_new_builtins({}, 16_100)

    def test_a_refusal_is_not_an_order_to_report(self):
        for costs in ({"policies": 1}, {"policies": 99, "blake2b_256": 1}):
            with self.assertRaises(Reject) as refusal:
                check_new_builtins(costs, 100)
            self.assertTrue(str(refusal.exception).endswith(" " + NOT_IN_PUBLIC), refusal.exception)


class ReadFlat(Scratch):
    LIMIT = 16_384

    def read(self, text):
        path = self.dir / "program.flat.hex"
        path.write_bytes(text.encode())
        return read_flat(path, self.LIMIT)

    def assert_refused(self, text, reason):
        with self.assertRaisesRegex(Reject, reason) as refusal:
            self.read(text)
        self.assertNotIn("privately", str(refusal.exception))

    def test_accepts_hex_of_either_case_in_any_lines(self):
        for text in ("0101004981", "0101004981\n", "010100\r\n4981\r\n", "01010\n04981\n\n", " 01 01\t00 49 81"):
            self.assertEqual(self.read(text), UNIT_SCRIPT)
        self.assertEqual(self.read("010100aBCd"), bytes.fromhex("010100abcd"))

    def test_size_limits(self):
        def program(n):
            return "010100" + "00" * (n - 4) + "01"

        self.assertEqual(len(self.read(program(4))), 4)
        self.assertEqual(len(self.read(program(self.LIMIT) + "\r\n")), self.LIMIT)
        self.assert_refused("010101", "3 bytes.*at least 4")
        self.assert_refused(program(self.LIMIT + 1), "over 16384 bytes")
        self.assert_refused(program(self.LIMIT * 3), "over 16384 bytes")
        one_digit_a_line = "\r\n".join(program(self.LIMIT)) + "\r\n"
        self.assertEqual(len(self.read(one_digit_a_line)), self.LIMIT)
        self.assert_refused(one_digit_a_line + "\n", "file is over 98304 bytes")

    def test_not_hex(self):
        for text in ("", "\n", " \n", "010100498", "0101004981\0", "0101004981\v", "0x01004981", "0101é4981"):
            self.assert_refused(text, "hex")

    def test_other_versions(self):
        self.assert_refused("0100004981", r"version 1\.0\.0; .*1\.1\.0")
        self.assert_refused("0102004981", r"version 1\.2\.0; .*1\.1\.0")
        # 128 is 8001 in Flat, so the third number is 0 here, not the byte at offset 2.
        self.assert_refused("018001004981", r"version 1\.128\.0; .*1\.1\.0")

    def test_a_longer_encoding_of_the_version(self):
        for version in ("81000100", "01810000", "01018000", "8180000100"):
            self.assert_refused(version + "4981", r"1\.1\.0, .*010100")

    def test_a_version_with_no_end_or_a_huge_number(self):
        self.assert_refused("01018080", "ends inside its version")
        self.assert_refused("ff" * 16_000 + "0101004981", "version")

    def test_only_a_regular_file(self):
        with self.assertRaisesRegex(Reject, "regular"):
            read_flat(self.dir / "missing", self.LIMIT)
        with self.assertRaisesRegex(Reject, "regular"):
            read_flat(self.dir, self.LIMIT)
        real = self.dir / "real.hex"
        real.write_text("0101004981")
        link = self.dir / "program.flat.hex"
        link.symlink_to(real)
        with self.assertRaisesRegex(Reject, "regular"):
            read_flat(link, self.LIMIT)


class Admission(Fakes):
    def test_admitted(self):
        self.fake("admit", "admitted\n")
        self.assertIsNone(admit(self.flat))

    def test_not_admitted_is_refused(self):
        self.fake("admit", "refused: exceeds the maximum type header size of 32\n", code=1)
        with self.assertRaisesRegex(Reject, "ledger.*type header size of 32") as refusal:
            admit(self.flat)
        self.assertNotIn("privately", str(refusal.exception))

    def test_anything_else_is_infra(self):
        for kw in (
            dict(code=0), dict(out="admitted", code=0), dict(out="admitted\n", code=1), dict(code=1),
            dict(out="refused: x\n", code=0), dict(out="refused: x\n", code=2), dict(err="refused: x\n", code=1),
            dict(out="admitted\nadmitted\n"), dict(code=127),
            dict(err="admit: /tmp/program.flat: openBinaryFile: does not exist\n", code=2),
        ):
            self.fake("admit", **kw)
            with self.assertRaises(Infra, msg=kw):
                admit(self.flat)

    def test_timeout_is_a_refusal(self):
        self.fake("admit", then="exec /bin/sleep 20")
        with mock.patch.object(judge, "ADMIT_SECONDS", 0.2):
            with self.assertRaisesRegex(Reject, "over 0.2 s") as refusal:
                admit(self.flat)
        self.assertTrue(str(refusal.exception).endswith(PRIVATE))

    def test_a_script_that_kills_admit_is_a_refusal(self):
        # admit exits 2 for any exception, so there only GHC's message tells an overflow from a fault.
        for kw in (dict(out="refused: x\n", then="kill -SEGV $$"), dict(code=251),
                   dict(err="admit: stack overflow\n", code=2), dict(err="admit: heap overflow\n", code=2)):
            self.fake("admit", **kw)
            with self.assertRaisesRegex(Reject, "admit died") as refusal:
                admit(self.flat)
            self.assertTrue(str(refusal.exception).endswith(PRIVATE))

    def test_judge_binary_missing_is_infra(self):
        for run in (admit, evaluate, lambda f: tally(f, (1, 1))):
            with self.assertRaisesRegex(Infra, r"judge/bin/\w+ is missing.*setup\.sh"):
                run(self.flat)

    def test_judge_binary_that_cannot_start_is_infra(self):
        for name, run in (("admit", admit), ("uplc", evaluate)):
            (self.bin / name).write_bytes(b"\x7fELF not really")
            (self.bin / name).chmod(0o755)
            with self.assertRaisesRegex(Infra, "cannot start"):
                run(self.flat)


class Evaluation(Fakes):
    def assert_ordinary_refusal(self, reason):
        with self.assertRaisesRegex(Reject, reason) as refusal:
            evaluate(self.flat)
        self.assertNotIn("privately", str(refusal.exception))
        self.assertRegex(str(refusal.exception), r"\A[ -~]{1,500}\Z")
        return str(refusal.exception)

    def test_used_is_the_limit_less_what_is_left(self):
        self.fake("uplc", budget(11_604_322, 13_765_414))
        self.assertEqual(evaluate(self.flat), (9_988_395_678, 2_734_586))

    def test_the_whole_budget_may_be_used(self):
        self.fake("uplc", budget(0, 0))
        self.assertEqual(evaluate(self.flat), (MAX_CPU, MAX_MEM))

    def test_over_budget(self):
        for left in ((-1, 5), (5, -1), (-16_000, -100)):
            self.fake("uplc", budget(*left, result=""), "An error has occurred:\noverspending", code=1)
            self.assert_ordinary_refusal("over budget")
            self.fake("uplc", budget(*left))
            self.assert_ordinary_refusal("over budget")

    def test_runs_in_variant_g_with_the_limits_and_an_empty_environment(self):
        self.fake("uplc", budget(1, 1), then=f"echo \"$@\" >'{self.dir}/args'; /usr/bin/env >'{self.dir}/env'")
        with mock.patch.dict(os.environ, {"CB_SEED": "1", "GHCRTS": "-M1"}):
            evaluate(self.flat)
        self.assertEqual(
            (self.dir / "args").read_text().split(),
            f"evaluate --if flat -i {self.flat} --builtin-semantics-variant G "
            "--restricting 10000000000:16500000 +RTS -V0 -RTS".split(),
        )
        names = {line.split("=")[0] for line in (self.dir / "env").read_text().splitlines()}
        self.assertLessEqual(names, {"LC_ALL", "PWD", "SHLVL", "_", "OLDPWD", "__CF_USER_TEXT_ENCODING"})

    def test_a_script_that_fails(self):
        self.fake("uplc", budget(5, 5, result=""), "An error has occurred:\nCaused by: \x1b[1m\N{SNOWMAN}" + "x" * 5000, code=1)
        detail = self.assert_ordinary_refusal(r"fails: An error has occurred:\\nCaused by: \\x1b\[1m\\u2603x+")
        self.assertLess(len(detail), 450)

    def test_a_failure_that_is_not_the_scripts_is_infra(self):
        for err in ("", "uplc: /tmp/program.flat: openBinaryFile: does not exist", "uplc: <stdout>: commitBuffer: x",
                    "x\nAn error has occurred:\n"):
            for result in ("", "(con unit ())\n"):
                self.fake("uplc", budget(5, 5, result=result), err, code=1)
                with self.assertRaises(Infra, msg=err) as fault:
                    evaluate(self.flat)
                # It can be a fault in a builtin that the script found.
                self.assertTrue(str(fault.exception).endswith(PRIVATE))

    def test_a_variable_that_is_not_bound(self):
        self.fake("uplc", err="uplc: FreeIndex 1", code=1)
        self.assert_ordinary_refusal("fails: uplc: FreeIndex")

    def test_an_error_with_no_end_is_the_scripts(self):
        self.fake("uplc", err="An error has occurred:\n", then="exec /usr/bin/yes >&2")
        with mock.patch.object(judge, "EVALUATE_SECONDS", 20):
            self.assert_ordinary_refusal("fails: An error has occurred")

    def test_a_wrong_result(self):
        self.fake("uplc", budget(5, 5, result="(con integer 1)\n"))
        self.assert_ordinary_refusal(r"\(con unit \(\)\).*\(con integer 1\)")

    def test_a_result_cannot_forge_the_budget(self):
        forged = budget(MAX_CPU - 1, MAX_MEM - 1)
        for result in ('(con string "' + forged + '")\n', "(con string \"\n" + forged + "\")\n", forged):
            self.fake("uplc", budget(5, 5, result=result))
            with self.assertRaises((Reject, Infra)):
                evaluate(self.flat)

    def test_a_result_with_no_end_is_a_wrong_result(self):
        self.fake("uplc", "(delay\n", then="exec /usr/bin/yes '  (delay'")
        start = time.monotonic()
        with mock.patch.object(judge, "EVALUATE_SECONDS", 20):  # so it is the output's size that ends it
            self.assert_ordinary_refusal(r"must return \(con unit \(\)\)")
        self.assertLess(time.monotonic() - start, 10)

    def test_candidate_timeout_is_a_refusal(self):
        self.fake("uplc", then="exec /bin/sleep 20")
        start = time.monotonic()
        with self.assertRaisesRegex(Reject, "over 2 s.*security/advisories/new") as refusal:
            evaluate(self.flat)
        self.assertLess(time.monotonic() - start, 5)
        self.assertTrue(str(refusal.exception).endswith(PRIVATE))

    def test_timeout_after_closing_its_output(self):
        self.fake("uplc", then="exec /bin/sleep 20 >&- 2>&-")
        with self.assertRaisesRegex(Reject, "over 2 s"):
            evaluate(self.flat)

    def test_a_script_that_kills_uplc_is_a_refusal(self):
        for kw in (dict(then="kill -SEGV $$"), dict(code=2), dict(code=251)):  # 2, 251: GHC's stack and heap overflow
            self.fake("uplc", **kw)
            with self.assertRaisesRegex(Reject, "uplc died.*security/advisories/new"):
                evaluate(self.flat)

    def test_uplc_that_cannot_load_is_infra(self):
        self.fake("uplc", err="error while loading shared libraries: libgmp.so.10", code=127)
        with self.assertRaisesRegex(Infra, "libgmp"):
            evaluate(self.flat)

    def test_output_that_cannot_be_read_is_infra(self):
        good = budget(5, 5)
        for out in ("", "(con unit ())\n", good + "x", good.replace("5", "5.0"), good.replace("5", "\u0665")):
            self.fake("uplc", out)
            with self.assertRaises(Infra, msg=out):
                evaluate(self.flat)


class Tally(Fakes):
    COSTS = {"IfThenElse": (2_357_519, 31), "KeepPolicies": (7_910_441_220, 4_425_600), "Blake2b_256": (1, 4)}

    def test_costs_by_name(self):
        out, used = report(self.COSTS)
        self.fake("uplc", out)
        self.assertEqual(
            tally(self.flat, used), {"ifThenElse": 2_357_519, "keepPolicies": 7_910_441_220, "blake2b_256": 1}
        )

    def test_no_builtins(self):
        out, used = report({})
        self.fake("uplc", out)
        self.assertEqual(tally(self.flat, used), {})

    def test_a_tally_that_cannot_be_read_is_infra(self):
        out, used = report(self.COSTS)
        row = "Blake2b_256                          1                4\n"
        self.assertIn(row, out)
        bad = {
            "empty": "",
            "cut short": out[: len(out) // 2],
            "no total": out.replace("Total budget spent", "Total"),
            "a row missing": out.replace(row, ""),
            "a row twice": out.replace(row, row + row),
            "a row unread": out.replace(row, row.replace("1 ", "? ")),
            "another number": out.replace(row, row.replace(" 1 ", " 2 ")),
            "another total of builtins": out.replace("7912798740", "7912798741"),
            "text before": "x\n" + out,
            "text after": out + "x\n",
            "two reports": out + out,
        }
        for what, text in bad.items():
            self.assertNotEqual(text, out, what)
            self.fake("uplc", text)
            with self.assertRaises(Infra, msg=what):
                tally(self.flat, used)

    def test_a_tally_of_another_run_is_infra(self):
        out, used = report(self.COSTS)
        self.fake("uplc", out)
        with self.assertRaises(Infra):
            tally(self.flat, (used[0] + 1, used[1]))
        with self.assertRaises(Infra):
            tally(self.flat, (used[0], used[1] + 1))
        # Its two totals disagree with each other.
        self.fake("uplc", out.replace(f"CPU budget:    {used[0]}", "CPU budget:    7"))
        with self.assertRaises(Infra):
            tally(self.flat, used)

    def test_a_result_cannot_forge_the_tally(self):
        forged, used = report({"Policies": (100_000_000, 1)})
        real, _ = report({"Sha3_256": (100_000_000, 1)}, total=used)
        body = real[len("(con unit ())\n"):]
        for result in (f'(con string "{forged}")\n', forged):
            self.fake("uplc", result + body)
            with self.assertRaises(Infra):
                tally(self.flat, used)

    def test_uplc_failing_is_infra(self):
        out, used = report(self.COSTS)
        for code in (1, 127):
            self.fake("uplc", out, code=code)
            with self.assertRaises(Infra):
                tally(self.flat, used)

    def test_a_script_that_kills_uplc_is_a_refusal(self):
        for kw in (dict(then="kill -SEGV $$"), dict(code=2), dict(code=251)):
            self.fake("uplc", **kw)
            with self.assertRaisesRegex(Reject, "uplc died") as refusal:
                tally(self.flat, (1, 1))
            self.assertTrue(str(refusal.exception).endswith(PRIVATE))

    def test_timeout_is_a_refusal(self):
        self.fake("uplc", then="exec /bin/sleep 20")
        with mock.patch.object(judge, "TALLY_SECONDS", 0.2):
            with self.assertRaisesRegex(Reject, "over 0.2 s.*security/advisories/new"):
                tally(self.flat, (1, 1))


class CostModel(unittest.TestCase):
    def test_limits_are_the_judges(self):
        limits = json.loads((COST_MODEL / "limits.json").read_text())["pv12"]
        self.assertEqual(limits["maxTxSize"], judge.MAX_BYTES)
        self.assertEqual(limits["maxTxExecutionUnits"], {"steps": judge.MAX_CPU, "memory": judge.MAX_MEM})
        self.assertEqual((judge.MAX_BYTES, judge.MAX_CPU, judge.MAX_MEM), (16_384, MAX_CPU, MAX_MEM))

    def test_model_e_is_upstreams(self):
        for name, digest in (
            ("builtinCostModelE.json", "40b687050e719d2f291c387623d9c009010c8c5f9abd24a6ce2dc209e1cc7682"),
            ("cekMachineCostsE.json", "37b37d3c544b9fad73a112af2c8d8a9116f8639ea6b2e879f20bfafa0529a051"),
        ):
            self.assertEqual(hashlib.sha256((COST_MODEL / name).read_bytes()).hexdigest(), digest, name)


class RunScript(Fakes):
    """A copy of the challenge, whose verifier/run and bench/run use shell scripts for binaries."""

    def setUp(self):
        super().setUp()
        self.root = self.dir / "challenge"
        (self.root / "judge").mkdir(parents=True)
        shutil.copy(CHALLENGE / "judge/judge.py", self.root / "judge")
        for name in ("verifier", "bench"):
            shutil.copytree(CHALLENGE / name, self.root / name)
        (self.root / "judge/bin").symlink_to(self.bin)
        (self.root / "candidate").mkdir()
        self.candidate("0101004981\n")
        self.fake("admit", "admitted\n")

    def candidate(self, text):
        (self.root / "candidate/program.flat.hex").write_text(text)

    def fake_uplc(self, builtins):
        """A uplc that answers both of verify's runs."""
        out, used = report(builtins)
        self.fake("tally", out)
        self.fake("uplc", budget(MAX_CPU - used[0], MAX_MEM - used[1]))
        script = self.bin / "uplc.sh"
        script.write_text(
            f"case \" $* \" in *' --tallying '*) exec '{self.bin}/tally' ;; esac\n" + script.read_text()
        )

    def command(self, script):
        """As cb runs it: from the challenge's directory. The fakes are first on PATH, valgrind too."""
        path = f"{self.bin}:{os.environ['PATH']}"
        return dict(args=[f"./{script}/run"], cwd=self.root, env={"PATH": path, "TMPDIR": str(self.dir)})

    def run_script(self, script):
        """Its exit code, the one JSON object on its stdout, and its stderr."""
        r = subprocess.run(**self.command(script), capture_output=True, text=True, timeout=30)
        self.assertEqual(r.stdout.count("\n"), 1, r)
        return r.returncode, json.loads(r.stdout), r.stderr

    def assert_nothing_left(self):
        left = [p.name for p in self.dir.iterdir() if p.name.startswith(("pv4", "tmp", "uplc"))]
        self.assertEqual(left, [])

    def assert_a_kill_reaches_uplc(self, script):
        self.fake("uplc", then=f"echo $$ >'{self.dir}/pid'; exec /bin/sleep 20")
        proc = subprocess.Popen(**self.command(script), stdout=subprocess.PIPE)
        pid, deadline = "", time.monotonic() + 10
        while not pid and time.monotonic() < deadline:
            time.sleep(0.02)
            pid = (self.dir / "pid").read_text() if (self.dir / "pid").exists() else ""
        proc.send_signal(signal.SIGTERM)
        out, _ = proc.communicate(timeout=10)
        self.assertEqual((proc.returncode, out), (143, b""))
        with self.assertRaises(ProcessLookupError):
            os.kill(int(pid), 0)


class VerifierRun(RunScript):
    def verify(self):
        code, verdict, _ = self.run_script("verifier")
        return code, verdict

    def test_passes(self):
        self.fake_uplc({"Policies": (99_000_000, 5)})
        code, verdict = self.verify()
        self.assertEqual((code, verdict["ok"]), (0, True), verdict)
        self.assertRegex(verdict["detail"], r"99100100 ExCPU.* 99\.9%")
        self.assertEqual(list(verdict), ["ok", "detail"])
        self.assert_nothing_left()

    def test_candidate_fails(self):
        self.fake_uplc({"Policies": (99_000_000, 5), "UnionValue": (1, 1)})
        code, verdict = self.verify()
        self.assertEqual((code, verdict["ok"], "infra" in verdict), (1, False, False))
        self.assertRegex(verdict["detail"], "unionValue.*" + NOT_IN_PUBLIC + r"\Z")

    def test_not_admitted_is_never_run(self):
        self.fake("admit", "refused: x\n", code=1)
        self.fake("uplc", then=f"echo ran >'{self.dir}/ran'")
        self.assertEqual(self.verify()[0], 1)
        self.assertFalse((self.dir / "ran").exists())

    def test_the_binaries_get_the_programs_bytes(self):
        self.fake_uplc({"Policies": (99_000_000, 5)})
        self.fake("admit", "admitted\n", then=f"/bin/cat \"$1\" >'{self.dir}/seen'")
        self.assertEqual(self.verify()[0], 0)
        self.assertEqual((self.dir / "seen").read_bytes(), UNIT_SCRIPT)

    def test_bad_hex_needs_no_binaries(self):
        for path in list(self.bin.iterdir()):
            path.unlink()
        self.candidate("010")
        self.assertEqual(self.verify()[0], 1)

    def test_infra(self):
        (self.bin / "admit").unlink()
        code, verdict = self.verify()
        self.assertEqual((code, verdict["ok"], verdict["infra"]), (2, False, True))
        self.assertIn("setup.sh", verdict["detail"])

    def test_a_judge_that_prints_nothing_is_infra(self):
        for body in ("raise SystemExit(0)", "raise SystemExit(1)", "syntax error", "raise SystemExit(3)"):
            (self.root / "judge/judge.py").write_text(body)
            code, verdict = self.verify()
            self.assertEqual((code, verdict["ok"], verdict["infra"]), (2, False, True), body)

    def test_a_judge_killed_by_a_signal(self):
        (self.root / "judge/judge.py").write_text("import os\nos.kill(os.getpid(), 9)")
        code, verdict = self.verify()
        # The candidate never runs inside judge.py, so what kills it is not the candidate's doing.
        self.assertEqual((code, verdict["ok"], verdict["infra"]), (2, False, True))
        self.assertIn("killed by signal 9", verdict["detail"])

    def test_a_kill_reaches_uplc(self):
        self.assert_a_kill_reaches_uplc("verifier")


needs_binaries = unittest.skipUnless(REAL, "judge/bin has no uplc and admit (./setup.sh, on Linux)")


class Scripts(Scratch):
    """Tests that write scripts and run them with the real binaries."""

    ONES = " ".join(["1,"] * 1023 + ["1"])
    # One call that costs far more than the steps around it.
    INDEX = f"[(force (builtin multiIndexArray)) (con (array integer) [{ONES}]) (con (list integer) [{ONES}])]"

    def program(self, *calls, result="(con unit ())"):
        """A version 1.1.0 script that makes the calls and returns the result, as a file."""
        term = result
        for call in calls:
            term = f"[(lam x {term}) {call}]"
        return self.convert(term)

    def convert(self, term):
        """The term as a version 1.1.0 script in a file."""
        source = self.dir / "program.uplc"
        source.write_text(f"(program 1.1.0 {term})")
        subprocess.run([judge.BIN / "uplc", "convert", "--if", "textual", "--of", "flat", "-i", source, "-o", self.flat],
                       check=True, env={}, timeout=30)
        return self.flat


@needs_binaries
class RealBinaries(Scripts):
    def share(self, path):
        admit(path)
        used = evaluate(path)
        return check_new_builtins(tally(path, used), used[0])

    def test_a_script_of_a_new_builtin_passes(self):
        self.assertGreater(self.share(self.program(self.INDEX)), 0.95)

    def test_the_tally_names_every_builtin_of_the_two_lists(self):
        one, ones = "(con integer 1)", "(con (list integer) [1])"
        value, policies = "(con value [(#00, [(#00, 1)])])", "(con (list bytestring) [#00])"
        calls = [f"[(builtin {name}) {one} {one}]" for name in (
            "addInteger", "subtractInteger", "equalsInteger", "lessThanInteger", "lessThanEqualsInteger")]
        calls += [f"[(force (builtin {name})) {ones}]" for name in ("headList", "tailList", "nullList")]
        calls += [
            f"[(force (builtin ifThenElse)) (con bool True) {one} {one}]",
            f"[(force (force (builtin chooseList))) {ones} {one} {one}]",
            f"[(force (builtin mkCons)) {one} {ones}]",
            f"[(builtin policies) {value}]",
            f"[(builtin assetCount) {value}]",
            f"[(builtin keepPolicies) {policies} {value}]",
            f"[(builtin dropPolicies) {policies} {value}]",
            "[(force (builtin multiIndexArray)) (con (array integer) [1]) (con (list integer) [0])]",
        ]
        path = self.program(*calls)
        self.assertEqual(set(tally(path, evaluate(path))), judge.NEW_BUILTINS | judge.HELPER_BUILTINS)

    def test_a_live_builtin_among_them_is_refused(self):
        with self.assertRaisesRegex(Reject, "blake2b_256"):
            self.share(self.program(self.INDEX, "[(builtin blake2b_256) (con bytestring #00)]"))

    def test_steps_alone_are_refused(self):
        with self.assertRaisesRegex(Reject, r" 0\.0% of its ExCPU"):
            self.share(self.program())

    def test_not_admitted_is_refused(self):
        self.flat.write_bytes(TYPE_HEADER_OVER_LIMIT)
        with self.assertRaisesRegex(Reject, "maximum type header size of 32"):
            admit(self.flat)
        self.assertEqual(evaluate(self.flat), (64_100, 500))

    def test_16_kilobytes_after_the_program_are_refused(self):
        self.flat.write_bytes(UNIT_SCRIPT + b"\xff" * (judge.MAX_BYTES - len(UNIT_SCRIPT)))
        with self.assertRaises(Reject):
            admit(self.flat)

    def test_the_binaries_take_a_longer_version(self):
        # Why read_flat must refuse it.
        self.flat.write_bytes(bytes.fromhex("8100810080004981"))
        admit(self.flat)
        self.assertEqual(evaluate(self.flat), (16_100, 200))

    def test_a_loop_is_over_budget(self):
        omega = "(lam x [x x])"
        with self.assertRaisesRegex(Reject, "over budget"):
            evaluate(self.program(result=f"[{omega} {omega}]"))

    def test_an_error_is_refused(self):
        with self.assertRaisesRegex(Reject, "fails: An error has occurred"):
            evaluate(self.program(result="(error)"))

    def test_a_free_variable_is_refused(self):
        self.flat.write_bytes(flat("0000" + "00000001"))
        admit(self.flat)
        with self.assertRaisesRegex(Reject, "FreeIndex"):
            evaluate(self.flat)

    def test_other_results_are_refused(self):
        forged = json.dumps(budget(1, 1))
        for result in ("(con integer 1)", "(constr 0)", "(delay (con unit ()))", f"(con string {forged})"):
            with self.assertRaisesRegex(Reject, r"must return \(con unit \(\)\)") as refusal:
                evaluate(self.program(result=result))
            self.assertRegex(str(refusal.exception), r"\A[ -~]{1,500}\Z")

    def test_a_result_with_no_end_is_a_wrong_result(self):
        self.flat.write_bytes(flat("0001" * 32_000 + UNIT))  # uplc indents each delay by two more
        admit(self.flat)
        with self.assertRaisesRegex(Reject, "must return"):
            evaluate(self.flat)

    def test_traces_are_not_printed(self):
        forged, _ = report({"Policies": (100_000_000, 1)})
        path = self.program(f"[(force (builtin trace)) (con string {json.dumps(forged, ensure_ascii=False)}) (con unit ())]"
                            .replace("\N{GREEK SMALL LETTER MU}", "u"))
        self.assertEqual(list(tally(path, evaluate(path))), ["trace"])

    def test_the_builtins_names_are_uplcs(self):
        r = subprocess.run([judge.BIN / "uplc", "print-builtin-signatures"], env={"LC_ALL": "C.UTF-8"},
                           capture_output=True, check=True, timeout=30)
        self.assertLessEqual(judge.NEW_BUILTINS | judge.HELPER_BUILTINS, set(r.stdout.decode().replace(":", " ").split()))

    def test_the_cost_model_is_uplcs(self):
        def parameters(prefix, node):
            if not isinstance(node, dict):
                return {prefix: node}
            return {k: v for key, value in node.items() if key != "type"
                    for k, v in parameters(f"{prefix}-{key}" if prefix else key, value).items()}

        r = subprocess.run([judge.BIN / "uplc", "dump-cost-model", "--builtin-semantics-variant", "G"], env={},
                           capture_output=True, check=True, timeout=30)
        ours = {}
        for name in ("builtinCostModelE.json", "cekMachineCostsE.json"):
            ours.update(parameters("", json.loads((COST_MODEL / name).read_text())))
        self.assertEqual(ours, json.loads(r.stdout))


if __name__ == "__main__":
    unittest.main()
