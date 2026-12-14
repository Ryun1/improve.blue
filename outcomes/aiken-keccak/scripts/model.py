"""Plain Python model of Keccak-f[1600] (FIPS 202) and the SHA-3 sponge.

Used by gen_keccak.py (constants, test vectors) and checked by check_model.py
against Python's hashlib.
"""

M64 = (1 << 64) - 1


def round_constants():
    rcs, r = [], 1
    for _ in range(24):
        rc = 0
        for j in range(7):
            r = ((r << 1) ^ ((r >> 7) * 0x71)) % 256
            if r & 2:
                rc ^= 1 << ((1 << j) - 1)
        rcs.append(rc)
    return rcs


def rho_offsets():
    """RHO[x][y], FIPS 202 section 3.2.2."""
    r = [[0] * 5 for _ in range(5)]
    x, y = 1, 0
    for t in range(24):
        r[x][y] = ((t + 1) * (t + 2) // 2) % 64
        x, y = y, (2 * x + 3 * y) % 5
    return r


RC = round_constants()
RHO = rho_offsets()


def pi_source(X, Y):
    """B[X, Y] = A[x, y] with X = y, Y = 2x + 3y (mod 5): the source (x, y) of lane (X, Y)."""
    y = X
    x = ((Y - 3 * X) * 3) % 5          # 3 = 2^-1 mod 5
    assert (y, (2 * x + 3 * y) % 5) == (X, Y)
    return x, y


def rotl(v, r):
    return ((v << r) | (v >> (64 - r))) & M64 if r else v


def keccak_f(lanes):
    """lanes: 25 ints, index x + 5y."""
    a = list(lanes)
    for rc in RC:
        c = [a[x] ^ a[x + 5] ^ a[x + 10] ^ a[x + 15] ^ a[x + 20] for x in range(5)]
        d = [c[(x - 1) % 5] ^ rotl(c[(x + 1) % 5], 1) for x in range(5)]
        a = [a[i] ^ d[i % 5] for i in range(25)]
        b = [0] * 25
        for X in range(5):
            for Y in range(5):
                x, y = pi_source(X, Y)
                b[X + 5 * Y] = rotl(a[x + 5 * y], RHO[x][y])
        a = [b[i] ^ (~b[5 * (i // 5) + (i + 1) % 5] & M64 & b[5 * (i // 5) + (i + 2) % 5])
             for i in range(25)]
        a[0] ^= rc
    return a


def state_to_lanes(fips200):
    return [int.from_bytes(fips200[8 * i:8 * i + 8], "little") for i in range(25)]


def lanes_to_state(lanes):
    return b"".join(l.to_bytes(8, "little") for l in lanes)


def permute_state(fips200):
    return lanes_to_state(keccak_f(state_to_lanes(fips200)))


def sponge(msg, rate, domain, n):
    """Keccak[c](msg || domain bits, n bytes), rate in bytes, domain the padding byte
    (0x06 SHA-3, 0x1f SHAKE, 0x01 original Keccak)."""
    p = bytearray(msg) + bytes([domain])
    p += b"\x00" * (-len(p) % rate)
    p[-1] |= 0x80
    lanes = [0] * 25
    for off in range(0, len(p), rate):
        for i in range(rate // 8):
            lanes[i] ^= int.from_bytes(p[off + 8 * i:off + 8 * i + 8], "little")
        lanes = keccak_f(lanes)
    out = b""
    while True:
        out += lanes_to_state(lanes)[:rate]
        if len(out) >= n:
            return out[:n]
        lanes = keccak_f(lanes)
