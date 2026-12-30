"""Every payment can be made, even by odd wallets, and nothing hints at what is to come."""
import collections, copy, os, statistics, subprocess, sys, unittest
import gen, sim
from gen import CLASSES, TRAFFIC, Settings, Witness, scenario
def traffic(**change): t = copy.deepcopy(TRAFFIC); t.update(change); return t
def only(cls, *utxos, addresses=1, account=0): return traffic(wallets={**TRAFFIC["wallets"], cls: [{"addresses": addresses, "account": account, "utxos": [list(u) for u in utxos]}]})
class Payable(unittest.TestCase):
    def play(self, cls, seed, settings=Settings(), traffic=TRAFFIC):
        """The books' wallet, as an ordinary strategy under the ordinary rules, makes every payment."""
        scen = scenario(cls, seed, settings, traffic=traffic); r = sim.play(Witness(), scen, settings); n = sum(len(s[2]) for s in scen[1])
        self.assertEqual((r["asked"], r["failed"]), (n, 0)); self.assertTrue(settings.length[0] <= n <= settings.length[1]); return scen
    def test_every_payment_can_be_made(self):
        for cls in CLASSES:
            for i in range(20): self.play(cls, "plain/%d" % i)
    def test_ada_mostly_locked(self):
        t = only("medium", *[(1_400_000, 3, 3)] * 20, (1_000_000, 0, 0))
        for i in range(8): self.play("medium", "locked/%d" % i, traffic=t)
    def test_all_first_utxos_hold_tokens(self):
        for u in ((1_200_000, 1, 1), (300_000_000, 60, 20)):
            for i in range(8):
                _, steps = self.play("medium", "tokens/%d" % i, traffic=only("medium", *[u] * 6)); self.assertTrue(all(a for _, _, a in steps[0][0]))
    def test_single_utxo(self):
        for u in ((970_000, 0, 0), (1_160_000, 1, 1), (90_000_000, 0, 0), (90_000_000, 120, 40), (10**15, 0, 0)):
            for i in range(5):
                _, steps = self.play("small", "one/%d" % i, traffic=only("small", u)); self.assertEqual(len(steps[0][0]), 1)
    def test_everything_sent_every_time(self):
        """Whole balances of every kind, the whole wallet's ADA often, and a wallet too full of tokens to be moved at once."""
        t = traffic(token_all_many=1., token_output=.9, kinds_moving={c: 1. for c in CLASSES}, payment_share={c: [.05 * i for i in range(10)] + [1.] * 11 for c in CLASSES})
        for cls in CLASSES:
            for i in range(3): self.play(cls, "all/%d" % i, traffic=t)
        full = only("large", *[(40_000_000, 100, 100)] * 60, addresses=20); full.update(token_all_many=1., token_output=.9)
        for i in range(2): self.play("large", "full/%d" % i, traffic=full)
    def test_what_if_settings(self):
        for s in (Settings(account_share=0.), Settings(account_share=.4), Settings(payee_accounts=True), Settings(kinds="none"), Settings(kinds="many"), Settings(length=(10, 20)), Settings(length=(1, 1))):
            for cls in CLASSES:
                for i in range(2):
                    _, steps = self.play(cls, "if/%d" % i, s); kinds = {k for u in steps[0][0] for k in u[2]}; outs = [o for x in steps for p in x[2] for o in p]
                    if s.kinds == "none": self.assertFalse(any(u[2] for x in steps for u in x[0]) or any(o.assets for o in outs))
                    if s.kinds == "many": self.assertGreaterEqual(len(kinds), 40)
                    if s.payee_accounts: self.assertTrue(all((o.address == 0) == (not o.assets) or o.address == 29 for o in outs) and any(not o.address for o in outs))
    def test_the_rules_do_not_change_the_scenario(self):
        for s in (Settings(chain=False), Settings(deposits_at_once=False), Settings(failed=0)): self.assertEqual(scenario("small", "same", s), scenario("small", "same"))
        a, b = (scenario("medium", "same", Settings(payee_accounts=x))[1] for x in (False, True)); self.assertEqual([s[:2] for s in a], [s[:2] for s in b])
        self.assertEqual([[(o.coin, o.assets) for o in p] for s in a for p in s[2]], [[(o.coin, o.assets) for o in p] for s in b for p in s[2]])
class NoHint(unittest.TestCase):
    def test_no_hint(self):
        """Whatever is paid from step t on, what has arrived up to step t is the same. Every step of 50 short scenarios, and four of
        each of 12 of full length: every step of those would take an hour."""
        differ = checked = 0; classes = ["small"] * 20 + ["medium"] * 20 + ["large"] * 10
        for i, cls in enumerate(classes + ["small", "medium", "large"] * 4):
            s = Settings(length=(8, 20)) if i < 50 else Settings(); _, whole = scenario(cls, "hint/%d" % i, s); n = len(whole)
            for t in range(1, n) if i < 50 else (n // 5, n // 2, 3 * n // 4, n - 1):
                _, other = scenario(cls, "hint/%d" % i, s, fork=(t, 1)); checked += 1; differ += other[t:] != whole[t:]
                self.assertEqual([x[:2] for x in other[:t + 1]], [x[:2] for x in whole[:t + 1]]); self.assertEqual([x[2] for x in other[:t]], [x[2] for x in whole[:t]])
        self.assertGreater(checked, 500); self.assertGreater(differ, .8 * checked)                 # the fork does change the payments
    def test_length_does_not_show(self):
        """The same wallet with another length: nothing differs before the shorter one ends."""
        for cls in CLASSES:
            a, b = (scenario(cls, "long", Settings(length=(n, n)))[1] for n in (30, 60)); m = len(a) - 1; self.assertEqual(a[:m], b[:m]); self.assertEqual(a[m][:2], b[m][:2]); self.assertEqual(a[m][2], b[m][2][:len(a[m][2])])
    def test_same_everywhere(self):
        """Not even Python's per-process hash seed changes a scenario."""
        code = "import gen, hashlib; print(hashlib.sha256(repr([gen.scenario(c, 'h', gen.Settings(length=(40, 40))) for c in gen.CLASSES]).encode()).hexdigest())"
        self.assertEqual(len({subprocess.run([sys.executable, "-c", code], env={**os.environ, "PYTHONHASHSEED": h}, cwd=os.path.dirname(os.path.abspath(gen.__file__)), capture_output=True, text=True, check=True).stdout for h in "123"}), 1)
    def test_stream(self):
        a, b, c = gen.Stream("a"), gen.Stream("a"), gen.Stream("b"); x = [a.random() for _ in range(4000)]; self.assertEqual(x, [b.random() for _ in range(4000)]); self.assertNotEqual(x[0], c.random())
        self.assertLess(abs(statistics.mean(x) - .5), .02); self.assertTrue(0 <= min(x) < .01 < .99 < max(x) < 1); self.assertEqual(len(a.randbytes(28)), 28); self.assertEqual({a.randrange(3) for _ in range(99)}, {0, 1, 2})
if __name__ == "__main__": unittest.main()
