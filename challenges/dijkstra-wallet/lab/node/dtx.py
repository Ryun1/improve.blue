"""Builds and signs Dijkstra transactions, and reads CBOR back. Standard library only."""
import hashlib, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ed25519

def head(major, n):
    major <<= 5
    if n < 24: return bytes([major | n])
    for i, w in ((24, 1), (25, 2), (26, 4), (27, 8)):
        if n < 1 << (8 * w): return bytes([major | i]) + n.to_bytes(w, "big")
    raise ValueError(n)
def enc(x):
    if isinstance(x, int): return head(0, x) if x >= 0 else head(1, -1 - x)
    if isinstance(x, bytes): return head(2, len(x)) + x
    if isinstance(x, dict): return head(5, len(x)) + b"".join(enc(k) + enc(v) for k, v in x.items())
    if isinstance(x, (list, tuple)): return head(4, len(x)) + b"".join(map(enc, x))
    raise TypeError(type(x))
def read(b, i):
    """The item at i and where it ends. Maps are lists of pairs; tags are dropped."""
    major, n = b[i] >> 5, b[i] & 31; i += 1
    if n == 31: n = None
    elif n > 23: w = 1 << (n - 24); n = int.from_bytes(b[i:i + w], "big"); i += w
    if major == 0: return n, i
    if major == 1: return -1 - n, i
    if major in (2, 3) and n is not None:
        if i + n > len(b): raise IndexError("cut off")
        return b[i:i + n], i + n
    if major == 6: return read(b, i)
    if major == 7: return None, i
    out = []
    while b[i] != 0xff if n is None else len(out) < n:
        v, i = read(b, i)
        if major == 5: w, i = read(b, i); v = (v, w)
        out.append(v)
    return out, i + (n is None)

def hash_of(size, b): return hashlib.blake2b(b, digest_size=size).digest()
class Key:
    """A new random key for this run, or the one given."""
    def __init__(self, secret=None):
        self.secret = secret or os.urandom(32); self.public = ed25519.pub(self.secret); self.hash = hash_of(28, self.public)
def address(pay, stake=None): return b"\x00" + pay.hash + stake.hash if stake else b"\x60" + pay.hash   # testnet
def account(stake): return b"\xe0" + stake.hash

class Tx:
    """fee is the least the node takes. outputs, withdraw and deposit may be functions of the fee."""
    def __init__(self, inputs, outputs, signers, withdraw=None, deposit=None, certs=None):
        self.inputs = inputs; self.fee = 200000
        for _ in range(5):
            at = lambda v: v(self.fee) if callable(v) else v
            body = {0: [list(i) for i in inputs], 1: at(outputs), 2: self.fee}
            if certs: body[4] = certs
            if withdraw: body[5] = dict(sorted(at(withdraw).items()))
            if deposit: body[25] = dict(sorted(at(deposit).items()))
            raw = enc(body); self.id = hash_of(32, raw)
            wits = enc({0: [[k.public, ed25519.sign(k.secret, self.id)] for k in signers]})
            self.size = len(raw) + len(wits) + 2; least = 44 * self.size + 155381
            if least == self.fee: break
            self.fee = least
        else: raise ValueError("the fee does not settle")
        self.cbor = b"\x83" + raw + wits + b"\xf6"; self.in_block = b"\x84" + raw + wits + b"\xf6\xf5"
