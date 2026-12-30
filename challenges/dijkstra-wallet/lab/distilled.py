"""What planner.py does, boiled down to a rule: no search, no lookahead, three numbers.
 1. Tokens to send: open the UTxO that holds enough and has the fewest kinds; ADA from token UTxOs only as a last resort.
 2. ADA: the smallest ADA-only UTxO that is enough; else the largest ones; else the account; else token UTxOs.
 3. Change: tokens go back in bundles of `bundle` kinds with their min-ADA, apart from the ADA. Spare ADA goes to the account while
    `keep` ADA-only UTxOs remain, else to one UTxO, or to as many as bring the wallet back to `keep`, `piece` ADA each at least."""
from sim import *
from rules import leftover, split_tokens, spare
class Distilled:
    def __init__(self, keep=5, bundle=-.8, piece=10, rel=20, home=1, fat=3, near=1, eff=1): self.eff = eff; self.rel, self.home, self.fat, self.near = rel, home, int(fat * ADA), near; self.keep, self.bundle, self.piece = int(keep), bundle, int(piece * ADA)
    def pay(self, v, outs):
        U = v.utxos; need = collections.Counter(); ids = []; acc = 0
        for o in outs: need.update(o.assets)
        for k, q in need.items():
            while (short := q - sum(U[i][2].get(k, 0) for i in ids)) > 0:
                own = [i for i in U if i not in ids and k in U[i][2]]
                if not own: return None
                ids.append(min(own, key=lambda i: (U[i][2][k] < short, len(U[i][2]) if U[i][2][k] >= short else -U[i][2][k], i)))
        ada = sorted((U[i][1], i) for i in U if not U[i][2]); tok = sorted((spare(v, i), i) for i in U if U[i][2] and i not in ids)
        while True:
            tx = self.build(v, ids, outs, acc) if ids else None
            if tx: return tx
            short = sum(o.coin for o in outs) + 1300000 - sum(spare(v, i) for i in ids)
            enough = [i for c, i in ada if c >= short]
            if enough: i = min(enough, key=lambda i: (U[i][0] not in {U[j][0] for j in ids}, U[i][1], i)) if self.near and ids else enough[0]; ada.remove((U[i][1], i)); ids.append(i)
            elif ada and (v.account < short or acc): ids.append(ada.pop()[1])
            elif v.account and not acc and (ids or ada): acc = min(v.account, max(short + ADA, v.account // 2)); ids += [ada.pop(0)[1]] if ada and not ids else []
            elif tok:
                c, i = min(tok, key=lambda x: (x[0] + acc < short, len(U[x[1]][2]) if x[0] + acc >= short else -(x[0] + 950000) / (1 + len(U[x[1]][2])))) if self.eff else next(((c, i) for c, i in tok if c + acc >= short), tok[-1]); tok.remove((spare(v, i), i)); ids.append(i)
                if not acc and c + 0 < short: acc = v.account
            else: return None
            if len(ids) > 300: return None
    def build(self, v, ids, outs, wd):
        left = leftover(v, ids, outs); ks = sorted(left); n = max(1, math.ceil(len(ks) / self.bundle) if self.bundle > 0 else round(len(ks) ** .5 * -self.bundle)); best = None
        have = sum(v.utxos[i][1] for i in ids) + wd - sum(o.coin for o in outs); keys = len({v.utxos[i][0] for i in ids})
        others = [v.utxos[i][1] for i in v.utxos if not v.utxos[i][2] and i not in ids] + [p[1] for p in v.pending if not p[2]]; free = len(others)
        cnt = collections.Counter(u[0] for i, u in v.utxos.items() if i not in ids); at = max(range(v.keys), key=lambda k: (cnt[k], -k)) if self.home else 0      # change goes to the key with most UTxOs
        for m in (n, 1) if n > 1 else (n,):
            groups = [g for j in range(m) for g in split_tokens({k: left[k] for k in ks[j * len(ks) // m:(j + 1) * len(ks) // m]})]; base = [least_coin(g) for g in groups]
            if have - sum(base) > 10 * self.fat * len(base): base = [b + self.fat for b in base]
            for plan in ("account", "utxo", "merge", "fee"):
                fee = 155381
                for _ in range(8):
                    rest = have - sum(base) - fee; dep = 0; ch = [(at, c, g) for c, g in zip(base, groups)]
                    if rest < 0 or plan == "account" and (sum(c >= rest for c in others) < self.keep or wd or not rest) or plan == "merge" and not ch or plan == "utxo" and rest < ADA: break
                    if plan == "account": dep = rest
                    elif plan == "merge": ch[0] = (at, base[0] + rest, groups[0])
                    elif plan == "utxo":
                        big = sum(c * self.rel >= rest for c in others) if self.rel else free; k = int(max(1, min(self.keep - big, rest // self.piece))); ch += [(at, rest // k + (rest % k if j == 0 else 0), {}) for j in range(k)]
                    f = min_fee(tx_size(len(ids), pay_sizes(outs) + [output_size(c, a) for _, c, a in ch], fee, keys, wd, dep))
                    if plan == "fee":
                        if fee + rest >= f and fee + rest < f + 5000: return Tx(tuple(ids), tuple(ch), fee + rest, wd, 0)
                        break
                    if f <= fee:
                        if fee - 155381 <= 44 * MAX_TX and all(value_size(c, a) <= MAX_VALUE for _, c, a in ch): return Tx(tuple(ids), tuple(ch), fee, wd, dep)
                        break
                    fee = f
        return None
