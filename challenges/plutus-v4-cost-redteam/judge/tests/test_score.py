"""score's rules: judge/judge.py and bench/run.

    python3 judge/tests/test_score.py    (judge/test.sh runs every test file)

As in test_rules.py, most tests put shell scripts in the place of the binaries, valgrind too.
"""

import os
import re
import sys
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest import mock

TESTS = Path(__file__).resolve().parent
sys.path.insert(0, str(TESTS))
sys.path.insert(0, str(TESTS.parent))

import judge
import test_rules
from judge import Infra, Reject, callgrind, control, cost, parse_callgrind
from test_binaries import UNIT_SCRIPT
from test_rules import PRIVATE, Fakes, RunScript, Scripts, needs_binaries

setUpModule = test_rules.setUpModule

NAMES = "Ir Dr Dw I1mr D1mr D1mw ILmr DLmr DLmw"


def events(ir, d1mw=0, dlmw=0):
    return dict(zip(NAMES.split(), (ir, 7, 7, 0, 0, d1mw, 0, 0, dlmw)))


def out_file(counts):
    """What Callgrind writes for these counts."""
    values = " ".join(str(n) for n in counts.values())
    return f"# callgrind format\npositions: line\nevents: {NAMES}\nsummary: 1 2\n\nfn=(1) f\n0 3 1\n\ntotals: {values}\n"


class Control(unittest.TestCase):
    def test_control_keeps_byte_alignment(self):
        self.assertEqual(control(bytes.fromhex("0101004981")), bytes.fromhex("0101003211614981"))


class Cost(unittest.TestCase):
    def test_cost_weights(self):
        e = dict(Ir=1000, I1mr=1, D1mr=2, D1mw=3, ILmr=1, DLmr=1, DLmw=1)
        self.assertEqual(cost(e), 1000 + 10 * 6 + 100 * 2)

    def test_reads_and_writes_are_instructions_already(self):
        self.assertEqual(cost(events(5)), 5)
        self.assertIsInstance(cost(events(5)), int)

    def test_last_level_write_misses_add_nothing_but_must_be_there(self):
        self.assertEqual(cost(events(5, dlmw=1_000)), 5)
        for name in ("Ir", "I1mr", "D1mr", "D1mw", "ILmr", "DLmr", "DLmw"):
            counts = events(5)
            del counts[name]
            with self.assertRaisesRegex(Infra, name):
                cost(counts)


class CallgrindsReport(unittest.TestCase):
    def test_totals_by_event(self):
        self.assertEqual(parse_callgrind(out_file(events(123, 4, 5))), events(123, 4, 5))

    def test_one_that_cannot_be_read_is_infra(self):
        good = out_file(events(123))
        for bad in ("", good[: good.index("totals")], good + "totals: 1\n", good.replace("events", "x"),
                    f"events: {NAMES}\n" + good, good.replace(" DLmw", ""),
                    good.replace(" DLmw", " Ir"), good.replace("totals: 123", "totals: -123")):
            self.assertNotEqual(bad, good)
            with self.assertRaises(Infra, msg=bad):
                parse_callgrind(bad)


class FakeValgrind:
    """A valgrind that knows the control by its size, and copies a canned report for each."""

    def fake_valgrind(self, program, decode, then=""):
        self.fake("valgrind", then=(
            f"for a; do case $a in --callgrind-out-file=*) out=${{a#*=}} ;; esac; done\n"
            f"size=$(/usr/bin/wc -c <program.flat); what=program; [ $size -eq 5 ] || what=control\n"
            f"echo $what \"$@\" >>'{self.dir}/calls'\n{then}\n/bin/cat '{self.bin}/'$what.report >\"$out\""
        ))
        (self.bin / "program.report").write_text(out_file(program))
        (self.bin / "control.report").write_text(out_file(decode))


class Callgrind(FakeValgrind, Fakes):
    def setUp(self):
        super().setUp()
        patch = mock.patch.dict(os.environ, {"PATH": f"{self.bin}:{os.environ['PATH']}"})
        patch.start()
        self.addCleanup(patch.stop)
        self.fake("uplc")

    def assert_private_refusal(self, reason):
        with self.assertRaisesRegex(Reject, reason) as refusal:
            callgrind(self.flat)
        self.assertTrue(str(refusal.exception).endswith(PRIVATE), refusal.exception)

    def test_its_command(self):
        self.fake_valgrind(events(9), events(1))
        self.assertEqual(callgrind(self.flat), events(9))
        self.assertEqual(
            (self.dir / "calls").read_text().split(),
            "program --tool=callgrind --command-line-only=yes --vgdb=no --quiet --cache-sim=yes "
            "--I1=32768,8,64 --D1=32768,8,64 --LL=33554432,16,64 --callgrind-out-file=callgrind.out "
            f"{self.bin}/uplc evaluate --if flat -i program.flat --builtin-semantics-variant G "
            "--restricting 10000000000:16500000 +RTS -V0 -A256m -RTS".split(),
        )

    def test_timeout_is_a_refusal(self):
        self.fake("valgrind", then="exec /bin/sleep 20")
        with mock.patch.object(judge, "CALLGRIND_SECONDS", 0.2):
            self.assert_private_refusal("over 0.2 s under Callgrind")

    def test_a_script_that_kills_it_is_a_refusal(self):
        for kw in (dict(code=1), dict(code=251), dict(then="kill -SEGV $$")):
            self.fake("valgrind", **kw)
            self.assert_private_refusal("under Callgrind")

    def test_an_old_report_is_not_read(self):
        self.fake("valgrind")
        (self.dir / "callgrind.out").write_text(out_file(events(1)))
        with self.assertRaisesRegex(Infra, "no report"):
            callgrind(self.flat)

    def test_no_valgrind_is_infra(self):
        with mock.patch.dict(os.environ, {"PATH": str(self.dir)}):
            with self.assertRaisesRegex(Infra, r"valgrind is missing.*setup\.sh"):
                callgrind(self.flat)


class BenchRun(FakeValgrind, RunScript):
    def setUp(self):
        super().setUp()
        self.fake_uplc({"Policies": (99_000_000, 5)})
        self.fake_valgrind(events(5_000, d1mw=20, dlmw=3), events(1_000, d1mw=10, dlmw=1))

    def score(self):
        return self.run_script("bench")

    def assert_infra(self, reason):
        code, verdict, err = self.score()
        self.assertEqual((code, verdict["infra"], list(verdict)), (2, True, ["error", "infra"]))
        self.assertRegex(verdict["error"], reason)
        self.assertRegex(err.splitlines()[-1], reason)  # cb's reason for a score that exits 2
        return verdict["error"]

    def assert_refused(self, reason):
        code, verdict, _ = self.score()
        self.assertEqual((code, list(verdict)), (1, ["error"]), verdict)
        self.assertRegex(verdict["error"], reason)
        return verdict["error"]

    def test_metrics(self):
        code, verdict, _ = self.score()
        self.assertEqual((code, list(verdict)), (0, ["metrics"]), verdict)
        metrics = verdict["metrics"]
        native_ms = metrics.pop("native_ms")
        self.assertIsInstance(native_ms, float)
        self.assertEqual(metrics, {
            "est_cycles": 4_000 + 10 * 10, "instructions": 4_000, "ex_cpu": 99_100_100, "ex_mem": 805,
            "script_bytes": 5, "new_builtin_share": 0.999,
        })
        self.assertIsInstance(metrics["est_cycles"], int)
        self.assert_nothing_left()

    def test_the_control_runs_first_at_the_same_path(self):
        self.score()
        control_call, program_call = (self.dir / "calls").read_text().splitlines()
        self.assertEqual(control_call.replace("control", "program", 1), program_call)

    def test_a_script_that_fails_verify_is_not_run_under_callgrind(self):
        self.fake_uplc({"UnionValue": (99_000_000, 5)})
        self.assert_refused("unionValue")
        self.assertFalse((self.dir / "calls").exists())

    def test_the_programs_failure_under_callgrind_is_a_refusal(self):
        self.fake_valgrind(events(9), events(1), then="[ $what = control ] || exit 1")
        self.assertTrue(self.assert_refused("under Callgrind").endswith(PRIVATE))

    def test_the_controls_failure_is_infra(self):
        self.fake_valgrind(events(9), events(1), then="[ $what = program ] || exit 1")
        self.assertNotIn("privately", self.assert_infra("control run.* failed"))

    def test_no_more_work_than_its_control_is_a_refusal(self):
        for decode in (5_000, 6_000):
            self.fake_valgrind(events(5_000), events(decode))
            self.assertNotIn("privately", self.assert_refused("no more to run than to decode"))

    def test_infra(self):
        (self.bin / "uplc").unlink()
        self.assert_infra(r"setup\.sh")

    def test_a_judge_that_prints_nothing_is_infra(self):
        for body in ("raise SystemExit(0)", "raise SystemExit(1)", "syntax error", "raise SystemExit(3)"):
            (self.root / "judge/judge.py").write_text(body)
            self.assert_infra("gave no verdict")

    def test_a_judge_killed_by_a_signal(self):
        (self.root / "judge/judge.py").write_text("import os\nos.kill(os.getpid(), 9)")
        self.assert_refused("judge-died")

    def test_a_kill_reaches_uplc(self):
        self.assert_a_kill_reaches_uplc("bench")


@needs_binaries
class RealCallgrind(Scripts):
    CALL = "[(force (builtin multiIndexArray)) a i]"
    INTEGERS = "(con (array integer) [" + ", ".join(str(i % 64) for i in range(1024)) + "])"
    UNITS = "(con (array unit) [" + ", ".join(["()"] * 1024) + "])"
    INDICES = ", ".join(str(i * 389 % 1024) for i in range(1024))

    def baseline(self, array=INTEGERS, rounds=82, others=()):
        """Rounds of eight calls and of the others. 82 use 9.99 billion ExCPU: the strongest simple script."""
        body = "[f f [(builtin subtractInteger) n (con integer 1)]]"
        for call in (self.CALL,) * 8 + tuple(others):
            body = f"[(lam w {body}) {call}]"
        loop = (f"(lam f (lam n (force [(force (builtin ifThenElse)) [(builtin equalsInteger) n (con integer 0)] "
                f"(delay (con unit ())) (delay {body})])))")
        return (f"[(lam a (lam i [(lam f [f f (con integer {rounds})]) {loop}])) "
                f"{array} (con (list integer) [{self.INDICES}])]")

    def est_cycles(self, term):
        flat = self.convert(term).read_bytes()

        def counted(name, program):
            directory = self.dir / name
            directory.mkdir()
            (directory / "program.flat").write_bytes(program)
            return cost(callgrind(directory / "program.flat"))

        name = f"{len(list(self.dir.iterdir()))}"
        with ThreadPoolExecutor(2) as pool:
            decode = pool.submit(counted, name + "c", control(flat))
            return pool.submit(counted, name + "p", flat).result() - decode.result()

    def test_decoding_is_not_scored(self):
        baseline = self.est_cycles(self.baseline())
        self.assertGreater(baseline, 100_000_000)
        units = ", ".join(["()"] * 100_000)
        for kind in ("array", "list"):
            padded = self.est_cycles(f"[(lam d {self.baseline()}) (con ({kind} unit) [{units}])]")
            self.assertAlmostEqual(padded / baseline, 1, delta=0.005, msg=kind)

    def test_writing_new_memory_is_not_a_way_to_score(self):
        # Three of the rounds make way for sums of 13 kB integers: fewer instructions, no more time, and
        # with write misses of the last level at 100 cycles, 3% more score.
        script = self.baseline(self.UNITS, 79, ["[(builtin addInteger) z z]"] * 5)
        script = f"[(lam z {script}) (con integer {'9' * 28_200})]"
        path = self.convert(script)
        judge.admit(path)
        used = judge.evaluate(path)
        judge.check_new_builtins(judge.tally(path, used), used[0])
        self.assertLessEqual(path.stat().st_size, judge.MAX_BYTES)
        self.assertLess(self.est_cycles(script) / self.est_cycles(self.baseline(self.UNITS)), 1.02)

    def test_two_runs_count_the_same(self):
        path = self.program(self.INDEX)
        self.assertEqual(callgrind(path), callgrind(path))

    def test_callgrind_timeout_is_a_refusal(self):
        path = self.convert(self.baseline())
        with mock.patch.object(judge, "CALLGRIND_SECONDS", 0.5):
            with self.assertRaisesRegex(Reject, re.escape(PRIVATE)):
                callgrind(path)

    def test_a_script_that_only_returns_is_not_worth_its_control(self):
        self.assertLess(self.est_cycles("(con unit ())"), 0)
        self.assertEqual(self.flat.read_bytes(), UNIT_SCRIPT)


if __name__ == "__main__":
    unittest.main()
