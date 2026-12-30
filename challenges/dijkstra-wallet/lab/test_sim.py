"""The rules, with hand-made steps, and the ledger's sizes."""
import collections, random, unittest
import gen, ledger, sim
from sim import ADA, Invalid, Out, Settings, Tx, play, pooled
KIND = (b"p" * 28, b"gold"); OTHER = (b"q" * 28, b"junk")
def wallet(*coins): return [(0, c, {}) for c in coins]
def ask(coin, assets=None): return [Out(57, coin, assets or {})]
class Script:
    """Plays a list of functions, one per payment, (view, outs) -> Tx or None; keeps the views."""
    def __init__(self, *moves): self.moves = list(moves); self.views = []
    def pay(self, v, outs): self.views.append(v); return self.moves.pop(0)(v, outs)
def spend(n=None, withdraw=0, deposit=0, fee=300_000, extra=0, key=0):
    """Spends the ids `n` (all if None) with one ADA change output."""
    def move(v, outs):
        ids = tuple(v.utxos) if n is None else n
        rest = sum(v.utxos[i][1] for i in ids if i in v.utxos) + withdraw - deposit - fee - sum(o.coin for o in outs) + extra
        return Tx(ids, ((key, rest, {}),), fee, withdraw, deposit)
    return move
class Order(unittest.TestCase):
    """What can be spent when."""
    def test_change_pays_the_next_payment(self):
        steps = [(wallet(100 * ADA), 0, []), ([], 0, [ask(5 * ADA), ask(5 * ADA)]), ([], 0, [ask(5 * ADA)])]
        s = Script(spend(), spend(), spend()); r = play(s, (1, steps))
        self.assertEqual((r["asked"], r["failed"]), (3, 0)); self.assertEqual([len(v.utxos) for v in s.views], [1, 1, 1])
        self.assertEqual([v.pending for v in s.views], [[], [], []])
        self.assertEqual([set(v.fresh) for v in s.views], [set(), set(s.views[1].utxos), set()])     # confirmed by the next step
        s = Script(spend((0,)), spend((2,)), spend((1, 3))); play(s, (1, [(wallet(50 * ADA, 60 * ADA), 0, []), ([], 0, [ask(ADA)] * 3)]))
        self.assertEqual([(set(v.utxos), set(v.fresh)) for v in s.views], [({0, 1}, set()), ({1, 2}, {2}), ({1, 3}, {3})])       # what was spent is not listed
    def test_change_is_locked_without_chain(self):
        steps = [(wallet(100 * ADA), 0, []), ([], 0, [ask(5 * ADA), ask(5 * ADA)]), ([], 0, [ask(5 * ADA)])]; off = Settings(chain=False)
        s = Script(spend(), lambda v, o: None, spend()); r = play(s, (1, steps), off)
        self.assertEqual(r["failed"], 1); self.assertEqual([len(v.utxos) for v in s.views], [1, 0, 1]); self.assertEqual(len(s.views[1].pending), 1)
        self.assertEqual([v.fresh for v in s.views], [frozenset()] * 3); self.assertEqual([v.chain for v in s.views], [False] * 3)
        with self.assertRaisesRegex(Invalid, "inputs"): play(Script(spend(), spend((1,), extra=94_700_000)), (1, steps), off)
    def test_second_spends_the_change_of_the_first_which_took_everything(self):
        steps = [(wallet(9 * ADA, 8 * ADA, 7 * ADA), 0, []), ([], 0, [ask(5 * ADA), ask(12 * ADA)])]
        r = play(Script(spend(), spend()), (1, steps)); self.assertEqual(r["failed"], 0); self.assertEqual(r["count"], 3 + 1)
    def test_a_spent_utxo_is_gone(self):
        steps = [(wallet(50 * ADA, 60 * ADA), 0, []), ([], 0, [ask(ADA), ask(ADA)])]
        with self.assertRaisesRegex(Invalid, "inputs"): play(Script(spend((0,)), spend((0,), extra=50 * ADA)), (1, steps))
    def test_deposit_can_be_withdrawn_by_the_next_transaction(self):
        steps = [(wallet(100 * ADA), 0, []), ([], 3 * ADA, [ask(ADA), ask(ADA)]), ([], 0, [ask(ADA)])]
        s = Script(spend(deposit=20 * ADA), spend(withdraw=23 * ADA), spend()); r = play(s, (1, steps)); self.assertEqual([v.account for v in s.views], [3 * ADA, 23 * ADA, 0])
        self.assertEqual(r["sweep"], 44 * (37 + 101)); self.assertEqual([v.deposits_at_once for v in s.views], [True] * 3)
        with self.assertRaisesRegex(Invalid, "withdrawal"): play(Script(spend(deposit=20 * ADA), spend(withdraw=23 * ADA + 1)), (1, steps))
        # the node's case: take all, deposit, take all again
        s = Script(spend(withdraw=3 * ADA), spend(deposit=70 * ADA), spend(withdraw=70 * ADA)); play(s, (1, steps[:1] + [([], 3 * ADA, [ask(ADA)] * 3)]))
    def test_deposit_waits_for_the_next_step_in_the_what_if(self):
        steps = [(wallet(100 * ADA), 0, []), ([], 0, [ask(ADA), ask(ADA)]), ([], 0, [ask(ADA)])]; off = Settings(deposits_at_once=False)
        s = Script(spend(deposit=20 * ADA), spend(), spend(withdraw=20 * ADA)); play(s, (1, steps), off); self.assertEqual([v.account for v in s.views], [0, 0, 20 * ADA])
        self.assertEqual([(v.chain, v.deposits_at_once) for v in s.views], [(True, False)] * 3)
        with self.assertRaisesRegex(Invalid, "withdrawal"): play(Script(spend(deposit=20 * ADA), spend(withdraw=1)), (1, steps), off)
    def test_deposits_wait_without_chain_whatever_the_flag_says(self):
        steps = [(wallet(100 * ADA, 90 * ADA), 0, []), ([], 0, [ask(ADA), ask(ADA)]), ([], 0, [ask(ADA)])]
        for flag in (True, False):
            off = Settings(chain=False, deposits_at_once=flag); s = Script(spend((0,), deposit=20 * ADA), spend((1,)), spend(withdraw=20 * ADA)); play(s, (1, steps), off)
            self.assertEqual([v.account for v in s.views], [0, 0, 20 * ADA]); self.assertEqual([v.deposits_at_once for v in s.views], [False] * 3)
            with self.assertRaisesRegex(Invalid, "withdrawal"): play(Script(spend((0,), deposit=20 * ADA), spend((1,), withdraw=1)), (1, steps), off)
    def test_a_deposit_never_helps_a_withdrawal_in_its_own_transaction(self):
        steps = [(wallet(100 * ADA), 0, []), ([], 7 * ADA, [ask(ADA)])]
        for s in (Settings(), Settings(deposits_at_once=False), Settings(chain=False)):
            play(Script(spend(withdraw=7 * ADA, deposit=5 * ADA)), (1, steps), s)
            with self.assertRaisesRegex(Invalid, "withdrawal"): play(Script(spend(withdraw=7 * ADA + 1, deposit=5 * ADA)), (1, steps), s)
    def test_what_arrives_in_the_account_can_be_withdrawn_at_once(self):
        steps = [(wallet(100 * ADA), 0, []), ([], 7 * ADA, [ask(ADA)])]; r = play(Script(spend(withdraw=7 * ADA)), (1, steps))
        self.assertEqual(r["sweep"], 44 * (37 + 101))                                              # the account is empty again
        with self.assertRaisesRegex(Invalid, "withdrawal"): play(Script(spend(withdraw=7 * ADA + 1)), (1, steps))
    def test_withdrawals_of_a_step_share_the_account(self):
        steps = [(wallet(100 * ADA), 0, []), ([], 7 * ADA, [ask(ADA), ask(ADA)])]
        s = Script(spend(withdraw=4 * ADA), spend(withdraw=3 * ADA)); play(s, (1, steps)); self.assertEqual([v.account for v in s.views], [7 * ADA, 3 * ADA])
        with self.assertRaisesRegex(Invalid, "withdrawal"): play(Script(spend(withdraw=4 * ADA), spend(withdraw=3 * ADA + 1)), (1, steps))
    def test_a_failed_payment_leaves_the_wallet_as_it_was(self):
        steps = [(wallet(100 * ADA), 3 * ADA, []), ([], 0, [ask(ADA), ask(ADA)])]; s = Script(lambda v, o: None, lambda v, o: None)
        r = play(s, (1, steps)); self.assertEqual(s.views[0], s.views[1]); self.assertEqual(r["cost"], 2 * ADA + 44 * (37 + 101 + 139))
        self.assertEqual(play(Script(lambda v, o: None, lambda v, o: None), (1, steps), Settings(failed=5 * ADA))["cost"], 10 * ADA + 44 * (37 + 101 + 139))
class Hostile(unittest.TestCase):
    """A strategy cannot change the wallet it is checked against, nor pass one thing and mean another."""
    steps = [([(0, 100 * ADA, {KIND: 1000}), (1, 50 * ADA, {})], 5 * ADA, []), ([], 0, [ask(ADA), ask(ADA)])]
    def refused(self, why, move, steps=None):
        with self.assertRaisesRegex(Invalid, why): play(Script(move, lambda v, o: None), (2, steps or self.steps))
    def test_editing_the_view_changes_nothing(self):
        def rob(v, outs):
            v.utxos[0][2][KIND] = 10**6; v.utxos[1] = (0, 10**12, {}); v.utxos[99] = (0, 10**12, {}); v.least.clear(); v.pending.append((0, ADA, {}))
            outs[0].assets[KIND] = 5; outs.append(Out(57, 1, {})); return None
        s = Script(rob, lambda v, o: (self.assertEqual(o, ask(ADA)), None)[1]); r = play(s, (2, self.steps)); v = s.views[1]
        self.assertEqual(v.utxos, dict(enumerate(self.steps[0][0]))); self.assertEqual(v.pending, []); self.assertEqual(set(v.least), {0, 1}); self.assertEqual(r["failed"], 2)
        self.assertEqual(self.steps[1][2], [ask(ADA), ask(ADA)]); self.assertEqual(self.steps[0][0][0][2], {KIND: 1000})
        def lie(v, outs): v.utxos[1] = (1, 10**12, {}); return Tx((1,), ((0, 10**12 - ADA - 300_000, {}),), 300_000, 0, 0)
        self.refused("balance", lie)
    def test_editing_the_transaction_afterwards_changes_nothing(self):
        kept = {KIND: 1000}
        def first(v, outs): return Tx((0,), ((0, 99 * ADA - 300_000, kept),), 300_000, 0, 0)
        def second(v, outs): kept[KIND] = 10**9; self.assertEqual([u[2] for u in v.utxos.values() if u[2]], [{KIND: 1000}]); return None
        def third(v, outs): self.assertEqual([u[2] for u in v.utxos.values() if u[2]], [{KIND: 1000}]); return None
        play(Script(first, second, third), (2, self.steps + [([], 0, [ask(ADA)])]))
    def test_objects_that_lie(self):
        class Two(dict):
            def values(self): return [1000]
        class Small(int): pass
        base = lambda a, **k: lambda v, o: Tx((0,), ((0, 99 * ADA - 300_000, a),), 300_000, 0, 0)._replace(**k)
        self.refused("change", base(Two({KIND: 10**9}))); self.refused("change", base({KIND: Small(1000)})); self.refused("amounts", base({KIND: 1000}, fee=Small(300_000)))
        self.refused("inputs", base({KIND: 1000}, inputs=(False,))); self.refused("inputs", base({KIND: 1000}, inputs=(0, 0))); self.refused("inputs", base({KIND: 1000}, inputs=()))
        self.refused("inputs", base({KIND: 1000}, inputs=(7,))); self.refused("inputs", base({KIND: 1000}, inputs=(0, 0.0))); self.refused("not a transaction", lambda v, o: 5); self.refused("not a transaction", lambda v, o: ())
        self.assertEqual(play(Script(base({KIND: 1000}, inputs=iter([0])), lambda v, o: None), (2, self.steps))["failed"], 1)     # inputs may be any iterable
    def test_bad_transactions(self):
        tx = lambda change, fee=300_000, **k: lambda v, o: Tx((0,), change, fee, 0, 0)._replace(**k); rest = 99 * ADA - 300_000
        self.refused("balance", tx(((0, rest, {}),)))                                              # tokens left out
        self.refused("balance", tx(((0, rest, {KIND: 999}),))); self.refused("balance", tx(((0, rest, {KIND: 1001}),))); self.refused("balance", tx(((0, rest, {KIND: 1000, OTHER: 1}),)))
        self.refused("balance", tx(((0, rest - 1, {KIND: 1000}),))); self.refused("balance", tx(((0, rest + 1, {KIND: 1000}),)))
        self.refused("change", tx(((0, rest, {KIND: 1000, OTHER: 0}),))); self.refused("change", tx(((0, rest, {KIND: 1001}), (0, ADA, {KIND: -1}))))
        self.refused("change key", tx(((2, rest, {KIND: 1000}),))); self.refused("change", tx(((-1, rest, {KIND: 1000}),)))
        self.refused("min-ada", tx(((0, rest - 900_000, {KIND: 1000}), (0, 900_000, {})))); self.refused("size or fee", tx(((0, rest + 140_000, {KIND: 1000}),), 160_000))
        self.refused("amounts", tx(((0, rest, {KIND: 1000}),), deposit=-1)); self.refused("amounts", tx(((0, rest, {KIND: 1000}),), withdraw=-1)); self.refused("amounts", tx(((0, rest, {KIND: 1000}),), withdraw=1.0))
    def test_limits(self):
        many = {(bytes([i]) * 28, b"x" * 20): 10**9 for i in range(120)}; steps = [([(0, 500 * ADA, many)], 0, []), ([], 0, [ask(ADA)])]
        self.refused("size", lambda v, o: Tx((0,), ((0, 498 * ADA, many),), ADA, 0, 0), steps)
        steps = [(wallet(*[2 * ADA] * 460), 0, []), ([], 0, [ask(ADA)])]; fee = 900_000
        self.refused("size or fee", lambda v, o: Tx(tuple(v.utxos), ((0, 919 * ADA - fee, {}),), fee, 0, 0), steps)
        play(Script(lambda v, o: Tx(tuple(v.utxos)[:440], ((0, 879 * ADA - fee, {}),), fee, 0, 0)), (1, steps))
class Score(unittest.TestCase):
    def test_one_payment_by_hand(self):
        """One input of 100 ADA, 5 ADA paid, change back, one key. Bytes: the transaction's array 1; the body's map 1; inputs: key,
        array, 36; outputs: key, array, and two of 1 + 2 + 57 + 5; fee: key and 5; witnesses: map, key, array, 101; no auxiliary data 1."""
        size = 1 + 1 + (2 + 36) + (2 + 2 * 65) + 6 + (3 + 101) + 1; fee = 44 * size + 155381; floor = 44 * (size - 65) + 155381
        self.assertEqual(sim.tx_size(1, [65, 65], fee, 1), size); self.assertEqual(sim.floor_fee(ask(5 * ADA)), floor)
        r = play(Script(spend(fee=fee)), (1, [(wallet(100 * ADA), 0, []), ([], 0, [ask(5 * ADA)])]))
        self.assertEqual(r["over"], 44 * 65); self.assertEqual(r["sweep"], 44 * (37 + 101)); self.assertEqual(r["cost"], 44 * (65 + 37 + 101)); self.assertEqual(r["asked"], 1)
        with self.assertRaisesRegex(Invalid, "fee"): play(Script(spend(fee=fee - 1)), (1, [(wallet(100 * ADA), 0, []), ([], 0, [ask(5 * ADA)])]))
    def test_nothing_is_cheaper_than_the_floor(self):
        burn = lambda v, o: Tx((0,), (), v.utxos[0][1] - o[0].coin, 0, 0)
        for over in (0, 1, 5000):
            floor = sim.floor_fee(ask(5 * ADA)); r = play(Script(burn), (1, [(wallet(5 * ADA + floor + over), 0, []), ([], 0, [ask(5 * ADA)])])); self.assertEqual(r["cost"], over)
    def test_wallets_pool_by_payment(self):
        a, b = (play(Script(*[lambda v, o: None] * k), (1, [(wallet(ADA), 0, [])] + [([], 0, [ask(ADA)])] * n)) for n, k in ((60, 60), (240, 240)))
        a["cost"], b["cost"] = 600_000, 9_600_000; self.assertEqual((a["asked"], b["asked"]), (60, 240)); self.assertEqual(pooled([a, b]), 10_200_000 / 300)
        self.assertEqual(pooled(iter([a, b])), pooled([b, a]))
class Told(unittest.TestCase):
    """What a strategy is told."""
    def test_settings(self):
        s = Script(lambda v, o: None); play(s, (3, [(wallet(ADA), 0, []), ([], 0, [ask(ADA)])]), Settings(chain=False, failed=7)); v = s.views[0]
        self.assertEqual((v.chain, v.failed, v.keys, v.step), (False, 7, 3, 1))
    def test_nothing_says_that_a_payment_is_the_last(self):
        """Cut a game off after any payment: every view up to there is the same as in the whole game, and is made of the listed fields only."""
        from simple import HalfAndHalf
        self.assertEqual(sim.View._fields, ("utxos", "account", "pending", "step", "keys", "least", "chain", "failed", "fresh", "deposits_at_once"))
        class Keep(HalfAndHalf):
            def __init__(self): self.seen = []
            def pay(self, v, outs): self.seen.append((v, outs)); return super().pay(v, outs)
        checked = 0
        for cls in ("small", "medium"):
            keys, steps = gen.scenario(cls, "told", Settings(length=(25, 25))); whole = Keep(); play(whole, (keys, steps)); n = 0
            for t, (come, credit, pays) in enumerate(steps):
                for j in range(1, len(pays) + 1):
                    n += 1; cut = Keep(); play(cut, (keys, steps[:t] + [(come, credit, pays[:j])])); self.assertEqual(cut.seen, whole.seen[:n]); checked += 1
        self.assertEqual(checked, 50)
    def test_no_state_is_left_in_a_scenario(self):
        from simple import HalfAndHalf
        scen = gen.scenario("small", "twice", Settings(length=(30, 30))); self.assertEqual(play(HalfAndHalf(), scen), play(HalfAndHalf(), scen))
class Ledger(unittest.TestCase):
    def test_sizes_agree_with_an_encoder(self):
        """Values and outputs, written out as CBOR."""
        def head(major, n):
            if n < 24: return bytes([major << 5 | n])
            size = 1 if n < 256 else 2 if n < 65536 else 4 if n < 2**32 else 8; return bytes([major << 5 | {1: 24, 2: 25, 4: 26, 8: 27}[size]]) + n.to_bytes(size, "big")
        def value(coin, a):
            if not a: return head(0, coin)
            by = collections.defaultdict(dict)
            for (p, n), q in a.items(): by[p][n] = q
            return head(4, 2) + head(0, coin) + head(5, len(by)) + b"".join(head(2, 28) + p + head(5, len(x)) + b"".join(head(2, len(n)) + n + head(0, q) for n, q in x.items()) for p, x in by.items())
        r = random.Random(5)
        for _ in range(300):
            ps = [r.randbytes(28) for _ in range(r.choice([1, 2, 30]))]; a = {(r.choice(ps), r.randbytes(r.randint(0, 32))): int(10**r.uniform(0, 19)) for _ in range(r.choice([0, 1, 3, 40, 300]))}
            coin = int(10**r.uniform(0, 16)); self.assertEqual(ledger.value_size(coin, a), len(value(coin, a))); self.assertEqual(ledger.output_size(coin, a), 1 + 2 + 57 + len(value(coin, a)))
            c = ledger.least_coin(a); self.assertGreaterEqual(c, ledger.min_ada(c, a)); self.assertLess(c - 1, ledger.min_ada(c - 1, a))
            groups = ledger.pack(a); self.assertEqual({k: q for g in groups for k, q in g.items()}, a); self.assertEqual(sum(map(len, groups)), len(a))
            self.assertTrue(all(g and ledger.value_size(2**63, g) <= ledger.MAX_VALUE for g in groups))
    def test_parse_settings(self):
        self.assertEqual(sim.parse_settings([]), Settings()); self.assertEqual(sim.parse_settings(["chain=no", "failed=200000", "account_share=0.4", "payee_accounts=yes", "kinds=many", "length=20,40", "deposits_at_once=no", "ada=low"]), Settings(False, 200_000, .4, True, "many", (20, 40), False, "low"))
        for bad in ("chain=maybe", "nope=1", "length=9", "length=9,3", "failed=-1", "account_share=2", "kinds=some", "ada=high", "chain"):
            with self.assertRaises(ValueError, msg=bad): sim.parse_settings([bad])
if __name__ == "__main__": unittest.main()
