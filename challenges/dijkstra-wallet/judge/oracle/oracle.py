#!/usr/bin/env python3
"""A second, independent checker for dijkstra-wallet. Python 3, standard library only.

    oracle.py replay FILE    replays the judge's transcripts, one game a line
    oracle.py node FILE      compares the sizes, fees and rules below with transactions a real node judged

Written from docs/superpowers/specs/2026-12-29-dijkstra-wallet-design.md ("The game", "The score"), the
transcript format in docs/superpowers/plans/2026-12-29-dijkstra-wallet-2-judge.md (Task 2) and the
cardano-ledger sources (Dijkstra era, protocol version 12). Not from the simulator in lab/ nor from the
Rust judge: that is what makes agreement worth something. Keep it so.

Every transaction is written out as real CBOR and measured. Ids, addresses and signatures are made up,
because only their lengths matter. Exit status: 0 agreement, 1 disagreement or nothing checked, 2 usage.
"""

import hashlib
import json
import sys
from functools import lru_cache
from itertools import groupby

# Mainnet's parameters.
FEE_PER_BYTE = 44
FEE_FIXED = 155381
MAX_TX_SIZE = 16384
MAX_VALUE_SIZE = 5000
COINS_PER_UTXO_BYTE = 4310
UTXO_OVERHEAD = 160
U64 = 2**64 - 1

# The price of sweeping up at the end, in bytes: spec, "The score".
SWEEP_UTXO, SWEEP_KEY, SWEEP_ACCOUNT = 37, 101, 139


# --- CBOR, always the shortest form --------------------------------------------------------------------


def head(major, n):
    if n < 24:
        return bytes((major << 5 | n,))
    for info, width in ((24, 1), (25, 2), (26, 4), (27, 8)):
        if n < 1 << 8 * width:
            return bytes((major << 5 | info,)) + n.to_bytes(width, "big")
    raise ValueError("does not fit in 64 bits: %d" % n)


def uint(n):
    return head(0, n)


@lru_cache(maxsize=1 << 16)
def bstr(b):
    return head(2, len(b)) + b


def array(items):
    """`items` are already encoded."""
    return head(4, len(items)) + b"".join(items)


def cmap(entries):
    """`entries` are keys and values already encoded and joined, in order."""
    return head(5, len(entries)) + b"".join(entries)


# --- the ledger ----------------------------------------------------------------------------------------
# An asset is policy + name in one byte string: a policy is always 28 bytes. `assets` is a list of
# (asset, quantity).


def order(asset):
    """Canonical CBOR: policies by their bytes; names by length, then by their bytes."""
    return asset[:28], len(asset), asset


def encode_value(coin, assets):
    if not assets:
        return uint(coin)
    policies = []
    for policy, group in groupby(assets, lambda entry: entry[0][:28]):
        policies.append(bstr(policy) + cmap([bstr(a[28:]) + uint(q) for a, q in group]))
    return array([uint(coin), cmap(policies)])


class Output:
    """[address, value]"""

    __slots__ = ("coin", "assets", "value_size", "raw")

    def __init__(self, address, coin, assets):
        value = encode_value(coin, assets)
        self.coin, self.assets, self.value_size = coin, assets, len(value)
        self.raw = array([bstr(address), value])

    def min_ada(self):
        return (UTXO_OVERHEAD + len(self.raw)) * COINS_PER_UTXO_BYTE


def encode_input(txid, index):
    return array([bstr(txid), uint(index)])


def encode_witness(key, signature):
    return array([bstr(key), bstr(signature)])


def encode_tx(inputs, outputs, fee, withdrawals, deposits, witnesses):
    """The form sent to a node. Its length is the size that the fee and the size limit are about
    (sizeTxForFeeCalculation). Inputs and witnesses are plain arrays, without the optional tag 258."""

    def accounts(amounts):
        return cmap([bstr(account) + uint(amounts[account]) for account in sorted(amounts)])

    body = [
        uint(0) + array(inputs),
        uint(1) + array([output.raw for output in outputs]),
        uint(2) + uint(fee),
    ]
    if withdrawals:
        body.append(uint(5) + accounts(withdrawals))
    if deposits:
        body.append(uint(25) + accounts(deposits))
    witness_set = cmap([uint(0) + array(witnesses)] if witnesses else [])
    return array([cmap(body), witness_set, b"\xf6"])  # f6: no auxiliary data


def min_fee(size):
    return FEE_PER_BYTE * size + FEE_FIXED


def balanced(spent, outputs, fee, withdrawals, deposits):
    """`spent` is a list of (coin, assets)."""
    coin = sum(withdrawals.values()) - sum(deposits.values()) - fee
    left = {}
    for amount, assets in spent:
        coin += amount
        for asset, quantity in assets:
            left[asset] = left.get(asset, 0) + quantity
    for output in outputs:
        coin -= output.coin
        for asset, quantity in output.assets:
            left[asset] = left.get(asset, 0) - quantity
    return coin == 0 and not any(left.values())


def output_faults(outputs):
    faults = set()
    for output in outputs:
        if output.coin < output.min_ada():
            faults.add("min-ada")
        if output.value_size > MAX_VALUE_SIZE:
            faults.add("value-size")
    return faults


def size_faults(size, fee):
    return {name for name, bad in (("tx-size", size > MAX_TX_SIZE), ("fee", fee < min_fee(size))) if bad}


# --- the game ------------------------------------------------------------------------------------------


class Malformed(ValueError):
    """The transcript is not one, whatever the wallet did."""


def number(x, low=0, high=U64):
    if type(x) is not int or not low <= x <= high:
        raise Malformed("not a whole number from %d to %d: %r" % (low, high, x))
    return x


@lru_cache(maxsize=1 << 16)
def asset_id(policy, name):
    if len(policy) != 56:
        raise Malformed("a policy of %d hex digits" % len(policy))
    return bytes.fromhex(policy) + bytes.fromhex(name)


def read_assets(rows):
    return [(asset_id(policy, name), number(quantity)) for policy, name, quantity in rows]


def proper(assets):
    """Ascending, so nothing twice; no zeros; no name over 32 bytes."""
    keys = [order(asset) for asset, _ in assets]
    return (
        all(a < b for a, b in zip(keys, keys[1:]))
        and all(quantity for _, quantity in assets)
        and all(len(asset) <= 28 + 32 for asset, _ in assets)
    )


def scenario_assets(rows):
    assets = read_assets(rows)
    if not proper(assets):
        raise Malformed("assets of the scenario out of order, repeated, zero or misnamed")
    return assets


OWN_STAKE = b"\xff" * 28
OWN_ACCOUNT = b"\xe1" + OWN_STAKE
WITNESS = encode_witness(bytes(32), bytes(64))
ANY_INPUT = encode_input(bytes(32), 0)  # 36 bytes


class Utxo:
    __slots__ = ("key", "coin", "assets", "raw")

    def __init__(self, id, key, index, coin, assets):
        self.key, self.coin, self.assets = key, coin, assets
        self.raw = encode_input(id.to_bytes(32, "big"), index)


class Payment:
    def __init__(self, rows):
        self.outputs, self.deposits = [], {}
        for n, (length, coin, assets) in enumerate(rows):
            payee, coin, assets = n.to_bytes(28, "big"), number(coin), scenario_assets(assets)
            if length == 57:
                self.outputs.append(Output(b"\x01" + payee + payee, coin, assets))
            elif length == 29:
                self.outputs.append(Output(b"\x61" + payee, coin, assets))
            elif length == 0 and not assets:
                self.deposits[b"\xe1" + payee] = coin
            else:
                raise Malformed("a payee of length %r with %d assets" % (length, len(assets)))

    def floor(self):
        """The cheapest possible fee: one input, one witness, nothing of the wallet's own. The fee in it
        only gives the field its length."""
        return min_fee(len(encode_tx([ANY_INPUT], self.outputs, FEE_FIXED, {}, self.deposits, [WITNESS])))


class Game:
    def __init__(self, keys, settings):
        self.keys = number(keys, 1, 8)
        self.change_at_once = settings["change_at_once"]
        self.deposits_at_once = settings["deposits_at_once"] and self.change_at_once
        self.utxos = {}  # by id
        self.next_id = 0
        self.account = 0
        # Made in this step and not to be used before the next one.
        self.waiting_change, self.waiting_deposits = [], 0
        self.over = self.failed = self.asked = 0

    def add_utxo(self, key, index, coin, assets):
        self.utxos[self.next_id] = Utxo(self.next_id, key, index, coin, assets)
        self.next_id += 1

    def start_step(self, arrivals, credit):
        for key, index, coin, assets in arrivals:
            self.add_utxo(
                number(key, 0, self.keys - 1), number(index, 0, 65535), number(coin), scenario_assets(assets)
            )
        self.account += number(credit)

    def end_step(self):
        for change in self.waiting_change:
            self.add_utxo(*change)
        self.account += self.waiting_deposits
        self.waiting_change, self.waiting_deposits = [], 0

    def pay(self, payment, reply):
        """One reply. Returns every reason to refuse it; with none, it has taken effect."""
        self.asked += 1
        if reply is None:
            self.failed += 1
            return set()
        ids = [number(id) for id in reply["inputs"]]
        change = [(number(key), number(coin), read_assets(rows)) for key, coin, rows in reply["change"]]
        fee, withdraw, deposit = (number(reply[name]) for name in ("fee", "withdraw", "deposit"))

        faults = set()
        if withdraw > self.account:
            faults.add("withdrawal")
        if any(key >= self.keys for key, _, _ in change):
            faults.add("change-key")
        if not all(proper(assets) for _, _, assets in change):
            faults.add("change-assets")
        outputs = payment.outputs + [
            Output(b"\x01" + (key % 256).to_bytes(28, "big") + OWN_STAKE, coin, assets)
            for key, coin, assets in change
        ]
        faults |= output_faults(outputs)

        spent = [self.utxos[id] for id in ids if id in self.utxos]
        if not ids or len(spent) != len(ids) or len(set(ids)) != len(ids):
            faults.add("inputs")
        withdrawals = {OWN_ACCOUNT: withdraw} if withdraw else {}
        deposits = {**payment.deposits, OWN_ACCOUNT: deposit} if deposit else payment.deposits
        # As in the ledger, an unknown input is worth nothing. It has no known size either.
        if not balanced([(u.coin, u.assets) for u in spent], outputs, fee, withdrawals, deposits):
            faults.add("balance")
        if len(spent) == len(ids):
            signers = len({utxo.key for utxo in spent}) + (withdraw > 0)
            tx = encode_tx([u.raw for u in spent], outputs, fee, withdrawals, deposits, [WITNESS] * signers)
            faults |= size_faults(len(tx), fee)
        if faults:
            return faults

        self.over += fee - payment.floor()
        for id in ids:
            del self.utxos[id]
        self.account -= withdraw
        made = [
            (key, len(payment.outputs) + n, coin, assets) for n, (key, coin, assets) in enumerate(change)
        ]
        if self.change_at_once:
            for one in made:
                self.add_utxo(*one)
        else:
            self.waiting_change += made
        if self.deposits_at_once:
            self.account += deposit
        else:
            self.waiting_deposits += deposit
        return faults

    def sweep(self):
        keys = {utxo.key for utxo in self.utxos.values()}
        size = SWEEP_UTXO * len(self.utxos) + SWEEP_KEY * len(keys) + SWEEP_ACCOUNT * (self.account > 0)
        return FEE_PER_BYTE * size


def replay_game(transcript):
    """Our result, in the transcript's form but with `reasons`, all of them, for `reason`."""
    settings = transcript["settings"]
    if {type(settings[name]) for name in ("change_at_once", "deposits_at_once")} != {bool}:
        raise Malformed("settings: %r" % settings)
    number(settings["failed_payment"])
    replies = transcript["replies"]
    game = Game(transcript["keys"], settings)
    for step in transcript["steps"]:
        game.start_step(step["arrive"], step["credit"])
        for rows in step["payments"]:
            if game.asked == len(replies):
                raise Malformed("no reply to payment %d" % game.asked)
            faults = game.pay(Payment(rows), replies[game.asked])
            if faults:
                return {"ok": False, "payment": game.asked - 1, "reasons": sorted(faults)}
        game.end_step()
    if game.asked != len(replies):
        raise Malformed("%d replies to %d payments" % (len(replies), game.asked))
    counts = {"failed": game.failed, "asked": game.asked}
    return {"ok": True, "over": game.over, "sweep": game.sweep(), **counts}


def agrees(theirs, ours):
    if ours["ok"]:
        return theirs == ours
    same_place = theirs["ok"] is False and theirs["payment"] == ours["payment"]
    return same_place and theirs["reason"] in ours["reasons"]


def replay(lines):
    games = refused = payments = bad = 0
    for line_number, line in enumerate(lines, 1):
        if not line.strip():
            continue
        games += 1
        theirs = None
        try:
            transcript = json.loads(line)
            theirs = transcript["result"]
            ours = replay_game(transcript)
            agreed = agrees(theirs, ours)
            refused += not ours["ok"]
            payments += ours["asked"] if ours["ok"] else ours["payment"] + 1
        except (ValueError, KeyError, TypeError, AttributeError, IndexError) as error:
            ours, agreed = "malformed: %s: %s" % (type(error).__name__, error), False
        if not agreed:
            bad += 1
            print("line %d: the judge says %s" % (line_number, json.dumps(theirs)))
            print("    the oracle says %s" % json.dumps(ours))
    print("%d games, %d payments, %d games refused, %d disagreements" % (games, payments, refused, bad))
    return 1 if bad or not games else 0


# --- transactions that a node judged -------------------------------------------------------------------


class Item:
    """A decoded item and the bytes it was decoded from. Maps are lists of pairs; tags are kept apart."""

    def __init__(self, buf, pos=0):
        start = pos
        major, info = buf[pos] >> 5, buf[pos] & 31
        pos += 1
        if info > 27:
            raise ValueError("indefinite lengths are not supported")
        width = 1 << info - 24 if info > 23 else 0
        n = int.from_bytes(buf[pos : pos + width], "big") if width else info
        pos += width
        self.tag = None
        if major == 0:
            self.value = n
        elif major == 2:
            self.value, pos = buf[pos : pos + n], pos + n
        elif major in (4, 5):
            items = []
            for _ in range(n * (major - 3)):
                items.append(Item(buf, pos))
                pos = items[-1].end
            self.value = items if major == 4 else list(zip(items[::2], items[1::2]))
        elif major == 6:
            inner = Item(buf, pos)
            self.tag, self.value, pos = n, inner.value, inner.end
        elif major == 7:
            self.value = {20: False, 21: True, 22: None}[n]
        else:
            raise ValueError("major type %d is not supported" % major)
        if pos > len(buf):
            raise ValueError("truncated")
        self.end, self.raw = pos, buf[start:pos]

    def fields(self):
        return {key.value: item for key, item in self.value}

    def amounts(self):
        return {account.value: amount.value for account, amount in self.value}


def read_output(item):
    """(address, coin, assets)"""
    address, value = item.value
    if isinstance(value.value, int):
        return address.value, value.value, []
    coin, policies = value.value
    assets = [
        (policy.value + name.value, quantity.value)
        for policy, names in policies.value
        for name, quantity in names.value
    ]
    return address.value, coin.value, assets


# What the node calls the reasons above, and two that the game cannot meet: it always signs, and its
# accounts are registered.
NODE_WORDS = {
    "AllInputsAreSpent": "inputs",
    "BadInputsUTxO": "inputs",
    "WithdrawalAmountsExceedingOriginalBalance": "withdrawal",
    "OutputTooSmallUTxO": "min-ada",
    "OutputTooBigUTxO": "value-size",
    "ValueNotConservedUTxO": "balance",
    "MaxTxSizeUTxO": "tx-size",
    "FeeTooSmallUTxO": "fee",
    "MissingVKeyWitnesses": "witnesses",
    "DirectDepositAccountsMissing": "unregistered",
}


class Chain:
    """What the accepted transactions left behind."""

    def __init__(self):
        self.utxos, self.accounts = {}, {}

    def apply(self, body):
        fields = body.fields()
        for sub in fields[23].value if 23 in fields else []:
            self.apply(sub.value[0])
        for spent in fields[0].value:
            self.utxos.pop(spent.raw, None)  # the first transaction spends what the devnet began with
        txid = hashlib.blake2b(body.raw, digest_size=32).digest()
        for index, output in enumerate(fields[1].value):
            self.utxos[encode_input(txid, index)] = read_output(output)
        for certificate in fields[4].value if 4 in fields else []:
            kind, credential = certificate.value[:2]
            if kind.value == 7:  # registers an account, on the devnet's network
                self.accounts[b"\xe0" + credential.value[1].value] = 0
        for key, sign in ((5, -1), (25, 1)):
            for account, amount in fields[key].amounts().items() if key in fields else []:
                self.accounts[account] += sign * amount

    def judge(self, tx):
        """(faults, the transaction written by our own encoder). Only for the fields the game uses."""
        body, witness_set, _ = tx.value
        fields = body.fields()
        witnesses = witness_set.fields()[0].value
        inputs = [item.raw for item in fields[0].value]
        outputs = [Output(*read_output(item)) for item in fields[1].value]
        fee = fields[2].value
        withdrawals, deposits = (fields[key].amounts() if key in fields else {} for key in (5, 25))
        ours = encode_tx(inputs, outputs, fee, withdrawals, deposits, [w.raw for w in witnesses])

        faults = output_faults(outputs) | size_faults(len(tx.raw), fee)
        if any(amount > self.accounts.get(account, 0) for account, amount in withdrawals.items()):
            faults.add("withdrawal")
        if any(account not in self.accounts for account in deposits):
            faults.add("unregistered")
        spent = [self.utxos[one] for one in inputs if one in self.utxos]
        if len(spent) != len(inputs):
            faults.add("inputs")
        if not balanced([utxo[1:] for utxo in spent], outputs, fee, withdrawals, deposits):
            faults.add("balance")
        # One witness for each different payment key among the inputs, one for the account's key.
        needed = {address[1:29] for address, _, _ in spent} | {account[1:] for account in withdrawals}
        signed = {hashlib.blake2b(w.value[0].value, digest_size=28).digest() for w in witnesses}
        if "inputs" not in faults and (needed != signed or len(signed) != len(witnesses)):
            faults.add("witnesses")
        return faults, ours


def node(lines):
    chain = Chain()
    count = judged = rewritten = bad = 0
    for case in map(json.loads, lines):
        count += 1
        wrong = []
        tx = Item(bytes.fromhex(case["cbor"]))
        body = tx.value[0]
        size = len(tx.raw)
        if (size, min_fee(size)) != (case["size"], case["min_fee"]):
            wrong.append("size %d and fee %d, not the file's" % (size, min_fee(size)))
        named = {reason for word, reason in NODE_WORDS.items() if word in case["node"]}
        if not case["decodes"]:
            pass  # cardano-cli refused the bytes, so the node never saw them
        elif set(body.fields()) <= {0, 1, 2, 5, 25}:
            judged += 1
            faults, ours = chain.judge(tx)
            if body.fields()[0].tag is None:
                rewritten += 1
                if ours != tx.raw:
                    wrong.append("our encoder writes %s" % ours.hex())
            if case["accepted"] is bool(faults):
                wrong.append("accepted: %s, but we find %s" % (case["accepted"], sorted(faults)))
            elif not named <= faults or not case["accepted"] and not named:
                wrong.append("the node names %s, we find %s" % (sorted(named), sorted(faults)))
        else:  # it mints, registers or holds others: its outputs, size and fee are still ours to check
            fields = body.fields()
            outputs = [Output(*read_output(item)) for item in fields[1].value]
            faults = output_faults(outputs) | size_faults(size, fields[2].value)
            if faults != named & {"min-ada", "value-size", "tx-size", "fee"}:
                wrong.append("the node names %s, we find %s" % (sorted(named), sorted(faults)))
        if case["accepted"]:
            chain.apply(body)
        if wrong:
            bad += 1
            print("%s: %s" % (case["name"], "; ".join(wrong)))
    print(
        "%d transactions (%d judged by every rule, %d rewritten byte for byte), %d disagreements"
        % (count, judged, rewritten, bad)
    )
    return 1 if bad or not count else 0


def main(argv):
    commands = {"replay": replay, "node": node}
    if len(argv) != 2 or argv[0] not in commands:
        print(__doc__)
        return 2
    with open(argv[1]) as lines:
        return commands[argv[0]](lines)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
