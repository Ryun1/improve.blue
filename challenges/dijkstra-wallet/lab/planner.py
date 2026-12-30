"""A strategy that searches: it lists many transactions for each payment, prices each one as

    its fee  +  what the wallet that it leaves behind is expected to cost,     and takes the cheapest.

What a wallet will cost is estimated in parts (`P` has the numbers that were tuned, on seeds 1-10):
 1. Tokens (`wait_cost`). Kinds that share a UTxO are written out again when one of them is sent. How often each kind will
    be sent is learned (`rates`): the kinds sent before, in order of how often, get the shares of `kind_repeat`, mixed with
    this wallet's own counts; the rest is shared evenly by the kinds never sent, of which fewer appear as time goes on.
    A bundle lives only until a payment of nearly everything forces the wallet to join its UTxOs, so what a split saves
    is counted over that time, not to the end.
 2. The next three payments (`outcome`): played by a simple rule, in 64 ways spread evenly over `payment_share` and what may arrive.
 3. The ADA-only UTxOs left after that (`count_table`): a table by the payments still to come and the number of useful UTxOs.
    A UTxO is as useful as the share of payments that it could pay alone.
 4. The end: a key and the account cost bytes to sweep. The length is unknown: with n payments made the expected number
    still to come is 150 - n while n < 60, then (240 - n) / 2; but never less than 60 is assumed. Without that floor the
    planner lets go near payment 240, which costs 0.3% under the scored rules and 40% if the wallet goes on.

It uses the View, its memory of earlier calls, and from traffic.json `payment_share` and `arrivals_per_payment` of its class
(guessed from the number of UTxOs at the first payment), `kind_repeat`, and how many of `arrival_pool` hold tokens."""
import bisect, collections, functools, math
from sim import *
from gen import TRAFFIC

BY = 44
P = dict(ahead=3, samples=64, keep=30, groupings=6, prior=10, rate=.33, all=.35, sep=70, tokn=60, use=.6, bare=139, life=8, own=10)
# ahead: payments played after this one; samples: ways in which they may go; keep: transactions whose next payments are looked at; groupings: ways to cut token change
# kept per set of inputs; prior: payments that the published token rate counts for; rate: kinds asked for per payment before anything
# is seen; all: how often a kind is taken from every UTxO that has it; sep: bytes of one more token output; tokn: bytes that a
# token UTxO will cost; use: share of the arrivals that are useful ADA-only UTxOs; bare: bytes that a payment costs a wallet without
# a useful UTxO (a withdrawal); life: how long a split lasts, in times between two payments of nearly everything; own: kinds
# sent that the published shares count for
INPUT, WITHDRAW, DEPOSIT, ADA_OUT = 36 * BY, 139 * BY, 39 * BY, 65 * BY        # bytes in lovelace
LEAST = ADA                                     # the smallest ADA-only change made
FREED = 950_000                                 # min-ADA that comes free when one token UTxO joins another
TO_ACCOUNT = .12                                # of the arrivals, a guess
TOP = 260                                       # the table's last number of UTxOs
CUTS = (1, 2, 3, 4, 5, 6, 8, 10, 13, 16, 20, 25, 32, 40)
HALF = (.5,); W3 = (.3333333, .3333333, .3333334)
OUTS = ((1.,), (.5, .5), (.75, .25), (.9, .1), W3, (.2,) * 5)                  # ADA-only outputs, as parts of what is left
# plans: (outputs, part deposited, part merged with the first token output, fee: what is left is burnt)
PLAIN = tuple((o, 0, 0, 0) for o in OUTS)
NO_WITHDRAWAL = (((), 1, 0, 0),) + PLAIN + ((HALF, .5, 0, 0), ((.25,), .75, 0, 0), ((.1,), .9, 0, 0), ((.75,), .25, 0, 0), ((.33, .33), .34, 0, 0))
MERGED = (((), 0, 1, 0), (HALF, 0, .5, 0)); MERGED_NO_WITHDRAWAL = (((), 0, 1, 0), ((), .5, .5, 0), ((), .9, .1, 0), (HALF, 0, .5, 0))
BURN = (((), 0, 0, 1),)

SPREAD = ((.7548776662466927, .5698402909980532, .8191725133961645, .6710436067037893, .5497004779019703, .4142135623730951, .7320508075688772, .2360679774997898),
          (.6457513110645906, .3166247903553998, .6055512754639891, .1231056256176606, .3588989435406740, .7958315233127191, .3851648071345037, .5677643628300215),
          (.0827625302982193, .4031242374328485, .5574385243020004, .8556546004010439, .2801098892805181, .6811457478686078, .8102496759066540, .0622577482985491))
def frac(x): return x - math.floor(x)
def share_at(q, u): x = u * (len(q) - 1); i = min(int(x), len(q) - 2); return q[i] + (q[i + 1] - q[i]) * (x - i)
def gain(spare, value): return (spare + FREED) / (value + INPUT)               # ADA that comes free per lovelace when a token UTxO is spent
ARRIVED = (gain(0, 2400), 2400, -1, 0)                                         # a token UTxO from outside: a guess
@functools.lru_cache(None)
def count_table(arrivals, bare):
    """G[t][n]: bytes still to pay with t payments to come and n useful ADA-only UTxOs."""
    G = [[37. * n for n in range(TOP + 2)]]; a = arrivals; b = 1 - a
    for t in range(240):
        old = G[-1] + G[-1][-1:]; mix = [b * x + a * y for x, y in zip(old, old[1:])]; more = mix[1:] + mix[-1:]        # after what arrives
        row = [min(39 + d, 66 + m, 132 + u) for d, m, u in zip([1e18] + mix, mix, more)]; row[0] = min(bare + mix[0], bare + 66 + mix[1]); G.append(row)
    return G
def size_kinds(a):
    """Bytes of the assets' part of a value (0 if none): the whole value is this and the length of the coin."""
    if not a: return 0
    n = {}; s = 1
    for (p, name), q in a.items():
        l = len(name); n[p] = n.get(p, 0) + 1; s += l + (1 if l < 24 else 2) + (1 if q < 24 else 2 if q < 256 else 3 if q < 65536 else 5 if q < 4294967296 else 9)
    return s + ulen(len(n)) + sum([31 if k < 24 else 32 for k in n.values()])
def least_for(size): return (225 + size) * 4310                                # min-ADA of an output to the wallet with assets of this size

class Planner:
    def __init__(self, **kw):
        self.p = {**P, **kw}; self.n = 0; self.level = 0.; self.sent = {}; self.first = {}; self.known = set(); self.info = {}; self.step = self.back = 0
    # ---- what the wallet knows
    def watch(self, v, outs):
        """Everything that does not depend on the transaction."""
        U = v.utxos; p = self.p; self.v = v; self.need = {}; self.floor_size = pay_sizes(outs); self.psize = sum(self.floor_size); self.nout = len(outs); self.out = sum(o.coin for o in outs)
        for o in outs:
            for k, q in o.assets.items():
                if q: self.need[k] = self.need.get(k, 0) + q
        if v.step != self.step: self.step = v.step; self.back = 0
        self.n += 1; self.t = t = max(60, 150 - self.n if self.n < 60 else (240 - self.n) // 2)
        for i, u in U.items():
            if i not in self.known:
                self.known.add(i)
                if u[2]: self.info[i] = (BY * size_kinds(u[2]), [(k, len(k[1]) + (1 if len(k[1]) < 24 else 2) + ulen(q)) for k, q in sorted(u[2].items())], len({k[0] for k in u[2]}))
        waiting = v.pending; self.pend = [(c, a, size_kinds(a)) for _, c, a in waiting]
        total = sum(u[1] for u in U.values()) + v.account + self.back + sum(c for c, _, _ in self.pend)
        if self.n == 1:
            self.cls = "small" if len(U) <= 5 else "medium" if len(U) <= 30 else "large"; self.share = TRAFFIC["payment_share"][self.cls]; self.G = count_table(TRAFFIC["arrivals_per_payment"][self.cls] * p["use"], p["bare"])
            pool = TRAFFIC["arrival_pool"][self.cls]; self.with_tokens = sum(u[1] > 0 for u in pool) / len(pool) * .85; self.grid = [share_at(self.share, (j + .5) / 64) for j in range(64)]
        self.level += (total - self.level) / self.n; self.w = w = total - self.out; self.amounts = [x * w + 1200000 for x in self.grid]; self.marks = self.amounts[4::8]
        self.rates(); free = v.account + self.back - self.out + sum(u[1] - v.least[i] if u[2] else u[1] for i, u in U.items()) + sum(c - least_for(s) if s else c for c, _, s in self.pend)
        short = sum(x * w + 400000 > free for x in self.grid) / 64; self.tw = t
        if short > 0: self.tw = min(t, (1 - (1 - short) ** t) / short * p["life"])
        # the UTxOs: spare ADA, value bytes, cost to come of those with tokens; coin and usefulness of the others
        self.keycount = [0] * v.keys; self.tok = {}; self.ada = []; self.use = {}
        for i, u in U.items():
            self.keycount[u[0]] += 1
            if u[2]: val, kinds, np = self.info[i]; s = u[1] - v.least[i]; self.tok[i] = (gain(s, val), val, i, s, self.wait_cost(kinds, np, self.alone) + BY * p["tokn"])
            else: self.ada.append((u[1], i)); self.use[i] = self.useful(u[1])
        for k, _, _ in waiting: self.keycount[k] += 1
        self.ada.sort(); self.toks = sorted(self.tok.values()); self.tokcost = sum(x[4] for x in self.tok.values()); self.use_all = sum(self.use.values())
        self.wait_ada = [c for c, _, s in self.pend if not s]; self.wait_tok = [(gain(c - least_for(s), BY * s), BY * s, -1, c - least_for(s)) for c, _, s in self.pend if s]; self.use_all += sum(map(self.useful, self.wait_ada))
        self.keycost = 101 * BY * (1 - .6 * min(1, t / 20)); self.acccost = 139 * BY * (1 - min(1, t / 40)); self.now = self.G[t]; self.ahead = min(int(p["ahead"]), t); self.then = self.G[t - self.ahead]
        self.cuts = {}; self.events()
    def useful(self, c): return bisect.bisect_right(self.amounts, c) / 64
    def rates(self):
        """self.alone, self.joined: how often a payment takes a kind from one of the UTxOs that have it now, or from those and one more."""
        p = self.p; sent = self.sent
        for k in self.need: sent[k] = sent.get(k, 0) + 1; self.first.setdefault(k, self.n)
        have = collections.Counter(k for u in self.v.utxos.values() for k in u[2]); have.update(k for _, a, _ in self.pend for k in a)
        order = sorted(sent, key=lambda k: (-sent[k], self.first[k], k)); asked = sum(sent.values()); per = (asked + p["rate"] * p["prior"]) / (self.n + p["prior"]); lam = {}; repeat = TRAFFIC["kind_repeat"]
        for i, k in enumerate(order): lam[k] = per * (sent[k] + p["own"] * (repeat[i] if i < 19 else repeat[19] / 10)) / (asked + p["own"])
        left = [1.]
        for x in repeat[:19]: left.append(left[-1] - x)
        j = n = len(order); new = per * max(.02, 1 - sum(repeat[:19][:n])); asks = int(per * self.t + .5)     # kinds sent for the first time: the more there were, the fewer
        for _ in range(asks): l = int(min(j, 18)); j += left[l] + (j - l) * (left[l + 1] - left[l]) if j < 18 else left[18]
        if asks: new = (j - n) / self.t
        never = [k for k in have if k not in sent]
        for k in never: lam[k] = new / len(never)
        a = p["all"]; self.lam = lam; self.alone = {k: lam[k] * (a + (1 - a) / m) for k, m in have.items()}; self.joined = {k: lam[k] * (a + (1 - a) / (have[k] + 1)) for k in lam}
    def wait_cost(self, kinds, policies, rate):
        """Lovelace that it will cost to have these kinds, [(kind, bytes)], in one UTxO: when the first is sent all others are written
        out again, and then either stay together, or are cut into groups of the best size at `sep` bytes each."""
        n = len(kinds)
        if n < 2: return 0.
        ls = [rate[k] for k, _ in kinds]; L = sum(ls)
        if L <= 0: return 0.
        B = sum([b for _, b in kinds]) + 31. * policies; first = sum([l * b for l, (_, b) in zip(ls, kinds)]) / L + 31. * policies / n; exp = math.exp
        opened = 1 - exp(-L * self.tw); T = self.tw - opened / L; again = [1 - exp(-l * T) for l in ls]; Q = sum(again) - sum([q * l for q, l in zip(again, ls)]) / L
        rest = B - first; n -= 1; sep = self.p["sep"]; after = min(sep, sum([l * l for l in ls]) / L * T * rest)
        if n > 1 and Q > 0: b = rest / n; g = min(max(math.sqrt(n * sep / (Q * b)), 1), n); after += (n / g - 1) * sep + Q * (g - 1) * b
        return opened * BY * (rest + after)
    def events(self):
        """self.next: for each sample, for each of the next payments, what comes before it and how large it is: (share, [ADA], ADA to the account,
        token UTxOs). The numbers are spread evenly, not random (multiples of an irrational number, without their whole part)."""
        rate = TRAFFIC["arrivals_per_payment"][self.cls]; none = math.exp(-rate); each = self.level / (rate * (1 - self.with_tokens)); self.next = []
        for s in range(int(self.p["samples"])):
            one = []; self.next.append(one)
            for h in range(self.ahead):
                size, u, v = (frac((s + .5) * x[h] + .37 * h) for x in SPREAD); odds = none; j = 0; come = []; acc = 0.; tokens = 0
                while u >= odds and j < 3: u -= odds; j += 1; odds = none * (rate if j == 1 else rate * rate / 2 if j == 2 else 1)
                kind = min(.999, u / odds) if j else 0
                for y in range(j):
                    k = frac(kind + y / j)
                    if k < self.with_tokens: tokens += 1; continue
                    z = max(ADA, share_at(self.share, frac(v + y * .381966)) * each)
                    if k > 1 - TO_ACCOUNT: acc += z
                    else: come.append(z)
                one.append((share_at(self.share, size), come, acc, tokens))
    # ---- the next payments, made by a simple rule
    def outcome(self, ada, tok, account):
        """Expected cost of the next payments and of the ADA-only UTxOs left after them. ada: coins, sorted; tok: sorted (gain, value bytes, id, spare).
        The rule: the smallest ADA-only UTxO that is enough; else the account, carried by the smallest; else the largest ones; else tokens too, those
        first that free most ADA per byte. Change becomes a UTxO if it is the largest, else goes to the account. The wallet keeps a UTxO."""
        ts0 = sum([x[3] for x in tok]); sum0 = account + sum(ada); w = self.w; locked = max(0, w - sum0 - ts0); failed = self.v.failed; G = self.then; marks = self.marks; left = bisect.bisect_left; insort = bisect.insort; total = 0.
        for one in self.next:
            a = ada[:]; t = tok; ts = ts0; L = account; have = sum0                # have: ADA in the account and the ADA-only UTxOs; ts: spare ADA with tokens
            for share, come, acc, tokens in one:
                if acc: L += acc; have += acc
                for z in come: insort(a, z); have += z
                if tokens:
                    t = t[:]
                    for _ in range(tokens): insort(t, ARRIVED)
                if not a and not t: total += failed; continue                      # no UTxO to spend: the account alone cannot pay
                q = share * (have + ts + locked) + 200000; can = have + ts - 1300000      # nobody asks for more than there is
                if q < 1200000: q = 1200000
                if q > can: q = can
                if q < 1000000: continue
                i = left(a, q)
                if i < len(a): r = a.pop(i) - q
                elif a and L >= q - a[0]:
                    L += a.pop(0) - q; have -= q; total += WITHDRAW
                    if not a and L > ADA: total += ADA_OUT; a.append(L); L = 0
                    continue
                else:
                    g = 0; m = 0
                    if have - L < q and L > 0: g = L; L = 0; total += WITHDRAW
                    while a and g < q: g += a.pop(); m += 1
                    if t and (g < q or not m):
                        t = t[:]; opened = 0; value = 0
                        while t and (g < q or not m):
                            x = FREED if opened else 0; j = len(t) - 1; short = q - g - x
                            while j >= 0 and t[j][3] < short: j -= 1
                            y = t.pop(j); g += y[3] + x; ts -= y[3]; value += y[1]; m += 1; opened = 1
                        r = g - q; total += INPUT * (m - 1) + value + 66 * BY
                        if r < 0: total += failed; r = 0
                        if r >= LEAST: total += ADA_OUT; insort(a, r); r = 0
                        insort(t, (gain(r, value), value, -1, r)); ts += r; have = L + sum(a); continue
                    if m > 1: total += INPUT * (m - 1)
                    if g < q: total += failed; break
                    r = g - q
                have -= q
                if r < LEAST:
                    if not a and not t and L + r > LEAST: total += WITHDRAW + ADA_OUT; a.append(L + r); L = 0
                    elif r > DEPOSIT: total += DEPOSIT; L += r
                    else: total += r; have -= r
                elif not a or r > a[-1]: total += ADA_OUT; a.append(r)
                else: total += DEPOSIT; L += r
            n = len(a); good = 0; scale = (have + ts + locked) / w
            for x in marks: good += n - left(a, x * scale)
            good /= 8; l = min(int(good), TOP); total += BY * (G[l] + (good - l) * (G[l + 1] - G[l]) + 37 * (n - good))
        return total / len(self.next)
    # ---- one set of inputs
    def context(self, ids):
        """What depends on the inputs alone, or None if they do not hold the tokens. Token change is worked out once per set of token UTxOs."""
        v = self.v; U = v.utxos; gone = set(ids); tids = frozenset([i for i in ids if i in self.tok]); cut = self.cuts.get(tids, 0)
        if cut == 0: cut = self.cuts[tids] = self.groupings(tids)
        if cut is None: return None
        count = self.keycount[:]; keys = set()
        for i in ids: k = U[i][0]; count[k] -= 1; keys.add(k)
        key = max(range(v.keys), key=lambda k: (count[k], -k))
        ada = [c for c, i in self.ada if i not in gone]; useful = self.use_all - sum([self.use[i] for i in ids if i in self.use])
        if self.wait_ada: ada = sorted(ada + self.wait_ada)
        tok = [x for x in self.toks if x[2] not in gone] if tids else self.toks
        return dict(ids=ids, gone=gone, cut=cut, key=key, keys=len(keys), others=sum([1 for k, c in enumerate(count) if c and k != key]), coin=sum([U[i][1] for i in ids]) - self.out, ada=ada, tok=tok, useful=useful,
                    cost=self.tokcost - sum([self.tok[i][4] for i in tids]), size=tx_size(len(ids), self.floor_size, 170000, len(keys)), n=len(U) - len(ids) + len(self.pend))
    def groupings(self, tids):
        """Ways to cut the token change: [(price, min-ADA, bytes, groups)], best first; a group is (assets, min-ADA, value bytes, cost to come)."""
        U = self.v.utxos; left = {}
        for i in tids:
            for k, q in U[i][2].items(): left[k] = left.get(k, 0) + q
        for k, q in self.need.items():
            r = left.get(k, 0) - q
            if r < 0: return None
            if r: left[k] = r
            else: del left[k]
        if not left: return [(0., 0, 0, ())]
        lam = self.lam; ks = sorted(left, key=lambda k: (-lam[k], k)); n = len(ks); res = []; made = {}
        def groups(lo, hi):
            g = made.get((lo, hi))
            if g is None: g = made[lo, hi] = [self.group({k: left[k] for k in part}) for part in split_big(sorted(ks[lo:hi]), left)]
            return g
        for hot in range(min(3, n) + 1):                                       # the kinds sent most on their own, the others in m equal parts
            r = n - hot; single = [g for j in range(hot) for g in groups(j, j + 1)]
            for m in CUTS if r else (0,):
                if m > r or hot + m > 45: break
                gs = single + [g for j in range(m) for g in groups(hot + j * r // m, hot + (j + 1) * r // m)]
                if len(gs) > 60: break
                res.append((sum([g[4] for g in gs]), sum([g[1] for g in gs]), sum([65 + g[2] // BY for g in gs]), tuple(gs)))
        best = sorted(range(len(res)), key=lambda i: (res[i][0], i))[:int(self.p["groupings"])]
        return [res[i] for i in best] + ([res[0]] if 0 not in best else [])
    def group(self, a):
        f = size_kinds(a); least = least_for(f); w = self.wait_cost([(k, len(k[1]) + (1 if len(k[1]) < 24 else 2) + ulen(q)) for k, q in a.items()], len({k[0] for k in a}), self.joined)
        return a, least, BY * f, w + BY * self.p["tokn"], BY * (65 + f + self.p["tokn"]) + w
    def estimate(self, x, found):
        """Adds (price, price without the ADA-only UTxOs, context, groups, withdrawal, plan, what is left) for every plan."""
        v = self.v; acc = v.account; G = self.now; top = len(G) - 2; na0 = len(x["ada"]); useful0 = x["useful"]; best = 1e18
        for cut in x["cut"]:
            _, base, fixed, gs = cut; n0 = x["n"] + len(gs); size0 = x["size"] + fixed + (self.nout + len(gs) > 23); have0 = x["coin"] - base; fixed0 = x["cost"] + sum([g[3] for g in gs]) + self.keycost * x["others"]
            for z in range(3 if acc else 1):
                wd = (0, acc, acc // 2)[z]; have = have0 + wd; size1 = size0 + (134 + ulen(wd) if z else 0)
                if have - BY * size1 - 155381 < 0: continue
                for plan in (PLAIN if z else NO_WITHDRAWAL) + ((MERGED if z else MERGED_NO_WITHDRAWAL) if gs else () if z else BURN):
                    outs, dep, merge, burn = plan; size = size1; good = useful0
                    if dep: size += 34 + ulen(int(have * dep))
                    if have * merge > 4294967296: size += 4
                    for o in outs: size += 60 + ulen(int(have * o))
                    fee = BY * size + 155381; r = have - fee
                    if r < 0 or size > 16370: continue
                    if burn:
                        if r > 6000: continue
                        fee = have; r = 0
                    elif outs and r * outs[-1] < LEAST: continue
                    for o in outs: good += self.useful(r * o)
                    self.price(x, gs, wd, plan, r, fee, fixed0, n0, na0, good, acc - wd + r * dep, G, top, found)
            if acc:                                                            # exactly what is short from the account
                size = size0 + 139; fee = BY * size + 155381; wd = fee - have0
                if 0 < wd <= acc and size <= 16370: self.price(x, gs, wd, None, 0, fee, fixed0, n0, na0, useful0, acc - wd, G, top, found)
    def price(self, x, gs, wd, plan, r, fee, fixed, n, na, good, account, G, top, found):
        k = len(plan[0]) if plan else 0; na += k; c = fee + fixed + self.keycost * (n + k > 0) + self.acccost * (account + self.back > 0)
        l = min(int(good), top - 1); found.append((c + BY * (G[l] + (good - l) * (G[l + 1] - G[l]) + 37 * (na - good)), c, x, gs, wd, plan, r))
    def play_on(self, spec):
        """The price of a transaction with the next payment looked at."""
        price, fixed, x, gs, wd, plan, r = spec
        if not self.t: return price
        ada = x["ada"]; tok = x["tok"]; account = self.v.account + self.back - wd; merge = 0
        if plan:
            outs, dep, merge, _ = plan; account += r * dep
            if outs: ada = sorted(ada + [r * o for o in outs])
        if gs or self.wait_tok:
            new = [(gain(s, g[2]), g[2], -1, s) for j, g in enumerate(gs) for s in (0 if j else r * merge,)]; tok = sorted(tok + new + self.wait_tok)
        return fixed + self.outcome(ada, tok, account)
    def build(self, spec):
        """The exact transaction, or None."""
        _, _, x, gs, wd, plan, _ = spec; key = x["key"]; coin = x["coin"] - sum(g[1] for g in gs); fee = 170000; outs, dep, merge, burn = plan or ((), 0, 0, 0)
        for _ in range(14):
            change = [[key, g[1], g[0]] for g in gs]; deposit = 0
            if plan is None: wd = fee - coin
            rest = coin + wd - fee
            if burn: fee += rest; rest = 0
            if rest < 0 or not 0 <= wd <= self.v.account: return None
            if rest:
                left = rest; ada = []
                for j in range(len(outs) - 1, -1, -1):
                    c = left if not j and not dep and not merge else min(left, int(rest * outs[j])); left -= c; ada.append([key, c, {}])
                    if c < LEAST: return None
                if merge: c = int(rest * merge) if dep else left; left -= c; change[0][1] += c
                if dep: deposit = left
                elif left: return None
                change += ada
            size = tx_size(len(x["ids"]), self.floor_size + [output_size(c, a) for _, c, a in change], fee, x["keys"], wd, deposit); need = min_fee(size)
            if size > MAX_TX: return None
            if need <= fee and (burn or fee - need < 400): break
            if burn: return None
            fee = need
        else: return None
        if any(c < min_ada(c, a) or value_size(c, a) > MAX_VALUE for _, c, a in change): return None
        return Tx(tuple(x["ids"]), tuple(map(tuple, change)), fee, wd, deposit)
    # ---- sets of inputs
    def covers(self):
        """Sets of UTxOs that hold the tokens to send."""
        U = self.v.utxos; res = [()]; val = lambda i: self.tok[i][1]
        for k in sorted(self.need):
            new = []
            for ids in res:
                short = self.need[k] - sum(U[i][2].get(k, 0) for i in ids)
                if short <= 0: new.append(ids); continue
                own = [i for i in self.tok if k in U[i][2] and i not in ids]; q = {i: U[i][2][k] for i in own}
                if sum(q.values()) < short: continue
                new += [ids + (i,) for i in sorted((i for i in own if q[i] >= short), key=lambda i: (val(i) - self.tok[i][4], i))[:5]]
                for order in (lambda i: (-q[i], i), lambda i: (val(i), i), lambda i: (val(i) / q[i], i)):
                    got = 0; s = []
                    for i in sorted(own, key=order):
                        if got >= short: break
                        got += q[i]; s.append(i)
                    for i in s[:]:
                        if got - q[i] >= short: got -= q[i]; s.remove(i)
                    new.append(ids + tuple(s))
                new.append(ids + tuple(own))
            res = list({frozenset(s): s for s in reversed(new)}.values())[::-1][:14]
        return res
    def input_sets(self):
        v = self.v; U = v.utxos; ada = [i for _, i in self.ada]; n = len(ada); coins = [c for c, _ in self.ada]; held = sum(coins); by_size = [i for i in sorted(self.tok, key=lambda i: (self.tok[i][1], i))]
        for c in self.covers():
            short = self.out + 1300000 - sum(self.tok[i][3] for i in c); keys = {U[i][0] for i in c}; e = bisect.bisect_left(coins, short)
            if c: yield c
            pick = [e, e + 1, e + 2, n - 1, e + (n - e) // 2, 0, 1, e - 1]; pick += [j for j in range(e, n) if U[ada[j]][0] in keys][:2] + [j for j in range(e) if U[ada[j]][0] in keys][:2]
            for j in pick:
                if 0 <= j < n: yield c + (ada[j],)
            if e == n or n > 8:                                                # several: largest first, small ones first, and by key
                for order in [ada[::-1], ada[:e], ada[:e][::-1]] + ([[i for i in ada[::-1] if U[i][0] == k] for k in range(v.keys)] if v.keys > 1 else []):
                    got = 0; s = []
                    for i in order:
                        if got >= short or len(c) + len(s) >= 400: break
                        s.append(i); got += U[i][1]
                    if s and (got >= short or v.account): yield c + tuple(s)
            other = [i for i in by_size if i not in c]                         # tokens for their ADA
            for i in [i for i in other if self.tok[i][3] >= short][:2] + (other[:2] if v.account else []): yield c + (i,)
            if held + v.account < short:                                       # nearly everything: by spare ADA, then by ADA that comes free per byte
                s = c + tuple(ada[::-1]); got = held + v.account
                for i in sorted(other, key=lambda i: (-self.tok[i][3], i)):
                    if got >= short: break
                    s += (i,); got += self.tok[i][3]
                yield s
                size = lambda i: 36 + self.tok[i][1] / BY; s = c + tuple(ada[::-1]); got = held + v.account; total = 36 * len(s); joined = bool(c)
                for i in sorted(other, key=lambda i: (-(self.tok[i][3] + FREED) / size(i), i)):
                    if got >= short or total + size(i) > 15000: break
                    total += size(i); got += self.tok[i][3] + (FREED if joined else 0); joined = True; s += (i,)
                yield s
    def near(self, x):
        """Inputs close to those of a good transaction: with small ADA-only UTxOs of the same keys, or without one of them."""
        ids = x["ids"]; gone = x["gone"]; U = self.v.utxos; keys = {U[i][0] for i in ids}; dust = tuple(i for _, i in self.ada if i not in gone and U[i][0] in keys)
        for m in (1, 3, 10, 30, 100):
            if m // 3 < len(dust) and len(ids) + m <= 400: yield ids + dust[:m]
        if 1 < len(ids) < 8:
            for i in ids: yield tuple(j for j in ids if j != i)
    def pay(self, v, outs):
        self.watch(v, outs); found = []; memo = set()
        def look(sets):
            for ids in sets:
                f = frozenset(ids)
                if not ids or f in memo or len(ids) > 420: continue
                memo.add(f); x = self.context(ids)
                if x: self.estimate(x, found)
        keep = int(self.p["keep"]); look(self.input_sets())
        for _ in range(2):
            found.sort(key=lambda s: s[0]); del found[4 * keep:]; best = []
            for s in found:
                if all(s[2] is not x for x in best): best.append(s[2])
                if len(best) == 3: break
            for x in best: look(self.near(x))
        found.sort(key=lambda s: s[0])
        for _, spec in sorted(((self.play_on(s), j) for j, s in enumerate(found[:keep])), key=lambda y: y):
            tx = self.build(found[spec])
            if tx:
                if not v.deposits_at_once: self.back += tx.deposit
                self.last = found[spec]; return tx
        return None
def split_big(ks, assets):
    """The sorted kinds in runs, each within the 5000 bytes that a value may have."""
    if len(ks) < 40 or size_kinds({k: assets[k] for k in ks}) + 9 <= MAX_VALUE: return [ks]
    parts = []; size = MAX_VALUE; last = None
    for k in ks:
        more = len(k[1]) + (1 if len(k[1]) < 24 else 2) + ulen(assets[k]); new = 32 if k[0] != last else 0
        if size + more + new > 4980: parts.append([]); size = 14; new = 32
        parts[-1].append(k); size += more + new; last = k[0]
    return parts
