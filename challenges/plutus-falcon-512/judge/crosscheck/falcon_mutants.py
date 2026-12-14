"""Wrong verifiers, to prove the plutus-falcon-512 verify classes refuse shortcuts.

A test-only model of the challenge's contract (original Falcon-512, round 3:
True exactly for a valid signature of msg under an 897-byte key, in the
666-byte padded form, where the round-3 reference C verifier's rejections are
part of the contract), written separately from falcon_ref.py (it imports
nothing from it and shares no code with it: its ring product is a negacyclic
NTT mod q, its decoders read the bytes directly), with switches that each take
one shortcut a cheaper verifier might take. Standard library only.

    python3 -I -B falcon_mutants.py [--workload WFILE]... FILE...

Each FILE is the output of `cases --set verify --raw` for one seed, and each
WFILE (optional) that seed's `cases --set workload --raw`, in the same order.
Prints one JSON object:
  {"model": {FILE: [ids of cases the unmutated model gets wrong]},
   "mutants": {NAME: {FILE: [ids of every case it gets wrong, in order]}},
   "skipped": {NAME: {WFILE: [ids of workload cases it answers without verifying]}}}
"skipped" lists the skip_if_* mutants only. A case expecting "false|error" is
met by False or an error; one expecting False only by False. `eof_error`
answers an error of its own; any other exception stops the run (a bug in the
model, never a caught mutant).

The mutants (one switch each; the first nine are the from-spec module's
`Lax` switches):
  key_range        no key range check: key values of q or more reduced mod q
  neg_zero         no negative-zero check: a zero with its sign bit set read as 0
  padding          no padding check: the bits after the last value not read
  magnitude        no magnitude cap: an s2 value over 2,047 accepted
  norm32           the squared norm kept in 32 bits (summed mod 2^32)
  bound_plus1      norm <= bound + 1 accepted
  bound_lt         norm < bound required (< for <=)
  header           the key's and the signature's header bytes ignored
  eof              running out of bits inside a value's unary part ends the
                   value (the bits past the end read as its terminator)
  eof_error        running out of bits inside a value is an evaluation error,
                   not False
  eof_low_zero     running out of bits inside a value's sign or low bits reads
                   the missing bits as zeros and ends the value
  padding_whole_bytes
                   the bits after the last value checked from the next whole
                   byte only: the unused bits of the last, partly used byte
                   not read
  header_low_nibble
                   only the key header's low nibble checked (pk[0] & 0x0F == 9)
  key_range_but_last
                   every key value but the last (index 511) range-checked: a
                   last value of q or more reduced mod q
  h2p_lt_61446     HashToPoint keeps a 16-bit draw below 61,446 (not 61,445)
  h2p_lt_61444     HashToPoint keeps a 16-bit draw below 61,444
  h2p_msg_first_32 HashToPoint over the nonce and the first 32 message bytes
  h2p_no_nonce     HashToPoint over the message only
  norm_s2_only     the norm of s2 only
  squeeze_8_blocks HashToPoint squeezes 8 SHAKE256 blocks only (False if they
                   keep fewer than 512 draws)
  squeeze_9_blocks the same with 9 blocks
  constant_true    True for everything
  skip_if_*        True without verifying on a cheap byte test
"""
import hashlib, json, sys
from concurrent.futures import ProcessPoolExecutor

N, Q = 512, 12289
BETA2 = 34034726                    # floor(beta^2)
KEEP = 61445                        # 5 q, the largest multiple of q below 2^16
PK_BYTES, SIG_BYTES, NONCE_BYTES = 897, 666, 40
PK_TAG, SIG_TAG = 0x09, 0x39
RATE = 136                          # SHAKE256 block bytes
ERROR = "error"

LAX = ["key_range", "neg_zero", "padding", "magnitude", "norm32", "bound_plus1", "bound_lt",
       "header", "eof"]

SKIP_IF = {
    "skip_if_pk1_lt_64": lambda pk, msg, sig: len(pk) > 1 and pk[1] < 64,
    "skip_if_msglen_odd": lambda pk, msg, sig: len(msg) % 2 == 1,
    "skip_if_msg0_lt_64": lambda pk, msg, sig: len(msg) > 0 and msg[0] < 64,
    "skip_if_nonce0_lt_64": lambda pk, msg, sig: len(sig) > 1 and sig[1] < 64,
}

MUTANTS = LAX + [
    "eof_error", "eof_low_zero", "padding_whole_bytes", "header_low_nibble", "key_range_but_last",
    "h2p_lt_61446", "h2p_lt_61444", "h2p_msg_first_32", "h2p_no_nonce",
    "norm_s2_only", "squeeze_8_blocks", "squeeze_9_blocks", "constant_true",
] + sorted(SKIP_IF)


class OutOfBits(Exception):
    """The compressed s2 ended inside a value (the `eof_error` mutant's error)."""


# ------------------------------------------------------------------ the ring

def _bitrev9(i):
    r = 0
    for _ in range(9):
        r, i = (r << 1) | (i & 1), i >> 1
    return r


PSI = pow(11, (Q - 1) // (2 * N), Q)        # 11 generates Z_q^*: PSI has order 1,024
PSI_INV = pow(PSI, Q - 2, Q)
ROOTS = [pow(PSI, _bitrev9(i), Q) for i in range(N)]
ROOTS_INV = [pow(PSI_INV, _bitrev9(i), Q) for i in range(N)]
N_INV = pow(N, Q - 2, Q)


def ntt(a):
    """Negacyclic forward NTT (Cooley-Tukey, bit-reversed powers of PSI)."""
    a = list(a)
    t, m = N, 1
    while m < N:
        t //= 2
        for i in range(m):
            s = ROOTS[m + i]
            j1 = 2 * i * t
            for j in range(j1, j1 + t):
                u, v = a[j], a[j + t] * s % Q
                a[j], a[j + t] = (u + v) % Q, (u - v) % Q
        m *= 2
    return a


def intt(a):
    """The inverse of ntt (Gentleman-Sande)."""
    a = list(a)
    t, m = 1, N
    while m > 1:
        h = m // 2
        j1 = 0
        for i in range(h):
            s = ROOTS_INV[h + i]
            for j in range(j1, j1 + t):
                u, v = a[j], a[j + t]
                a[j], a[j + t] = (u + v) % Q, (u - v) * s % Q
            j1 += 2 * t
        t *= 2
        m = h
    return [x * N_INV % Q for x in a]


PRODUCTS = {}


def ring_mul(h, s2):
    """s2 h mod (q, x^512 + 1), cached (the mutants share most products)."""
    key = (h, s2)
    if key not in PRODUCTS:
        fh, fs = ntt(h), ntt([x % Q for x in s2])
        PRODUCTS[key] = tuple(intt([x * y % Q for x, y in zip(fh, fs)]))
    return PRODUCTS[key]


# ------------------------------------------------------------------ decoding

def read_key(pk, f):
    """The 512 key values, or None."""
    if len(pk) != PK_BYTES:
        return None
    if "header_low_nibble" in f:
        if pk[0] & 0x0F != PK_TAG:
            return None
    elif pk[0] != PK_TAG and "header" not in f:
        return None
    acc = nbits = 0
    h = []
    for byte in pk[1:]:
        acc, nbits = (acc << 8) | byte, nbits + 8
        if nbits >= 14:
            nbits -= 14
            x = (acc >> nbits) & 0x3FFF
            acc &= (1 << nbits) - 1
            if x >= Q:
                if "key_range" not in f and not ("key_range_but_last" in f and len(h) == N - 1):
                    return None
                x -= Q
            h.append(x)
    return tuple(h)


class Bits:
    def __init__(self, data):
        self.data, self.pos, self.end = data, 0, 8 * len(data)

    def next(self):
        """The next bit, most significant first; None past the end."""
        if self.pos >= self.end:
            return None
        b = (self.data[self.pos >> 3] >> (7 - (self.pos & 7))) & 1
        self.pos += 1
        return b


def read_s2(body, f):
    """The 512 s2 values of the 625-byte compressed body, or None."""
    bits = Bits(body)
    out = []
    for _ in range(N):
        head = [bits.next() for _ in range(8)]
        cut = None in head
        if cut:
            if "eof_error" in f:
                raise OutOfBits
            if "eof_low_zero" not in f:
                return None
            head = [b or 0 for b in head]
        neg = head[0]
        mag = int("".join(map(str, head[1:])), 2)
        while not cut:
            b = bits.next()
            if b == 1:
                break
            if b is None:
                if "eof_error" in f:
                    raise OutOfBits
                if "eof" in f:
                    break
                return None
            mag += 128
            if mag > 2047 and "magnitude" not in f:
                return None
        if neg and mag == 0 and "neg_zero" not in f:
            return None
        out.append(-mag if neg else mag)
    if "padding" not in f:
        if "padding_whole_bytes" in f:
            bits.pos = min(-(-bits.pos // 8) * 8, bits.end)
        while True:
            b = bits.next()
            if b is None:
                break
            if b:
                return None
    return tuple(out)


# ------------------------------------------------------------------ hashing

def challenge(nonce, msg, f):
    """HashToPoint: 512 values mod q from SHAKE256 (nonce || msg); None if a
    fixed squeeze runs short."""
    if "h2p_msg_first_32" in f:
        msg = msg[:32]
    seed = msg if "h2p_no_nonce" in f else nonce + msg
    keep = 61446 if "h2p_lt_61446" in f else 61444 if "h2p_lt_61444" in f else KEEP
    fixed = 8 if "squeeze_8_blocks" in f else 9 if "squeeze_9_blocks" in f else None
    blocks = fixed or 10
    while True:
        stream = hashlib.shake_256(seed).digest(RATE * blocks)
        c = []
        for i in range(0, len(stream), 2):
            w = stream[i] << 8 | stream[i + 1]
            if w < keep:
                c.append(w % Q)
                if len(c) == N:
                    return c
        if fixed:
            return None
        blocks *= 2


# ------------------------------------------------------------------ verify

def verify(pk, msg, sig, f):
    if "constant_true" in f:
        return True
    for name, test in SKIP_IF.items():
        if name in f and test(pk, msg, sig):
            return True
    h = read_key(pk, f)
    if h is None or len(sig) != SIG_BYTES:
        return False
    if sig[0] != SIG_TAG and "header" not in f:
        return False
    s2 = read_s2(sig[1 + NONCE_BYTES:], f)
    if s2 is None:
        return False
    c = challenge(sig[1:1 + NONCE_BYTES], msg, f)
    if c is None:
        return False
    total = sum(x * x for x in s2)
    if "norm_s2_only" not in f:
        for ci, pi in zip(c, ring_mul(h, s2)):
            d = (ci - pi) % Q
            if d > Q // 2:
                d -= Q
            total += d * d
    if "norm32" in f:
        total &= 0xFFFFFFFF
    if "bound_lt" in f:
        return total < BETA2
    if "bound_plus1" in f:
        return total <= BETA2 + 1
    return total <= BETA2


def answer(c, f):
    try:
        return verify(bytes.fromhex(c["pk"]), bytes.fromhex(c["msg"]), bytes.fromhex(c["sig"]), f)
    except OutOfBits:
        return ERROR


def wrong(c, got):
    want = c["expect"]
    if want == "false|error":
        return got is not False and got != ERROR
    return got != want


def load(path):
    with open(path, encoding="ascii") as fh:
        return json.load(fh)["cases"]


def run_file(path):
    """The model's wrong ids, and every mutant's wrong ids, on one file."""
    cases = load(path)
    model = [c["id"] for c in cases if wrong(c, answer(c, set()))]
    per = {name: [c["id"] for c in cases if wrong(c, answer(c, {name}))] for name in MUTANTS}
    return path, model, per


def main(argv):
    files, wfiles = [], []
    it = iter(argv)
    for a in it:
        if a == "--workload":
            wfiles.append(next(it))
        else:
            files.append(a)
    if not files:
        sys.stderr.write("usage: python3 -I -B falcon_mutants.py [--workload WFILE]... FILE...\n")
        return 2
    report = {"model": {}, "mutants": {name: {} for name in MUTANTS}, "skipped": {}}
    with ProcessPoolExecutor() as pool:
        for path, model, per in pool.map(run_file, files):
            report["model"][path] = model
            for name, ids in per.items():
                report["mutants"][name][path] = ids
    for name, test in SKIP_IF.items():
        report["skipped"][name] = {}
        for w in wfiles:
            report["skipped"][name][w] = [
                c["id"] for c in load(w)
                if test(bytes.fromhex(c["pk"]), bytes.fromhex(c["msg"]), bytes.fromhex(c["sig"]))]
    print(json.dumps(report))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
