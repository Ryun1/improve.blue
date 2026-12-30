"""ablate.py N SEED...   HalfAndHalf with one part changed at a time (text replacements on simple.py)."""
import os, sys
from multiprocessing import Pool
import diag, sim
PARTS = {
 "the rule": [],
 "KEEP 1": [("KEEP = 5", "KEEP = 1")], "KEEP 3": [("KEEP = 5", "KEEP = 3")], "KEEP 8": [("KEEP = 5", "KEEP = 8")],
 "LEAST 1 ADA": [("LEAST = 3", "LEAST = 1")], "LEAST 10 ADA": [("LEAST = 3", "LEAST = 10")],
 "CUT 1": [("CUT = 0.5", "CUT = 1")], "always one kind per output": [("CUT = 0.5", "CUT = 0")], "never cut tokens": [("CUT = 0.5", "CUT = 1e6")],
 "no half to the account": [("elif over > half: new, deposit = half, over - half", "")],
 "withdraw only what is short": [("if over < 0 < missing: new, withdraw = half, half - over", "if False: pass")],
 "neither half": [("elif over > half: new, deposit = half, over - half", ""), ("if over < 0 < missing: new, withdraw = half, half - over", "if False: pass")],
 "all change to UTxOs": [("elif over > half: new, deposit = half, over - half", ""), ("int(new > max(ada))", "1")],
 "largest change also to account": [("int(new > max(ada))", "0")],
 "largest ADA UTxO, not smallest enough": [("U[i][0] != U[ids[0]][0], U[i][1], i", "U[i][0] != U[ids[0]][0], -U[i][1], i")],
 "ignore keys": [("bool(ids) and U[i][0] != U[ids[0]][0], ", "")],
 "token UTxO: ignore kinds": [("need[k] - have[k]), len(U[i][2]), i", "need[k] - have[k]), i")],
 "account carrier: any UTxO": [("key=lambda i: (len(U[i][2]), U[i][1], i))\n", "key=lambda i: (U[i][1], i))\n")],
}
PARTS["short version"] = PARTS["withdraw only what is short"] + PARTS["ignore keys"] + PARTS["token UTxO: ignore kinds"]
SRC = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "simple.py")).read(); MADE = {}
def make(part):
    if part not in MADE:
        s = SRC
        for a, b in PARTS[part]: assert s.count(a) == 1, (part, a); s = s.replace(a, b)
        d = {"__name__": "ablated"}; exec(s, d); MADE[part] = d["HalfAndHalf"]
    return MADE[part]()
def Short(): return make("short version")      # run.py --module ablate:Short
def one(j):
    part, cls, s, i = j; r = sim.play(make(part), diag.scen(cls, s, i)); return j, r["cost"] / r["asked"], r["failed"] / r["asked"]
if __name__ == "__main__":
    n, seeds = int(sys.argv[1]), [int(x) for x in sys.argv[2:]]; R = {}
    with Pool(2) as p:
        for j, c, f in p.imap_unordered(one, [(q, c, s, i) for c in sim.CLASSES for s in seeds for i in range(n) for q in PARTS], 8): R[j] = c, f
    for q in PARTS:
        g = lambda k, cs, ss: sum(R[q, c, s, i][k] for c in cs for s in ss for i in range(n)) / len(cs) / len(ss) / n
        d = [g(0, sim.CLASSES, [s]) - sum(R["the rule", c, s, i][0] for c in sim.CLASSES for i in range(n)) / 3 / n for s in seeds]; m = sum(d) / len(d)
        print("%-40s %6.0f | %s | failed %.2f%% | %+6.0f +- %.0f" % (q, g(0, sim.CLASSES, seeds), " ".join("%6.0f" % g(0, [c], seeds) for c in sim.CLASSES), 100 * g(1, sim.CLASSES, seeds), m, (sum((x - m) ** 2 for x in d) / max(1, len(d) - 1) / len(d)) ** .5))
