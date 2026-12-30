"""Writes ledger.txt: sizes, minimums and fees by lab/ledger.py, for tests/ledger.rs.   python3 -B make_ledger_cases.py > ledger.txt
A line: inputs with index < 24, inputs above; keys; fee; withdraw; deposit; payees; change; then the answers. An output is
address:coin:assets, assets are policy byte.name length.quantity joined by + (the name is that many bytes of the asset's number)."""
import os, random, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../lab"))
import ledger as L
r = random.Random(12)
def assets():
    a = {}
    for i in range(r.choice([0, 0, 0, 1, 1, 2, 5, 30])): a[bytes([r.choice([1, 2, 3, r.randrange(256)])]) * 28, bytes([i]) * r.randrange(33)] = int(10**r.uniform(0, 19))
    return a
def text(o): return "%d:%d:%s" % (o[0], o[1], "+".join("%d.%d.%d.%d" % (p[0], len(n), n[0] if n else 0, q) for (p, n), q in sorted(o[2].items(), key=lambda x: (x[0][0], len(x[0][1]), x[0][1]))))
def amount(): return int(10**r.uniform(0, 16))
for _ in range(150):
    pays = [L.Out(r.choice([57, 57, 29, 0]), amount(), {}) for _ in range(r.choice([1, 1, 2, 3, 30]))]
    pays = [o._replace(assets=assets()) if o.address else o for o in pays]; change = [(57, amount(), assets()) for _ in range(r.choice([0, 1, 1, 2, 5, 25]))]
    low, high = r.choice([1, 2, 5, 23, 24, 300]), r.choice([0, 0, 1, 7]); keys = r.randint(1, 8); fee = r.choice([155381, 170000, 2**32]); wd = r.choice([0, amount()]); dep = r.choice([0, amount()])
    sizes = L.pay_sizes(pays) + [L.output_size(c, a) for _, c, a in change]; direct = sum(not o.address for o in pays)
    # lab/ledger.py lists payees' deposits with the outputs and charges the wallet's own one a map of its own
    size = L.tx_size(low + high, sizes, fee, keys, wd, dep) + high - L.ulen(len(sizes)) + L.ulen(len(sizes) - direct); together = direct + (dep > 0)
    if direct: size += L.ulen(together) - 1 - (3 if dep else 0)
    floor = L.min_fee(L.tx_size(1, L.pay_sizes(pays), 155381, 1) - L.ulen(len(pays)) + L.ulen(len(pays) - direct) + (L.ulen(direct) - 1 if direct else 0))
    print(low, high, keys, fee, wd, dep, ",".join(text(o) for o in pays), ",".join(map(text, change)) or "-", size, floor, ",".join("%d.%d" % (L.value_size(c, a), L.least_coin(a)) for _, c, a in change) or "-")
