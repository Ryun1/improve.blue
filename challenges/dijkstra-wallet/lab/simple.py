"""Half and half: a simple rule for a wallet with a partly withdrawable account.  run.py --module simple:HalfAndHalf
Pay from the smallest ADA-only UTxO that is enough, else let the account pay; keep about half of the free ADA in
the account and the rest in KEEP ADA-only UTxOs; cut token change into outputs of few kinds."""
import math
from sim import *
from rules import leftover

def settle(v, ids, outs, change, withdraw=0, deposit=0, to_account=True):
    """Balance the transaction. What is over goes to the account or onto the last change output (to the fee if
    there is neither), what is short comes from the account. None if the account or the size limit is exceeded."""
    keys = len({v.utxos[i][0] for i in ids}); fee = 155381; sizes = pay_sizes(outs)
    have = sum(v.utxos[i][1] for i in ids) - sum(o.coin for o in outs) - sum(c for _, c, _ in change) - deposit
    for _ in range(12):
        withdraw = max(withdraw, fee - have); rest = have + withdraw - fee; new = [list(c) for c in change]
        if withdraw > v.account: return None
        if new and not to_account: new[-1][1] += rest
        dep = deposit + rest * to_account; size = tx_size(len(ids), sizes + [output_size(c, a) for _, c, a in new], fee, keys, withdraw, dep)
        if size > MAX_TX: return None
        if fee >= min_fee(size): return Tx(tuple(ids), tuple(map(tuple, new)), fee if new or to_account else fee + rest, withdraw, dep)
        fee = min_fee(size)

class HalfAndHalf:
    KEEP = 5; LEAST = 3 * ADA; CUT = 0.5      # ADA-only UTxOs to keep; smallest worth making; kinds per token output / sqrt(kinds held)
    def pay(self, v, outs):
        U = v.utxos; ids = []; need = collections.Counter(); have = collections.Counter()
        for o in outs: need.update(o.assets)
        for k in sorted(need):                                       # 1. tokens: the UTxO of fewest kinds that has enough, else the most first
            for i in sorted((i for i in U if k in U[i][2] and i not in ids), key=lambda i: (-min(U[i][2][k], need[k] - have[k]), len(U[i][2]), i)):
                if have[k] < need[k]: ids.append(i); have.update(U[i][2])
            if have[k] < need[k]: return None
        few = max(1, int(self.CUT * math.sqrt(len({k for u in U.values() for k in u[2]}))))
        rest = sorted((i for i in U if i not in ids), key=lambda i: (bool(U[i][2]), -U[i][1] / value_size(U[i][1], U[i][2]) if U[i][2] else -U[i][1], i))
        first = True
        while True:
            left = leftover(v, ids, outs); over = sum(U[i][1] for i in ids) - sum(o.coin for o in outs) - 200000
            plans = [(t, over - sum(c for _, c, _ in t)) for t in (self.cut(left, few), self.cut(left, 10**6))]
            plans = [p for p in plans if p[1] + v.account >= 0] or plans[1:]        # 4. cut token change if there is ADA for it
            if first and plans[0][1] < 0:                            # 2. ADA: the smallest ADA-only UTxO that is enough, else the account
                first = False; short = -plans[0][1]; enough = [i for i in rest if not U[i][2] and U[i][1] >= short]; b = None
                if enough: b = min(enough, key=lambda i: (bool(ids) and U[i][0] != U[ids[0]][0], U[i][1], i))
                elif rest and not ids and v.account >= short: b = min(rest, key=lambda i: (len(U[i][2]), U[i][1], i))
                if b is not None: ids.append(b); rest.remove(b); continue
            for tokens, over in plans:
                if ids and over + v.account >= 0 and (tx := self.change(v, ids, outs, tokens, over)): return tx
            if not rest or len(ids) > 150: return None
            ids.append(rest.pop(0))                                  #    else the largest first, the account making up the rest
    def cut(self, tokens, kinds):
        out = [{}]
        for k in sorted(tokens):
            if len(out[-1]) >= kinds or value_size(2**63, {**out[-1], k: tokens[k]}) > MAX_VALUE: out.append({})
            out[-1][k] = tokens[k]
        return [(0, least_coin(g), g) for g in out if g]
    def change(self, v, ids, outs, tokens, over):                    # 3. ADA change
        ada = [u[1] for i, u in v.utxos.items() if i not in ids and not u[2]] + [c for _, c, a in v.pending if not a]
        missing = self.KEEP - len(ada); half = (over + v.account) // 2; new, withdraw, deposit = over, 0, 0
        if over < 0 < missing: new, withdraw = half, half - over
        elif over > half: new, deposit = half, over - half
        n = min(missing if missing > 0 else int(new > max(ada)), new // self.LEAST)
        if n > 0 and (tx := settle(v, ids, outs, tokens + [(0, new // n, {})] * (n - 1) + [(0, ADA, {})], withdraw, deposit, False)): return tx
        if tokens and over < self.LEAST: return settle(v, ids, outs, tokens, to_account=False)
        return settle(v, ids, outs, tokens) or settle(v, ids, outs, tokens, to_account=False)
