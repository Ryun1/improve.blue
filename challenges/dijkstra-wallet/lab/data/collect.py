"""Collect public mainnet data about ordinary wallets from Koios.

    python3 collect.py OUTDIR [--wallets 1000] [--histories 1000] [--budget 2900]

Resumable: every answer is a file in OUTDIR, and what is there is not asked for again. OUTDIR holds raw
addresses and transaction ids: keep it outside the repository. `fit.py` turns it into rounded numbers.

1. 20 windows of 100 blocks, one at a random place in each half of the last 10 days: all their transactions.
   (10 windows held only 641 wallets for step 2, so 10 more were added.)
2. The staking wallets that made a plain payment there (see `fit.payment`) and at most 5 transactions in
   any window, in random order; wallets picked by an earlier run stay first.
3. For the first `--wallets` of them the UTxOs, then for the first `--histories` the last 60 transactions.
4. For the first `--wallets` what is in their staking accounts. (Asked a day after the rest, on 2026-12-30.)

Every request is counted in OUTDIR/requests, tries that failed too, and none is sent past the budget.
"""
import argparse, glob, gzip, json, os, random, sys, threading, time, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor

API = "https://api.koios.rest/api/v1"
DAYS, BLOCKS, DAY, LAST, BUSY = 10, 100, 4320, 60, 5        # DAY: blocks, 20 seconds each
PAGE = 1000                     # rows Koios returns at most in one answer
MAX_PAGES = 20                  # of one batch of wallets' UTxOs
TX_FIELDS = "tx_hash,block_height,tx_block_index,tx_timestamp,fee,deposit,inputs,outputs,collateral_inputs,withdrawals,assets_minted,certificates,native_scripts"
TX_WANTS = {"_inputs": True, "_assets": True, "_withdrawals": True, "_certs": True, "_scripts": True,
            "_metadata": False, "_bytecode": False, "_governance": False}


class Stop(Exception):
    """The budget is spent, or Koios says no: keep what there is."""


class Koios:
    def __init__(self, out, budget):
        self.log, self.budget, self.lock, self.halt = os.path.join(out, "requests"), budget, threading.Lock(), False
        self.sent = os.path.getsize(self.log) if os.path.exists(self.log) else 0

    def _count(self):
        with self.lock:
            if self.halt or self.sent >= self.budget: raise Stop("no request sent: %d of %d used" % (self.sent, self.budget))
            self.sent += 1
            with open(self.log, "a") as f: f.write(".")

    def __call__(self, path, body=None, tries=4):
        data = None if body is None else json.dumps(body).encode()
        for i in range(tries):
            self._count()
            try:
                r = urllib.request.Request(API + path, data, {"accept": "application/json", "content-type": "application/json", "user-agent": "python"})
                with urllib.request.urlopen(r, timeout=60) as a: return json.load(a)
            except urllib.error.HTTPError as e:
                error = "%d %s" % (e.code, e.read(200))
                if e.code in (401, 402, 403) or (e.code == 429 and i == tries - 1): self.halt = True; raise Stop(error)
                time.sleep(30 * (i + 1) if e.code == 429 else 3 * (i + 1))
            except Exception as e: error = repr(e); time.sleep(3 * (i + 1))
        print("gave up on", path.split("?")[0], error, file=sys.stderr); return None


def load(path):
    with gzip.open(path, "rt") as f: return json.load(f)


def save(path, value):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with gzip.open(path + ".part", "wt", compresslevel=5) as f: json.dump(value, f)
    os.replace(path + ".part", path)


def each(jobs):
    """Run [(file, function)], at most BUSY at a time; a job that answers None leaves no file and is tried next time."""
    jobs = [(p, f) for p, f in jobs if not os.path.exists(p)]
    def one(job):
        x = job[1]()
        if x is not None: save(job[0], x)
    with ThreadPoolExecutor(BUSY) as pool:
        for r in [pool.submit(one, j) for j in jobs]: r.result()


def chunks(v, n): return [v[i:i + n] for i in range(0, len(v), n)]


def tx_infos(ask, folder, hashes, size=40):
    """Transactions in batches; those already in the folder are skipped."""
    have = {t["tx_hash"] for p in glob.glob(folder + "/*.json.gz") for t in load(p)}
    todo = [h for h in dict.fromkeys(hashes) if h not in have]
    def get(c): return lambda: ask("/tx_info?select=" + TX_FIELDS, {"_tx_hashes": c, **TX_WANTS})
    each([("%s/%s.json.gz" % (folder, c[0][:16]), get(c)) for c in chunks(todo, size)])


def windows(ask, out):
    """First blocks of the windows. The first 10 lie one in each day; the next 10 in the half of each day
    that the first left empty, so that every half day has one."""
    path = out + "/windows.json.gz"
    if not os.path.exists(path):
        top = ask("/tip")[0]["block_height"] - 10            # leave out blocks that could still be rolled back
        r = random.Random("windows")
        save(path, {"tip": top, "starts": [top - DAY * (d + 1) + r.randrange(DAY - BLOCKS) for d in range(DAYS)]})
    w = load(path)
    if len(w["starts"]) == DAYS:
        r = random.Random("more windows"); half = DAY // 2
        for d in range(DAYS):
            low = w["tip"] - DAY * (d + 1); first = (w["starts"][d] + BLOCKS // 2 - low) // half
            w["starts"].append(low + half * (1 - first) + r.randrange(BLOCKS, half - 2 * BLOCKS))
        save(path, w)
    return w


def utxos(ask, wallets):
    """All UTxOs of a few wallets, the wallets whose list is cut short named in `cut`."""
    rows = []; tip = ask("/tip")
    for page in range(MAX_PAGES):
        x = ask("/account_utxos?select=stake_address,address,tx_hash,tx_index,value,block_height,asset_list&order=stake_address,tx_hash,tx_index&limit=%d&offset=%d" % (PAGE, page * PAGE),
                {"_stake_addresses": wallets, "_extended": True})
        if x is None or tip is None: return None
        rows += x
        if len(x) < PAGE: return {"wallets": wallets, "tip": tip, "rows": rows, "cut": []}
    last = rows[-1]["stake_address"]
    return {"wallets": wallets, "tip": tip, "rows": rows, "cut": [w for w in wallets if w >= last]}


def accounts(ask, wallets):
    """[{stake address, status, lovelace that can be withdrawn}]; None if an account is missing in the answer."""
    x = ask("/account_info?select=stake_address,status,rewards_available", {"_stake_addresses": wallets})
    return x if x is not None and {a["stake_address"] for a in x} == set(wallets) else None


def collect(out, wallets, histories, budget):
    from fit import small_payers
    ask = Koios(out, budget); w = windows(ask, out)
    each([("%s/blocks/%d.json.gz" % (out, s), lambda s=s: ask("/blocks?select=hash,block_height,block_time,tx_count&block_height=gte.%d&block_height=lt.%d&order=block_height" % (s, s + BLOCKS))) for s in w["starts"]])
    for s in w["starts"]:
        hs = [b["hash"] for b in load("%s/blocks/%d.json.gz" % (out, s)) if b["tx_count"]]
        each([("%s/block_txs/%d-%d.json.gz" % (out, s, i), lambda c=c: ask("/block_txs", {"_block_hashes": c})) for i, c in enumerate(chunks(hs, 50))])
        tx_infos(ask, "%s/window/%d" % (out, s), [t["tx_hash"] for p in sorted(glob.glob("%s/block_txs/%d-*.json.gz" % (out, s))) for t in load(p)])
    print("windows done, requests", ask.sent, flush=True)
    pick = out + "/picked.json.gz"; people = load(pick) if os.path.exists(pick) else []
    more = sorted(small_payers(out) - set(people)); random.Random("wallets").shuffle(more)
    people += more; save(pick, people); print("wallets to pick from", len(people), flush=True)
    have = {a for p in glob.glob(out + "/utxos/*.json.gz") for a in load(p)["wallets"]}; first = len(have)
    each([("%s/utxos/%d-%d.json.gz" % (out, first, i), lambda c=c: utxos(ask, c)) for i, c in enumerate(chunks([a for a in people[:wallets] if a not in have], 5))])
    each([("%s/account_txs/%s.json.gz" % (out, a), lambda a=a: ask("/account_txs?_stake_address=%s&order=block_height.desc&limit=%d" % (a, LAST))) for a in people[:histories]])
    print("wallets done, requests", ask.sent, flush=True)
    hashes = [t["tx_hash"] for a in people[:histories] if os.path.exists("%s/account_txs/%s.json.gz" % (out, a)) for t in load("%s/account_txs/%s.json.gz" % (out, a))]
    tx_infos(ask, out + "/history", hashes)
    print("histories done, requests", ask.sent, flush=True)
    have = {a["stake_address"] for p in glob.glob(out + "/accounts/*.json.gz") for a in load(p)}; first = len(have)
    each([("%s/accounts/%d-%d.json.gz" % (out, first, i), lambda c=c: accounts(ask, c)) for i, c in enumerate(chunks([a for a in people[:wallets] if a not in have], 50))])
    print("accounts done, requests", ask.sent, flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(); p.add_argument("out"); p.add_argument("--wallets", type=int, default=1000)
    p.add_argument("--histories", type=int, default=1000); p.add_argument("--budget", type=int, default=2900)
    a = p.parse_args()
    try: collect(a.out.rstrip("/"), a.wallets, a.histories, a.budget)
    except Stop as e: sys.exit("stopped: %s. Run again to go on." % e)
