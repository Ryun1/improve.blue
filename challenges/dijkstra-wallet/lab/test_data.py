"""Tests of data/fit.py on a small invented collection, and of traffic.json itself."""
import io, json, os, re, sys, tempfile, unittest
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, os.path.join(HERE, "data"))
import collect, fit

NAMES = re.compile(r"addr1|stake1|[0-9a-f]{16,}"); ADA = 10 ** 6
A, B, C = "stake1uaaaa", "stake1ubbbb", "stake1ucccc"; SHOP = "addr1vshop"; DEX = "addr1wdex"
POLICY = "ab" * 28


def out(who, ada, tokens=(), tx=None, n=0):
    """An output or input as Koios gives it; `who` is a stake address, or an address without a stake part."""
    stake = who if who.startswith("stake1") else None
    return {"payment_addr": {"bech32": "addr1q" + who[7:] if stake else who, "cred": "00"}, "stake_addr": stake, "value": str(ada * ADA), "tx_hash": tx, "tx_index": n,
            "asset_list": [{"policy_id": POLICY, "asset_name": name, "quantity": str(q)} for name, q in tokens]}


class Chain:
    """Makes transactions that spend each other's outputs."""
    def __init__(self): self.n = 0; self.txs = []
    def tx(self, ins, outs, height=None, **more):
        self.n += 1; h = "%064x" % (self.n + (0xabc << 240)); height = height or self.n
        outs = [{**o, "tx_hash": h, "tx_index": i} for i, o in enumerate(outs)]
        t = {"tx_hash": h, "block_height": height, "tx_block_index": self.n, "tx_timestamp": 1_800_000_000 + 86400 * self.n, "inputs": ins, "outputs": outs,
             "collateral_inputs": [], "assets_minted": [], "withdrawals": [], **more}
        self.txs.append(t); return t


class Payments(unittest.TestCase):
    def test_plain_payment(self):
        t = Chain().tx([out(A, 400, tx="x")], [out(SHOP, 100), out(A, 300)])
        who, paid, own = fit.payment(t); self.assertEqual((who, len(paid), len(own)), (A, 1, 1))

    def test_own_change_is_not_a_payment(self):
        self.assertIsNone(fit.payment(Chain().tx([out(A, 400, tx="x")], [out(A, 100), out(A, 300)])))

    def test_not_plain(self):
        pay = [out(SHOP, 1)]; script = {"payment_addr": {"bech32": "addr1zdex"}, "stake_addr": A, "value": "1", "asset_list": []}
        for ins, more in (([out(A, 4), out(B, 4)], {}), ([out(A, 4), script], {}), ([out(DEX, 4)], {}), ([], {}),
                          ([out(A, 4)], {"collateral_inputs": [out(A, 4)]}), ([out(A, 4)], {"assets_minted": [{"quantity": "1"}]})):
            self.assertIsNone(fit.payment(Chain().tx(ins, pay, **more)))

    def test_share(self):
        t = Chain().tx([out(A, 150, tx="x")], [out(SHOP, 100), out(A, 50)]); before = {1: (150 * ADA, {}), 2: (250 * ADA, {})}
        self.assertEqual(fit.paid_share(t, before), .25)
        t["withdrawals"] = [{"amount": str(100 * ADA), "stake_addr": A}]
        self.assertEqual(fit.paid_share(t, before), .2)

    def test_order_at_a_contract_leaves_the_wallet(self):
        order = {**out(A, 30), "payment_addr": {"bech32": "addr1zdex"}}      # the wallet's stake part, but a script's address
        _, paid, own = fit.payment(Chain().tx([out(A, 400, tx="x")], [order, out(A, 370)])); self.assertEqual((len(paid), len(own)), (1, 1))

    def test_automated(self):
        c = Chain(); slow = [(c.tx([out(A, 9)], [out(SHOP, 9)]), {}) for _ in range(30)]
        self.assertFalse(fit.automated(A, slow))
        fast = [({**t, "tx_timestamp": i * 3600}, {}) for i, (t, _) in enumerate(slow)]
        self.assertTrue(fit.automated(A, fast)); self.assertFalse(fit.automated(B, fast)); self.assertFalse(fit.automated(A, fast[:19]))


class Rebuild(unittest.TestCase):
    def setUp(self):
        c = Chain(); self.first = c.tx([out(SHOP, 500, tx="z")], [out(A, 400), out(SHOP, 100)])
        self.second = c.tx([self.first["outputs"][0]], [out(SHOP, 100), out(A, 300)]); self.txs = c.txs
        self.held = {(o["tx_hash"], o["tx_index"]): o for o in self.second["outputs"][1:]}

    def test_backwards(self):
        a, b = fit.rebuild(A, self.held, self.txs, 10)
        self.assertEqual((fit.whole_ada(a[1]), fit.whole_ada(b[1])), (0, 400 * ADA)); self.assertIs(b[0], self.second)
        self.assertEqual(fit.paid_share(*b), .25)

    def test_later_than_snapshot_is_skipped(self):
        held = {(self.first["tx_hash"], 0): self.first["outputs"][0]}
        self.assertEqual(len(fit.rebuild(A, held, self.txs, 1)), 1)

    def test_does_not_fit(self): self.assertIsNone(fit.rebuild(A, {}, self.txs, 10))


def invented(folder):
    """A holds 400 ADA and two kinds and pays five times; B only moves its own money; C signs six times in a window."""
    c = Chain(); put = lambda name, x: collect.save("%s/%s.json.gz" % (folder, name), x)
    start = c.tx([out(SHOP, 900, tx="z")], [out(A, 400, [("aa", 50), ("bb", 1)]), out(B, 60)]); mine = start["outputs"][0]; left, coin = 50, 400
    for q, ada in ((10, 100), (10, 50), (10, 50), (5, 50), (15, 20)):
        left -= q; coin -= ada; rest = [("aa", left)] * (left > 0) + [("bb", 1)]
        mine = c.tx([mine], [out(SHOP, ada, [("aa", q)]), out(A, coin, rest)])["outputs"][1]
    gift = c.tx([out(SHOP, 9, tx="y")], [out(A, 3), out(A, 2, [("cc", 7)])])
    own = c.tx([start["outputs"][1]], [out(B, 20), out(B, 40)])
    history = list(c.txs)
    for i in range(6): c.tx([out(C, 9, tx="c%d" % i)], [out(SHOP, 2), out(SHOP, 3), out(C, 4)], height=50)
    put("window/1/w", c.txs); put("blocks/1", [{"block_time": 1_800_000_000}, {"block_time": 1_800_090_000}])
    rows = [{**o, "stake_address": o["stake_addr"], "address": o["payment_addr"]["bech32"]} for o in [mine] + gift["outputs"] + own["outputs"]]
    put("utxos/0-0", {"wallets": [A, B, C], "tip": [{"block_height": 99}], "rows": rows, "cut": []})
    for w in (A, B): put("account_txs/" + w, [{"tx_hash": t["tx_hash"]} for t in history if any(e["stake_addr"] == w for e in t["inputs"] + t["outputs"])])
    put("history/h", history); put("accounts/0-0", [{"stake_address": w, "status": "registered", "rewards_available": str(n)} for w, n in ((A, 1_234_567), (B, 0), (C, 0))])


class Shape:
    """What any traffic.json must look like; `self.t` is the file."""
    CLASSES = {"small", "medium", "large"}

    def test_keys(self):
        self.assertEqual(set(self.t), {"wallets", "arrivals_per_payment", "arrival_pool", "burst", "payees", "no_stake_part", "token_output", "token_output_kinds",
                                       "token_all", "token_all_many", "kinds_moving", "kind_repeat", "payment_share", "about"})
        for k in ("wallets", "arrivals_per_payment", "arrival_pool", "kinds_moving"): self.assertEqual(set(self.t[k]), self.CLASSES)
        self.assertTrue(all(type(v) is str for v in self.t["about"].values()))

    def test_shares(self):
        for k in ("burst", "payees", "token_output_kinds"):
            self.assertAlmostEqual(sum(self.t[k].values()), 1, delta=.001, msg=k); self.assertTrue(all(int(n) > 0 for n in self.t[k]))
        self.assertAlmostEqual(sum(self.t["kind_repeat"]), 1, delta=.001); self.assertLessEqual(set(self.t["payees"]), {"1", "2", "3"})
        for x in (self.t["no_stake_part"], self.t["token_output"], self.t["token_all"], self.t["token_all_many"], *self.t["kinds_moving"].values()): self.assertTrue(0 <= x <= 1)
        self.assertEqual(set(self.t["payment_share"]), {"small", "medium", "large"})
        for q in self.t["payment_share"].values():
            if q: self.assertEqual(len(q), 21); self.assertEqual(q, sorted(q)); self.assertTrue(0 <= q[0] and q[-1] <= 1)

    def test_utxos(self):
        limits = {"small": (1, 5), "medium": (6, 30), "large": (31, 500)}
        for c, ws in self.t["wallets"].items():
            for w in ws:
                self.assertTrue(limits[c][0] <= len(w["utxos"]) <= limits[c][1]); self.assertTrue(1 <= w["addresses"])
                self.assertTrue(w["account"] >= 0 and w["account"] == fit.two_digits(w["account"]))
        for coin, kinds, policies in [u for ws in self.t["wallets"].values() for w in ws for u in w["utxos"]] + [u for v in self.t["arrival_pool"].values() for u in v]:
            self.assertEqual(coin, fit.two_digits(coin)); self.assertTrue(coin > 0 and 0 <= policies <= kinds and (kinds == 0) == (policies == 0))

    def test_names_nothing(self): self.assertIsNone(NAMES.search(self.text))


class Invented(Shape, unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with tempfile.TemporaryDirectory() as d:
            invented(d); f = io.StringIO(); fit.write(fit.fit(d), f); cls.payers = fit.small_payers(d)
        cls.text = f.getvalue(); cls.t = json.loads(cls.text)

    def test_numbers(self):
        t = self.t
        self.assertEqual([t["payment_share"]["small"][i] for i in (0, 5, 10, 15, 20)], [.133, .167, .2, .25, .25])   # 20/150 50/300 50/250 50/200 100/400
        self.assertEqual(t["arrivals_per_payment"], {"small": .8, "medium": 0, "large": 0})
        self.assertEqual(sorted(t["arrival_pool"]["small"]), [[2 * ADA, 1, 1], [3 * ADA, 0, 0], [60 * ADA, 0, 0], [400 * ADA, 2, 1]])
        self.assertEqual((t["payees"], t["token_output"], t["no_stake_part"], t["burst"]), ({"1": 1}, 1, 1, {"1": 1}))
        self.assertEqual(sorted(w["account"] for w in t["wallets"]["small"]), [0, 1_200_000])
        self.assertEqual((t["token_all"], t["kind_repeat"]), (.2, [1]))              # five payments of one kind, the last sends all of it

    def test_busy_and_own_transfers_are_no_payers(self): self.assertEqual(self.payers, {A})


class Real(Shape, unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(os.path.join(HERE, "traffic.json")) as f: cls.text = f.read()
        cls.t = json.loads(cls.text)

    def test_enough(self):
        self.assertTrue(all(len(v) >= 50 for v in self.t["wallets"].values())); self.assertTrue(all(len(v) >= 100 for v in self.t["arrival_pool"].values()))


if __name__ == "__main__": unittest.main()
