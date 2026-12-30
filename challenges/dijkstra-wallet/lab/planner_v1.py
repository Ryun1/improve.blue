"""The first planner, made for the first simulator (120 payments, own change locked until it confirms); kept for offline.py
and as the starting point that planner.py is compared with. Online strategy: every payment is a small optimisation. Enumerate transactions (inputs, change, account), price
each as  bytes paid now + estimated cost of the wallet left behind, take the cheapest. Uses the published
distributions (burst sizes, payment sizes, token odds, 120 payments), the View, and what it saw before."""
import bisect, collections, functools, itertools, math, random
from sim import *

BY = 44
P = dict(heff=1.0, fat=60, keyfut=0.6, lock=1.0, tokgood=0.5, risk=0.05)
UNLOCK = 950000                                 # min-ADA that comes free when one token UTxO joins another
AFTER = {1: (.08, .03, .01, .01), 2: (.375, .125, .125), 3: (1 / 3, 1 / 3), 4: (1.,), 5: ()}   # odds that 1, 2, .. more payments follow in this step
NEXT = (1., .08, .03, .01, .01)
PICKS = 1.16 * .19 * 1.15                       # token kinds asked for by one payment
PAIRS = .21 / 1.13                              # payments that follow in the same step, per payment
KIND = 48 * BY                                  # bytes of one more kind in a change output
N = 120

def sample_payments(m, seed=7):
    r = random.Random(seed); out = []
    for _ in range(m):
        q = []
        for _ in range(r.choices([1, 2, 3], [88, 8, 4])[0]):
            tok = r.random() < .19 and r.random() < .6
            q.append((0, 1.2 * ADA) if tok else (r.uniform(.005, .3), r.lognormvariate(math.log(100 * ADA), 2)))
        out.append(q)
    return out
def stratified(m, seed):
    """m bursts of 5 payments; per position the m sizes are spread evenly over the distribution."""
    big = sample_payments(m * 40, seed); r = random.Random(seed); cols = []
    for _ in range(5):
        r.shuffle(big); s = sorted(big, key=lambda q: sum(min(u * 2000 * ADA, x) if u else x for u, x in q)); k = len(s) // m
        col = [s[i * k + r.randrange(k)] for i in range(m)]; r.shuffle(col); cols.append(col)
    return list(zip(*cols))
BURSTS = stratified(32, 1)

@functools.lru_cache(None)
def count_table(risk=1.):
    """G[t][n]: bytes still to pay with t payments to go and n UTxOs that can each pay for something."""
    top = 260; G = [[37. * n for n in range(top + 2)]]
    fails = [0, .13, .05, .02, .01] ; g = [1.13] + fails[1:] + [0] * (top + 2)
    for t in range(1, N + 1):
        old = G[-1]; mix = lambda n: .32 * old[min(n + 1, top + 1)] + .68 * old[n]; row = []
        for n in range(top + 2):
            a = min(39 + mix(n - 1) if n else 1e9, 66 + mix(n), 132 + mix(min(n + 1, top + 1)), 198 + mix(min(n + 2, top + 1)))
            row.append(a + risk * g[n] / 1.13 * FAILED / BY)
        G.append(row)
    return G
@functools.lru_cache(None)
def bundle_table(h):
    """f[t][k]: lovelace still to pay because k of the wallet's h kinds sit in one UTxO, t payments to go; it may be split when it is opened."""
    top = min(h, 60); rate = PICKS / h; f = [[0.] + [37. * BY] * top]; one = (66 + 37) * BY
    for t in range(1, N + 1):
        old = f[-1]; row = [0.]
        best = [0.] * (top + 1)                        # cheapest way to put k kinds back
        for k in range(1, top + 1): best[k] = min(66 * BY - 0 + old[g] + g * KIND + best[k - g] for g in ({k, 1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48} if k <= 48 else {k, 12, 16, 24, 32, 48}) if g <= k)
        for k in range(1, top + 1):
            p = min(1, k * rate); stay = .35 * best[k] + .65 * best[k - 1]
            row.append(old[k] * (1 - p) + p * (36 * BY + PAIRS * PICKS * FAILED * k / h + stay))
        f.append(row)
    return f
def bundle(k, h, t): 
    h = max(h, k, 1); h = h if h <= 12 else 12 + (h - 12) // 4 * 4 if h < 60 else 60 + (h - 60) // 20 * 20; f = bundle_table(h)[t]
    return f[k] if k < len(f) else f[-1] * k / (len(f) - 1)

class Planner:
    def __init__(self, **kw):
        self.p = {**P, **kw}; self.n = 0; self.step = -1; self.pos = 0; self.back = 0
    # ---- what the wallet knows
    def watch(self, v, outs):
        if v.step != self.step: self.step, self.pos, self.back = v.step, 0, 0
        self.pos += 1; self.n += 1; self.t = t = max(0, N - self.n); self.v = v; U = v.utxos
        held = set(); held.update(*(u[2] for u in U.values()), *(p[2] for p in v.pending)); self.h = max(1, len(held))
        self.after = AFTER.get(self.pos, ()) if t else (); self.later = sum(self.after); self.next = NEXT[:t]
        self.keycount = [0] * v.keys
        for u in U.values(): self.keycount[u[0]] += 1
        for p in v.pending: self.keycount[p[0]] += 1
        self.locked = set().union(*(p[2] for p in v.pending))
        w = sum(u[1] for u in U.values()) + v.account + sum(p[1] for p in v.pending) - self.out + self.back
        self.sizes = [[sum(int(min(u * w, x)) if u else int(x) for u, x in q) + 1200000 for q in b] for b in BURSTS]
        self.flat = sorted(q for b in self.sizes for q in b); self.top = self.flat[-1]
        self.tok = {i: self.tokinfo(u[1], u[2], v.least[i]) for i, u in U.items() if u[2]}
        self.ada = sorted((u[1], i) for i, u in U.items() if not u[2])
        self.ptok = [self.tokinfo(c, a, least_cached(a)) for _, c, a in v.pending if a]; self.pada = [c for _, c, a in v.pending if not a]
        self.base_tok = sum(x[2] for x in self.tok.values()) + sum(x[2] for x in self.ptok)
        self.base_good = sum(x[3] for x in self.tok.values()) + sum(x[3] for x in self.ptok) + sum(self.quality(c) for c, _ in self.ada) + sum(map(self.quality, self.pada))
        fut = self.p["keyfut"] * min(1, t / 20); self.keycost = 101 * BY * (1 - fut); self.acccost = 139 * BY * (1 - min(1, t / 40))
        self.G = count_table(self.p["risk"])[t]; self.nowcache = {}; self.nextcache = {}
    def quality(self, c): return bisect.bisect_right(self.flat, c) / len(self.flat)
    def tokcost(self, k, s):
        t = self.t; return bundle(k, self.h, t) + min(1., PICKS * k / self.h * t) * self.p["fat"] * BY * (1 - self.quality(s + 900000))
    def tokinfo(self, c, a, least):
        s = c - least; return (s, 44 * value_size(c, a), self.tokcost(len(a), s), self.p["tokgood"] * self.quality(s))
    # ---- expected cost of the next payments of a burst, paid greedily
    def burst(self, ada, tok, acc, odds):
        """ada: sorted coins; tok: [(spare, bytes)] sorted; odds[i]: that payment i happens."""
        n = len(odds)
        if len(ada) >= n and ada[-n] >= self.top: return sum(odds) * 66 * BY
        total = 0.; paybyacc = 170 * BY; everything = sum(ada) + sum(x[0] for x in tok) + acc + UNLOCK * max(0, len(tok) - 1)
        for b in self.sizes:
            a = ada[:]; tk = None; L = acc
            if b[0] > everything: total += FAILED * odds[0]; continue
            for q, p in zip(b, odds):
                i = bisect.bisect_left(a, q)
                if i < len(a): del a[i]; total += p * 2904; continue
                if a and L >= q: del a[0]; L -= q; total += p * paybyacc; continue
                if tk is None: tk = tok[:]
                got = L; c = paybyacc if L else 1320; m = mt = 0
                while a and got < q: got += a.pop(); c += 1584; m += 1
                while tk and (got < q or not m):
                    for j, x in enumerate(tk):
                        if got + x[0] >= q: break
                    x = tk.pop(j); got += x[0] + (UNLOCK if mt else 0); c += 1584 + x[1]; m += 1; mt += 1
                if got < q or not m: total += p * FAILED; break
                L = 0; total += p * c
        return total / len(self.sizes)
    # ---- one set of inputs
    def context(self, ids):
        """Everything that depends on the inputs alone, or None if the tokens do not add up."""
        v = self.v; U = v.utxos; left = {}; gone = set(ids)
        for i in ids:
            for k, q in U[i][2].items(): left[k] = left.get(k, 0) + q
        for k, q in self.need.items():
            r = left.get(k, 0) - q
            if r < 0: return None
            if r: left[k] = r
            else: del left[k]
        cnt = self.keycount[:]
        for i in ids: cnt[U[i][0]] -= 1
        key = max(range(v.keys), key=lambda k: (cnt[k], -k)); keys = len({U[i][0] for i in ids})
        ada = [c for c, i in self.ada if i not in gone]; tok = sorted(x[:2] for i, x in self.tok.items() if i not in gone)
        good = self.base_good - sum(self.tok[i][3] if i in self.tok else self.quality(U[i][1]) for i in ids)
        return dict(ids=ids, left=left, key=key, keys=keys, ada=ada, tok=tok, good=good, tokc=self.base_tok - sum(self.tok[i][2] for i in ids if i in self.tok),
                    coin=sum(U[i][1] for i in ids) - self.out, others=sum(1 for k, x in enumerate(cnt) if x and k != key), nada=sorted(ada + self.pada),
                    lock=len(self.locked | set(left)), size=tx_size(len(ids), self.psizes, 170000, keys), n=len(U) - len(ids) + len(v.pending))
    def estimate(self, x, gs, ex, plan, wd, best=1e18):
        """(price, spec) of a transaction, or None. plan: "dep" | "fee" | "exact" | "merge" | weights of ADA outputs."""
        v = self.v; size = x["size"]; base = 0; coins = []
        for (_, least, fixed, _, _, _), e in zip(gs, ex): c = least + e; coins.append(c); base += c; size += fixed + ulen(c)
        have = x["coin"] - base; dep = 0; outs = (); fee = 0
        if plan == "exact":
            size += 138 if have < -2 ** 32 else 134 + ulen(max(0, -have)); wd = 44 * size + 155381 - have
            if wd <= 0 or wd > v.account: return None
        else:
            if wd: size += 134 + ulen(wd)
            have += wd
            if plan == "fee":
                fee = have
                if not 0 <= have - 44 * size - 155381 < 6000: return None
            elif plan == "dep":
                size += 43 if have > 2 ** 32 else 39; dep = have - 44 * size - 155381
                if dep <= 0: return None
            elif plan == "merge":
                coins[0] += 0; size += 4; r = have - 44 * size - 155381
                if r < 0 or not gs: return None
                coins[0] += r
            else:
                tot = sum(plan); size += sum(61 + ulen(max(0, have * w // tot)) for w in plan); r = have - 44 * size - 155381
                if r < 0: return None
                outs = [r * w // tot for w in plan]
                if min(outs) < 1000000: return None
        if size > MAX_TX - 10: return None
        acc = v.account - wd; nacc = acc + self.back + dep; cost = fee or 44 * size + 155381; cost += x["tokc"]; good = x["good"]; ntok = []
        for (_, least, _, b, f, w), c in zip(gs, coins):
            s = c - least; cost += f + w * (1 - self.quality(s + 900000)); good += self.p["tokgood"] * self.quality(s); ntok.append((s, b))
        for c in outs: good += self.quality(c)
        nn = x["n"] + len(gs) + len(outs); lo = int(good); G = self.G; cost += BY * (G[lo] + (good - lo) * (G[lo + 1] - G[lo]))
        cost += self.keycost * (x["others"] + (nn > 0)) + self.acccost * (nacc > 0)
        cost += 37 * BY * (len(x["ada"]) + len(self.pada) + len(outs) - good)      # the table counts 37 for each useful one, tokcost for each with tokens
        cost += self.p["lock"] * self.later * PICKS * FAILED * x["lock"] / self.h
        if cost + self.floor >= best: return None
        if self.after:
            k = (x["ids"], wd); now = self.nowcache.get(k)
            if now is None: now = self.nowcache[k] = self.burst(x["ada"], x["tok"], acc, self.after)
            cost += now
        if self.t and cost < best:
            nada = sorted(x["nada"] + list(outs)) if outs else x["nada"]
            cost += min(self.p["heff"], self.t) * self.burst(nada, sorted(x["tok"] + [y[:2] for y in self.ptok] + ntok), nacc, self.next)
        return cost, (x, gs, ex, plan, wd)
    def build(self, spec):
        """The exact transaction of a spec."""
        x, gs, ex, plan, wd = spec; v = self.v; ids = x["ids"]; key = x["key"]; keys = x["keys"]
        base = [least + e for (_, least, _, _, _, _), e in zip(gs, ex)]; coin = x["coin"] - sum(base); fee = 170000
        for _ in range(12):
            ch = [[key, c, g] for c, (g, _, _, _, _, _) in zip(base, gs)]; dep = 0
            if plan == "exact": wd = fee - coin
            rest = coin + wd - fee
            if plan == "fee": fee, rest = coin + wd, 0
            if rest < 0 or not 0 <= wd <= v.account: return None
            if plan == "dep": dep = rest
            elif plan == "merge": ch[0][1] += rest
            elif type(plan) is tuple:
                tot = sum(plan); cut = [rest * w // tot for w in plan]; cut[0] += rest - sum(cut); ch += [[key, c, NONE] for c in cut]
            size = tx_size(len(ids), self.psizes + [output_size(c, a) for _, c, a in ch], fee, keys, wd, dep); need = min_fee(size)
            if need <= fee and (plan == "fee" or fee - need < 400): break
            if plan == "fee": return None
            fee = need
        else: return None
        if size > MAX_TX or any(value_size(c, a) > MAX_VALUE or c < min_ada(c, a) for _, c, a in ch): return None
        return Tx(tuple(ids), tuple((k, c, a) for k, c, a in ch), fee, wd, dep)
    # ---- candidates
    def covers(self):
        """Sets of UTxOs that hold the tokens to send."""
        U = self.v.utxos; res = [()]; size = lambda i: self.tok[i][1]
        for k, want in self.need.items():
            new = []
            for ids in res:
                short = want - sum(U[i][2].get(k, 0) for i in ids)
                if short <= 0: new.append(ids); continue
                own = [i for i in self.tok if i not in ids and U[i][2].get(k)]; qty = lambda i: U[i][2][k]
                if sum(map(qty, own)) < short: continue
                new += [ids + (i,) for i in sorted((i for i in own if qty(i) >= short), key=size)[:4]]
                for order in (sorted(own, key=lambda i: -qty(i)), sorted(own, key=size), sorted(own, key=lambda i: size(i) / qty(i))):
                    got = 0; s = []
                    for i in order:
                        if got >= short: break
                        got += qty(i); s.append(i)
                    for i in s[:]:
                        if got - qty(i) >= short: got -= qty(i); s.remove(i)
                    new.append(ids + tuple(s))
                new.append(ids + tuple(own))
            res = list({frozenset(s): s for s in new}.values())[:12]
        return res
    def group(self, a):
        """(assets, min-ada, bytes without the coin, value bytes in lovelace, cost to come, cost to come if short of ADA)"""
        f = value_size(0, a) - 1; k = len(a); return a, least_cached(a), 60 + f, 44 * f + 220, bundle(k, self.h, self.t), min(1., PICKS * k / self.h * self.t) * self.p["fat"] * BY
    def groupings(self, left):
        if not left: return [()]
        ks = sorted(left); res = []; n = len(ks)
        for m in dict.fromkeys(math.ceil(n / g) for g in (n, 1, 2, 3, 4, 6, 8, 12, 16, 24, 40) if g <= n):
            if m > 40: continue
            res.append(tuple(self.group(y) for j in range(m) for y in split_big({k: left[k] for k in ks[j * n // m:(j + 1) * n // m]})))
        if 1 < n and len(self.need) == 1:            # the kind just paid from, on its own
            for k in self.need:
                if k in left: res.append(tuple([self.group({k: left[k]})] + [self.group(y) for y in split_big({j: left[j] for j in ks if j != k})]))
        return res
    def quick(self, ids):
        x = self.context(ids)
        if x is None: return None
        x["groups"] = self.groupings(x["left"]); top = None; plans = [("dep", 0), ((1,), 0)] + ([("merge", 0)] if x["left"] else [("fee", 0)]) + ([("exact", 0), ((1,), self.v.account)] if self.v.account else [])
        cheap = []
        for gs in x["groups"]:
            for plan, wd in plans:
                r = self.estimate(x, gs, (0,) * len(gs), plan, wd, top[0] if top else 1e18)
                if r and (top is None or r[0] < top[0]): top = r
        return top
    def full(self, spec, best):
        x, gs, ex, plan, wd = spec; acc = self.v.account; top = None
        order = [gs] + ([g for g in x["groups"] if g is not gs] if len(x["groups"]) < 4 else [])
        for g in order:
            exs = [ex] if g is gs else [(0,) * len(g)]
            if g: exs += [(3 * ADA,) + (0,) * (len(g) - 1), (3 * ADA,) * len(g), (50 * ADA,) + (0,) * (len(g) - 1)]
            for e in exs:
                for p, w in [("dep", 0), ((1,), 0), ("merge", 0), ((1, 1), 0), ((3, 1), 0), ((1, 1, 1), 0), ((1,) * 5, 0)] + ([("exact", 0)] + [(q, z) for z in (acc, acc // 2) for q in ((1,), (1, 1), (1, 1, 1), (1,) * 5)] if acc else []):
                    if p == "merge" and not g: continue
                    r = self.estimate(x, g, e, p, w, best)
                    if r and r[0] < best: best = r[0]; top = r
        return top
    def input_sets(self):
        v = self.v; U = v.utxos; res = []; want = self.out + 1400000; ada = [i for _, i in self.ada]; coin = lambda i: U[i][1]
        toks = sorted(self.tok, key=lambda i: self.tok[i][1])
        for c in self.covers():
            short = want - sum(self.tok[i][0] for i in c); keys = {U[i][0] for i in c}
            if c: res.append(c)
            e = bisect.bisect_left(self.ada, (short, -1)); enough = ada[e:]; low = ada[:e]
            pick = enough[:3] + enough[-1:] + enough[len(enough) // 2:len(enough) // 2 + 1] + [i for i in enough if U[i][0] in keys][:2] + ada[:2] + low[-1:]
            res += [c + (i,) for i in dict.fromkeys(pick)]
            if not enough or len(ada) > 8:
                for order in [ada[::-1], low, low[::-1]] + ([[i for i in ada[::-1] if U[i][0] == k] for k in range(v.keys)] if v.keys > 1 else []):
                    got = 0; s = []
                    for i in order:
                        if got >= short or len(s) > 300: break
                        got += coin(i); s.append(i)
                    if s and (got >= short or v.account): res.append(c + tuple(s))
            more = [i for i in toks if i not in c]; res += [c + (i,) for i in [i for i in more if self.tok[i][0] >= short][:2] + (more[:2] if v.account else [])]
            got = sum(map(coin, ada))
            if got + v.account < short:
                s = c + tuple(ada[::-1])
                for i in sorted(more, key=lambda i: -self.tok[i][0]):
                    if got + v.account >= short: break
                    got += self.tok[i][0]; s += (i,)
                if len(s) < 300: res.append(s)
                # the min-ADA under many small token UTxOs comes free when they are joined
                s = c + tuple(ada[::-1]); got = sum(map(coin, ada)); size = 36 * len(s); m = len(c)
                more.sort(key=lambda i: -(self.tok[i][0] + UNLOCK) / (36 + self.tok[i][1] / 44))
                for i in more:
                    if got + v.account >= short or size + 36 + self.tok[i][1] / 44 > 15000: break
                    size += 36 + self.tok[i][1] / 44; got += self.tok[i][0] + (UNLOCK if m else 0); m += 1; s += (i,)
                res.append(s)
        return res
    def pay(self, v, outs):
        need = collections.Counter()
        for o in outs: need.update(o.assets)
        self.need = {k: q for k, q in need.items() if q}; self.out = sum(o.coin for o in outs); self.psizes = pay_sizes(outs); self.watch(v, outs)
        self.floor = min(self.p["heff"], self.t) * sum(self.next) * 66 * BY + sum(self.after) * 66 * BY; memo = set(); found = []
        def consider(ids):
            f = frozenset(ids)
            if not ids or f in memo: return
            memo.add(f); r = self.quick(ids)
            if r: found.append(r)
        for ids in self.input_sets(): consider(ids)
        done = set()
        for _ in range(3):
            found.sort(key=lambda r: r[0])
            todo = [r for r in found[:3] if r[1][0]["ids"] not in done]
            if not todo: break
            for r in todo:
                done.add(r[1][0]["ids"]); b = self.full(r[1], r[0])
                if b: found.append(b)
                cur = r[1][0]["ids"]; keys = {v.utxos[i][0] for i in cur}; dust = [i for _, i in self.ada if i not in cur and v.utxos[i][0] in keys]
                for m in (1, 3, 10, 30, 100):
                    if m <= len(dust) or m // 3 < len(dust) < m: consider(cur + tuple(dust[:m]))
                for i in sorted((i for i in self.tok if i not in cur), key=lambda i: -self.tok[i][2])[:1]: consider(cur + (i,))
                if 1 < len(cur) < 8:
                    for i in cur: consider(tuple(x for x in cur if x != i))
        found.sort(key=lambda r: r[0]); self.found = found
        for r in found:
            tx = self.build(r[1])
            if tx: self.back += tx.deposit; self.last = r; return tx
        return None
def value_size(coin, assets):
    if not assets: return ulen(coin)
    n = {}; s = 1 + ulen(coin)
    for (p, name), q in assets.items():
        n[p] = n.get(p, 0) + 1; l = len(name); s += l + (1 if l < 24 else 2) + (1 if q < 24 else 2 if q < 256 else 3 if q < 65536 else 5 if q < 4294967296 else 9)
    return s + ulen(len(n)) + sum([31 if k < 24 else 32 for k in n.values()])
NONE = {}
def least_cached(a):
    if not a: return 0
    f = 160 + 60 + value_size(0, a) - 1; x = (f + 5) * 4310
    return x if x < 2 ** 32 else (f + 9) * 4310
def split_big(a):
    """Change values within the 5000-byte limit; policies stay together where they can."""
    if not a: return []
    if len(a) < 60 and value_size(2 ** 63, a) <= MAX_VALUE or value_size(2 ** 63, a) <= MAX_VALUE: return [a]
    gs = [{}]; size = 0
    for k in sorted(a):
        size += 34 + len(k[1]) + 9
        if size > MAX_VALUE - 20: gs.append({}); size = 53 + len(k[1])
        gs[-1][k] = a[k]
    return gs

def Unlocked(): return Planner(lock=0.)      # for wallets that may spend unconfirmed change
