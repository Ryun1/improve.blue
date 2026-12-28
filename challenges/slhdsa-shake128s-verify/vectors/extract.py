#!/usr/bin/env python3
"""Writes acvp-sigver.json from NIST's file: python3 -I extract.py UPSTREAM [OUT]

UPSTREAM is usnistgov/ACVP-Server's
gen-val/json-files/SLH-DSA-sigVer-FIPS205/internalProjection.json at the commit SOURCE.md
names. Nothing is fetched. SOURCE.md says what is kept.
"""
import hashlib
import json
import pathlib
import sys

PARAMETER_SET = "SLH-DSA-SHAKE-128s"
UPSTREAM_SHA256 = "fc63f0985992bad1e68d24a74b3eec2b82199b4a94b06ba7195b61c44ec092d0"
SIG_BYTES = 7856
MAX_MESSAGE_BYTES = 4096

raw = pathlib.Path(sys.argv[1]).read_bytes()
if hashlib.sha256(raw).hexdigest() != UPSTREAM_SHA256:
    sys.exit("not the pinned upstream file")
vectors = []
for group in json.loads(raw)["testGroups"]:
    if group["parameterSet"] != PARAMETER_SET or group.get("preHash") == "preHash":
        continue
    for t in group["tests"]:
        if len(t["signature"]) != 2 * SIG_BYTES or len(t["message"]) > 2 * MAX_MESSAGE_BYTES:
            continue
        vectors.append(
            {
                "tcId": t["tcId"],
                "interface": group["signatureInterface"],
                "pk": t["pk"].lower(),
                "message": t["message"].lower(),
                "context": t.get("context", "").lower(),
                "signature": t["signature"].lower(),
                "valid": t["testPassed"],
                "reason": t["reason"],
            }
        )
out = {
    "source": "usnistgov/ACVP-Server SLH-DSA-sigVer-FIPS205/internalProjection.json",
    "parameterSet": PARAMETER_SET,
    "vectors": vectors,
}
at = pathlib.Path(sys.argv[2]) if len(sys.argv) > 2 else pathlib.Path(__file__).with_name("acvp-sigver.json")
at.write_text(json.dumps(out, indent=1) + "\n")
print(len(vectors), sum(v["valid"] for v in vectors), hashlib.sha256(at.read_bytes()).hexdigest())
