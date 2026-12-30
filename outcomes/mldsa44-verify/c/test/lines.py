#!/usr/bin/env python3
"""Turns the published test vectors into the lines test_verify.c reads.

    python3 -I lines.py cip FILE         CIP-0206's test-vectors.json
    python3 -I lines.py official FILE    a challenge's {"vectors": [...]} file

A line is: name, 1 (valid) or 0 (not), public key, message ("-" when it is empty) and signature, the
last three in hex. From the CIP's file come the ML-DSA-44 cases whose answer is true or false: there
must be exactly three. The rest need a parser of the CIP's headers or another scheme, which the C
library does not have; how many were left out is said on stderr.
"""
import json
import sys

PK, SIG = 1312, 2420


def line(name, valid, pk, msg, sig):
    for part in (pk, msg, sig):
        bytes.fromhex(part)
    if len(pk) != 2 * PK or len(sig) != 2 * SIG:
        sys.exit(f"lines.py: {name}: not an ML-DSA-44 key and signature")
    print(name, int(valid), pk.lower(), msg.lower() or "-", sig.lower())


def cip(doc):
    taken = 0
    for i, v in enumerate(doc["verification"]):
        pk, sig, want = v["publicKey"], v["signature"], v["expected"]
        # Version 1, identifier 0x0001 (ML-DSA-44), kind 1 (public key) or 2 (signature).
        if pk[:8] != "01000101" or sig[:8] != "01000102" or not isinstance(want, bool):
            continue
        line(f"cip0206.verification[{i}]", want, pk[8:], v["message"], sig[8:])
        taken += 1
    if taken != 3:
        sys.exit(f"lines.py: {taken} ML-DSA-44 verification vectors in the CIP's file, not 3")
    rest = sum(len(doc[k]) for k in ("encoding", "verification", "rejection")) - taken
    print(f"CIP-0206: {taken} vectors for the C library; {rest} others need the CIP's headers or"
          " another scheme and are not run here", file=sys.stderr)


def official(doc):
    for v in doc["vectors"]:
        line(v["name"], v["valid"], v["pk"], v["msg"], v["sig"])


if len(sys.argv) != 3 or sys.argv[1] not in ("cip", "official"):
    sys.exit("usage: lines.py cip|official FILE")
with open(sys.argv[2], encoding="utf-8") as f:
    {"cip": cip, "official": official}[sys.argv[1]](json.load(f))
