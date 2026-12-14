"""The bit transposition between w states in FIPS 202 byte order and the interleaved layout of
lib/keccak/parallel.ak, as a sequence of delta swaps, with a Python model that checks it.

Separate (S): the w states, state w - 1 first, each its 200 FIPS 202 bytes then 56 zero bytes
(256 w bytes). Read as a big-endian integer, bit b of byte B of lane L of state i is bit
    2048 i + 8 (255 - 8 L - B) + b,
so its index bits are [i : k][31 - L : 5][7 - B : 3][b : 3] (w = 2^k).

Interleaved (V): lane L of all w states is bytes [8 w L, 8 w (L + 1)), big-endian, and bit
z = 8 B + b of lane L of state i is bit w z + i of that lane; V is the first 200 w bytes of a
256 w-byte string whose index bits are [31 - L : 5][B : 3][b : 3][i : k].

So S becomes V by complementing index bits 3, 4 and 5 (the byte order inside each lane) and
rotating the 11 + k index bits left by k. Each step is a delta swap: to exchange index bits
a > b, with d = 2^a - 2^b and M the positions whose index has bit a = 0 and bit b = 1,
    t = ((x >> d) xor x) and M;  x = x xor t xor (t << d);
to complement index bit c, the same with d = 2^c and M the positions whose bit c is 0.
"""

COMPLEMENT = [3, 4, 5]


def swaps(k):
    """Index-bit swaps (a, b), a > b, that rotate an (11 + k)-bit index left by k."""
    n = 11 + k
    holder = list(range(n))      # holder[t] = the source index bit now at position t
    out = []
    for t in range(n):
        want = (t - k) % n
        s = holder.index(want)
        if s != t:
            a, b = max(s, t), min(s, t)
            out.append((a, b))
            holder[s], holder[t] = holder[t], holder[s]
    return out


def steps(k):
    """The whole transposition S -> V' as (d, (a, b)) delta swaps; (c, None) complements bit c."""
    return [(1 << c, (c, None)) for c in COMPLEMENT] + \
           [((1 << a) - (1 << b), (a, b)) for a, b in swaps(k)]


def sel(c, nbytes):
    """The positions whose index has bit c set, as an int of nbytes, built the way the Aiken
    code builds it: a byte pattern for c < 3, else runs of 2^(c-3) bytes from the start
    (all ones, then all zeros, repeated)."""
    if c < 3:
        return int.from_bytes(bytes([(0xAA, 0xCC, 0xF0)[c]]) * nbytes, "big")
    u = 1 << (c - 3)
    unit = b"\xff" * u + b"\x00" * u
    return int.from_bytes(unit * (nbytes // (2 * u)), "big")


def mask(step, nbytes):
    full = (1 << (8 * nbytes)) - 1
    a, b = step
    if b is None:
        return ~sel(a, nbytes) & full
    return ~sel(a, nbytes) & full & sel(b, nbytes)


def delta_swap(x, d, m, nbits):
    full = (1 << nbits) - 1
    t = ((x >> d) ^ x) & m
    return x ^ t ^ ((t << d) & full)


def byte_swap(xb, d, m):
    """The delta swap for d a multiple of 8 (D = d / 8 bytes), on bytes, the way the Aiken code
    does it without shifts: with m' the mask from byte D on (m is zero on bytes [0, D)),
        t' = (x[0 .. len - D) xor x[D .. len)) and m'      (t, from byte D on)
        x  = (x xor (t' then D zero bytes)) xor (D zero bytes then t')."""
    D = d // 8
    n = len(xb)
    mb = m.to_bytes(n, "big")
    assert mb[:D] == bytes(D)
    tp = bytes((a ^ b) & c for a, b, c in zip(xb[:n - D], xb[D:], mb[D:]))
    y = bytes(a ^ b for a, b in zip(xb, tp + bytes(D)))
    return bytes(a ^ b for a, b in zip(y, bytes(D) + tp))


def to_wide(states, k):
    """Model: FIPS states (bytes) -> V (bytes), by the delta swaps."""
    w = 1 << k
    nb = 256 * w
    S = b"".join(states[i] + bytes(56) for i in reversed(range(w)))
    x = int.from_bytes(S, "big")
    for d, step in steps(k):
        x = delta_swap(x, d, mask(step, nb), 8 * nb)
    return x.to_bytes(nb, "big")[:200 * w]


def from_wide(v, k):
    w = 1 << k
    nb = 256 * w
    x = int.from_bytes(v + bytes(56 * w), "big")
    for d, step in reversed(steps(k)):
        x = delta_swap(x, d, mask(step, nb), 8 * nb)
    S = x.to_bytes(nb, "big")
    return [S[256 * (w - 1 - i):256 * (w - 1 - i) + 200] for i in range(w)]


def check(k):
    import random
    w = 1 << k
    nb = 256 * w
    for c in range(11 + k):
        assert sel(c, nb) == sum(1 << j for j in range(8 * nb) if j >> c & 1), c
    rng = random.Random(k)
    states = [bytes(rng.randrange(256) for _ in range(200)) for _ in range(w)]
    v = to_wide(states, k)
    want = 0
    for i, st in enumerate(states):
        for L in range(25):
            lane = int.from_bytes(st[8 * L:8 * L + 8], "little")
            for z in range(64):
                if lane >> z & 1:
                    want |= 1 << (64 * w * (24 - L) + w * z + i)
    assert v == want.to_bytes(200 * w, "big"), k
    assert from_wide(v, k) == states
    # the byte form of every whole-byte step agrees with the shift form
    x = int.from_bytes(bytes(rng.randrange(256) for _ in range(nb)), "big")
    for d, step in steps(k):
        if d % 8 == 0:
            m = mask(step, nb)
            want = delta_swap(x, d, m, 8 * nb).to_bytes(nb, "big")
            assert byte_swap(x.to_bytes(nb, "big"), d, m) == want, (k, step)
    return len(steps(k))


if __name__ == "__main__":
    for k in range(1, 6):
        n = check(k)
        whole = sum(1 for d, _ in steps(k) if d % 8 == 0)
        print(f"w = {1 << k}: {n} delta swaps each way, {whole} of them by whole bytes")
