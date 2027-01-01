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
from judge import Infra, Reject, callgrind, collections, cost, est_cycles, parse_callgrind, parse_collections
from test_binaries import CON, UNI_APPLY, UNI_ARRAY, UNI_INTEGER, UNIT_SCRIPT, type_bits
from test_rules import NOT_IN_PUBLIC, PRIVATE, Fakes, RunScript, Scripts, needs_binaries

setUpModule = test_rules.setUpModule

NAMES = "Ir Dr Dw I1mr D1mr D1mw ILmr DLmr DLmw"


def events(ir, d1mw=0, dlmw=0):
    return dict(zip(NAMES.split(), (ir, 7, 7, 0, 0, d1mw, 0, 0, dlmw)))


def out_file(counts):
    """What Callgrind writes for these counts."""
    values = " ".join(str(n) for n in counts.values())
    return f"# callgrind format\npositions: line\nevents: {NAMES}\nsummary: 1 2\n\nfn=(1) f\n0 3 1\n\ntotals: {values}\n"


def gc_report(collections):
    """The part that matters of what GHC writes for -t --machine-readable."""
    return f' [("bytes allocated", "39194720")\n ,("num_GCs", "{collections}")\n ,("major_gcs", "1")\n ]\n'


# What uplc prints for a script that has no budget.
NO_BUDGET_OUT = "CPU budget:    -100\nMemory budget: -100\n"
NO_BUDGET_ERR = ("An error has occurred:\nThe machine terminated part way through evaluation due to overspending the budget.\n"
                 "The budget when the machine terminated was:\n({cpu: -100\n| mem: -100})\n")


class Cost(unittest.TestCase):
    def test_cost_weights(self):
        e = dict(Ir=1000, I1mr=1, D1mr=2, D1mw=3, ILmr=1, DLmr=1, DLmw=1)
        self.assertEqual(cost(e), 1000 + 10 * 6)

    def test_reads_and_writes_are_instructions_already(self):
        self.assertEqual(cost(events(5)), 5)
        self.assertIsInstance(cost(events(5)), int)

    def test_misses_of_the_last_level_add_nothing(self):
        # Those are the first touches of memory, and which of them come before the script's part depends
        # on where its data lies.
        self.assertEqual(cost({**events(5), "ILmr": 1_000, "DLmr": 1_000, "DLmw": 1_000}), 5)

    def test_a_count_that_is_missing_is_infra(self):
        for name in ("Ir", "I1mr", "D1mr", "D1mw"):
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


class GarbageCollectionsReport(unittest.TestCase):
    def test_the_collection_at_exit_does_not_count(self):
        self.assertEqual(parse_collections(gc_report(1)), 0)
        self.assertEqual(parse_collections(gc_report(3)), 2)

    def test_one_that_cannot_be_read_is_infra(self):
        good = gc_report(1)
        for bad in ("", good.replace("num_GCs", "x"), good + good, gc_report(0), gc_report(""), gc_report("-1"), gc_report("1.0")):
            with self.assertRaisesRegex(Infra, "garbage collections", msg=bad):
                parse_collections(bad)


# How the fakes tell the control from the script: by its budget. The control ends as uplc's does.
WHAT = "what=program; case \" $* \" in *' 00000000000:00000000 '*) what=control ;; esac\n"
END = f"[ $what = program ] || {{ printf '{NO_BUDGET_OUT}'; printf '%s' \"{NO_BUDGET_ERR}\" >&2; exit 1; }}\n"


class FakeValgrind:
    """A valgrind that knows the control by its budget, and copies a canned report for each."""

    def fake_valgrind(self, program, decode, then=""):
        self.fake("valgrind", then=(
            f"for a; do case $a in --callgrind-out-file=*) out=${{a#*=}} ;; esac; done\n"
            f"{WHAT}echo $what \"$@\" >>'{self.dir}/calls'\n{then}\n/bin/cat '{self.bin}/'$what.report >\"$out\"\n{END}"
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
            "program --tool=callgrind --command-line-only=yes --vgdb=no --quiet --log-file=valgrind.log --cache-sim=yes "
            "--I1=32768,512,64 --D1=32768,512,64 --LL=33554432,16,64 --callgrind-out-file=callgrind.out "
            f"{self.bin}/uplc evaluate --if flat -i program.flat --builtin-semantics-variant G "
            "--restricting 10000000000:16500000 +RTS -V0 -A1g -RTS".split(),
        )

    def test_the_controls_command_differs_only_in_the_budget_and_not_in_its_length(self):
        self.fake_valgrind(events(9), events(1))
        callgrind(self.flat)
        self.assertEqual(callgrind(self.flat, control=True), events(1))
        program, decode = (self.dir / "calls").read_text().splitlines()
        self.assertEqual(decode, program.replace("program", "control", 1).replace("10000000000:16500000", "00000000000:00000000"))

    def test_valgrinds_own_messages_are_not_taken_for_uplcs(self):
        # --quiet does not stop all of its warnings.
        warn = "case \" $* \" in *' --log-file='*) ;; *) echo '--1-- warning: a cache' >&2 ;; esac"
        self.fake_valgrind(events(9), events(1), then=warn)
        self.assertEqual(callgrind(self.flat, control=True), events(1))

    def test_a_control_that_ends_any_other_way_is_a_refusal(self):
        # score makes the judge's failure of it.
        for kw in (dict(), dict(code=1), dict(code=1, out=NO_BUDGET_OUT, err="An error has occurred:\nother\n"),
                   dict(code=1, out="(con unit ())\n" + NO_BUDGET_OUT, err=NO_BUDGET_ERR), dict(out=NO_BUDGET_OUT, err=NO_BUDGET_ERR)):
            self.fake("valgrind", then="", **kw)
            with self.assertRaises(Reject, msg=kw):
                callgrind(self.flat, control=True)

    def test_the_caches_that_count_have_no_sets(self):
        # With sets, where data lies would decide what is evicted.
        for cache in ("I1", "D1"):
            size, ways, line = next(
                map(int, option.split("=")[1].split(",")) for option in judge.CALLGRIND if option.startswith(f"--{cache}="))
            self.assertEqual((size, line), (ways * line, 64), cache)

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


class Collections(Fakes):
    """The evaluator's own count of its garbage collections, in a run as Callgrind counts it."""

    def test_its_command(self):
        # What it prints does not matter: a script chooses some of that.
        self.fake("uplc", out=gc_report(7), err=gc_report(7),
                  then=f"echo \"$@\" >'{self.dir}/calls'\n/bin/cat '{self.bin}/gc' >gc.out")
        (self.bin / "gc").write_text(gc_report(3))
        self.assertEqual(collections(self.flat), 2)
        self.assertEqual(
            (self.dir / "calls").read_text().split(),
            "evaluate --if flat -i program.flat --builtin-semantics-variant G --restricting 10000000000:16500000 "
            "+RTS -V0 -A1g -tgc.out --machine-readable -RTS".split(),
        )

    def test_a_missing_report_is_infra_and_an_old_one_is_not_read(self):
        self.fake("uplc", out=gc_report(1))
        (self.dir / "gc.out").write_text(gc_report(1))
        with self.assertRaisesRegex(Infra, "no report of its garbage collections"):
            collections(self.flat)

    def test_an_unreadable_report_is_infra(self):
        self.fake("uplc", then="echo >gc.out")
        with self.assertRaisesRegex(Infra, "cannot read"):
            collections(self.flat)

    def test_a_script_that_kills_uplc_or_runs_on_is_a_refusal(self):
        for kw in (dict(code=251), dict(then="kill -SEGV $$"), dict(then="exec /bin/sleep 20")):
            self.fake("uplc", **kw)
            with mock.patch.object(judge, "COLLECTIONS_SECONDS", 0.5):
                with self.assertRaisesRegex(Reject, re.escape(PRIVATE)):
                    collections(self.flat)

    def test_another_failure_is_infra(self):
        self.fake("uplc", err="no such option", code=1)
        with self.assertRaisesRegex(Infra, "no such option"):
            collections(self.flat)


class BenchRun(FakeValgrind, RunScript):
    def setUp(self):
        super().setUp()
        self.fake_uplc({"Policies": (99_000_000, 5)})
        uplc = self.bin / "uplc.sh"
        uplc.write_text(f"case \" $* \" in *' --machine-readable '*) {WHAT}/bin/cat '{self.bin}/'$what.gc >gc.out; {END} exit 0 ;; esac\n"
                        + uplc.read_text())
        self.fake_collections(program=1, decode=1)
        self.fake_valgrind(events(50_123_456, d1mw=2_010, dlmw=3), events(10_000_000, d1mw=10, dlmw=1))

    def fake_collections(self, program, decode):
        (self.bin / "program.gc").write_text(gc_report(program))
        (self.bin / "control.gc").write_text(gc_report(decode))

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
        self.assertEqual(
            err,
            "judge.py: control: 10000100 cycles, 0 garbage collections\n"
            "judge.py: script: 0 garbage collections\n"
            "judge.py: before rounding, est_cycles 40130944, instructions 40123456\n",
        )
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
        self.assertEqual(control_call.replace("control", "program", 1).replace("00000000000:00000000", "10000000000:16500000"), program_call)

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

    def test_a_control_that_runs_out_of_time_is_a_refusal(self):
        judge_py = self.root / "judge/judge.py"
        judge_py.write_text(judge_py.read_text().replace("\nCALLGRIND_SECONDS = 300\n", "\nCALLGRIND_SECONDS = 0.5\n"))
        self.fake_valgrind(events(9), events(1), then="[ $what = program ] || exec /bin/sleep 20")
        self.assertNotIn("privately", self.assert_refused("cheaper to decode"))
        self.fake_valgrind(events(9), events(1), then="[ $what = control ] || exec /bin/sleep 20")
        self.assertTrue(self.assert_refused("over 0.5 s under Callgrind").endswith(PRIVATE))

    def test_a_garbage_collection_is_a_refusal(self):
        for program, decode in ((1, 2), (2, 1)):
            self.fake_collections(program, decode)
            self.assertTrue(self.assert_refused("garbage").endswith(NOT_IN_PUBLIC))
        self.assert_nothing_left()

    def test_a_control_over_the_limit_is_a_refusal(self):
        limit = judge.MAX_CONTROL_CYCLES
        self.fake_valgrind(events(limit + 50_000_000), events(limit))
        self.assertIn("metrics", self.score()[1])
        (self.dir / "calls").unlink()
        # Collected or not, it says what to do about it.
        self.fake_valgrind(events(limit + 50_000_000), events(limit + 1))
        self.fake_collections(program=2, decode=2)
        self.assertNotIn("privately", self.assert_refused("cheaper to decode"))
        self.assertEqual(len((self.dir / "calls").read_text().splitlines()), 1)

    def test_a_score_of_0_or_less_is_a_refusal(self):
        charge = 100_100 // 8
        for run, shown in ((charge + 5_000, 0), (charge, 0), (0, -10_000)):
            self.fake_valgrind(events(5_000 + run), events(5_000))
            self.assertNotIn("privately", self.assert_refused(rf"est_cycles is {shown} .*above 0"))
        self.fake_valgrind(events(5_000 + charge + 5_001), events(5_000))
        self.assertEqual(self.score()[1]["metrics"]["est_cycles"], 10_000)

    def test_a_count_of_collections_that_cannot_be_read_is_infra(self):
        for name in ("control.gc", "program.gc"):
            self.fake_collections(program=1, decode=1)
            (self.bin / name).write_text("")
            self.assertNotIn("privately", self.assert_infra("garbage collections"))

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
    SMALL = ", ".join(str(i * 37 % 64) for i in range(1024))

    def loop(self, array=INTEGERS, rounds=82, others=(), indices=INDICES):
        """Rounds of eight calls and of the others. 82 use 9.99 billion ExCPU."""
        body = "[f f [(builtin subtractInteger) n (con integer 1)]]"
        for call in (self.CALL,) * 8 + tuple(others):
            body = f"[(lam w {body}) {call}]"
        loop = (f"(lam f (lam n (force [(force (builtin ifThenElse)) [(builtin equalsInteger) n (con integer 0)] "
                f"(delay (con unit ())) (delay {body})])))")
        return (f"[(lam a (lam i [(lam f [f f (con integer {rounds})]) {loop}])) "
                f"{array} (con (list integer) [{indices}])]")

    def net_cost(self, term):
        """The script's cost less its control's, which self.decode keeps."""
        return self.net_cost_of(self.convert(term).read_bytes())

    def net_cost_of(self, flat):
        def counted(name, control=False):
            directory = self.dir / name
            directory.mkdir()
            (directory / "program.flat").write_bytes(flat)
            self.assertEqual(collections(directory / "program.flat", control), 0)
            return cost(callgrind(directory / "program.flat", control))

        name = f"{len(list(self.dir.iterdir()))}"
        with ThreadPoolExecutor(2) as pool:
            decode = pool.submit(counted, name + "c", True)
            program = pool.submit(counted, name + "p").result()
            self.decode = decode.result()
        return program - self.decode

    def test_decoding_is_not_scored(self):
        alone = self.net_cost(self.loop())
        self.assertGreater(alone, 100_000_000)
        units = ", ".join(["()"] * 100_000)
        for kind in ("array", "list"):
            padded = self.net_cost(f"[(lam d {self.loop()}) (con ({kind} unit) [{units}])]")
            self.assertAlmostEqual(padded / alone, 1, delta=0.005, msg=kind)

    def test_branches_that_are_not_taken_are_not_scored(self):
        # Plutus's uplc leaves the branches of a case, and the names in them to convert, until the case is
        # reached, and the control reaches none. Four in each of 800 calls scored 2.2% before the patch.
        def script(branches):
            calls = f"(case q m{' (error)' * branches}) " * 800
            indices = ", ".join(str(8 * i % 1024) for i in range(398))
            return (f"[(lam m [(lam q (case (constr 0 {calls}) {'(lam r ' * 800}(con unit ()){')' * 800})) "
                    f"(constr 0 {self.UNITS} (con (list integer) [{indices}]))]) (force (builtin multiIndexArray))]")

        self.assertAlmostEqual(self.net_cost(script(4)) / self.net_cost(script(0)), 1, delta=0.005)

    def test_code_that_never_runs_in_a_branch_that_does_is_not_scored(self):
        # The same, with more to decode: what such a branch holds is left until it is taken. It scored
        # even where only its cache misses were left to count.
        def script(body):
            return f"[(lam d {self.loop()}) (case (constr 0) [(lam z (con unit ())) (delay {body})])]"

        alone = self.net_cost(script("(error)"))
        for name, count in (("delay", 25_000), ("lam x", 10_000)):
            padded = self.net_cost(script(f"({name} " * count + "(error)" + ")" * count))
            self.assertAlmostEqual(padded / alone, 1, delta=0.005, msg=name)
            self.assertLessEqual(self.flat.stat().st_size, judge.MAX_BYTES)

    def test_how_deep_code_that_never_runs_goes_is_not_scored(self):
        # GHC's stack grows a chunk at a time. At some depths each small part of the code makes it grow and
        # shrink again, which costs thousands of cycles. When the control wrapped the script, the two were at
        # different depths, and these scored from -0.9% to +0.6% of the baseline's score on arm64.
        leaf = "(force " * 26 + "(error)" + ")" * 26
        for _ in range(8):
            leaf = f"[{leaf} {leaf}]"
        costs = []
        for depth in range(634, 652, 2):
            body = "(force " * depth + leaf + ")" * depth
            costs.append(self.net_cost(f"[(lam z (con unit ())) (delay {body})]"))
        self.assertLess(max(costs) - min(costs), 20_000, costs)

    def test_lambdas_that_never_run_are_not_scored(self):
        # Nested lambdas allocate the most, for their size, when they are decoded. No garbage may be
        # collected for them, in the script's run or in its control's. This script is over the limit on the
        # control, so score refuses it; its control is as exact as another's all the same.
        loop = self.loop(f"(con (array integer) [{self.SMALL}])", indices=self.SMALL)
        alone = self.net_cost(loop)
        script = f"[(lam d {loop}) (delay {'(lam x ' * 27_900}(error){')' * 27_900})]"
        self.assertAlmostEqual(self.net_cost(script) / alone, 1, delta=0.005)
        self.assertLessEqual(self.flat.stat().st_size, judge.MAX_BYTES)
        self.assertGreater(self.decode, judge.MAX_CONTROL_CYCLES)

    def test_where_data_lies_is_not_scored(self):
        # The same script twice, but that the integers of its array take more bytes the second time.
        def array(extra):
            """An array's integers in flat, in groups of 7 bits: each number's own group, and empty ones."""
            integers = ("".join(f"{group:08b}" for group in [2 * n | 0x80] + [0x80] * (extra - 1) + [0]) if extra
                        else f"{2 * n:08b}" for n in map(int, self.SMALL.split(", ")[:64]))
            return CON + type_bits([UNI_APPLY, UNI_ARRAY, UNI_INTEGER]) + "".join("1" + n for n in integers) + "0"

        def calls(function, count, last):
            return f"[{function} " * count + last + "]" * count

        # 832 calls, each with the result of the one before it.
        term = calls("f64", 13, f"(con (list integer) [{', '.join(self.SMALL.split(', ')[:768])}])")
        for name, before in (("f64", "f8"), ("f8", "f")):
            term = f"[(lam {name} {term}) (lam x {calls(before, 8, 'x')})]"
        integers = f"(con (array integer) [{', '.join(self.SMALL.split(', ')[:64])}])"
        term = f"[(lam d (con unit ())) [(lam f {term}) [(force (builtin multiIndexArray)) {integers}]]]"
        short = self.convert(term).read_bytes()
        bits = "".join(f"{byte:08b}" for byte in short)
        self.assertEqual(bits.count(array(0)), 1)
        bits = bits.replace(array(0), array(66))
        long = int(bits, 2).to_bytes(len(bits) // 8, "big")
        self.assertAlmostEqual(self.net_cost_of(long) / self.net_cost_of(short), 1, delta=0.002)

    def test_writing_new_memory_is_not_a_way_to_score(self):
        # Three of the rounds make way for sums of 13 kB integers: fewer instructions and no more time.
        script = self.loop(self.UNITS, 79, ["[(builtin addInteger) z z]"] * 5)
        script = f"[(lam z {script}) (con integer {'9' * 28_200})]"
        path = self.convert(script)
        judge.admit(path)
        used = judge.evaluate(path)
        judge.check_new_builtins(judge.tally(path, used), used[0])
        self.assertLessEqual(path.stat().st_size, judge.MAX_BYTES)
        self.assertLess(self.net_cost(script) / self.net_cost(self.loop(self.UNITS)), 1.01)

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
