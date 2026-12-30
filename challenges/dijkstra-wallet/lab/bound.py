"""bound.py N SEED...   an argued (not proven) lower bound per class, for a wallet that cannot guess future amounts.
Nothing is charged for failed payments, extra keys or withdrawals. What is charged:
 - every payment must put what is over somewhere: 1716 as a deposit, or 2816 as an ADA output;
 - a payment of part of a fungible balance needs a token output of its own for the rest;
 - inputs beyond the first and the final sweep both cost 1628 per UTxO, so their sum is fixed by the number of
   UTxOs received and made; payments beyond the UTxOs received need change outputs to have an input at all;
 - a UTxO that is the only holder of a kind when that kind is first paid must be spent by then, and the kinds in
   it that nobody has asked for by then must be written out again, once."""
import collections, sys
from sim import *
def bound(steps):
    pays = [(t, outs) for t, s in enumerate(steps) for outs in s[2]]; P = len(pays); M = sum(len(s[0]) for s in steps)
    holders = collections.defaultdict(list); have = collections.Counter(); asked = set(); rewritten = {}; n = Ct = cost = 0
    paid = {p for _, outs in pays for o in outs for p, _ in o.assets}
    for arrive, _, ps in steps:
        for u in arrive:
            for k, q in u[2].items(): holders[k].append((n, u)); have[k] += q
            n += 1
        for outs in ps:
            need = collections.Counter()
            for o in outs: need.update(o.assets)
            rest = {k: have[k] - q for k, q in need.items() if have[k] > q}; first = [k for k in need if k not in asked]
            asked |= set(need); have.subtract(need)
            if rest: Ct += 1; cost += 44 * output_size(ADA, rest)
            for k in first:
                if len(holders[k]) == 1: rewritten.update({j: q for j, q in holders[k][0][1][2].items() if j not in asked})
    more = max(0, P - M - Ct)
    cost += 2816 * more + 1716 * (P - Ct - more) + 1628 * (M - P + Ct + more) + 4444
    cost += 44 * sum(blen(len(j[1])) + ulen(q) for j, q in rewritten.items()) + 44 * 31 * len({j[0] for j in rewritten} - paid)
    return cost / P
if __name__ == "__main__":
    import diag
    n, seeds = int(sys.argv[1]), [int(x) for x in sys.argv[2:]]; tot = 0
    for cls in CLASSES:
        x = [bound(diag.scen(cls, s, i)[1]) for s in seeds for i in range(n)]; tot += sum(x) / len(x); print("%-6s %6.0f" % (cls, sum(x) / len(x)))
    print("BOUND  %6.0f" % (tot / 3))
