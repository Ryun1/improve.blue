"""OFFLINE, not a strategy: the planner with the whole scenario in its hands, to show what foresight is worth,
and a lower bound that no strategy can beat.   offline.py [--n N] [--seeds A-B] [--bound | --best | --width W] [--each]
--width W: a beam of W wallets; --best: the best of four settings, slow."""
import collections, math, sys
from multiprocessing import Pool
import breakdown, planner_v1 as planner
from planner_v1 import *
from sim import *

class Offline(planner.Planner):
    """Knows every arrival and payment to come. Same candidates as Planner; the estimates of the future are replaced by the facts."""
    def __init__(self, scen, **kw):
        super().__init__(**kw); keys, steps = scen; self.steps = steps; self.flatpay = []; self.ask = collections.defaultdict(list)
        for s, (_, _, pays) in enumerate(steps):
            for outs in pays:
                for k in {k for o in outs for k in o.assets}: self.ask[k].append((s, len(self.flatpay)))
                self.flatpay.append((s, outs))
        self.arr = [sorted(c for _, c, a in x[0] if not a) for x in steps]; self.need_coin = [[sum(o.coin for o in outs) + 1200000 for outs in x[2]] for x in steps]
        self.D = int(self.p.get("deep", 4)); self.tables()
    def tables(self):
        """H[s][n]: bytes to pay from the start of step s with n useful UTxOs (exact arrivals and burst sizes)."""
        top = 260; H = [[37. * n for n in range(top + 2)]]; self.inner = []
        for s in range(len(self.steps) - 1, 0, -1):
            b = len(self.steps[s][2]); arr = len(self.arr[s]); old = H[-1]; rows = [None] * (b + 1)
            # W[j][m]: j payments made, m made as change (m extra UTxOs next step); here n counts what is spendable now
            rows[b] = [[old[min(top + 1, n + m)] for m in range(2 * b + 1)] for n in range(top + 2)]
            for j in range(b - 1, -1, -1):
                nxt = rows[j + 1]
                rows[j] = [[(FAILED / BY + nxt[0][m]) if n == 0 else min(39 + nxt[n - 1][m], 66 + nxt[n - 1][m + 1], 132 + nxt[n - 1][m + 2]) for m in range(2 * j + 1)] for n in range(top + 2)]
            self.inner.append(rows); H.append([rows[0][min(top + 1, n + arr)][0] for n in range(top + 2)])
        self.inner.append(None); self.inner.reverse(); H.reverse(); self.H = H   # H[i] is the start of step i+1
    def watch(self, v, outs):
        self.now = v.step; super().watch(v, outs); pays = self.need_coin[v.step]; self.rest = pays[self.pos:]
        self.after = (1.,) * len(self.rest); self.later = 0
        self.nextsteps = [s for s in range(v.step + 1, min(len(self.steps), v.step + 1 + self.D))]
        self.next = (0.,) * 5; self.G = self.H[min(v.step, len(self.H) - 1)]
        todo = [q for s in range(v.step, min(len(self.steps), v.step + 25)) for q in self.need_coin[s]]; self.flat = sorted(todo); self.top = self.flat[-1]
        # recompute with the facts in place
        self.ptok = [self.tokinfo(c, a, least_cached(a)) for _, c, a in v.pending if a]; self.tok = {i: self.tokinfo(u[1], u[2], v.least[i]) for i, u in v.utxos.items() if u[2]}
        self.base_tok = sum(x[2] for x in self.tok.values()) + sum(x[2] for x in self.ptok); q = self.quality
        self.base_good = sum(x[3] for x in self.tok.values()) + sum(x[3] for x in self.ptok) + sum(q(c) for c, _ in self.ada) + sum(map(q, self.pada))
        left = len(self.flatpay) - self.n; self.keycost = 101 * BY * (.4 if left > 20 else 1 - .03 * left); self.acccost = 139 * BY * (0 if left > 20 else 1 if left == 0 else .5)
    def future(self, a):
        """Lovelace still to pay for one UTxO with these tokens, given who asks for them and when."""
        times = [(k, [x for x in self.ask.get(k, ()) if x[1] >= self.n]) for k in a]; live = [(k, x) for k, x in times if x]
        if not live: return 37 * BY, 0
        first = min(x[0][1] for _, x in live); cost = 37 * BY; dead = [k for k, x in times if not x]; put = collections.Counter(); entry = lambda k: BY * (31 + len(k[1]) + 5)
        if dead: cost += 66 * BY + sum(map(entry, dead))
        for k, x in live:
            m = sum(1 for y in x if y[1] != first) + 0
            if k[1] and a[k] == 1: m = min(m, 1)
            cost += m * (entry(k) + self.p.get('own', 100) * BY)
        same = collections.Counter(x[0] for _, xs in live for x in dict.fromkeys(xs)); bystep = collections.defaultdict(set)
        for _, xs in live:
            for s, i in xs: bystep[s].add(i)
        f = min(bystep); hit = len(bystep[f]) - 1
        if hit: cost += FAILED * hit * .95       # two payments of one step want this UTxO
        return cost, 1
    def tokinfo(self, c, a, least):
        s = c - least; f, r = self.future(a); return (s, 44 * value_size(c, a), f + r * self.p["fat"] * BY * (1 - self.quality(s + 900000)), self.p["tokgood"] * self.quality(s))
    def group(self, a):
        f = value_size(0, a) - 1; c, r = self.future(a); return a, least_cached(a), 60 + f, 44 * f + 220, c, r * self.p["fat"] * BY
    def groupings(self, left):
        res = super().groupings(left)
        if len(left) > 1:
            by = collections.OrderedDict()
            for k in sorted(left): by.setdefault(next((x[1] for x in self.ask.get(k, ()) if x[1] >= self.n), None), {})[k] = left[k]
            if 1 < len(by): res.append(tuple(self.group(y) for a in by.values() for y in split_big(a)))
            soon = sorted((x, a) for x, a in by.items() if x is not None)[:3]
            for m in range(1, len(soon) + 1):
                own = [a for _, a in soon[:m]]; other = {k: q for k, q in left.items() if not any(k in a for a in own)}
                res.append(tuple(self.group(y) for a in own + [other] if a for y in split_big(a)))
        for k, q in list(left.items()):              # cut a kind so that two payments of one step both find it
            at = collections.Counter(x[0] for x in self.ask.get(k, ()) if x[1] >= self.n)
            if at and q > 1:
                s = min(at); 
                if at[s] > 1:
                    asks = [sum(o.assets.get(k, 0) for o in outs) for t, outs in self.flatpay if t == s and any(k in o.assets for o in outs)]
                    if sum(asks) <= q:
                        parts = asks[:-1] + [q - sum(asks[:-1])]; other = {j: x for j, x in left.items() if j != k}
                        g = [list(self.group({k: x})) for x in parts]
                        for x in g: x[4] = 120 * BY
                        res.append(tuple([tuple(x) for x in g] + [self.group(y) for y in (split_big(other) if other else [])]))
        return res
    def burst(self, ada, tok, acc, odds):
        """Now: what is left of this step. Next: the coming steps, each from the same wallet plus what arrives."""
        if self.rest and odds is self.after: return self.serve([self.rest], ada, tok, acc)
        if odds is self.after: return 0.
        a = ada; total = 0.; w = 1.
        for s in self.nextsteps:
            if self.arr[s]: a = sorted(a + self.arr[s])
            total += w * self.serve([self.need_coin[s]], a, tok, acc); w *= .8
        return total / max(1, min(self.p["heff"], self.t))
    def serve(self, bursts, ada, tok, acc):
        keep = self.sizes; self.sizes = bursts; r = super().burst(ada, tok, acc, (1.,) * len(bursts[0])) - 66 * BY * len(bursts[0]); self.sizes = keep; return r

def beam(scen, width=6, branch=4, **kw):
    """Plays the scenario with `width` wallets side by side, ranked by lovelace paid + estimate to come. Returns the transactions of the best."""
    keys, steps = scen; o = Offline(scen, **kw); pos = 0
    live = [dict(g=0, utxos={}, least={}, account=0, n=0, txs=None, back=0, left=0, pending=[])]
    for step, (arrive, acc, pays) in enumerate(steps):
        for w in live:
            w["utxos"] = dict(w["utxos"]); w["least"] = dict(w["least"])
            for u in arrive: w["utxos"][w["n"]] = u; w["least"][w["n"]] = least_coin(u[2]); w["n"] += 1
            w["account"] += acc; w["left"] = w["account"]; w["back"] = 0; w["pending"] = []
        for j, outs in enumerate(pays):
            new = []; fl = floor_fee(outs)
            for w in live:
                v = View(w["utxos"], w["left"], w["pending"], step, keys, w["least"]); o.n = pos; o.step = step if j else -1; o.pos = j; o.back = w["back"]
                tx = o.pay(v, outs); n = 0
                for price, spec in (o.found if tx else ()):
                    t = o.build(spec)
                    if t is None: continue
                    new.append((w["g"] - fl + price, w["g"] + t.fee - fl, w, t)); n += 1
                    if n == branch: break
                if not n: new.append((w["g"] + FAILED + 3000 * (len(o.flatpay) - pos), w["g"] + FAILED, w, None))
            new.sort(key=lambda x: x[:2]); live = []; seen = set()
            for f, g, w, t in new:
                x = dict(w, g=g, txs=(w["txs"], t))
                if t:
                    x["utxos"] = {i: u for i, u in w["utxos"].items() if i not in t.inputs}; x["left"] = w["left"] - t.withdraw; x["back"] = w["back"] + t.deposit
                    x["pending"] = w["pending"] + [(k, c, dict(a)) for k, c, a in t.change]
                sig = (g, tuple(sorted(u[1] for u in x["utxos"].values())), tuple(sorted(p[1] for p in x["pending"])))
                if sig in seen: continue
                seen.add(sig); live.append(x)
                if len(live) == width: break
            pos += 1
        for w in live:
            for u in w["pending"]: w["utxos"][w["n"]] = u; w["least"][w["n"]] = least_coin(u[2]); w["n"] += 1
            w["account"] = w["left"] + w["back"]
    def final(w): return w["g"] + 44 * (37 * len(w["utxos"]) + 101 * len({u[0] for u in w["utxos"].values()}) + 139 * (w["account"] > 0))
    t = min(live, key=final)["txs"]; txs = []
    while t: txs.append(t[1]); t = t[0]
    return txs[::-1]
class Replay:
    def __init__(self, txs): self.txs = iter(txs)
    def pay(self, v, outs): return next(self.txs)

def bound(scen):
    """(lovelace, failed payments) that no strategy can avoid. Counted: tokens that must be put back, one change output or
    deposit or withdrawal per payment, UTxOs conserved, and payments that find too few UTxOs or tokens in their step."""
    keys, steps = scen; first = collections.defaultdict(lambda: 10 ** 9); have = collections.Counter(); arrived = 0; fails = 0; entries = collections.Counter(); asks = collections.defaultdict(list); T = 0
    boxes = []
    for s, (arr, _, pays) in enumerate(steps):
        for u in arr:
            arrived += 1; boxes.append((s, u[2]))
            for k in u[2]: entries[k] += 1; first[k] = min(first[k], s)
        lost = max(0, len(pays) - arrived) if s == 1 else 0; count = collections.Counter(k for outs in pays for k in {k for o in outs for k in o.assets})
        for k, m in count.items():
            if first[k] == s or s == 1: lost = max(lost, m - entries[k])
        fails += lost
        for outs in pays:
            for k in {k for o in outs for k in o.assets}: asks[k].append(T)
            T += 1
    # A kind sent by m payments that arrived in e UTxOs is put back at least m - e times. A kind that arrived in one UTxO which has to be
    # opened (a sent kind is only there) is put back max(1, m) times, one less if the opening payment sends it: the best case is taken off.
    back = collections.Counter({k: max(0, len(m) - entries[k]) for k, m in asks.items()}); sent = collections.defaultdict(set); off = 0
    for k, m in asks.items():
        for x in m: sent[x].add(k)
    size = lambda k: len(k[1]) + 2
    for s, a in boxes:
        sole = {k for k in a if entries[k] == 1}
        if len(a) > 1 and any(asks.get(k) for k in sole):
            for k in sole: back[k] = max(1, len(asks.get(k, ())))
            off += max(sum(size(k) + 31 for k in sent[x] & sole) for x in {x for k in a for x in asks.get(k, ())})
    policies = {k[0] for k, n in back.items() if n}
    m = T - fails; byt = max(0, sum(n * size(k) for k, n in back.items()) + 31 * len(policies) - off); C = max(0, m - arrived)
    struct = 36 * (arrived - m) + 102 * C + 37 * (m - C); return max(0, BY * (struct + byt)) + FAILED * fails, fails

def one(job):
    cls, seed, i, kw = job; sc = scenario(cls, "%s/%s" % (seed, i)); b = bound(sc); best = None
    for k in kw:
        k = dict(k); w = k.pop("width", 0); s = breakdown.Spy(Replay(beam(sc, w, **k)) if w else Offline(sc, **k)); r = play(s, sc); s.c["sweep"] = r["sweep"]; s.c["failed"] = FAILED * r["failed"]
        if best is None or r["cost"] < best[0]["cost"]: best = r, s.c, k
    return job, b, best
if __name__ == "__main__":
    a = sys.argv[1:]; n = 2; lo, hi = 1, 3; kw = [{}]; show = False
    while a:
        x = a.pop(0)
        if x == "--n": n = int(a.pop(0))
        elif x == "--seeds": lo, hi = map(int, a.pop(0).split("-"))
        elif x == "--each": show = True
        elif x == "--bound": kw = []
        elif x == "--width": kw = [dict(width=int(a.pop(0)))]
        elif x == "--best": kw = [{}, dict(deep=8.), dict(width=5), dict(width=5, own=60.)]
    S = collections.defaultdict(collections.Counter)
    with Pool(2) as p:
        for (cls, seed, i, _), (b, f), best in p.imap_unordered(one, [(c, s, i, kw) for s in range(lo, hi + 1) for i in range(n) for c in CLASSES]):
            for key in (cls, seed): S[key].update(asked=120, bound=b, bfail=f)
            if best and show: print(cls, seed, i, best[0]["cost"], best[0]["failed"], b, flush=True)
            assert not best or best[0]["cost"] >= b, "the bound is wrong"
            if best:
                for key in (cls, seed): S[key].update(cost=best[0]["cost"], nfail=best[0]["failed"], **{x: best[1][x] for x in breakdown.PARTS})
    for key in S:
        t = S[key]; q = t["asked"]; print("%-7s offline %6.0f (failed %d) | bound %6.0f (failed %d) | %s" % (key, t["cost"] / q, t["nfail"], t["bound"] / q, t["bfail"], " ".join("%s %.0f" % (x, t[x] / q) for x in breakdown.PARTS)))
