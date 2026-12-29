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
from judge import Infra, Reject, callgrind, control, cost, est_cycles, parse_callgrind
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


class EstimatedCycles(unittest.TestCase):
    """ExCPU spent on anything but the new builtins counts against the score."""

    def test_the_run_less_the_decoding(self):
        self.assertEqual(est_cycles(events(9_000, d1mw=2), events(1_000), ex_cpu=700, new_cpu=700), 8_020)

    def test_a_cycle_less_for_every_8_other_ex_cpu(self):
        for other, charge in ((7, 0), (8, 1), (15, 1), (16, 2), (123_456_789, 15_432_098)):
            score = est_cycles(events(10**9), events(0), ex_cpu=10**10, new_cpu=10**10 - other)
            self.assertEqual(score, 10**9 - charge)
            self.assertIsInstance(score, int)

    def test_it_can_be_negative(self):
        self.assertEqual(est_cycles(events(5), events(5), ex_cpu=80, new_cpu=0), -10)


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
        self.fake_valgrind(events(50_123_456, d1mw=2_010, dlmw=3), events(10_000_000, d1mw=10, dlmw=1))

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
        code, verdict, err = self.score()
        self.assertEqual((code, list(verdict)), (0, ["metrics"]), verdict)
        self.assertEqual(err, "judge.py: before rounding, est_cycles 40130944, instructions 40123456\n")
        metrics = verdict["metrics"]
        self.assertEqual(metrics, {
            # 40,123,456 + 10 * 2,000 - 100,100 // 8, since 100,100 of the ExCPU is not policies'
            "est_cycles": 40_130_000, "instructions": 40_120_000, "ex_cpu": 99_100_100, "ex_mem": 805,
            "script_bytes": 5, "new_builtin_share": 0.999,
        })
        self.assertIsInstance(metrics["est_cycles"], int)
        self.assert_nothing_left()

    def test_a_few_cycles_more_or_less_are_the_same_metrics(self):
        metrics = self.score()[1]["metrics"]
        self.fake_valgrind(events(50_123_460, d1mw=2_012), events(10_000_004, d1mw=8))
        self.assertEqual(self.score()[1]["metrics"], metrics)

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

    def test_a_score_of_0_or_less_is_a_refusal(self):
        charge = 100_100 // 8
        for run, shown in ((charge + 5_000, 0), (charge, 0), (0, -10_000)):
            self.fake_valgrind(events(5_000 + run), events(5_000))
            self.assertNotIn("privately", self.assert_refused(rf"est_cycles is {shown} .*above 0"))
        self.fake_valgrind(events(5_000 + charge + 5_001), events(5_000))
        self.assertEqual(self.score()[1]["metrics"]["est_cycles"], 10_000)

    def test_infra(self):
        (self.bin / "uplc").unlink()
        self.assert_infra(r"setup\.sh")

    def test_a_judge_that_prints_nothing_is_infra(self):
        for body in ("raise SystemExit(0)", "raise SystemExit(1)", "syntax error", "raise SystemExit(3)"):
            (self.root / "judge/judge.py").write_text(body)
            self.assert_infra("gave no verdict")

    def test_a_judge_killed_by_a_signal(self):
        (self.root / "judge/judge.py").write_text("import os\nos.kill(os.getpid(), 9)")
        self.assert_infra("killed by signal 9")

    def test_a_kill_reaches_uplc(self):
        self.assert_a_kill_reaches_uplc("bench")


@needs_binaries
class RealCallgrind(Scripts):
    CALL = "[(force (builtin multiIndexArray)) a i]"
    INTEGERS = "(con (array integer) [" + ", ".join(str(i % 64) for i in range(1024)) + "])"
    UNITS = "(con (array unit) [" + ", ".join(["()"] * 1024) + "])"
    INDICES = ", ".join(str(i * 389 % 1024) for i in range(1024))

    def loop(self, array=INTEGERS, rounds=82, others=()):
        """Rounds of eight calls and of the others. 82 use 9.99 billion ExCPU."""
        body = "[f f [(builtin subtractInteger) n (con integer 1)]]"
        for call in (self.CALL,) * 8 + tuple(others):
            body = f"[(lam w {body}) {call}]"
        loop = (f"(lam f (lam n (force [(force (builtin ifThenElse)) [(builtin equalsInteger) n (con integer 0)] "
                f"(delay (con unit ())) (delay {body})])))")
        return (f"[(lam a (lam i [(lam f [f f (con integer {rounds})]) {loop}])) "
                f"{array} (con (list integer) [{self.INDICES}])]")

    def net_cost(self, term):
        """The script's cost less its control's."""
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
        alone = self.net_cost(self.loop())
        self.assertGreater(alone, 100_000_000)
        units = ", ".join(["()"] * 100_000)
        for kind in ("array", "list"):
            padded = self.net_cost(f"[(lam d {self.loop()}) (con ({kind} unit) [{units}])]")
            self.assertAlmostEqual(padded / alone, 1, delta=0.005, msg=kind)

    def test_writing_new_memory_is_not_a_way_to_score(self):
        # Three of the rounds make way for sums of 13 kB integers: fewer instructions, no more time, and
        # with write misses of the last level at 100 cycles, 3% more score.
        script = self.loop(self.UNITS, 79, ["[(builtin addInteger) z z]"] * 5)
        script = f"[(lam z {script}) (con integer {'9' * 28_200})]"
        path = self.convert(script)
        judge.admit(path)
        used = judge.evaluate(path)
        judge.check_new_builtins(judge.tally(path, used), used[0])
        self.assertLessEqual(path.stat().st_size, judge.MAX_BYTES)
        self.assertLess(self.net_cost(script) / self.net_cost(self.loop(self.UNITS)), 1.02)

    def test_two_runs_count_the_same_but_for_a_few_cycles(self):
        path = self.program(self.INDEX)
        self.assertAlmostEqual(cost(callgrind(path)), cost(callgrind(path)), delta=1_000)

    def test_callgrind_timeout_is_a_refusal(self):
        path = self.convert(self.loop())
        with mock.patch.object(judge, "CALLGRIND_SECONDS", 0.5):
            with self.assertRaisesRegex(Reject, re.escape(PRIVATE)):
                callgrind(path)

    def test_a_script_that_only_returns_is_not_worth_its_control(self):
        self.assertLess(self.net_cost("(con unit ())"), 0)
        self.assertEqual(self.flat.read_bytes(), UNIT_SCRIPT)


if __name__ == "__main__":
    unittest.main()
