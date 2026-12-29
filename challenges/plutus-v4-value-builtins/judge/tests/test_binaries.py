"""The judge on the real reference, which stands in for the candidate too.

Skipped where setup.sh has not left .bin/reference. A candidate is compiled by
build.sh, so what the broken patches do is for `cb preflight`.
"""
from __future__ import annotations

import pathlib
import shutil
import tempfile
import unittest
from unittest import mock

import fakes

judge = fakes.load_judge()


@unittest.skipUnless(judge.REF_BIN.is_file(), "no .bin/reference: run ./setup.sh (Linux only)")
class Reference(unittest.TestCase):
    def digests(self, seed: int) -> list[tuple[str, str]]:
        workload = judge.generate_workload(seed, include_adversarial=True)
        with tempfile.TemporaryDirectory() as td:
            path = pathlib.Path(td) / "verify.wl"
            judge.write_workload_file(workload, path)
            lines = judge._run_bin_lines(judge.REF_BIN, "digest", path, is_ref=True)
        # One pass as in the score, one for each way to make the Values, and the same answers in all.
        kinds = [kind for kind, _ in workload["ops"]]
        made = len(kinds) * len(judge.PASSES)
        self.assertEqual(lines[:made], lines[: len(kinds)] * len(judge.PASSES))
        # The scored ones again as the other repetitions have them: all succeed, with other answers.
        n = workload["n_scored"]
        others = [lines[i : i + n] for i in range(made, len(lines), n)]
        self.assertEqual([len(o) for o in others], [n] * (judge.REPETITIONS - 1))
        self.assertTrue(all(line.startswith("ok ") for o in others for line in o))
        for i, kind in enumerate(kinds[:n]):
            if kind in ("unValueData", "insertCoin", "multiIndexArray"):
                self.assertEqual(len({lines[i], *(o[i] for o in others)}), judge.REPETITIONS, (i, kind))
        return list(zip(kinds, lines[: len(kinds)], strict=True))

    def test_no_scored_operation_fails(self) -> None:
        for seed in (0, 1, 7, 42, 81):
            scored = len(judge.generate_workload(seed, include_adversarial=False)["ops"])
            self.assertEqual({line.split()[0] for _, line in self.digests(seed)[:scored]}, {"ok"})

    def test_every_value_holds_what_the_generator_worked_out(self) -> None:
        # So no question is asked twice on contents that the generator got wrong: a result
        # and its negated contents add up to nothing.
        programs = []

        class Kept(judge.Program):
            def __init__(self) -> None:
                super().__init__()
                programs.append(self)

        with mock.patch.object(judge, "Program", Kept):
            workload = judge.generate_workload(3, include_adversarial=False)
        first, contents = len(workload["ops"]), programs[0].contents
        for vid, (name, content) in enumerate(contents.items()):
            nested: dict[bytes, dict[bytes, int]] = {}
            for (c, t), q in content.items():
                nested.setdefault(c, {})[t] = -q
            workload["vals"][vid] = nested
            workload["ops"].append(("unionValue", (name, vid)))
        workload["vals"][-1] = {}
        workload["ops"].append(("unionValue", (-1, -1)))
        with tempfile.TemporaryDirectory() as td:
            path = pathlib.Path(td) / "sums.wl"
            judge.write_workload_file(workload, path)
            lines = judge._run_bin_lines(judge.REF_BIN, "digest", path, is_ref=True)[: len(workload["ops"])]
        self.assertGreater(len(contents), 100)
        self.assertEqual({*lines[first:]}, {lines[-1]})
        self.assertTrue(lines[-1].startswith("ok "))

    def test_it_passes_verify_against_itself(self) -> None:
        with mock.patch.object(judge, "CAND_BIN", judge.REF_BIN):
            for seed in (0, 1, 7, 42, 81):
                result = judge.verify(seed)
                self.assertTrue(result["ok"], result)

    def test_every_seed_has_chains_that_pass_and_chains_that_fail(self) -> None:
        for seed in (0, 1, 7, 42, 81):
            chains = {line.split()[0] for kind, line in self.digests(seed) if kind == "chainNegFilter"}
            self.assertEqual(chains, {"ok", "err"})

    @unittest.skipUnless(shutil.which("valgrind"), "no valgrind")
    def test_callgrind_counts_repeat_and_grow_with_the_work(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            path = pathlib.Path(td) / "score.wl"
            judge.write_workload_file(judge.generate_workload(1, include_adversarial=False), path)

            reps = judge.CALLGRIND_REPS
            load, one, all_, again = (judge._callgrind_ir(judge.REF_BIN, path, n, is_ref=True) for n in (0, 1, reps, reps))
        # Starting the process may cost a few thousand instructions more or less each time
        # (addresses, the environment), whatever the repetitions: far below a scored percent.
        self.assertLess(abs(all_ - again) / (all_ - load), 0.001)
        # Every repetition does all of the work: GHC has not moved any of it out of the loop.
        self.assertAlmostEqual((all_ - load) / (reps * (one - load)), 1, delta=0.01)

    def test_no_collection_falls_in_the_counted_part(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            path = pathlib.Path(td) / "score.wl"
            for seed in (1, 12, 35, 106):
                judge.write_workload_file(judge.generate_workload(seed, include_adversarial=False), path)
                load, work = (
                    judge._rts_figure(judge.REF_BIN, path, reps, "num_GCs", is_ref=True)
                    for reps in (0, judge.CALLGRIND_REPS)
                )
                self.assertEqual(load, work, seed)


if __name__ == "__main__":
    unittest.main()
