"""The rules of the game and its score. A prototype, not a judge: `gen.py` makes the scenarios, `ledger.py`
has the ledger's sizes and limits, strategies live elsewhere and see only a `View` and the payment.

A step, in this order:
 1. UTxOs arrive, and what others paid into the account is credited; both can be spent at once;
 2. payments are asked for one at a time, and each transaction takes effect before the next is asked for: its change
    can be spent, and what it deposited in the wallet's account withdrawn, though it has not confirmed. That is what
    cardano-node 12.0.1 allows (node/README.md on branch dijkstra-wallet);
 3. at the end everything confirms.
Within one transaction a deposit does not help a withdrawal: it may take no more than the account held before it.
What-if settings: without `chain`, own change waits in `pending` and own deposits wait too, unseen, until 3; with `chain`
but without `deposits_at_once` only the deposits wait. Withdrawals are partial (CIP-159). The ledger wants a UTxO input in every transaction. A strategy that
returns None does not pay, for which `settings.failed` is charged; an invalid transaction raises Invalid.

cost of a wallet = sum of (fee - floor of that payment) + failed payments + sweep
floor: the same payment with one input, one key and no change: no valid transaction is cheaper.
sweep: 44 * (37 per UTxO left + 101 per key among them + 139 if the account is not empty).
cost of a class = sum of the costs of its wallets / sum of the payments they were asked for (`pooled`).

The strategy is told the settings that bear on it (`chain`, `deposits_at_once`, `failed`). It is not told how long the game is,
how many payments a step has, nor what the generator's books say.
"""
import collections, math
from ledger import *
from gen import CLASSES, Settings, parse_settings, scenario
FAILED = Settings().failed      # the scored price of a payment not made; what is charged is settings.failed
View = collections.namedtuple("View", "utxos account pending step keys least chain failed fresh deposits_at_once")
# utxos: {id: (key, coin, {(policy, name): qty})} spendable now; account: lovelace that can be withdrawn
# now; pending: [(key, coin, assets)] own change not spendable yet (always empty if chain); step: its number;
# keys: how many keys the wallet has; least: {id: min-ada of that UTxO's assets at a wallet address};
# chain: own change can be spent before it confirms; failed: lovelace charged for a payment not made;
# fresh: ids of the UTxOs that are the wallet's own unconfirmed change; deposits_at_once: what the wallet deposits is in
# `account` for its next transaction, not only from the next step (always False without chain)

class Invalid(Exception): pass
def need(ok, why):
    if not ok: raise Invalid(why)
def plain(tx):
    """The transaction rebuilt from exact built-in types, so that what is checked is what is applied, whatever
    objects the strategy returned and whatever it does to them later."""
    whole = lambda x, least=0: type(x) is int and x >= least
    try: inputs, change, fee, withdraw, deposit = tx; inputs = tuple(inputs); change = [tuple(c) for c in change]
    except (TypeError, ValueError): raise Invalid("not a transaction") from None
    need(all(whole(i) for i in inputs), "inputs"); need(all(whole(x) for x in (fee, withdraw, deposit)), "amounts"); out = []
    for c in change:
        need(len(c) == 3 and whole(c[0]) and whole(c[1]) and type(c[2]) is dict, "change"); items = list(c[2].items())
        need(all(type(k) is tuple and len(k) == 2 and type(k[0]) is bytes and type(k[1]) is bytes and whole(q, 1) for k, q in items), "change")
        out.append((c[0], c[1], dict(items)))
    return Tx(inputs, tuple(out), fee, withdraw, deposit)
def check(view, outs, tx):
    """The size of a valid transaction that pays outs; raises Invalid for any other. tx comes from plain()."""
    need(tx.inputs and len(set(tx.inputs)) == len(tx.inputs) and all(i in view.utxos for i in tx.inputs), "inputs")
    need(tx.withdraw <= view.account, "withdrawal")
    used = [view.utxos[i] for i in tx.inputs]; coin = sum(u[1] for u in used) + tx.withdraw - tx.deposit - tx.fee
    bal = collections.Counter()
    for u in used: bal.update(u[2])
    for o in outs: coin -= o.coin; bal.subtract(o.assets)
    for k, c, a in tx.change:
        need(k < view.keys, "change key")
        need(c >= min_ada(c, a) and value_size(c, a) <= MAX_VALUE, "change min-ada or size"); coin -= c; bal.subtract(a)
    need(coin == 0 and not any(bal.values()), "balance")
    size = tx_size(len(used), pay_sizes(outs) + [output_size(c, a) for _, c, a in tx.change], tx.fee,
                   len({u[0] for u in used}), tx.withdraw, tx.deposit)
    need(size <= MAX_TX and tx.fee >= min_fee(size), "size or fee"); return size

def play(strategy, scen, settings=Settings()):
    """One wallet's game: a Counter with its cost and what it is made of."""
    keys, steps = scen; utxos = {}; least = {}; account = made = 0; r = collections.Counter()
    copy = lambda u: (u[0], u[1], dict(u[2]))                       # a strategy cannot edit what check reads
    def add(u):
        nonlocal made
        utxos[made] = u; least[made] = least_coin(u[2]); made += 1; return made - 1
    at_once = settings.chain and settings.deposits_at_once
    for step, (arrive, credit, pays) in enumerate(steps):
        for u in arrive: add(u)
        account += credit; left = account; back = 0; pending = []; fresh = set()
        for outs in pays:
            r["asked"] += 1; floor = floor_fee(outs)
            view = View({i: copy(u) for i, u in utxos.items()}, left, [copy(u) for u in pending], step, keys, dict(least), settings.chain, settings.failed, frozenset(fresh), at_once)
            tx = strategy.pay(view, [o._replace(assets=dict(o.assets)) for o in outs])
            if tx is None: r["failed"] += 1; continue
            tx = plain(tx); check(view._replace(utxos=utxos, account=left, keys=keys), outs, tx)
            r["fees"] += tx.fee; r["over"] += tx.fee - floor; r["floor"] += floor
            for i in tx.inputs: del utxos[i], least[i]; fresh.discard(i)
            left -= tx.withdraw
            if at_once: left += tx.deposit
            else: back += tx.deposit
            if settings.chain: fresh.update([add(u) for u in tx.change])
            else: pending += tx.change
        for u in pending: add(u)
        account = left + back; r["locked"] += sum(least.values()); r["count"] += len(utxos); r["steps"] += 1
    r["sweep"] = 44 * (37 * len(utxos) + 101 * len({u[0] for u in utxos.values()}) + 139 * (account > 0))
    r["cost"] = r["over"] + r["sweep"] + settings.failed * r["failed"]; return r
def pooled(games):
    """The cost of a class: every payment counts the same, whichever wallet it belongs to."""
    games = list(games); return sum(g["cost"] for g in games) / sum(g["asked"] for g in games)
