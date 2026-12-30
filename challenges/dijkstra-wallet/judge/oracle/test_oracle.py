#!/usr/bin/env python3
"""python3 test_oracle.py. The numbers are worked out by hand in the comments, not taken from a program.

Sizes that come back below:
  input 36 = [ 1 + txid 34 + index 1 (37 from index 24)        coin 5 bytes from 65,536 to 2^32 - 1
  output 65 = [ 1 + address 59 (58 39 + 57) + coin 5           witness 101 = [ 1 + key 34 + signature 66
The payment used most is PAY: 20 ADA to a 57-byte address. With one input, one key, no change:
  body  a3 1 + inputs (00 81) 2 + 36 + outputs (01 81) 2 + 65 + fee 1 + 5 = 112
  tx    83 1 + body 112 + witnesses (a1 00 81) 3 + 101 + f6 1 = 218, fee 44 * 218 + 155381 = 164973
and with one output of change, 218 + 65 = 283, fee 167833.
"""

import contextlib
import io
import json
import pathlib
import unittest

import oracle

FIXTURES = pathlib.Path(__file__).resolve().parent / "fixtures"
ADA = 1_000_000
PAY = [[57, 20 * ADA, []]]
FLOOR = 164_973  # of PAY
A, B = "aa" * 28, "bb" * 28


def tx(inputs, change=(), fee=0, withdraw=0, deposit=0):
    change = [[key, coin, list(assets)] for key, coin, *rest in change for assets in (rest or [[]])]
    return {"inputs": inputs, "change": change, "fee": fee, "withdraw": withdraw, "deposit": deposit}


def step(arrive=(), payments=(), credit=0):
    return {"arrive": [list(a) for a in arrive], "credit": credit, "payments": list(payments)}


def utxo(coin, key=0, index=0, assets=()):
    return [key, index, coin, [list(a) for a in assets]]


def transcript(steps, replies, keys=2, change=True, deposits=True, result=None):
    settings = {"change_at_once": change, "deposits_at_once": deposits, "failed_payment": ADA}
    return {
        "class": "small", "settings": settings, "keys": keys,
        "steps": steps, "replies": replies, "result": result,
    }  # fmt: skip


def play(*args, **kwargs):
    return oracle.replay_game(transcript(*args, **kwargs))


def ok(over, sweep, failed, asked):
    return {"ok": True, "over": over, "sweep": sweep, "failed": failed, "asked": asked}


class Case(unittest.TestCase):
    def refused(self, result, *reasons, payment=0):
        self.assertEqual(result, {"ok": False, "payment": payment, "reasons": sorted(reasons)})


class Encoding(Case):
    def test_heads(self):  # RFC 8949, appendix A
        for n, want in (
            (0, "00"), (23, "17"), (24, "1818"), (255, "18ff"), (256, "190100"), (65535, "19ffff"),
            (65536, "1a00010000"), (2**32 - 1, "1affffffff"), (2**32, "1b0000000100000000"),
            (2**64 - 1, "1b" + "ff" * 8),
        ):  # fmt: skip
            self.assertEqual(oracle.uint(n).hex(), want)

    def test_value(self):
        # Two policies; under the first, names by length and then by bytes.
        rows = [[A, "", 1], [A, "62", 24], [A, "6161", 23], [B, "00", 256]]
        want = "82" + "1a001e8480" + "a2" + "581c" + A + "a3" + "4001" + "41621818" + "42616117"
        want += "581c" + B + "a1" + "4100190100"
        self.assertEqual(oracle.encode_value(2 * ADA, oracle.read_assets(rows)).hex(), want)
        self.assertTrue(oracle.proper(oracle.read_assets(rows)))

    def test_whole_transaction(self):
        output = oracle.Output(b"\x61" + b"\x22" * 28, 20 * ADA, [])
        got = oracle.encode_tx(
            [oracle.encode_input(b"\x11" * 32, 24)], [output], 170_000, {b"\xe1" + b"\x33" * 28: 7},
            {b"\xe1" + b"\x55" * 28: 9, b"\xe1" + b"\x44" * 28: 8},
            [oracle.encode_witness(b"\x66" * 32, b"\x77" * 64)],
        )  # fmt: skip
        want = "83" + "a5" + "0081" + "825820" + "11" * 32 + "1818"
        want += "0181" + "82" + "581d61" + "22" * 28 + "1a01312d00" + "021a00029810"
        want += "05a1" + "581de1" + "33" * 28 + "07"
        want += "1819a2" + "581de1" + "44" * 28 + "08" + "581de1" + "55" * 28 + "09"
        want += "a10081" + "825820" + "66" * 32 + "5840" + "77" * 64 + "f6"
        self.assertEqual(got.hex(), want)


class Games(Case):
    def test_one_payment_with_change(self):
        # Change 50 ADA - 20 ADA - 167833. Over: 167833 - 164973. Sweep: 44 * (37 + 101).
        steps = [step([utxo(50 * ADA)], [PAY])]
        self.assertEqual(play(steps, [tx([0], [(1, 29_832_167)], 167_833)]), ok(2_860, 6_072, 0, 1))

    def test_nothing_left(self):
        steps = [step([utxo(20 * ADA + FLOOR)], [PAY])]
        self.assertEqual(play(steps, [tx([0], fee=FLOOR)]), ok(0, 0, 0, 1))

    def test_cannot_pay_and_idle_steps(self):
        # Two UTxOs with two keys and an account: 44 * (2 * 37 + 2 * 101 + 139) = 44 * 415.
        steps = [step([utxo(1), utxo(2, key=1)], [PAY, PAY], credit=1), step()]
        self.assertEqual(play(steps, [None, None]), ok(0, 18_260, 2, 2))
        self.assertEqual(play([], []), ok(0, 0, 0, 0))

    def test_a_long_game(self):
        # Payment 0: ids 0 (key 0) and 1 (key 1), 10 + 15 ADA; withdraws 3 of 4 ADA; deposits the rest.
        #   Against the floor's 218: an input 36, a witness 101; key 5 (05 a1 581d + 29, coin 5) 38 and
        #   the stake witness 101; key 25 (1819 a1 581d + 29, coin 5) 39: 218 + 315 = 533.
        #   Fee 44 * 533 + 155381 = 178833; deposit 25 + 3 - 20 ADA - 178833 = 7821167. Over 44 * 315.
        # Payment 1, same step: to an account and to a 29-byte address, 2 ADA each.
        #   Floor: a4 1 + 38 + (01 81) 2 + output 1 + 31 + 5 = 37 + fee 6 + key 25, 39 = 123;
        #   123 + 104 + 2 = 229. Paid from id 2 (30 ADA) with change (65) and 1 ADA more into the own
        #   account (one more entry of 36): 330. Fee 44 * 330 + 155381 = 169901, over 44 * 101 = 4444.
        #   Change 30 - 4 - 1 ADA - 169901 = 24830099; it is id 3.
        # The account holds 4 - 3 + 7.821167 + 1 ADA = 9821167.
        # Payment 2, next step: withdraws all of it, spends id 3 and id 4 (5 ADA, key 0): 39651266 in.
        #   Fee 44 * (218 + 36 + 38 + 101 + 65) + 155381 = 44 * 458 + 155381 = 175533, over 44 * 240;
        #   id 3 is key 0's too, so one payment key. Change 39651266 - 20 ADA - 175533 = 19475733.
        # Left: one UTxO, no account.
        steps = [
            step(
                [utxo(10 * ADA), utxo(15 * ADA, key=1), utxo(30 * ADA)],
                [PAY, [[0, 2 * ADA, []], [29, 2 * ADA, []]]],
                credit=4 * ADA,
            ),
            step([utxo(5 * ADA)], [PAY]),
        ]
        replies = [
            tx([0, 1], fee=178_833, withdraw=3 * ADA, deposit=7_821_167),
            tx([2], [(0, 24_830_099)], fee=169_901, deposit=1 * ADA),
            tx([4, 3], [(1, 19_475_733)], fee=175_533, withdraw=9_821_167),
        ]
        self.assertEqual(play(steps, replies), ok(13_860 + 4_444 + 10_560, 6_072, 0, 3))
        # Each fee was the least: a lovelace of it moved to what the wallet keeps, and it is refused.
        for n, reply in enumerate(replies):
            less = json.loads(json.dumps({**reply, "fee": reply["fee"] - 1}))
            if less["change"]:
                less["change"][0][1] += 1
            else:
                less["deposit"] += 1
            self.refused(play(steps, replies[:n] + [less] + replies[n + 1 :]), "fee", payment=n)

    def test_two_payees_are_two_accounts(self):
        # No outputs: a4 1 + 38 + (01 80) 2 + 6 + 1819 a2 3 + 2 * 36 = 122, + 104 + 2 = 228: 165413.
        steps = [step([utxo(4 * ADA + 165_413)], [[[0, 2 * ADA, []], [0, 2 * ADA, []]]])]
        self.assertEqual(play(steps, [tx([0], fee=165_413)]), ok(0, 0, 0, 1))
        steps[0]["arrive"][0][2] -= 1
        self.refused(play(steps, [tx([0], fee=165_412)]), "fee")

    def test_payment_of_tokens(self):
        # The value: 82 1 + coin 5 + a1 1 + policy 30 + a1 1 + name (41 62) 2 + quantity 1 = 41, so the
        # output is 1 + 59 + 41 = 101 and the floor 218 + 36 = 254: 166557. Change with the other 4
        # tokens is as long: 355 in all, fee 171001. Over 4444. In 10 ADA, out 2 ADA: 7828999 back.
        steps = [step([utxo(10 * ADA, assets=[[A, "62", 9]])], [[[57, 2 * ADA, [[A, "62", 5]]]]])]
        replies = [tx([0], [(0, 7_828_999, [[A, "62", 4]])], 171_001)]
        self.assertEqual(play(steps, replies), ok(4_444, 6_072, 0, 1))

    def test_index_of_change(self):
        # 23 payees with addresses and one with an account, then change: indexes 23 and 24.
        many = [[29, ADA, []]] * 11 + [[0, ADA, []]] + [[29, ADA, []]] * 12
        first = tx([0], [(0, 22 * ADA), (0, 22 * ADA)], fee=2 * ADA)
        steps = [step([utxo(70 * ADA)], [many, PAY])]
        # One input and change: 283 bytes with index 23, 284 with index 24, 44 lovelace more.
        for id, least in ((1, 167_833), (2, 167_877)):
            for fee, reasons in ((least, []), (least - 1, ["fee"])):
                result = play(steps, [first, tx([id], [(0, 2 * ADA - fee)], fee=fee)])
                self.assertEqual(result.get("reasons", []), reasons)


class Refusals(Case):
    def one(self, reply, arrive=(utxo(50 * ADA),), payment=PAY, **more):
        return play([step(arrive, [payment], **more)], [reply])

    def test_inputs(self):
        # Everything from the account: balanced, dear enough, and still no input.
        self.refused(self.one(tx([], fee=ADA, withdraw=21 * ADA), credit=21 * ADA), "inputs")
        # Repeated, with change as if it counted twice.
        self.refused(self.one(tx([0, 0], [(0, 79 * ADA)], fee=ADA)), "inputs")
        # Unknown: worth nothing.
        self.refused(self.one(tx([1], [(0, 29 * ADA)], fee=ADA)), "inputs", "balance")
        self.refused(self.one(tx([0, 1], [(0, 29 * ADA)], fee=ADA)), "inputs")
        # Spent already.
        pay = tx([0], [(0, 29 * ADA)], fee=ADA)
        self.refused(play([step([utxo(50 * ADA)], [PAY, PAY])], [pay, pay]), "inputs", "balance", payment=1)

    def test_withdrawal(self):
        reply = tx([0], [(0, 31 * ADA)], fee=ADA, withdraw=2 * ADA)
        self.assertTrue(self.one(reply, credit=2 * ADA)["ok"])
        self.refused(self.one(reply, credit=2 * ADA - 1), "withdrawal")
        # A deposit in the same transaction is of no use to it.
        both = tx([0], [(0, 29 * ADA)], fee=ADA, withdraw=1, deposit=1)
        self.refused(self.one(both), "withdrawal")

    def test_change_key(self):
        self.assertTrue(self.one(tx([0], [(1, 29 * ADA)], fee=ADA))["ok"])
        self.refused(self.one(tx([0], [(2, 29 * ADA)], fee=ADA)), "change-key")

    def test_change_assets(self):
        held = [[A, "62", 5], [A, "6161", 5], [B, "", 5]]

        def back(*assets):
            return self.one(tx([0], [(0, 29 * ADA, assets)], fee=ADA), [utxo(50 * ADA, assets=held)])

        self.assertTrue(back(*held)["ok"])
        self.refused(back(held[1], held[0], held[2]), "change-assets")  # names out of order
        self.refused(back(held[2], held[0], held[1]), "change-assets")  # policies out of order
        self.refused(back([A, "62", 2], [A, "62", 3], *held[1:]), "change-assets")  # repeated
        self.refused(back(*held, [B, "01", 0]), "change-assets")  # a zero
        self.refused(back(*held, [B, "01" * 33, 1]), "change-assets", "balance")  # a long name, invented
        self.refused(back(*held, [B, "01" * 32, 1]), "balance")

    def test_min_ada(self):
        # An output of 65 bytes: (160 + 65) * 4310 = 969750, itself 5 bytes long.
        self.assertTrue(self.one(tx([0], [(0, 969_750)], fee=30 * ADA - 969_750))["ok"])
        self.refused(self.one(tx([0], [(0, 969_749)], fee=30 * ADA - 969_749)), "min-ada")
        self.refused(self.one(tx([0], [(0, 0)], fee=30 * ADA)), "min-ada")

    def test_value_size(self):
        # Names of 32 bytes, quantity 1: an entry is 2 + 32 + 1 = 35. With 24 to 255 of them the value is
        # 82 1 + coin 5 + a1 1 + policy 30 + map header 2 + 35 n: 4974 for 141, 5009 for 142.
        for n, reasons in ((141, []), (142, ["value-size"])):
            assets = [[A, "%064x" % i, 1] for i in range(n)]
            result = self.one(tx([0], [(0, 29 * ADA, assets)], fee=ADA), [utxo(50 * ADA, assets=assets)])
            self.assertEqual(result.get("reasons", []), reasons)

    def test_balance(self):
        for off in (-1, 1):
            self.refused(self.one(tx([0], [(0, 29 * ADA + off)], fee=ADA)), "balance")
        token = [utxo(50 * ADA, assets=[[A, "", 5]])]
        for assets in ([], [[A, "", 4]], [[A, "", 6]], [[B, "", 5]]):
            self.refused(self.one(tx([0], [(0, 29 * ADA, assets)], fee=ADA), token), "balance")
        # Sums that would wrap around at 2^64.
        top = 2**64 - 1
        wrapped = tx([0], [(0, top), (0, 29 * ADA + 1)], fee=ADA)
        self.refused(self.one(wrapped), "balance")

    def test_tx_size(self):
        # n inputs of 36 with one key and no change: 218 - 36 + 2 more in the array's header (99 xxxx) + 36 n
        # = 184 + 36 n, which is 16384 for n = 450. Fee 450 - 20 ADA.
        for index, reasons in ((23, []), (24, ["tx-size"])):
            arrive = [utxo(ADA)] * 449 + [utxo(ADA, index=index)]
            result = self.one(tx(list(range(450)), fee=430 * ADA), arrive)
            self.assertEqual(result.get("reasons", []), reasons)

    def test_fee(self):
        self.refused(self.one(tx([0], [(0, 29_832_168)], fee=167_832)), "fee")

    def test_a_payment_no_ledger_would_take(self):
        self.refused(self.one(tx([0], [(0, 48 * ADA)], fee=2 * ADA - 1), payment=[[57, 1, []]]), "min-ada")

    def test_several_at_once(self):
        reply = tx([0], [(9, 5, [[A, "", 0]])], fee=1, withdraw=1)
        reasons = ["withdrawal", "change-key", "change-assets", "min-ada", "balance", "fee"]
        self.refused(self.one(reply), *reasons)


class WhatIf(Case):
    """Own change and own deposits that have to wait for the next step."""

    first = tx([0], [(0, 21 * ADA), (1, 3 * ADA)], fee=ADA, deposit=5 * ADA)
    change_too = tx([1], fee=ADA)  # 21 ADA in, the payment and 1 ADA of fee
    deposit_too = tx([1], [(0, 5 * ADA)], fee=ADA, withdraw=5 * ADA)

    def both(self, second, **settings):
        """The second payment in the first one's step, and in the next."""
        same = play([step([utxo(50 * ADA)], [PAY, PAY])], [self.first, second], **settings)
        later = play([step([utxo(50 * ADA)], [PAY]), step([], [PAY])], [self.first, second], **settings)
        self.assertTrue(later["ok"])
        return same

    def test_at_once(self):
        self.assertTrue(self.both(self.change_too)["ok"])
        self.assertTrue(self.both(self.deposit_too)["ok"])

    def test_only_deposits_wait(self):
        self.assertTrue(self.both(self.change_too, deposits=False)["ok"])
        self.refused(self.both(self.deposit_too, deposits=False), "withdrawal", payment=1)

    def test_everything_waits(self):
        for deposits in (False, True):  # without change at once, deposits wait whatever their setting says
            more = {"change": False, "deposits": deposits}
            self.refused(self.both(self.change_too, **more), "inputs", "balance", payment=1)
            self.refused(self.both(self.deposit_too, **more), "inputs", "balance", "withdrawal", payment=1)
            spare = tx([1], [(0, 13 * ADA)], fee=2 * ADA, withdraw=5 * ADA)  # id 1 has arrived: 30 ADA
            steps = [step([utxo(50 * ADA), utxo(30 * ADA)], [PAY, PAY])]
            self.refused(play(steps, [self.first, spare], **more), "withdrawal", payment=1)

    def test_a_withdrawal_never_waits(self):
        take = [tx([id], [(0, 10 * ADA)], fee=ADA, withdraw=ADA) for id in (0, 1)]
        steps = [step([utxo(30 * ADA), utxo(30 * ADA)], [PAY, PAY], credit=ADA)]
        self.refused(play(steps, take, change=False), "withdrawal", payment=1)

    def test_ids_of_waiting_change(self):
        # Arrivals 0 and 1; each payment makes one output of change; then 7 ADA arrive. Waiting change is
        # numbered at the end of its step, in the order made: 2 is payment 0's, 3 payment 1's, 4 arrived.
        steps = [step([utxo(30 * ADA), utxo(40 * ADA)], [PAY, PAY]), step([utxo(7 * ADA)], [PAY])]
        replies = [tx([0], [(0, 9 * ADA)], fee=ADA), tx([1], [(0, 19 * ADA)], fee=ADA)]
        for last in (tx([2, 3], [(0, 7 * ADA)], fee=ADA), tx([4, 3], [(0, 5 * ADA)], fee=ADA)):
            for change in (True, False):
                self.assertTrue(play(steps, replies + [last], change=change)["ok"])

    def test_what_waits_at_the_end_is_swept(self):
        steps = [step([utxo(50 * ADA)], [PAY])]
        # Two UTxOs, two keys, an account: 44 * 415. The fee: 1 ADA over a floor of 164973.
        for change in (True, False):
            self.assertEqual(play(steps, [self.first], change=change), ok(835_027, 18_260, 0, 1))


class Command(Case):
    good = transcript(
        [step([utxo(50 * ADA)], [PAY])], [tx([0], [(1, 29_832_167)], 167_833)], result=ok(2_860, 6_072, 0, 1)
    )
    # A lovelace short of balance, and of the fee.
    refused_one = transcript(
        [step([utxo(50 * ADA)], [PAY, PAY])], [tx([0], [(1, 29_832_167)], 167_832)],
        result={"ok": False, "payment": 0, "reason": "balance"},
    )  # fmt: skip

    def run_replay(self, *games):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            status = oracle.replay([json.dumps(game) for game in games])
        return status, out.getvalue().splitlines()[-1]

    def test_agreement(self):
        fee = {**self.refused_one, "result": {"ok": False, "payment": 0, "reason": "fee"}}
        self.assertEqual(
            self.run_replay(self.good, self.refused_one, fee),
            (0, "3 games, 3 payments, 2 games refused, 0 disagreements"),
        )
        self.assertEqual(self.run_replay()[0], 1)  # nothing checked

    def test_disagreement(self):
        def wrong(game, **changes):
            self.assertEqual(self.run_replay({**game, **changes})[0], 1, changes)

        for name in ("over", "sweep", "failed", "asked"):
            wrong(self.good, result={**self.good["result"], name: self.good["result"][name] + 1})
        wrong(self.good, result={"ok": False, "payment": 0, "reason": "fee"})
        wrong(self.refused_one, result=self.good["result"])
        wrong(self.refused_one, result={"ok": False, "payment": 1, "reason": "balance"})
        wrong(self.refused_one, result={"ok": False, "payment": 0, "reason": "min-ada"})
        # Not a transcript at all.
        wrong(self.good, replies=[])
        wrong(self.good, replies=self.good["replies"] * 2)
        wrong(self.good, keys=9)
        wrong(self.good, replies=[tx([0], [(1, 29_832_167)], 167_833.0)])
        wrong(self.good, steps=[step([utxo(50 * ADA, key=2)], [PAY])])
        wrong(self.good, steps=[step([utxo(50 * ADA, assets=[[A, "", 0]])], [PAY])])
        wrong(self.good, steps=[step([utxo(50 * ADA)], [[[0, 20 * ADA, [[A, "", 1]]]]])])


class Node(Case):
    def test_node(self):
        for name, count in (("devnet", 51), ("chain", 44)):
            out = io.StringIO()
            lines = (FIXTURES / (name + ".jsonl")).read_text().splitlines()
            with contextlib.redirect_stdout(out):
                self.assertEqual(oracle.node(lines), 0, out)
            self.assertEqual(len(lines), count)

    def test_node_notices(self):
        lines = (FIXTURES / "chain.jsonl").read_text().splitlines()
        cases = [json.loads(line) for line in lines]
        refused = max(n for n, case in enumerate(cases) if not case["accepted"])
        for n, change in ((-1, {"accepted": False}), (refused, {"accepted": True}), (0, {"size": 1})):
            changed = lines[:]
            changed[n] = json.dumps({**cases[n], **change})
            changed = changed[: n + 1 or None]
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(oracle.node(changed), 1)


if __name__ == "__main__":
    unittest.main()
