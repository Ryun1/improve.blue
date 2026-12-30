"""The planner makes valid transactions, whatever may be spent at once, and the same ones every time."""
import unittest
import sim
from gen import CLASSES, Settings, scenario
from planner import Planner
class Log:
    def __init__(self, s): self.s, self.log = s, []
    def pay(self, v, outs): tx = self.s.pay(v, outs); self.log.append(tx); return tx
class PlannerTest(unittest.TestCase):
    def play(self, cls, seed, settings, times=1):
        scen = scenario(cls, seed, settings); logs = []
        for _ in range(times): s = Log(Planner()); r = sim.play(s, scen, settings); logs.append((r, s.log))         # play raises Invalid for a bad transaction
        for x in logs[1:]: self.assertEqual(x, logs[0])
        self.assertEqual(r["asked"], sum(len(s[2]) for s in scen[1])); return r
    def test_scored_rules(self):
        for cls in CLASSES:
            for i in range(2): self.assertEqual(self.play(cls, "planner/%d" % i, Settings())["failed"], 0)
    def test_what_if_settings(self):
        for s in (Settings(chain=False), Settings(deposits_at_once=False), Settings(failed=0), Settings(kinds="many"), Settings(kinds="none"), Settings(payee_accounts=True), Settings(account_share=0.), Settings(length=(1, 5))):
            for cls in CLASSES: self.play(cls, "planner/if", s)
    def test_same_twice(self):
        for cls in CLASSES: self.play(cls, "planner/twice", Settings(), 2)
if __name__ == "__main__": unittest.main()
