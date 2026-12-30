"""The ledger's sizes, fees, min-ADA and limits, protocol version 12, as far as a plain payment needs them.
Used by both the generator (gen.py) and the rules (sim.py). Amounts are lovelace, sizes are bytes."""
import collections
ADA = 10**6; ADDR = 57; MAX_TX = 16384; MAX_VALUE = 5000
Out = collections.namedtuple("Out", "address coin assets")               # address: its length in bytes, 57 or 29; 0: the payee's account
Tx = collections.namedtuple("Tx", "inputs change fee withdraw deposit")  # change: [(key, coin, assets)]; assets: {(policy, name): qty}

def ulen(n): return 1 if n < 24 else 2 if n < 256 else 3 if n < 65536 else 5 if n < 2**32 else 9
def blen(n): return ulen(n) + n
def value_size(coin, assets):
    if not assets: return ulen(coin)
    policies = {}; size = 1 + ulen(coin)
    for (policy, name), q in assets.items():
        policies[policy] = policies.get(policy, 0) + 1; size += blen(len(name)) + ulen(q)
    return size + ulen(len(policies)) + sum(30 + ulen(k) for k in policies.values())
def output_size(coin, assets, address=ADDR): return 1 + blen(address) + value_size(coin, assets)
def min_ada(coin, assets, address=ADDR): return (160 + output_size(coin, assets, address)) * 4310
def least_coin(assets, address=ADDR):
    """The smallest coin an output with these assets may hold (its own length counts)."""
    rest = 160 + output_size(0, assets, address) - 1; c = 0
    while (rest + ulen(c)) * 4310 > c: c = (rest + ulen(c)) * 4310
    return c
def tx_size(n_in, out_sizes, fee, n_keys, withdraw=0, deposit=0):
    w = n_keys + (withdraw > 0)
    return (1 + 1 + ulen(n_in) + 36 * n_in + 1 + ulen(len(out_sizes)) + sum(out_sizes) + 1 + ulen(fee)
            + (33 + ulen(withdraw) if withdraw else 0) + (34 + ulen(deposit) if deposit else 0)
            + 2 + ulen(w) + 101 * w + 2)
def min_fee(size): return 44 * size + 155381
def pay_sizes(outs):
    """Address 0 is a deposit to the payee's account: body key 25 and its map once, then 31 bytes and the amount each.
    A deposit to the wallet's own account in the same transaction is then charged 3 bytes too many."""
    direct = [o for o in outs if not o.address]
    return [output_size(o.coin, o.assets, o.address) for o in outs if o.address] + [31 + 3 * (i == 0) + ulen(o.coin) for i, o in enumerate(direct)]
def floor_fee(outs): return min_fee(tx_size(1, pay_sizes(outs), 155381, 1))
def pack(assets):
    """The assets in few outputs, each within the value limit; policies stay together where they can."""
    groups = []; size = MAX_VALUE; last = None
    for k in sorted(assets):
        more = blen(len(k[1])) + ulen(assets[k]) + (32 if k[0] != last else 0)
        if size + more > MAX_VALUE - 14: groups.append({}); size = 0; more += 32 * (k[0] == last)     # 14: map, coin and policy count
        groups[-1][k] = assets[k]; size += more; last = k[0]
    return groups
