"""The generator: 200 scenarios of each class, made once."""
import collections, functools, statistics, unittest
import gen, ledger
from gen import CLASSES, TRAFFIC, scenario
@functools.lru_cache(None)
def made(cls):
    """200 scenarios of a class: [(keys, steps, books)]"""
    res = []
    for i in range(200): books = []; keys, steps = scenario(cls, "test/%d" % i, books=books); res.append((keys, steps, books))
    return res
def sent(outs):
    total = collections.Counter()
    for o in outs: total.update(o.assets)
    return total
def packed(assets): return sum(ledger.least_coin(g) for g in ledger.pack(assets))
def roomy(assets): return 60_000_000 + 4310 * sum(45 + len(n) for _, n in assets) + 1_300_000 * (len(assets) // 40)      # quick, and never below packed()
class Scenarios(unittest.TestCase):
    def test_level(self):
        for cls in CLASSES:
            m = statistics.median(b[-1][0] / b[0][0] for _, _, b in made(cls)); self.assertTrue(.67 < m < 1.5, (cls, m))
    def test_lengths(self):
        n = [sum(len(s[2]) for s in steps) for cls in CLASSES for _, steps, _ in made(cls)]
        self.assertTrue(60 <= min(n) and max(n) <= 240, (min(n), max(n))); self.assertLess(abs(statistics.mean(n) - 150), 10)
    def test_shapes(self):
        for cls, (lo, hi) in CLASSES.items():
            for keys, steps, _ in made(cls):
                self.assertTrue(lo <= len(steps[0][0]) <= hi and 1 <= keys <= 8 and steps[0][2] == [] and steps[-1][2])
                for come, credit, pays in steps:
                    self.assertTrue(type(credit) is int and credit >= 0)
                    for k, c, a in come: self.assertTrue(0 <= k < keys and type(c) is int and c >= ledger.min_ada(c, a) and ledger.value_size(c, a) <= ledger.MAX_VALUE and all(q > 0 for q in a.values()))
                    for outs in pays:
                        self.assertTrue(1 <= len(outs) <= 3)
                        for o in outs: self.assertTrue(o.address in (29, 57) and o.coin >= ledger.min_ada(o.coin, o.assets, o.address) and all(q > 0 for q in o.assets.values()))
    def test_accounts(self):
        """As often in use at the start as on mainnet, and part of what the wallet has."""
        for cls in CLASSES:
            able = [w for w in TRAFFIC["wallets"][cls] if gen.able(w)]; real = statistics.mean(w["account"] > 0 for w in able)
            self.assertLess(abs(statistics.mean(steps[0][1] > 0 for _, steps, _ in made(cls)) - real), .12, cls)
            for _, steps, books in made(cls): self.assertEqual(books[0][0], steps[0][1] + sum(c for _, c, _ in steps[0][0]))
    def test_affordable(self):
        """After every payment the books hold the min-ADA of the tokens, packed as tightly as the limits allow, 1 ADA, and
        0.5 ADA for the fee; and no payment sends what the wallet does not hold, by a count that does not use the books."""
        for cls in CLASSES:
            for _, steps, books in made(cls):
                held = collections.Counter(); n = 0
                for come, _, pays in steps:
                    for _, _, a in come: held.update(a)
                    for outs in pays:
                        n += 1; held.subtract(sent(outs)); self.assertTrue(all(q >= 0 for q in held.values())); held = +held; ada, tokens = books[n]; self.assertEqual(tokens, held)
                        if ada < roomy(held): self.assertGreaterEqual(ada, packed(held) + 1_500_000)
                self.assertEqual(len(books), n + 1)
    def test_repeated_kinds(self):
        most = n = 0
        for cls in CLASSES:
            for _, steps, _ in made(cls):
                pays = [set(t) for s in steps for outs in s[2] if (t := sent(outs))]; use = collections.Counter()
                for p in pays: use.update({k: 1 / len(p) for k in p})                             # one of several kinds counts for its part, as in the data
                n += len(pays); most += max(use.values(), default=0)
        self.assertGreater(n, 2000); self.assertLess(abs(most / n - TRAFFIC["kind_repeat"][0]), .05)
    def test_a_token_goes_and_comes_back(self):
        back = 0
        for _, steps, _ in made("medium"):
            held = collections.Counter(); gone = set()
            for come, _, pays in steps:
                for _, _, a in come: back += len(gone & set(a)); gone -= set(a); held.update(a)
                for outs in pays: held.subtract(t := sent(outs)); gone |= {k for k in t if not held[k]}
        self.assertGreater(back, 20)
if __name__ == "__main__": unittest.main()
