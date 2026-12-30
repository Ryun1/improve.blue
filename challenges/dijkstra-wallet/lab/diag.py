"""diag.py [--n N] [--why] [--set NAME=VALUE] FILE:CLASS|RULE ... -- SEED...   where the score comes from, per wallet class.
Same scenarios and same sim.play as run.py; scenarios are cached in $LAB_CACHE if set."""
import collections, importlib, os, pickle, sys
import sim, rules
from sim import *
def scen(cls, seed, i):
    d = os.environ.get("LAB_CACHE"); f = d and os.path.join(d, "%s-%d-%d.pkl" % (cls, seed, i))
    if f and os.path.exists(f): return pickle.load(open(f, "rb"))
    s = sim.scenario(cls, "%d/%d" % (seed, i))
    if f:
        t = "%s.%d" % (f, os.getpid()); pickle.dump(s, open(t, "wb")); os.replace(t, f)
    return s
def why(v, outs):
    """Why a payment could not be made: what is short, and whether own pending change would have had it."""
    need = collections.Counter(); have = collections.Counter(); later = collections.Counter()
    for o in outs: need.update(o.assets)
    for u in v.utxos.values(): have.update(u[2])
    for _, _, a in v.pending: later.update(a)
    if any(have[k] + later[k] < q for k, q in need.items()): return "token gone"
    if any(have[k] < q for k, q in need.items()): return "token pending"
    if not v.utxos: return "no utxo"
    want = sum(o.coin for o in outs) + 200000; free = sum(u[1] - (v.least[i] if u[2] else 0) for i, u in v.utxos.items()) + v.account
    soon = sum(c - (least_coin(a) if a else 0) for _, c, a in v.pending)
    return "ada gone" if free + soon < want else "ada pending" if free < want else "OTHER"
class Watch:
    def __init__(self, s): self.s = s; self.c = collections.Counter(); self.fails = []
    def pay(self, v, outs):
        tx = self.s.pay(v, outs); c = self.c
        if tx is None: c["f:" + why(v, outs)] += FAILED; self.fails.append((v, outs)); return tx
        keys = len({v.utxos[i][0] for i in tx.inputs}); parts = {"inputs": 1628 * (len(tx.inputs) - 1), "witnesses": 4444 * (keys - 1),
            "withdraw": 44 * (134 + ulen(tx.withdraw)) if tx.withdraw else 0, "deposit": 44 * (34 + ulen(tx.deposit)) if tx.deposit else 0,
            "change ada": sum(44 * output_size(k, a) for _, k, a in tx.change if not a), "change token": sum(44 * output_size(k, a) for _, k, a in tx.change if a)}
        
        if not any(o.assets for o in outs): parts["token carried"] = parts.pop("change token")
        c.update(parts); c["rest"] += tx.fee - floor_fee(outs) - sum(parts.values())
        g = "TOK" if any(o.assets for o in outs) else "ADA"; c["#n" + g] += 1
        for k, x in parts.items(): c["#" + g + k] += x
        c["#chg"] += len(tx.change); c["#dep"] += tx.deposit > 0; c["#wd"] += tx.withdraw > 0; c["#in"] += len(tx.inputs); c["#k"] += keys
        return tx
if __name__ == "__main__":
    a = sys.argv[1:]; n = 4; show = False; names = []
    while a:
        x = a.pop(0)
        if x == "--n": n = int(a.pop(0))
        elif x == "--why": show = True
        elif x == "--set": k, x = a.pop(0).split("="); setattr(sim, k, int(x))
        elif x == "--": break
        else: names.append(x)
    seeds = [int(x) for x in a]; import run
    for name in names:
        per = collections.Counter(); print("==", name)
        for cls in sim.CLASSES:
            t = collections.Counter(); w = collections.Counter()
            for s in seeds:
                q = collections.Counter()
                for i in range(n):
                    o = Watch(run.make(name)); r = sim.play(o, scen(cls, s, i)); q.update(r); w.update(o.c)
                    if show:
                        for v, outs in o.fails:
                            U = v.utxos.values(); K = {k for x in outs for k in x.assets}
                            print("  %s %d/%d step %d %s: asks %s | ada-only %s | token %s | account %.0f | pending %s" % (cls, s, i, v.step, why(v, outs), [(x.coin // ADA, len(x.assets)) for x in outs],
                                sorted(u[1] // ADA for u in U if not u[2])[::-1][:6], ["%.1f/%.1f/%d%s" % (u[1] / ADA, v.least[j] / ADA, len(u[2]), "*" if K & set(u[2]) else "") for j, u in v.utxos.items() if u[2]][:12], v.account / ADA,
                                ["%d/%d%s" % (c // ADA, len(a), "*" if K & set(a) else "") for _, c, a in v.pending]))
                t.update(q); per[s] += q["cost"] / q["asked"] / 3
            w["sweep"] = t["sweep"]; m = t["asked"]
            print("%-6s %6.0f fail %.2f%% | %s" % (cls, t["cost"] / m, 100 * t["failed"] / m, "  ".join("%s %.0f" % (k, w[k] / m) for k in sorted(w) if w[k] and k[0] != "#")))
            for g in ("ADA", "TOK"): print("        a payment %s tokens (%.0f%%): " % ("with" if g == "TOK" else "without", 100 * w["#n" + g] / m) + "  ".join("%s %.0f" % (k[4:], w[k] / w["#n" + g]) for k in sorted(w) if k[:4] == "#" + g and w[k]))
            print("        per payment: " + "  ".join("%s %.2f" % (k[1:], w[k] / m) for k in ("#in", "#k", "#chg", "#dep", "#wd")) + "  utxos %.1f locked %.1f" % (t["count"] / t["steps"], t["locked"] / t["steps"] / 1e6))
        print("SCORE %.0f | %s" % (sum(per.values()) / len(seeds), " ".join("%.0f" % per[s] for s in seeds)), flush=True)
