"""CIP-2's two algorithms and simple Dijkstra rules, all on one builder."""
import collections, random
from sim import *

def leftover(view, ids, outs):
    bal = collections.Counter()
    for i in ids: bal.update(view.utxos[i][2])
    for o in outs: bal.subtract(o.assets)
    return {k: q for k, q in bal.items() if q}
def split_tokens(assets):
    """Change values within the 5000-byte limit, policies kept together where possible."""
    groups = [{}]
    for k in sorted(assets):
        if value_size(2**63, {**groups[-1], k: assets[k]}) > MAX_VALUE: groups.append({})
        groups[-1][k] = assets[k]
    return [g for g in groups if g]
def finish(view, ids, outs, to_account=False, pieces=1, key=0, withdraw=True, shape=None):
    """A valid Tx spending exactly ids, or None. to_account: spare ADA goes to the account. pieces: spare
    ADA is cut into that many more outputs if each gets 2 ADA (shape: their weights, as CIP-2 mimics payments).
    withdraw: the account may make up what is short."""
    tokens = leftover(view, ids, outs)
    if any(q < 0 for q in tokens.values()): return None
    groups = split_tokens(tokens); base = [least_coin(g) + 0 for g in groups]; sizes = pay_sizes(outs)
    keys = len({view.utxos[i][0] for i in ids}); have = sum(view.utxos[i][1] for i in ids) - sum(o.coin for o in outs)
    def settle(plan, wd):
        fee = 155381
        for _ in range(8):
            rest = have + wd - fee - sum(base)
            if rest < 0: return None
            change = [[key, c, g] for c, g in zip(base, groups)]; dep = 0
            if plan == "account":
                if rest == 0: return None
                dep = rest
            elif plan == "utxo":
                n = pieces
                while n > 1 and rest // n < 2 * ADA: n -= 1
                w = (shape or [1] * n)[:n]; w = w if len(w) == n else [1] * n
                cut = [rest * x // sum(w) for x in w]; cut[0] += rest - sum(cut)
                if change and n == 1: change[0][1] += rest
                elif min(cut) < least_coin({}):
                    if rest < least_coin({}): return None
                    change += [[key, rest, {}]]
                else: change += [[key, c, {}] for c in cut]
            elif groups: return None
            least = min_fee(tx_size(len(ids), sizes + [output_size(c, a) for _, c, a in change], max(fee, 155381), keys, wd, dep))
            if plan == "fee":
                if rest + fee < least: return None
                return Tx(tuple(ids), (), rest + fee, wd, 0) if tx_size(len(ids), sizes, rest + fee, keys, wd) <= MAX_TX else None
            if least <= fee:
                ok = tx_size(len(ids), sizes + [output_size(c, a) for _, c, a in change], fee, keys, wd, dep) <= MAX_TX
                return Tx(tuple(ids), tuple(tuple(c) for c in change), fee, wd, dep) if ok and all(value_size(c, a) <= MAX_VALUE for _, c, a in change) else None
            fee = least
        return None
    plans = (["account", "utxo"] if to_account else ["utxo"]) + ["fee"]
    for plan in plans:
        tx = settle(plan, 0)
        if tx: return tx
    if withdraw and view.account:
        for extra in ((0, least_coin({})) if groups else (least_coin({}),)): # what is short, and a change output if there is none
            wd = sum(base) + extra - have + 155381 + 44 * tx_size(len(ids), sizes + [output_size(c, g) for c, g in zip(base, groups)] + [70], 200000, keys, 2**33)
            if 0 < wd <= view.account and (tx := settle("utxo", wd)): return tx
    return None
def token_inputs(view, outs):
    need = collections.Counter(); have = collections.Counter(); ids = []
    for o in outs: need.update(o.assets)
    for k in sorted(need):
        for i in sorted((i for i in view.utxos if view.utxos[i][2].get(k) and i not in ids), key=lambda i: (-view.utxos[i][2][k], i)):
            if have[k] >= need[k]: break
            ids.append(i); have.update(view.utxos[i][2])
        if have[k] < need[k]: return None
    return ids
def spare(v, i): return v.utxos[i][1] - (v.least[i] if v.utxos[i][2] else 0)

class Rule:
    """pick: largest | smallest (smallest that is enough) ; keep: None = change to a UTxO; n = to the account
    while n UTxOs remain, else cut into UTxOs; tidy: also spend up to that many ADA-only UTxOs under 2 ADA."""
    def __init__(self, pick, keep=None, tidy=0, account_pays=False): self.pick, self.keep, self.tidy, self.account_pays = pick, keep, tidy, account_pays
    def pay(self, v, outs):
        ids = token_inputs(v, outs)
        if ids is None: return None
        want = sum(o.coin for o in outs) + ADA + 200000; order = sorted((i for i in v.utxos if i not in ids), key=lambda i: (-spare(v, i), i))
        if self.pick == "smallest":
            got = sum(spare(v, i) for i in ids); enough = [i for i in order if got + spare(v, i) >= want]
            if enough: b = min(enough, key=lambda i: (bool(v.utxos[i][2]), spare(v, i), i)); order.remove(b); order.insert(0, b)
        if self.account_pays and v.account > want + ADA and order and not ids:
            b = min(order, key=lambda i: (bool(v.utxos[i][2]), v.utxos[i][1], i)); order.remove(b); order.insert(0, b)
        while True:
            tx = self.build(v, ids, outs) if ids else None
            if tx: break
            if not order or len(ids) > 150: return None
            ids = ids + [order.pop(0)]
        crumbs = sorted((i for i in v.utxos if i not in ids and not v.utxos[i][2] and v.utxos[i][1] < 2 * ADA), key=lambda i: (v.utxos[i][1], i))[:self.tidy]
        return (crumbs and self.build(v, ids + crumbs, outs)) or tx
    def build(self, v, ids, outs):
        if self.keep is None: return finish(v, ids, outs)
        left = len(v.utxos) - len(ids) + len(v.pending) + bool(leftover(v, ids, outs))
        return finish(v, ids, outs, to_account=left >= self.keep, pieces=max(1, self.keep - left))
class RandomImprove:
    """CIP-2 random-improve over all outputs together, tokens picked first, change shaped like the payment;
    largest-first when it fails, as CIP-2 says."""
    def __init__(self): self.r = random.Random(1); self.fallback = Rule("largest")
    def pay(self, v, outs):
        ids = token_inputs(v, outs)
        if ids is None: return None
        goal = sum(o.coin for o in outs); order = [i for i in v.utxos if i not in ids]; self.r.shuffle(order); tx = None
        while not tx:
            tx = finish(v, ids, outs, pieces=len(outs), shape=[o.coin for o in outs], withdraw=False) if ids else None
            if not tx:
                if not order or len(ids) > 60: return self.fallback.pay(v, outs)
                ids = ids + [order.pop()]
        got = sum(v.utxos[i][1] for i in ids)
        for i in order[:]:
            new = got + v.utxos[i][1]
            if new > 3 * goal or abs(2 * goal - new) >= abs(2 * goal - got): continue
            t = finish(v, ids + [i], outs, pieces=len(outs), shape=[o.coin for o in outs], withdraw=False)
            if t: ids, got, tx = ids + [i], new, t
        return tx
RULES = {"cip2/largest-first": lambda: Rule("largest"), "cip2/random-improve": RandomImprove, "smallest-enough": lambda: Rule("smallest"),
         "smallest-enough+tidy3": lambda: Rule("smallest", None, 3)}
for p in ("largest", "smallest"):
    for k in (0, 1, 2, 3, 5, 10):
        for t in (0, 3): RULES["%s/account-keep%d%s" % (p, k, "+tidy3" if t else "")] = lambda p=p, k=k, t=t: Rule(p, k, t)
for k in (0, 2, 3, 5): RULES["account-pays-keep%d" % k] = lambda k=k: Rule("smallest", k, 0, True)
