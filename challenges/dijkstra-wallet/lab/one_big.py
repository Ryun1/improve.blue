"""One big UTxO: the best simple rule so far, tuned on seeds 1-10 of the mainnet-like scenarios.  run.py --module one_big:OneBig
 1. Tokens to send: the UTxO of fewest kinds that has enough, else the most first.
 2. ADA: the smallest ADA-only UTxO that is enough, best on a key already used; else the account pays, carried by the smallest
    UTxO; else the largest UTxOs, the account making up the rest.
 3. Spare ADA becomes a UTxO if it would be the largest ADA-only one, else it goes into the account. If no ADA-only UTxO is left
    and the account pays, all of it moves into one. The wallet is never left without a UTxO: every transaction must spend one.
 4. Token change: kinds sent before in outputs of TOGETHER kinds, the others in outputs of CUT x sqrt(kinds held), if there is ADA for it.
 5. If that fails (a payment of nearly everything): the UTxOs with the most spare ADA per byte first, as many as fit."""
import math
from sim import *
from rules import leftover
from simple import settle

class OneBig:
    CUT = 2.; TOGETHER = 3; LEAST = 3 * ADA        # LEAST: smallest ADA-only UTxO worth making
    def __init__(self): self.sent = set()
    def pay(self, v, outs): return self.once(v, outs) or self.once(v, outs, True)
    def once(self, v, outs, last=False):
        U = v.utxos; ids = []; need = collections.Counter(); have = collections.Counter()
        for o in outs: need.update(o.assets)
        self.sent |= set(need)
        for k in sorted(need):
            for i in sorted((i for i in U if k in U[i][2] and i not in ids), key=lambda i: (-min(U[i][2][k], need[k] - have[k]), len(U[i][2]), i)):
                if have[k] < need[k]: ids.append(i); have.update(U[i][2])
            if have[k] < need[k]: return None
        few = max(1, int(self.CUT * math.sqrt(len({k for u in U.values() for k in u[2]}))))
        if last: order = lambda i: (-(U[i][1] - (v.least[i] if U[i][2] else 0)) / (36 + bool(U[i][2]) * value_size(0, U[i][2])), i)
        else: order = lambda i: (bool(U[i][2]), -U[i][1] / value_size(U[i][1], U[i][2]) if U[i][2] else -U[i][1], i)
        rest = sorted((i for i in U if i not in ids), key=order); first = not last
        while True:
            left = leftover(v, ids, outs); over = sum(U[i][1] for i in ids) - sum(o.coin for o in outs) - 200000; both = [left.keys() & self.sent, left.keys() - self.sent]
            cut = [c for ks, n in zip(both, (self.TOGETHER, few)) for c in self.outputs({k: left[k] for k in ks}, n)]
            plans = [(t, over - sum(c for _, c, _ in t)) for t in (cut, self.outputs(left, 10**6))]
            plans = [p for p in plans if p[1] + v.account >= 0] or plans[1:]
            if first and plans[0][1] < 0:
                first = False; short = -plans[0][1]; enough = [i for i in rest if not U[i][2] and U[i][1] >= short]; b = None
                if enough: b = min(enough, key=lambda i: (bool(ids) and U[i][0] != U[ids[0]][0], U[i][1], i))
                elif rest and not ids and v.account >= short: b = min(rest, key=lambda i: (len(U[i][2]), U[i][1], i))
                if b is not None: ids.append(b); rest.remove(b); continue
            for tokens, over in plans:
                if ids and over + v.account >= 0 and (tx := self.change(v, ids, outs, tokens, over)): return tx
            if not rest or len(ids) > (450 if last else 150): return None
            ids.append(rest.pop(0))
    def outputs(self, tokens, kinds):
        out = [{}]
        for k in sorted(tokens):
            if len(out[-1]) >= kinds or value_size(2**63, {**out[-1], k: tokens[k]}) > MAX_VALUE: out.append({})
            out[-1][k] = tokens[k]
        return [(0, least_coin(g), g) for g in out if g]
    def change(self, v, ids, outs, tokens, over):
        ada = [u[1] for i, u in v.utxos.items() if i not in ids and not u[2]] + [c for _, c, a in v.pending if not a]; one = tokens + [(0, ADA, {})]
        withdraw = v.account if over < 0 and not ada else 0
        if max(over + withdraw, 0) >= self.LEAST and over + withdraw > max(ada, default=0) and (tx := settle(v, ids, outs, one, withdraw, 0, False)): return tx
        if not tokens and len(v.utxos) == len(ids) and not v.pending and (tx := settle(v, ids, outs, one, to_account=False)): return tx
        if tokens and over < self.LEAST: return settle(v, ids, outs, tokens, to_account=False)
        return settle(v, ids, outs, tokens) or settle(v, ids, outs, tokens, to_account=False)
