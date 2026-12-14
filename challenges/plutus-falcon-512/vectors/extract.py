"""The official Falcon-512 vectors (see SOURCE.md): re-wraps known-answer vectors 0 and 1 of the round-3
falcon512-KAT.rsp to the 666-byte padded signature, and writes official.json.

usage:
  python3 -I extract.py <falcon512-KAT.rsp>
      KAT/falcon512-KAT.rsp of the round-3 package falcon-round3.zip (URL and sha256 in SOURCE.md).
      Checks the file's pinned sha256, parses vectors 0 and 1 and rewrites official.json, which comes
      out byte-identical to the committed file.
The file's sm is the NIST API's signed message (specification 3.11.6):
  siglen (2 bytes, big-endian) || r (40) || msg || 0x29 || comp(s2),  siglen = 1 + len(comp(s2)),
and the padded form this challenge takes (3.11.3) is
  0x39 || r (40) || comp(s2) || zero bytes up to 666.
Any failed check exits 1 with a message. Standard library only."""
import hashlib, json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "official.json")
KAT_PIN = "dd75c946fdedef4ec46a2bee7e10c65c9126f1a839b9ced6921fd45f7354b5cd"
PACKAGE = "falcon-round3.zip (https://falcon-sign.info/falcon-round3.zip) KAT/falcon512-KAT.rsp"
PK_LEN, SIG_LEN, NONCE_LEN = 897, 666, 40
COMP_LEN = SIG_LEN - 1 - NONCE_LEN  # 625
USED = (0, 1)


def fail(msg):
    sys.stderr.write("extract.py: %s\n" % msg)
    sys.exit(1)


def check(cond, msg):
    if not cond:
        fail(msg)


def parse(text):
    """The .rsp records in order: 'key = value' lines, a record starting at each 'count'."""
    recs, cur = [], {}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        k, v = [x.strip() for x in line.split("=", 1)]
        if k == "count" and cur:
            recs.append(cur)
            cur = {}
        cur[k] = v
    if cur:
        recs.append(cur)
    return recs


def rewrap(r):
    """(pk, msg, sig) of one record, the signature re-wrapped to the padded form."""
    n = r["count"]
    pk, msg, sm = bytes.fromhex(r["pk"]), bytes.fromhex(r["msg"]), bytes.fromhex(r["sm"])
    mlen, smlen = int(r["mlen"]), int(r["smlen"])
    check(len(pk) == PK_LEN and pk[0] == 0x09, "count %s: key is not 897 bytes with header 0x09" % n)
    check(len(msg) == mlen and len(sm) == smlen, "count %s: mlen or smlen does not match" % n)
    siglen = (sm[0] << 8) | sm[1]
    nonce = sm[2:2 + NONCE_LEN]
    check(sm[2 + NONCE_LEN:2 + NONCE_LEN + mlen] == msg, "count %s: sm does not hold msg after r" % n)
    tail = sm[2 + NONCE_LEN + mlen:]
    check(len(tail) == siglen and tail[0] == 0x29, "count %s: the signature is not 0x29 || comp(s2), siglen long" % n)
    comp = tail[1:]
    check(len(comp) <= COMP_LEN, "count %s: comp(s2) is %d bytes, over 625" % (n, len(comp)))
    sig = bytes([0x39]) + nonce + comp + bytes(COMP_LEN - len(comp))
    check(len(sig) == SIG_LEN, "count %s: the padded signature is not 666 bytes" % n)
    return pk, msg, sig


def main(argv):
    if len(argv) != 2:
        sys.stderr.write(__doc__ + "\n")
        return 2
    with open(argv[1], "rb") as f:
        raw = f.read()
    got = hashlib.sha256(raw).hexdigest()
    check(got == KAT_PIN, "%s has sha256 %s, not the pinned %s" % (argv[1], got, KAT_PIN))
    recs = parse(raw.decode("ascii"))
    check([r["count"] for r in recs] == [str(i) for i in range(100)], "expected records count = 0..99")
    vectors = []
    for i in USED:
        pk, msg, sig = rewrap(recs[i])
        vectors.append({"name": "kat%d" % i, "source": "%s count = %d, re-wrapped" % (PACKAGE, i),
                        "pk": pk.hex(), "msg": msg.hex(), "sig": sig.hex(), "valid": True})
    with open(OUT, "w", encoding="ascii", newline="\n") as f:
        json.dump({"vectors": vectors}, f, indent=1)
        f.write("\n")
    with open(OUT, "rb") as f:
        print("extract.py: wrote %d vectors to %s, sha256 %s" % (len(vectors), OUT, hashlib.sha256(f.read()).hexdigest()))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
