"""breakdown.py [--n N] [--only TEXT] [--module FILE:CLASS] SEED...   where the score of each strategy comes from.
Lovelace per payment asked. Same scenarios as run.py; the score is recomputed from the parts and compared."""
import collections, sys
from multiprocessing import Pool
import sim, rules
from sim import *
from run import make
PARTS = ("failed", "inputs", "witness", "change", "tokens", "withdraw", "deposit", "burnt", "sweep")
def parts(view, outs, tx):
    c = collections.Counter(); keys = len({view.utxos[i][0] for i in tx.inputs}); n = len(tx.inputs)
    c["inputs"] = 44 * (36 * (n - 1) + ulen(n) - 1); c["witness"] = 44 * 101 * (keys - 1)
    for k, coin, a in tx.change:
        c["change"] += 44 * output_size(coin, {}); c["tokens"] += 44 * (output_size(coin, a) - output_size(coin, {}))
    if tx.withdraw: c["withdraw"] = 44 * (33 + ulen(tx.withdraw) + 101)
    if tx.deposit: c["deposit"] = 44 * (34 + ulen(tx.deposit))
    c["burnt"] = tx.fee - floor_fee(outs) - sum(c.values()); return c
class Spy:
    def __init__(self, s): self.s, self.c, self.log = s, collections.Counter(), []
    def pay(self, v, outs):
        tx = self.s.pay(v, outs)
        if tx is None: self.c["failed"] += FAILED; self.log.append((v.step, sum(o.coin for o in outs), sum(u[1] for u in v.utxos.values()), v.account, len(v.utxos), len(v.pending), [len(o.assets) for o in outs]))
        else: self.c.update(parts(v, outs, tx)); self.c["n_wd"] += tx.withdraw > 0; self.c["n_dep"] += tx.deposit > 0; self.c["n_in"] += len(tx.inputs); self.c["n_ch"] += len(tx.change)
        return tx
def one(job):
    name, cls, seed, i = job; s = Spy(make(name)); r = sim.play(s, sim.scenario(cls, "%d/%d" % (seed, i)))
    s.c["sweep"] = r["sweep"]; s.c["asked"] = r["asked"]; s.c["cost"] = r["cost"]
    assert r["cost"] == sum(s.c[p] for p in PARTS); return job, s.c, s.log
if __name__ == "__main__":
    a = sys.argv[1:]; names = []; n = 6; seeds = []; only = None; show = False
    while a:
        x = a.pop(0)
        if x == "--module": names.append(a.pop(0))
        elif x == "--only": only = a.pop(0)
        elif x == "--n": n = int(a.pop(0))
        elif x == "--fails": show = True
        else: seeds.append(int(x))
    names += [k for k in rules.RULES if only is not None and only in k]
    T = collections.defaultdict(collections.Counter)
    with Pool(2) as p:
        for (name, cls, seed, i), c, log in p.imap_unordered(one, [(m, c, s, i) for m in names for c in CLASSES for s in seeds for i in range(n)], 2):
            T[name, cls].update(c)
            if show and log: print(name, cls, seed, i, log)
    print("%-28s %-6s %7s | %s | in/pay ch/pay wd%% dep%%" % ("strategy", "class", "score", " ".join("%8s" % x for x in PARTS)))
    for m in names:
        for cls in list(CLASSES) + ["mean"]:
            t = T[m, cls] if cls != "mean" else sum((T[m, c] for c in CLASSES), collections.Counter()); q = t["asked"]
            print("%-28s %-6s %7.0f | %s | %5.2f %5.2f %4.0f %4.0f" % (m[:28], cls, t["cost"] / q, " ".join("%8.0f" % (t[x] / q) for x in PARTS), t["n_in"] / q, t["n_ch"] / q, 100 * t["n_wd"] / q, 100 * t["n_dep"] / q))
