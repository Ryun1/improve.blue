"""Independent Falcon-512 verifier written from the round-3 specification v1.2 (falcon.pdf, 2020-10-01).
Standard library only. Original Falcon: HashToPoint over r || msg, the 666-byte padded signature.

Where the pseudo-code and the round-3 reference C code differ, it follows the reference code (the
challenge's contract):
  - Alg 16 Verify, Alg 18 Decompress, Alg 3 HashToPoint, 3.11.3 / 3.11.4 encodings;
  - codec.c comp_decode: a magnitude over 2,047 is rejected (Alg 18 has no such check), and so is
    running out of bits inside a value (Alg 18 leaves it undefined);
  - codec.c modq_decode: a key value >= q is rejected (3.11.4 only says values are in 0..q-1);
  - Extra/c falcon.c falcon_verify_finish: key header 0x09, signature header 0x39, padded length 666,
    padding bits zero.

Interface: verify(pk, msg, sig, lax=()) -> (bool, info). lax is a set of relaxations, each turning one
check off, used to show that a trap class isolates one check (the mutant verifiers):
  key_range    key values >= q accepted and reduced mod q
  neg_zero     a zero with its sign bit set accepted (as 0)
  padding      bits after the last value (its byte's unused bits and the padding bytes) not checked
  magnitude    no |s2_i| <= 2047 check
  norm32       squared norm summed mod 2^32
  bound_plus1  accept norm <= bound + 1
  bound_lt     accept norm < bound (a stricter, wrong comparison)
  header       key and signature header bytes not checked
  eof          running out of bits inside a unary part ends the value (as if its 1 were there)

usage:
  python3 -I falcon_ref.py --check cases.jsonl|- [--lax a,b]
      cases.jsonl (or - for stdin): the kit's `cases --raw` document {"cases": [{"id", ...}]}, or one
      {"name", "pk", "msg", "sig", "expect"} per line (hex). Prints one JSON line per case
      ({name, ref, expect}) and a summary ({summary, n, mismatches, lax}); exit 1 when a case disagrees
      with its "expect" (never with --lax: that shows which cases a broken verifier would accept).
  python3 -I falcon_ref.py --matrix cases.jsonl|-
      For each lax switch alone, the cases it answers wrongly (one line per switch).
  python3 -I falcon_ref.py --stats cases.jsonl|-
      Per case: the verdict, the squared norm, the bits compressed s2 uses, the HashToPoint draws,
      squeeze blocks and rejections."""
import hashlib, json, sys

N, Q, BOUND = 512, 12289, 34034726
PK_LEN, SIG_LEN, COMP_LEN = 897, 666, 625
H2P_LIMIT = 61445  # floor(2^16 / q) * q
SWITCHES = ["key_range", "neg_zero", "padding", "magnitude", "norm32", "bound_plus1", "bound_lt", "header", "eof"]


def bits_of(b):
    return [(x >> (7 - i)) & 1 for x in b for i in range(8)]


def decode_pk(pk, lax):
    if len(pk) != PK_LEN:
        return None
    if 'header' not in lax and pk[0] != 0x09:
        return None
    v = int.from_bytes(pk[1:], 'big')  # 7168 bits = 512 x 14, no padding
    h = []
    for i in range(N):
        x = (v >> (14 * (N - 1 - i))) & 0x3FFF
        if x >= Q:
            if 'key_range' not in lax:
                return None
            x %= Q
        h.append(x)
    return h


def decompress(body, lax):
    if len(body) != COMP_LEN:
        return None
    bs = bits_of(body)
    p, s = 0, []
    for _ in range(N):
        if p + 8 > len(bs):
            return None
        sign = bs[p]
        low = int(''.join(map(str, bs[p + 1:p + 8])), 2)
        p += 8
        k = 0
        while True:
            if p >= len(bs):
                if 'eof' in lax:
                    break
                return None
            b = bs[p]
            p += 1
            if b == 1:
                break
            k += 1
            if 'magnitude' not in lax and low + 128 * k > 2047:
                return None
        m = low + 128 * k
        if m == 0 and sign == 1 and 'neg_zero' not in lax:
            return None
        s.append(-m if sign else m)
    if 'padding' not in lax and any(bs[p:]):
        return None
    return s, p


def hash_to_point(nonce, msg):
    x = hashlib.shake_256(nonce + msg)
    need = 1200
    while True:
        out = x.digest(need)
        c, i, draws = [], 0, 0
        while len(c) < N and i + 2 <= len(out):
            t = (out[i] << 8) | out[i + 1]
            i += 2
            draws += 1
            if t < H2P_LIMIT:
                c.append(t % Q)
        if len(c) == N:
            return c, draws
        need *= 2


def mul(a, b):
    """a*b mod (x^512+1, q) via Kronecker substitution (48-bit slots)."""
    W = 48
    A = sum(x % Q << (W * i) for i, x in enumerate(a))
    B = sum(x % Q << (W * i) for i, x in enumerate(b))
    C = A * B
    mask = (1 << W) - 1
    co = [(C >> (W * i)) & mask for i in range(2 * N)]
    return [(co[i] - co[i + N]) % Q for i in range(N)]


def centre(x):
    x %= Q
    return x - Q if x > Q // 2 else x


def verify(pk, msg, sig, lax=()):
    lax = set(lax)
    if len(sig) != SIG_LEN:
        return False, None
    if 'header' not in lax and sig[0] != 0x39:
        return False, None
    h = decode_pk(pk, lax)
    if h is None:
        return False, None
    d = decompress(sig[41:], lax)
    if d is None:
        return False, None
    s2, nbits = d
    c, draws = hash_to_point(sig[1:41], msg)
    s2h = mul(s2, h)
    s1 = [centre(c[i] - s2h[i]) for i in range(N)]
    norm = sum(x * x for x in s1) + sum(x * x for x in s2)
    n = norm % (1 << 32) if 'norm32' in lax else norm
    if 'bound_lt' in lax:
        ok = n < BOUND
    elif 'bound_plus1' in lax:
        ok = n <= BOUND + 1
    else:
        ok = n <= BOUND
    info = {"norm": norm, "s2_bits": nbits, "draws": draws, "blocks": -(-2 * draws // 136),
            "rejections": draws - N}
    return ok, info


def _cases(path):
    """FILE or - for stdin: the kit's `cases --raw` document {"cases": [{"id", "pk", "msg", "sig",
    "expect"}, ...]}, or one {"name", ...} per line."""
    text = sys.stdin.read() if path == "-" else open(path).read()
    try:
        doc = json.loads(text)
    except ValueError:
        doc = None
    if isinstance(doc, dict) and "cases" in doc:
        return [dict(c, name=c.get("id", c.get("name"))) for c in doc["cases"]]
    return [json.loads(line) for line in text.splitlines() if line.strip()]


def _bytes(c):
    return tuple(bytes.fromhex(c[k]) for k in ("pk", "msg", "sig"))


def _agrees(ok, exp):
    # The kit writes "false|error" for cases a verifier may refuse either way; the reference answers
    # False there, which that allows.
    return (("true" if ok else "false") in exp.split("|")) if isinstance(exp, str) else ok == exp


def check(path, lax):
    n = bad = 0
    for c in _cases(path):
        ok = verify(*_bytes(c), lax=lax)[0]
        exp = c.get("expect")
        n += 1
        bad += exp is not None and not _agrees(ok, exp)
        print(json.dumps({"name": c["name"], "ref": ok, "expect": exp}))
    print(json.dumps({"summary": True, "n": n, "mismatches": bad, "lax": list(lax)}))
    return 1 if bad and not lax else 0


def matrix(path):
    cases = [(c["name"], _bytes(c), c.get("expect")) for c in _cases(path)]
    for sw in SWITCHES:
        wrong = [n for n, b, e in cases if not _agrees(verify(*b, lax=[sw])[0], e)]
        print(f"{sw:12} wrong={len(wrong):3} {wrong}")
    return 0


def stats(path):
    for c in _cases(path):
        ok, info = verify(*_bytes(c))
        print(json.dumps({"name": c["name"], "ok": ok, **(info or {})}))
    return 0


def main(argv):
    lax = ()
    if "--lax" in argv:
        i = argv.index("--lax")
        if i + 1 >= len(argv) or argv[i + 1].startswith("--"):
            sys.stderr.write("falcon_ref.py: --lax needs a value (%s)\n" % ",".join(SWITCHES) + __doc__ + "\n")
            return 2
        lax = tuple(argv[i + 1].split(","))
        unknown = set(lax) - set(SWITCHES)
        if unknown:
            sys.stderr.write("falcon_ref.py: unknown --lax value %s\n" % ",".join(sorted(unknown)))
            return 2
    for flag, fn in (("--check", lambda p: check(p, lax)), ("--matrix", matrix), ("--stats", stats)):
        if flag in argv:
            i = argv.index(flag)
            if i + 1 >= len(argv):
                sys.stderr.write("falcon_ref.py: %s needs a file (or -)\n" % flag)
                return 2
            return fn(argv[i + 1])
    sys.stderr.write(__doc__ + "\n")
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
