"""The judge's own logic, on fake binaries (fakes.py)."""
from __future__ import annotations

import os
import pathlib
import tempfile
import unittest
from unittest import mock

import fakes

judge = fakes.load_judge()


class Outcome(unittest.TestCase):
    """What cb makes of it: preflight.rs, verify_infra and bench_error."""

    def assert_refused(self, command: str) -> str:
        code, out, _ = fakes.run_all(judge, command)
        self.assertEqual(code, 1, out)
        self.assertNotIn("infra", out)
        if command == "verify":
            self.assertIs(out["ok"], False)
        detail = out["detail" if command == "verify" else "error"]
        self.assertIn("candidate", detail)
        return detail

    def assert_infra(self, command: str) -> str:
        code, out, err = fakes.run_all(judge, command)
        self.assertEqual((code, out.get("infra")), (2, True), out)
        if command == "verify":
            self.assertIs(out["ok"], False)
        # cb quotes stderr alone when a score fails.
        self.assertEqual(err.count("\n"), 1, err)
        self.assertTrue(err.startswith("judge.py: "), err)
        return out["detail" if command == "verify" else "error"] + err


class Verify(unittest.TestCase):
    def test_a_good_candidate_passes(self) -> None:
        with fakes.installed(judge):
            code, out = fakes.run(judge, "verify")
        self.assertEqual((code, out["ok"]), (0, True), out)

    def test_another_digest_is_refused(self) -> None:
        with fakes.installed(judge, candidate="wrong-digest"):
            code, out = fakes.run(judge, "verify")
        self.assertEqual((code, out["ok"]), (1, False), out)
        self.assertIn("mismatches", out["detail"])
        self.assertNotIn("infra", out)

    def test_a_thunk_that_the_reference_does_not_leave_is_refused(self) -> None:
        with fakes.installed(judge, candidate="lazy"):
            code, out = fakes.run(judge, "verify")
        self.assertEqual((code, out["ok"]), (1, False), out)
        self.assertIn("excess thunks", out["detail"])

    def test_the_passes_on_values_made_from_their_entries_are_compared_too(self) -> None:
        for way in ("pack", "insertCoin"):
            for behaviour in (f"wrong-digest-by-{way}", f"lazy-by-{way}"):
                with self.subTest(behaviour), fakes.installed(judge, candidate=behaviour):
                    code, out = fakes.run(judge, "verify")
                    self.assertEqual((code, out["ok"]), (1, False), out)
                    self.assertIn(f"on Values by {way}", out["detail"])

    def test_every_repetition_is_compared(self) -> None:
        for behaviour in ("wrong-digest-at-the-end", "lazy-at-the-end"):
            with self.subTest(behaviour), fakes.installed(judge, candidate=behaviour):
                code, out = fakes.run(judge, "verify")
                self.assertEqual((code, out["ok"]), (1, False), out)
                self.assertIn(f"in repetition {judge.CALLGRIND_REPS}", out["detail"])

    def test_no_seed_and_no_binary_are_infra(self) -> None:
        with fakes.installed(judge):
            with mock.patch.dict(os.environ):
                del os.environ["CB_SEED"]
                code, out = fakes.run(judge, "verify")
            self.assertEqual((code, out["infra"]), (2, True), out)
            with mock.patch.object(judge, "CAND_BIN", pathlib.Path("/nonexistent/candidate")):
                code, out = fakes.run(judge, "verify")
            self.assertEqual((code, out["infra"]), (2, True), out)


class Score(Outcome):
    def test_speedup_is_the_ratio_of_the_counts_without_loading_alone(self) -> None:
        with fakes.installed(judge):
            code, out = fakes.run(judge, "score")
        self.assertEqual(code, 0, out)
        metrics = out["metrics"]
        self.assertEqual((metrics["speedup"], metrics["guard"]), (2.0, "pass"))
        self.assertEqual((metrics["instructions"], metrics["reference_instructions"]), (1000, 2000))

    def test_the_split_is_what_a_builtins_operations_cost_when_run_once_more(self) -> None:
        with fakes.installed(judge), mock.patch.dict(os.environ, CB_PER_BUILTIN="1"):
            code, out = fakes.run(judge, "score")
        self.assertEqual(code, 0, out)
        one = {"reference_ir": 200, "candidate_ir": 100, "speedup": 2.0}
        self.assertEqual(out["metrics"]["per_builtin"], {b: one for b in judge.BUILTINS_ALL})
        self.assertEqual(out["metrics"]["instructions"], 1000)

    def test_the_counted_runs_have_room_for_no_collection_and_the_others_ghcs_default(self) -> None:
        area = ["+RTS", "-A256m", "-RTS"]
        with fakes.installed(judge), fakes.recorded(judge) as seen, mock.patch.dict(os.environ, CB_PER_BUILTIN="1"):
            fakes.run(judge, "verify")
            fakes.run(judge, "score")
        counted = [c for c in seen if c[0] == "valgrind"]
        # Both programs, with the operations and with none, for the score and each builtin.
        self.assertEqual(len(counted), 4 * (1 + len(judge.BUILTINS_ALL)))
        for command in counted:
            self.assertEqual(command[-3:], area, command)
            self.assertNotIn("+RTS", command[:-3])
        self.assertEqual({(c[4], c[6]) for c in counted}, {("bench", "0"), ("bench", "20")})
        others = [c for c in seen if c[0] != "valgrind" and "--machine-readable" not in c]
        self.assertEqual({c[1] for c in others}, {"digest", "nf", "time"})
        for command in others:
            self.assertNotIn("+RTS", command)

    def test_what_both_allocate_is_shown_without_loading_and_ranks_nothing(self) -> None:
        with fakes.installed(judge):
            code, out = fakes.run(judge, "score")
        self.assertEqual(code, 0, out)
        metrics = out["metrics"]
        self.assertEqual((metrics["allocated"], metrics["reference_allocated"]), (7000, 3000))
        self.assertEqual((metrics["speedup"], metrics["guard"]), (2.0, "pass"))

    def test_an_allocation_that_is_none_is_a_fault_of_whose_it_was(self) -> None:
        for behaviour in ("allocates-nothing", "allocates-without-a-figure", "allocates-an-odd-figure"):
            with self.subTest(behaviour):
                with fakes.installed(judge, candidate=behaviour):
                    self.assertIn("allocat", self.assert_refused("score"))
                with fakes.installed(judge, reference=behaviour):
                    self.assertIn("allocat", self.assert_infra("score"))

    def test_what_a_program_says_it_allocates_is_not_believed(self) -> None:
        with fakes.installed(judge, candidate="says-it-allocates-1"):
            code, out = fakes.run(judge, "score")
        self.assertEqual((code, out["metrics"]["allocated"]), (0, 7000), out)

    def test_the_answers_of_the_file_that_is_counted_are_compared(self) -> None:
        with fakes.installed(judge, candidate="wrong-digest-at-the-end"), fakes.recorded(judge) as seen:
            self.assertIn(f"in repetition {judge.CALLGRIND_REPS}", self.assert_refused("score"))
        self.assertEqual({c[1] for c in seen}, {"digest"})
        with fakes.installed(judge), fakes.recorded(judge) as seen:
            fakes.run(judge, "score")
        files = {c[c.index("bench") + 1] if "bench" in c else c[2] for c in seen}
        self.assertEqual(len(files), 1, files)

    def test_a_candidate_that_does_no_counted_work_is_refused(self) -> None:
        with fakes.installed(judge, candidate="no-work"):
            self.assert_refused("score")
        with fakes.installed(judge, reference="no-work"):
            self.assert_infra("score")


class Fault(Outcome):
    """A failure or a hang is the candidate's (refused) or the reference's (infra)."""

    # What misbehaves: the behaviour, the command that meets it, by which
    # program it runs, and the seconds that the judge gives such runs.
    HANGS = (
        ("digest-hangs", "verify", "binary", {120}),
        ("callgrind-hangs", "score", "valgrind", {300}),
        ("time-hangs", "score", "binary", {120, 15}),  # the answers first
    )
    FAILURES = (("digest-fails", "verify"), ("callgrind-fails", "score"), ("time-fails", "score"))

    def test_candidate_failure_is_a_refusal(self) -> None:
        for behaviour, command in self.FAILURES:
            with self.subTest(behaviour), fakes.installed(judge, candidate=behaviour):
                self.assertIn("no luck", self.assert_refused(command))

    def test_reference_failure_is_infra(self) -> None:
        for behaviour, command in self.FAILURES:
            with self.subTest(behaviour), fakes.installed(judge, reference=behaviour):
                self.assertIn("no luck", self.assert_infra(command))

    def test_a_callgrind_run_without_a_total_is_a_fault_of_whose_it_was(self) -> None:
        with fakes.installed(judge, candidate="callgrind-no-total"):
            self.assertIn("no total", self.assert_refused("score"))
        with fakes.installed(judge, reference="callgrind-no-total"):
            self.assertIn("no total", self.assert_infra("score"))

    def test_candidate_hang_is_a_refusal(self) -> None:
        for behaviour, command, program, limits in self.HANGS:
            with self.subTest(behaviour), fakes.installed(judge, candidate=behaviour):
                with fakes.impatient(judge, "candidate", program) as given:
                    self.assert_refused(command)
                self.assertEqual({*given}, limits)

    def test_reference_hang_is_infra(self) -> None:
        for behaviour, command, program, limits in self.HANGS:
            with self.subTest(behaviour), fakes.installed(judge, reference=behaviour):
                with fakes.impatient(judge, "reference", program) as given:
                    self.assert_infra(command)
                self.assertEqual({*given}, limits)

    def test_a_time_that_is_none_is_a_fault_of_who_reports_it(self) -> None:
        for times in ("", "1 1", "soon", "0", "-0.1", "nan", "inf", r"1 \377"):
            with self.subTest(times):
                with fakes.installed(judge, candidate=f"time-prints-{times}"):
                    self.assert_refused("score")
                with fakes.installed(judge, reference=f"time-prints-{times}"):
                    self.assert_infra("score")

    def test_a_program_that_writes_without_end_is_stopped(self) -> None:
        with fakes.installed(judge, candidate="writes-without-end"):
            self.assertLess(len(self.assert_refused("score")), 500)
        with fakes.installed(judge, reference="writes-without-end"):
            self.assert_infra("score")

    def test_the_judges_own_error_is_infra(self) -> None:
        full = OSError(28, "No space left on device")
        for command in ("verify", "score"):
            with self.subTest(command), fakes.installed(judge), mock.patch.object(
                judge, "write_workload_file", side_effect=full
            ):
                self.assertIn("No space left", self.assert_infra(command))


class WallGuard(unittest.TestCase):
    """The scaffold's paired blocks, on made-up times."""

    def test_a_timed_run_is_600_repetitions(self) -> None:
        # cb runs the judge with an empty environment: the default counts.
        self.assertEqual(judge.WALL_REPS, 600)

    @staticmethod
    def guard(times):
        return judge.run_paired_wall_guard(times, blocks=4, max_dispersion=0.08)

    def test_order_is_bccb_cbbc_after_one_warm_up_each(self) -> None:
        seen: list[bool] = []

        def times(is_cand: bool) -> float:
            seen.append(is_cand)
            return 0.8 if is_cand else 1.0

        info = self.guard(times)
        bccb, cbbc = [False, True, True, False], [True, False, False, True]
        self.assertEqual(seen, [True, False] + bccb + cbbc + cbbc + bccb)
        self.assertEqual((info["guard"], info["wall_speedup"]), ("pass", 1.25))
        for name in ("wall_rel_mad_candidate", "wall_rel_mad_reference", "wall_cross_block"):
            self.assertEqual(info[name], 0.0)

    def test_the_floor_is_0_92_and_a_regression_is_not_tried_again(self) -> None:
        for reference, guard in ((0.91, "regressed"), (0.93, "pass")):
            info = self.guard(lambda is_cand: 1.0 if is_cand else reference)
            self.assertEqual((info["guard"], info["wall_attempts"]), (guard, 1))

    def test_noise_is_unstable_after_three_attempts(self) -> None:
        calls = iter(range(10_000))
        info = self.guard(lambda _: 1.28 if next(calls) % 2 else 0.78)
        self.assertEqual((info["guard"], info["wall_attempts"]), ("unstable", 3))

    def test_rel_mad(self) -> None:
        self.assertAlmostEqual(judge.rel_mad([10.0, 10.0, 10.0, 10.0]), 0.0)
        self.assertAlmostEqual(judge.rel_mad([9.0, 10.0, 10.0, 11.0]), 0.05)


class Workload(unittest.TestCase):
    SEEDS = (0, 1, 7, 42, 81)

    def test_the_seed_decides_it(self) -> None:
        one, again, two = (judge.generate_workload(s, include_adversarial=True) for s in (1, 1, 2))
        self.assertEqual(one, again)
        # No Value and no array is the same on every run: a constant could hold its answers.
        for name in ("datas", "arrs"):
            for key in range(1, 5):
                self.assertNotEqual(one[name][key], two[name][key])
        self.assertFalse([d for d in one["datas"] if d < 100 and one["datas"][d] == two["datas"][d]])

    def test_every_run_has_the_same_operations_and_verify_has_the_scored_ones(self) -> None:
        kinds = set()
        for seed in range(100):
            scored = judge.generate_workload(seed, include_adversarial=False)
            kinds.add(tuple(sorted(kind for kind, _ in scored["ops"])))
            whole = judge.generate_workload(seed, include_adversarial=True)
            self.assertEqual(whole["ops"][: len(scored["ops"])], scored["ops"])
            self.assertEqual((len(scored["ops"]), len(whole["ops"])), (179, 226))
            self.assertEqual(whole["names"], scored["names"])
        self.assertEqual(len(kinds), 1)

    def test_every_scored_value_is_the_result_of_an_earlier_operation(self) -> None:
        for seed in self.SEEDS:
            workload = judge.generate_workload(seed, include_adversarial=False)
            self.assertEqual(workload["vals"], {})
            for i, (kind, args) in enumerate(workload["ops"]):
                values = [int(a[1:]) for a in args if isinstance(a, str)]
                self.assertTrue(values or kind in ("unValueData", "multiIndexArray", "multiIndexArrayScattered"))
                self.assertTrue(all(v < i for v in values))

    def test_no_question_is_asked_twice(self) -> None:
        program = judge.Program()
        one, other = {b"c": {b"t": 1}}, {b"d": {b"t": 2, b"u": -2}}
        a, b = program.decode(one), program.decode(other)
        both = program.ask("unionValue", a, b)
        # An operand is what it holds, not where it came from.
        again = program.ask("dropPolicies", both, [b"d"])
        self.assertEqual(program.contents[again], program.contents[a])
        self.assertIsNotNone(program.ask("policies", a))
        for question in (
            ("policies", again),
            ("unionValue", b, a),
            ("unionValue", again, b),
            ("dropPolicies", both, [b"d", b"d"]),
            ("valueData", a),  # unValueData has read it
        ):
            self.assertIsNone(program.ask(*question), question)
        self.assertIsNotNone(program.ask("valueData", both))
        self.assertEqual(program.contents[program.ask("scaleValue", 0, a)], {})

    def test_every_counted_repetition_has_names_of_its_own(self) -> None:
        self.assertEqual(judge.REPETITIONS, judge.CALLGRIND_REPS)
        one, two = (judge.generate_workload(s, include_adversarial=False)["names"] for s in (1, 2))
        self.assertEqual(len({*one, *two}), 2 * (judge.REPETITIONS - 1))
        for names in one:
            self.assertEqual(sorted(names), list(range(256)))

    def test_each_filter_has_a_long_list(self) -> None:
        for seed in self.SEEDS:
            workload = judge.generate_workload(seed, include_adversarial=False)
            held = {key[1] for _, pairs in workload["datas"].values() for key, _ in pairs}
            lists = {kind: args[1] for kind, args in workload["ops"] if "Policies" in kind and len(args[1]) >= 100}
            self.assertEqual({*lists}, {"keepPolicies", "dropPolicies"})
            keep, drop = lists["keepPolicies"], lists["dropPolicies"]
            # Repeats for one, and ids that the Value does not have for the other.
            self.assertEqual((len({*keep}), {*keep} <= held), (75, True))
            self.assertEqual([p in held for p in drop], [False] * 50 + [True] * 50)

    def test_the_file_has_every_builtin_and_the_edge_cases(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            path = pathlib.Path(td) / "verify.wl"
            judge.write_workload_file(judge.generate_workload(1, include_adversarial=True), path)
            text = path.read_text(encoding="utf-8")
        for op in judge.BUILTINS_ALL + ("chainNegFilter", "valueDataBoundary"):
            self.assertIn(f"\nOP {op} ", text)
        for line in (
            r"OP keepPolicies @\d+ NONE",  # no policies, and the empty policy alone
            r"OP keepPolicies @\d+ _",
            r"OP multiIndexArrayScattered 4 (\d+,){511}\d+",
            r"OP lookupCoin @\d+ _ _",
            r"OP dropPolicies @\d+ _",
            f"OP multiIndexArray 1 {1 << 64}",
        ):
            self.assertRegex(text, rf"(?m)^{line}$")

    def test_every_seed_has_all_shapes(self) -> None:
        for seed in self.SEEDS:
            datas = judge.generate_workload(seed, include_adversarial=False)["datas"].values()
            policies = [len(pairs) for _, pairs in datas]
            self.assertEqual({4, 16, 48, 12, 5, 13, 25, 49, 128}, {*policies})
            # Four hold lovelace, alone under its policy, and nothing negative.
            alone = [d for _, d in datas if d[0][0] == ("B", b"") and [t for t, _ in d[0][1][1]] == [("B", b"")]]
            fine = [d for d in alone if all(q[1] > 0 for _, inner in d for _, q in inner[1])]
            self.assertGreaterEqual(len(fine), 4)


if __name__ == "__main__":
    unittest.main()
