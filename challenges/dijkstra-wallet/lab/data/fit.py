"""Turn what `collect.py` gathered into the rounded numbers of traffic.json.

    python3 fit.py OUTDIR > ../traffic.json

README.md beside this file says what each number means and how far to trust it. Nothing that names a
wallet, a transaction or a token leaves this file: only counts, shares and rounded amounts do.
"""
import collections, datetime, glob, json, os, random, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from collect import BUSY, load

SCRIPT = ("addr1w", "addr1z", "addr1x")          # payment part is a script


def address(e): return e["payment_addr"]["bech32"]
def owner(e): return e["stake_addr"] or address(e)
def is_script(e): return address(e).startswith(SCRIPT)
def belongs(e, wallet):
    """In the wallet's own keys' hands. An order at a contract often carries the wallet's stake part: that is not."""
    return owner(e) == wallet and not is_script(e)
def signers(tx): return {owner(i) for i in tx["inputs"] or [] if not is_script(i)}


def payment(tx):
    """(owner, outputs to others, own outputs) of a plain wallet payment, else None: every input from one
    owner, none from a script, no Plutus script run, nothing minted, and an output that leaves the wallet."""
    ins = tx["inputs"] or []
    if not ins or tx.get("collateral_inputs") or tx.get("assets_minted") or any(map(is_script, ins)): return None
    who = {owner(i) for i in ins}
    if len(who) != 1: return None
    who = who.pop(); paid = [o for o in tx["outputs"] if not belongs(o, who)]
    return (who, paid, [o for o in tx["outputs"] if belongs(o, who)]) if paid else None


def read_windows(out):
    """[[transaction, ...] per window]"""
    return [[t for p in sorted(glob.glob(w + "/*.json.gz")) for t in load(p)] for w in sorted(glob.glob(out + "/window/*"))]


def busy(windows):
    """Owners that signed more than BUSY transactions of any kind in one window."""
    return {o for w in windows for o, n in collections.Counter(o for t in w for o in signers(t)).items() if n > BUSY}


def small_payers(out):
    w = read_windows(out); no = busy(w)
    return {p[0] for txs in w for p in map(payment, txs) if p and p[0].startswith("stake1") and p[0] not in no}


def kind(a): return a["policy_id"], a["asset_name"] or ""
def tokens(e):
    c = collections.Counter()
    for a in e["asset_list"] or []: c[kind(a)] += int(a["quantity"])
    return c


def shape(e): return int(e["value"]), len(tokens(e)), len({p for p, _ in tokens(e)})


def rebuild(wallet, held, txs, tip):
    """The wallet just before each of its last transactions, oldest first, worked out backwards from the
    UTxOs it held at block `tip`. None if the two do not fit together, or a transaction is missing.

    held: {(transaction, index): UTxO}. Each step is (transaction, UTxOs before: {id: (coin, tokens)})."""
    now = {i: (int(u["value"]), tokens(u)) for i, u in held.items()}; steps = []
    for tx in sorted(txs, key=lambda t: (-t["block_height"], -t["tx_block_index"])):
        if tx["block_height"] > tip: continue
        now = dict(now)
        for o in tx["outputs"]:
            if belongs(o, wallet) and now.pop((o["tx_hash"], o["tx_index"]), None) is None: return None
        for i in tx["inputs"] or []:
            if belongs(i, wallet):
                if (i["tx_hash"], i["tx_index"]) in now: return None
                now[i["tx_hash"], i["tx_index"]] = (int(i["value"]), tokens(i))
        steps.append((tx, now))
    return steps[::-1]


def read_wallets(out):
    """{wallet: ({id: UTxO}, block of the snapshot)}, without wallets whose list was cut short."""
    r = {}
    for p in sorted(glob.glob(out + "/utxos/*.json.gz")):
        x = load(p); mine = {w: {} for w in x["wallets"] if w not in x["cut"]}
        for u in x["rows"]:
            if u["stake_address"] in mine and not u["address"].startswith(SCRIPT): mine[u["stake_address"]][u["tx_hash"], u["tx_index"]] = u
        r.update({w: (m, x["tip"][0]["block_height"]) for w, m in mine.items()})
    return r


def read_accounts(out):
    """{wallet: lovelace in its staking account}"""
    return {a["stake_address"]: int(a["rewards_available"]) for p in glob.glob(out + "/accounts/*.json.gz") for a in load(p)}


def read_histories(out, wallets):
    """{wallet: rebuilt steps or None}"""
    txs = {t["tx_hash"]: t for p in glob.glob(out + "/history/*.json.gz") for t in load(p)}; r = {}
    for p in sorted(glob.glob(out + "/account_txs/*.json.gz")):
        w = os.path.basename(p).split(".")[0]; hs = [t["tx_hash"] for t in load(p)]
        if w in wallets: r[w] = rebuild(w, wallets[w][0], [txs[h] for h in hs], wallets[w][1]) if all(h in txs for h in hs) else None
    return r


CLASSES = ("small", "medium", "large")
MOST_PER_DAY = 10               # signed transactions a day; a wallet above it is taken for a program
UTXOS_KEPT, POOL_KEPT = 500, 1000


def class_of(n): return "small" if n <= 5 else "medium" if n <= 30 else "large"
def whole_ada(steps_before): return sum(c for c, _ in steps_before.values())


def two_digits(n):
    n = int(n); d = max(0, len(str(n)) - 2); return (n + 10 ** d // 2) // 10 ** d * 10 ** d


def three_digits(x): return float("%.3g" % x)


def shares(counts):
    """{key: count} as fractions with 4 decimals that sum to exactly 1 (the largest takes the rounding)."""
    t = sum(counts.values()); r = {k: round(v / t, 4) for k, v in counts.items()} if t else {}
    if r: top = max(r, key=r.get); r[top] = round(r[top] + 1 - sum(r.values()), 4)
    return r


def quantiles(v, n=20):
    v = sorted(v); return [v[round(i * (len(v) - 1) / n)] for i in range(n + 1)] if v else []


def ratio(a, b): return a / b if b else 0.


def paid_share(tx, before):
    """ADA paid to others / ADA held in UTxOs just before, plus staking rewards that the transaction took out
    (a few operators collect those of other accounts too)."""
    rewards = sum(int(x["amount"]) for x in tx.get("withdrawals") or [])
    return min(1., sum(int(o["value"]) for o in payment(tx)[1]) / (whole_ada(before) + rewards))


def automated(wallet, steps):
    """At least 20 signed transactions in the history, and more than MOST_PER_DAY of them a day."""
    at = [t["tx_timestamp"] for t, _ in steps if wallet in signers(t)]
    return len(at) >= 20 and len(at) * 86400 > MOST_PER_DAY * (at[-1] - at[0])


def from_windows(windows):
    """Payments of staking wallets that are not busy: how many outputs, to whom, with what, how close together."""
    no = busy(windows); r = collections.defaultdict(collections.Counter); near = pays = 0; who = set()
    for txs in windows:
        blocks = collections.Counter(); of = collections.defaultdict(list)
        for t in txs:
            p = payment(t)
            if not p or p[0] in no or not p[0].startswith("stake1"): continue
            pays += 1; who.add(p[0]); blocks[p[0], t["block_height"]] += 1; of[p[0]].append(t["block_height"])
            r["payees"][str(min(3, len(p[1])))] += 1; r["many"][len(p[1]) > 3] += 1
            for o in p[1]:
                a = address(o); n = len(tokens(o)); r["stake"][not o["stake_addr"]] += 1; r["tokens"][n > 0] += 1
                r["script"][is_script(o)] += 1; r["byron"][not a.startswith("addr1")] += 1
                if n: r["kinds"][str(min(10, n))] += 1
        r["burst"].update(str(n) for n in blocks.values())
        near += sum(b - a <= 3 for v in of.values() for v in [sorted(v)] for a, b in zip(v, v[1:]))
    return r, pays, len(who), near


def from_histories(wallets, histories):
    """What needs a wallet's past: arrivals, the balance before each payment, and which tokens move."""
    r = {"paid": collections.Counter(), "arrived": collections.Counter(), "pool": {c: [] for c in CLASSES}, "share": [], "share_ada": [], "share_in": {c: [] for c in CLASSES},
         "whole": [], "whole_many": [], "rank": collections.Counter(), "rankers": 0, "moving": {c: [] for c in CLASSES},
         "moved": collections.Counter(), "held": collections.Counter(), "wallets": collections.Counter(), "no_change": 0, "from_script": 0}
    for w, steps in sorted(histories.items()):
        c = class_of(len(wallets[w][0])); r["wallets"][c] += 1; pays = 0
        ever = {k for _, a in steps[0][1].values() for k in a}; sent = set(); uses = collections.Counter(); token_pays = 0
        for t, before in steps:
            mine = [o for o in t["outputs"] if belongs(o, w)]; ever.update(k for o in mine for k in tokens(o))
            if w not in signers(t):
                r["arrived"][c] += len(mine); r["pool"][c] += map(shape, mine)
                r["from_script"] += len(mine) * bool(t.get("collateral_inputs")); continue
            p = payment(t)
            if not p: continue
            pays += 1; share = paid_share(t, before); r["share"].append(share); r["share_in"][c].append(share); r["no_change"] += not p[2]
            went = collections.Counter(); had = collections.Counter()
            for o in p[1]: went.update(tokens(o))
            for _, a in before.values(): had.update(a)
            if not went: r["share_ada"].append(share); continue
            token_pays += 1; sent |= set(went)
            r["whole"].append(sum(went[k] >= had[k] for k in went) / len(went))
            r["whole_many"] += [went[k] >= had[k] for k in went if had[k] > 1]
            for k in went: uses[k] += 1 / len(went)
        r["paid"][c] += pays
        if token_pays >= 5:
            r["rankers"] += 1
            for i, (_, n) in enumerate(uses.most_common()): r["rank"][min(i, 19)] += n
        if pays >= 10 and ever: r["moving"][c].append(len(sent) / len(ever)); r["moved"][c] += len(sent); r["held"][c] += len(ever)
    return r


def fit(out):
    windows = read_windows(out); wallets = read_wallets(out); held = {w: u for w, (u, _) in wallets.items() if u}
    all_h = read_histories(out, wallets); good = {w: h for w, h in all_h.items() if h}
    live = {w: h for w, h in good.items() if w in held}; use = {w: h for w, h in live.items() if not automated(w, h)}
    held = {w: u for w, u in held.items() if w not in live or w in use}; empty = sum(not u for u, _ in wallets.values())
    n, pays, payers, near = from_windows(windows); h = from_histories(wallets, use); r = random.Random("fit")
    groups = {c: [] for c in CLASSES}; cut = 0; account = read_accounts(out)
    for w in sorted(held):
        v = [shape(u) for u in held[w].values()]; c = class_of(len(v)); cut += len(v) > UTXOS_KEPT
        groups[c].append({"addresses": len({u["address"] for u in held[w].values()}), "account": two_digits(account[w]),
                          "utxos": sorted([two_digits(a), k, p] for a, k, p in r.sample(v, min(len(v), UTXOS_KEPT)))})
    for g in groups.values(): g.sort(key=lambda x: (len(x["utxos"]), x["utxos"], x["account"], x["addresses"]))
    pool = {c: sorted([two_digits(a), k, p] for a, k, p in r.sample(v, min(len(v), POOL_KEPT))) for c, v in h["pool"].items()}
    def yes(c): return round(ratio(c[True], c[True] + c[False]), 3)
    def by_class(f): return ", ".join("%s %s" % (c, f(c)) for c in CLASSES)
    blocks = [b for p in glob.glob(out + "/blocks/*.json.gz") for b in load(p)]
    day = lambda f: datetime.datetime.fromtimestamp(f(b["block_time"] for b in blocks), datetime.UTC).date().isoformat()
    paid, share = sum(h["paid"].values()), h["share"]
    five = lambda v: " ".join("%.2g" % quantiles(v)[i] for i in (1, 5, 10, 15, 19)) if v else "none"
    rank = shares({k: h["rank"][k] for k in sorted(h["rank"])})
    return {
        "wallets": groups,
        "arrivals_per_payment": {c: round(ratio(h["arrived"][c], h["paid"][c]), 2) for c in CLASSES},
        "arrival_pool": pool,
        "burst": shares(dict(sorted(n["burst"].items()))),
        "payees": shares(dict(sorted(n["payees"].items()))),
        "no_stake_part": yes(n["stake"]),
        "token_output": yes(n["tokens"]),
        "token_output_kinds": shares(dict(sorted(n["kinds"].items(), key=lambda x: int(x[0])))),
        "token_all": round(ratio(sum(h["whole"]), len(h["whole"])), 3),
        "token_all_many": round(ratio(sum(h["whole_many"]), len(h["whole_many"])), 3),
        "kinds_moving": {c: round(ratio(sum(v), len(v)), 3) for c, v in h["moving"].items()},
        "kind_repeat": list(rank.values()),
        "payment_share": {c: [three_digits(x) for x in quantiles(v)] for c, v in h["share_in"].items()},
        "about": {
            "source": "Cardano mainnet through the Koios public API; amounts in lovelace, 2 significant digits. See data/README.md for definitions and biases.",
            "windows": "%d windows of 100 blocks, %d blocks and %d transactions, %s to %s; %d plain payments by %d staking wallets with at most 5 transactions in a window"
                       % (len(windows), len(blocks), sum(map(len, windows)), day(min), day(max), pays, payers),
            "wallets": "%d wallets picked at random from those payers; %d held nothing, %d sign more than %d transactions a day and are left out; the other %d (%s) are listed. Of the %d with more than %d UTxOs a random %d are listed"
                       % (len(wallets), empty, len(live) - len(use), MOST_PER_DAY, len(held), by_class(lambda c: len(groups[c])), cut, UTXOS_KEPT, UTXOS_KEPT),
            "accounts": "what each of those wallets could withdraw from its staking account, asked a day after its UTxOs; it is empty in %s"
                        % by_class(lambda c: "%d%%" % round(100 * ratio(sum(not w["account"] for w in groups[c]), len(groups[c])))),
            "histories": "last 60 transactions of %d wallets; %d did not fit their UTxOs, %d hold nothing now, %d sign more than %d transactions a day; the other %d (%s) made %d plain payments (%s)"
                         % (len(all_h), len(all_h) - len(good), len(good) - len(live), len(live) - len(use), MOST_PER_DAY, len(use), by_class(lambda c: h["wallets"][c]), paid, by_class(lambda c: h["paid"][c])),
            "arrivals_per_payment": "histories: UTxOs received in transactions that the wallet did not sign / its payments, all wallets of a class together, by the class it is in now. %d%% come from script transactions such as exchange orders being filled"
                                    % round(100 * ratio(h["from_script"], sum(h["arrived"].values()))),
            "arrival_pool": "histories: those UTxOs, at most %d a class at random (seen: %s)" % (POOL_KEPT, by_class(lambda c: h["arrived"][c])),
            "burst": "windows: plain payments of a wallet in one block, over (wallet, block) pairs with at least one. WEAK: few cases, and wallets with more than 5 transactions in a window are left out, which are the ones that send bursts. %d payments came within 3 blocks of the wallet's one before"
                     % near,
            "payees": "windows: outputs that leave the wallet per payment, 3 = three or more; %.1f%% have more than 3" % (100 * yes(n["many"])),
            "no_stake_part": "windows: outputs to others at an address without a stake part: a key's, a script's, or Byron (%.1f%% of outputs, longer than 29 bytes). %.1f%% of outputs go to scripts of either kind"
                             % (100 * yes(n["byron"]), 100 * yes(n["script"])),
            "token_output": "windows: share of the %d outputs to others" % sum(n["stake"].values()),
            "token_output_kinds": "windows: kinds in each of the %d outputs with tokens, 10 = ten or more" % sum(n["kinds"].values()),
            "token_all": "histories: over %d token payments, the share of the kinds sent whose whole balance went. One-of-a-kind tokens always count as whole. Of kinds held in a quantity above 1 it is %.2f (%d cases): use that for divisible tokens"
                         % (len(h["whole"]), ratio(sum(h["whole_many"]), len(h["whole_many"])), len(h["whole_many"])),
            "token_all_many": "histories: the same for kinds held in a quantity above 1, each kind sent counted once",
            "kinds_moving": "histories: kinds sent in a plain payment / kinds held at any time in the history, averaged over wallets with at least 10 payments (%s). WEAK: at most 60 transactions are seen. All kinds together instead of wallets: %s"
                            % (by_class(lambda c: len(h["moving"][c])), by_class(lambda c: "%.3f" % ratio(h["moved"][c], h["held"][c]))),
            "kind_repeat": "histories: %d wallets with at least 5 token payments, a payment of several kinds split between them; the 20th entry holds all later ones. WEAK as a single list: some wallets send one kind always, others a new one each time" % h["rankers"],
            "payment_share": "histories: ADA paid / ADA in UTxOs just before (plus staking rewards withdrawn in it), %d payments, token payments included. It falls with the class; at 5 25 50 75 95%%: %s. Payments without tokens only: %s. No change left in %.1f%%"
                             % (len(share), by_class(lambda c: five(h["share_in"][c])), five(h["share_ada"]), 100 * ratio(h["no_change"], len(share))),
        }}


def write(t, f):
    """One line per key, and per wallet, so that a new sample can be read as a diff."""
    line = lambda x: json.dumps(x, separators=(",", ":")); rows = []
    for k, v in t.items():
        if k == "wallets": v = "{\n" + ",\n".join('"%s":[\n%s]' % (c, ",\n".join(map(line, g))) for c, g in v.items()) + "}"
        elif k == "about": v = "{\n" + ",\n".join(line(a) + ":" + line(b) for a, b in v.items()) + "}"
        else: v = line(v)
        rows.append('"%s":%s' % (k, v))
    f.write("{\n" + ",\n".join(rows) + "}\n")


if __name__ == "__main__":
    write(fit(sys.argv[1].rstrip("/")), sys.stdout)
