"""What may a wallet do before its last transaction is in a block? Asks a local node. usage: cases.py BINDIR RUNDIR"""
import calendar, json, os, re, subprocess, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from dtx import *
BIN, RUN = sys.argv[1:]; ENV = RUN + "/env"; ADA = 10**6; START = 10 * ADA    # START: in every account at first
genesis = json.load(open(ENV + "/shelley-genesis.json")); zero = calendar.timegm(time.strptime(genesis["systemStart"], "%Y-%m-%dT%H:%M:%SZ"))
settings = dict(os.environ, CARDANO_NODE_NETWORK_ID="42", CARDANO_NODE_SOCKET_PATH=RUN + "/n.sock")

def cli(*a):
    r = subprocess.run([BIN + "/cardano-cli", *a], capture_output=True, text=True, env=settings)
    return r.returncode, " ".join((r.stdout + " " + r.stderr).split())
def ask(*a):
    code, text = cli("dijkstra", "query", *a)
    if code: raise SystemExit(f"query {a[0]}: {text}")
    return json.loads(text)
def bech(prefix, b): return subprocess.run([BIN + "/bech32", prefix], input=b.hex(), capture_output=True, text=True).stdout.strip()
def balance(stake): return ask("stake-address-info", "--address", bech("stake_test", account(stake)))[0]["rewardAccountBalance"]
def now(): return time.time() - zero                                          # in slots of one second
def pool():
    """What the node's log says of its mempool: (time, what, transactions left in it, ids)."""
    out = []
    for line in open(RUN + "/node.log"):
        if '"ns":"Mempool.' not in line: continue
        e = json.loads(line); d = e["data"]; what = e["ns"][8:]
        if what not in ("AddedTx", "RejectedTx", "RemoveTxs"): continue
        ids = [t["tx"]["txid"] for t in d["txs"]] if "txs" in d else [d["tx"]["txid"]]
        at = calendar.timegm(time.strptime(e["at"][:19], "%Y-%m-%dT%H:%M:%S")) + float("0" + e["at"][19:-1]) - zero
        out.append((round(at, 2), what, d["mempoolSize"]["numTxs"], ids))
    return out
def blocks():
    """The node's own chain database: {block number: (slot, bytes)}."""
    out = {}
    for folder, _, files in os.walk(RUN + "/db"):
        for f in sorted(files):
            if not f.endswith((".chunk", ".dat")): continue
            b = open(os.path.join(folder, f), "rb").read(); i = 0
            while i < len(b):
                try: v, j = read(b, i)
                except IndexError: break                                      # the block being written
                number, slot = v[1][0][0][:2]; out[number] = (slot, b[i:j]); i = j
    return out

# ---- when to submit: this pool makes every block, so its schedule says when the next one comes
def sleep_to(slot): time.sleep(max(0, slot - now()))
def quiet(need, then=0):
    """Wait for a time with no block for `need` seconds (and, after the block that ends it, none for `then`)."""
    for last, following, third in zip([0] + turns, turns, turns[1:]):
        begin = max(now(), last + 2)
        if following - begin >= need and third - following >= then: return sleep_to(begin)
    raise SystemExit("no quiet time left in this epoch")
TXS = []; FAILED = []
def check(name, good, detail=""):
    print("ok        " if good else "UNEXPECTED", name, detail, flush=True); FAILED.extend([] if good else [name])
def play(case, steps, then=0):
    """Submit all steps before the next block, then wait until what was accepted is in blocks."""
    quiet(len(steps) * cost + 2, then); began = now(); mine = []
    for name, tx, expected in steps:
        f = f"{RUN}/{name}.tx"; json.dump({"type": "Tx DijkstraEra", "description": "", "cborHex": tx.cbor.hex()}, open(f, "w"))
        since = now(); code, text = cli("dijkstra", "transaction", "submit", "--tx-file", f); until = now()
        text = text.split(" CallStack")[0].replace("Command failed: transaction submit Error: Error while submitting tx: ", "").replace(RUN, "RUN")
        good = code == 0 and tx.id.hex() in text if expected is None else code != 0 and re.search(expected, text) is not None
        check(name, good, "accepted" if code == 0 else "refused: " + text[:600])
        mine.append(dict(name=name, accepted=code == 0, node=text, decodes="decode" not in text, fee_too_small="FeeTooSmall" in text,
                         size=tx.size, min_fee=tx.fee, cbor=tx.cbor.hex(), tx=tx, case=case, since=since, until=until))
    ended = now(); waiting = {r["tx"].id.hex()[:8] for r in mine if r["accepted"]}
    for turn in [t for t in turns if t > began] + [None]:
        gone = {i for _, what, _, ids in pool() if what == "RemoveTxs" for i in ids}
        if waiting <= gone: break
        if turn is None: raise SystemExit("not in a block: " + case)
        sleep_to(turn + 2)
    first = min(at for at, what, _, ids in pool() if what == "RemoveTxs" and waiting & set(ids))
    check(f"{case}: no block took any of them before the last was answered", first > ended, f"{began:.1f} to {ended:.1f}, first taken at {first}")
    TXS.extend(mine)

for _ in range(60):
    if now() > 0 and cli("dijkstra", "query", "tip")[0] == 0: break
    time.sleep(2)
pool1 = ENV + "/pools-keys/pool1"
turns = [s["slotNumber"] for s in ask("leadership-schedule", "--genesis", ENV + "/shelley-genesis.json", "--cold-verification-key-file", pool1 + "/cold.vkey",
                                     "--vrf-signing-key-file", pool1 + "/vrf.skey", "--current", "--output-json")]
params = ask("protocol-parameters"); print("protocol", params["protocolVersion"], "blocks at", turns[:12], "...", flush=True)

# ---- the setup: an account per case, with 10 ADA in it, and UTxOs of 100 ADA, each with a key of its own
G = Key(bytes.fromhex(json.load(open(ENV + "/utxo-keys/utxo2/utxo.skey"))["cborHex"][4:])); home = address(G)
(ref, start), = [(k, v) for k, v in ask("utxo", "--address", bech("addr_test", home), "--output-json").items()]
genesis_in = (bytes.fromhex(ref.split("#")[0]), int(ref.split("#")[1])); total = start["value"]["lovelace"]
wallets = {"change": 2, "five": 1, "deposit": 3, "full": 2, "both": 3, "over": 2, "twin": 1, "between": 3, "pay": 3, "next": 2, "payee": 3}
S = {w: Key() for w in wallets}; K = [(w, Key()) for w, n in wallets.items() for _ in range(n)]
outs = [[address(k, S[w]), 100 * ADA] for w, k in K]; spent = sum(o[1] for o in outs) + len(S) * (START + 2 * ADA)
setup = Tx([genesis_in], lambda fee: outs + [[home, total - spent - fee]], [G, *S.values()],
           certs=[[7, [0, s.hash], 2 * ADA] for s in S.values()], deposit={account(s): START for s in S.values()})
free = {w: [((setup.id, i), k) for i, (v, k) in enumerate(K) if v == w] for w in wallets}
shop = address(Key(), Key())                                                  # whoever is paid
def tx(w, take=0, put=0, pay=20 * ADA, change="utxo", spend=None, have=100 * ADA, to=None):
    """A payment of `pay` by wallet w, from its next free UTxO or `spend`: withdraws `take`, change to a UTxO or its account."""
    (where, key) = spend or free[w].pop(0); left = have + take - pay - sum((to or {}).values()); me = account(S[w])
    paid = [[shop, pay]] if pay else []
    return Tx([where], (lambda fee: paid + [[address(key, S[w]), left - fee]]) if change == "utxo" else paid, [key] + [S[w]] * bool(take),
              withdraw={me: take} if take else None, deposit=(lambda fee: {**(to or {}), me: left - fee}) if change == "account" else to)
def change_of(t, key, have): return dict(spend=((t.id, 1), key), have=have)

cost = 5; play("setup", [("setup", setup, None)])
cost = max(1, 2 * max(r["until"] - r["since"] for r in TXS)); print(f"allowing {cost:.1f} s for each submission")
OVER = "WithdrawalAmountsExceedingOriginalBalance"; end = {}

# (a) B spends A's change
k = free["change"][0][1]; a = tx("change"); b = tx("change", **change_of(a, k, 80 * ADA - a.fee))
#     Alone, B's one input does not exist yet. The node words that as if it had been spent, so the same with an input that does exist.
where, k2 = free["change"].pop(0); mixed = Tx([(a.id, 1), where], lambda fee: [[shop, 20 * ADA], [address(k, S["change"]), 160 * ADA - a.fee - fee]], [k, k2])
play("change", [("change-b-before-a", b, "AllInputsAreSpent"), ("change-b-with-another-input-before-a", mixed, "BadInputsUTxO"), ("change-a", a, None),
                ("change-a-again-while-pending", a, "AllInputsAreSpent"), ("change-b", b, None)]); sent = a
# (b) five in a row
k = free["five"][0][1]; chain = [tx("five")]; have = 80 * ADA - chain[0].fee
for _ in range(4): chain.append(tx("five", pay=10 * ADA, **change_of(chain[-1], k, have))); have -= 10 * ADA + chain[-1].fee
play("five", [("change-a-again-once-confirmed", sent, "AllInputsAreSpent")] + [(f"five-{i + 1}", t, None) for i, t in enumerate(chain)])
# (c) A deposits, B withdraws more than was there before A. They share no UTxO: only the account ties them.
a = tx("deposit", change="account"); has = START + 80 * ADA - a.fee; b = tx("deposit", take=30 * ADA)
play("deposit", [("deposit-b-before-a", b, OVER), ("deposit-a", a, None), ("deposit-b-1-too-much", tx("deposit", take=has + 1), OVER), ("deposit-b", b, None)])
end["deposit"] = has - 30 * ADA
# the same, with a chain of large transactions between them that does not fit in one block
a = tx("full", change="account"); b = tx("full", take=30 * ADA); end["full"] = START + 80 * ADA - a.fee - 30 * ADA
steps = [("full-a", a, None)]; where, have = (setup.id, len(outs)), total - spent - setup.fee
for i in range(6):
    big = Tx([where], lambda fee: [[shop, 2 * ADA]] * 235 + [[home, have - 470 * ADA - fee]], [G]); where, have = (big.id, 235), have - 470 * ADA - big.fee
    steps.append((f"full-large-{i + 1}", big, None))
play("full", steps + [("full-b", b, None)])
# (d) two withdrawals: together the balance, then one lovelace more
play("both", [("both-a", tx("both", take=4 * ADA), None), ("both-b", tx("both", take=6 * ADA), None), ("both-c-1-lovelace", tx("both", take=1), OVER)])
end["both"] = 0
b = tx("over", take=6 * ADA + 1); a = tx("over", take=4 * ADA)
play("over", [("over-a", a, None), ("over-b", b, OVER), ("over-b-without-a", tx("twin", take=6 * ADA + 1), None)])
play("over, next block", [("over-b-after-a-confirmed", b, OVER), ("payee-idle", tx("payee"), None)])
end["over"] = 6 * ADA; end["twin"] = 4 * ADA - 1
#     and with a deposit between them: is it the balance of the moment that counts, or that of the last block?
a = tx("between", take=START); d = tx("between", change="account"); all_of_it = 80 * ADA - d.fee; b = tx("between", take=all_of_it)
play("between", [("between-a-takes-all", a, None), ("between-b-before-deposit", b, OVER), ("between-deposit", d, None), ("between-b-takes-all-again", b, None)])
end["between"] = 0
# (e) one transaction pays another's account and deposits its own change; then both accounts are used at once
theirs = account(S["payee"]); a = tx("pay", pay=0, change="account", to={theirs: 3 * ADA}); has = START + 97 * ADA - a.fee
b = tx("pay", take=has - ADA, change="utxo"); c = tx("payee", take=START + 3 * ADA)
d = tx("pay", take=ADA, pay=0, change="account", to={theirs: 2 * ADA})
play("pay", [("pay-payee-withdraws-before-a", c, OVER), ("pay-a", a, None), ("pay-b-withdraws-own-deposit", b, None), ("pay-payee-withdraws", c, None),
             ("pay-c-withdraws-pays-and-deposits", d, None)])
end["pay"] = 99 * ADA - d.fee; end["payee"] = 2 * ADA
# (f) the block right after a deposit: the wallet's own, and one from somebody else
a = tx("next", change="account"); g = tx("payee", pay=0, to={account(S["next"]): 40 * ADA}); b = tx("next", take=START + 80 * ADA - a.fee + 40 * ADA)
play("next, deposits", [("next-own-deposit", a, None), ("next-deposit-from-another", g, None)], then=cost + 6)
play("next, withdrawal", [("next-withdraws-all", b, None)]); end["next"] = 0

# ---- what the chain and the accounts say afterwards
sleep_to(next(t for t in turns if t > now()) + 2)
chain = blocks(); events = pool(); place = {}
with open(RUN + "/chain.jsonl", "w") as f:
    for r in TXS:
        t = r.pop("tx"); short = t.id.hex()[:8]; seen = dict(case=r.pop("case")); since, until = r.pop("since"), r.pop("until")
        when, _, seen["mempool"], _ = next(e for e in events if since - .1 < e[0] < until + .1 and e[1] == ("AddedTx" if r["accepted"] else "RejectedTx") and short in e[3])
        seen["answered"] = when
        if r["accepted"]:
            seen["taken"] = next(e[0] for e in events if e[1] == "RemoveTxs" and short in e[3])
            n = next((n for n, (_, b) in chain.items() if t.in_block in b), None)
            if n is None: check(r["name"] + " is in the chain, byte for byte", False)
            else: seen.update(block=n, slot=chain[n][0]); place[r["name"]] = n
        f.write(json.dumps({**r, "seen": seen}) + "\n")
check(f"{len(place)} accepted transactions are in the chain, byte for byte", len(place) == sum(r["accepted"] for r in TXS))
for w, coin in end.items(): check(f"account of '{w}' at the end", (is_ := balance(S[w])) == coin, f"{is_} lovelace, expected {coin}")
one = lambda *names: len({place[n] for n in names}) == 1
check("change, five, deposit, both, between, pay: each in one block", all(one(*g) for g in (["change-a", "change-b"], [f"five-{i}" for i in range(1, 6)],
      ["deposit-a", "deposit-b"], ["both-a", "both-b"], ["between-a-takes-all", "between-deposit", "between-b-takes-all-again"],
      ["pay-a", "pay-b-withdraws-own-deposit", "pay-payee-withdraws", "pay-c-withdraws-pays-and-deposits"])))
check("full: the deposit and the withdrawal in different blocks", not one("full-a", "full-b"), f"{place['full-a']} and {place['full-b']}")
check("next: the withdrawal one block after the deposits", place["next-withdraws-all"] == place["next-own-deposit"] + 1 == place["next-deposit-from-another"] + 1)
print(len(TXS), "transactions;", "all as expected" if not FAILED else f"NOT AS EXPECTED: {FAILED}"); sys.exit(bool(FAILED))
