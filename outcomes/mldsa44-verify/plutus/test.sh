#!/usr/bin/env bash
# Tests of the patched uplc, all through its command line:
#
#   test.sh PATCHED UNPATCHED     the two tools: `build.sh BIN WORK` and `build.sh --unpatched BIN WORK`
#
# 1. Every vector of CIP-0206 (../vectors) that is for this builtin. An evaluation ends in true, in
#    false, in a refusal by the builtin with its reason, or in anything else, such as a crash of the
#    tool: four different answers here, and the last is always a failure.
# 2. Flat: the builtin's tag is 106, and a script goes to flat and back unchanged.
# 3. The price: price.json's, for each cost model of the tool, and charged for a refusal too.
# 4. Long messages: genuine signatures over 1,000 and 65,536 bytes (long-messages.json), and Plutus's
#    limit, which 65,537 bytes are over.
# 5. The unpatched tool has the same cost models but for the new builtin's lines, which it does not
#    have. It gives the same answer and units for scripts without the new builtin, among them the
#    on-chain ML-DSA-44 verifier of ../../plutus-ml-dsa-44, and does not know the new one.
#
# Linux, or wherever the tools run. Needs python3.
set -euo pipefail
[ $# = 2 ] || {
    echo 'usage: test.sh PATCHED UNPATCHED' >&2
    exit 2
}
here=$(cd "$(dirname "$0")" && pwd)
exec python3 -I - "$here" "$1" "$2" <<'PY'
import collections, hashlib, json, pathlib, re, signal, subprocess, sys, tempfile

here, patched, unpatched = pathlib.Path(sys.argv[1]), *(str(pathlib.Path(t).resolve()) for t in sys.argv[2:])
work = tempfile.TemporaryDirectory(prefix="uplc-test.")
tmp = pathlib.Path(work.name)
vectors = json.loads((here / "../vectors/cip-0206.json").read_text(encoding="utf-8"))
price = json.loads((here / "price.json").read_text(encoding="utf-8"))
counts, failures = collections.Counter(), 0


def check(group, name, got, want):
    global failures
    counts[group] += 1
    if got != want:
        failures += 1
        print(f"FAIL {group}: {name}: got {got!r}, wanted {want!r}")


# What a script's evaluation came to. kind: "true", "false", "value" (any other result, in detail),
# "refused" (a builtin refused its arguments; detail names it and gives its reason) or "crash".
Answer = collections.namedtuple("Answer", "kind detail cpu mem", defaults=(None, None, None))
BUDGET = r"CPU budget: +(\d+)\nMemory budget: (\d+)\n"


def answer_of(status, out, err):
    value = re.fullmatch(r"(.*)\n" + BUDGET + r'""\n', out, re.S)  # "": no log, as it should be
    if status == 0 and value and not err:
        kind = {"(con bool True)": "true", "(con bool False)": "false"}.get(value[1], "value")
        return Answer(kind, value[1] if kind == "value" else None, int(value[2]), int(value[3]))
    refusal = re.fullmatch(BUDGET + r'(?:"(.*)"\n)?', out)
    who = re.fullmatch(
        r"An error has occurred:\nThe machine terminated because of an error, either from a built-in function"
        r" or from an explicit use of 'error'\.\nCaused by: (\w+)\n",
        err,
    )
    if status == 1 and refusal and who:
        return Answer("refused", f"{who[1]}: {refusal[3]}", int(refusal[1]), int(refusal[2]))
    return Answer("crash", f"exit {status}: {err[:200]}")


def run(tool, *args):
    env = {"LC_ALL": "C.UTF-8"}
    p = subprocess.run([tool, *map(str, args)], cwd=tmp, env=env, capture_output=True, timeout=600)
    return p.returncode, p.stdout.decode(), p.stderr.decode()


def evaluate(tool, script, *more):
    """script: a file, or the text of a program."""
    if isinstance(script, str):
        (tmp / "script.uplc").write_text(script, encoding="utf-8")
        script = tmp / "script.uplc"
    return answer_of(*run(tool, "evaluate", "-i", script, "--counting", "--trace-mode", "Logs", *more))


def call(key, message, signature, builtin="verifyMlDsaSignature"):
    args = "".join(f" (con bytestring #{x}) ]" for x in (key, message, signature))
    return f"(program 1.1.0 [ [ [ (builtin {builtin}){args})"


def refused(reason):
    return ("refused", f"verifyMlDsaSignature: ML-DSA-44 signature verification: {reason}")


def outcome(*args):
    return evaluate(patched, call(*args))[:2]


# 0. The four answers are told apart, before anything relies on it.
check("answers", "a tool that dies", answer_of(-signal.SIGSEGV, "", "").kind, "crash")
check("answers", "a tool that dies after its output", answer_of(139, '(con bool True)\nCPU budget: 1\nMemory budget: 1\n""\n', "").kind, "crash")
check("answers", "an input that is not there", evaluate(patched, tmp / "none.uplc").kind, "crash")
check("answers", "a Haskell exception", answer_of(1, "", "uplc: Prelude.undefined\n").kind, "crash")
check("answers", "a script that is not one", evaluate(patched, "(program").kind, "crash")
check("answers", "another builtin's refusal", evaluate(patched, call("72", "72", "92", "verifyEd25519Signature"))[:2],
      ("refused", "verifyEd25519Signature: Ed25519 signature verification: Invalid verification key."))

# 1. The vectors.
ours = [(f"verification[{i}] {v['description']}", v) for i, v in enumerate(vectors["verification"])
        if v["builtin"] == "verifyMlDsaSignature"]
others = len(vectors["verification"]) - len(ours)
genuine = ours[0][1]
key, message, signature = genuine["publicKey"], genuine["message"], genuine["signature"]
reasons = iter(("AlgorithmMismatch", "UnsupportedAlgorithm", "WrongKind"))
for name, v in ours:
    got = outcome(v["publicKey"], v["message"], v["signature"])
    if v["expected"] == "failure":
        check("vectors, malformed", name, got, refused(next(reasons)))
    elif v["publicKey"][2:6] == "0001":
        check("vectors, true or false", name, got, (str(v["expected"]).lower(), None))
    else:  # the CIP wants true or false; this prototype has ML-DSA-44 only
        check("vectors, ML-DSA-65 and -87, not supported and refused", name, got, refused("UnsupportedAlgorithm"))
header = ["BadVersion", "UnsupportedAlgorithm", "UnsupportedAlgorithm", "WrongKind"]
as_key, as_signature = ["BadLength"] * 2 + ["TooShort"] * 2, ["WrongKind"] * 2 + ["TooShort"] * 2
for i, (v, k, s) in enumerate(zip(vectors["rejection"], header + as_key, header + as_signature, strict=True)):
    check("vectors, malformed", f"rejection[{i}] as the key", outcome(v["object"], message, signature), refused(k))
    check("vectors, malformed", f"rejection[{i}] as the signature", outcome(key, message, v["object"]), refused(s))
objects = [v["object"] for v in vectors["encoding"]]
for i in range(0, len(objects), 2):
    want = ("true", None) if objects[i][2:6] == "0001" else refused("UnsupportedAlgorithm")
    check("vectors, encoding pairs", f"encoding[{i}] and [{i + 1}]", outcome(objects[i], message, objects[i + 1]), want)
want = {"vectors, true or false": 3, "vectors, malformed": 19, "vectors, encoding pairs": 4,
        "vectors, ML-DSA-65 and -87, not supported and refused": 7}
check("vectors, counted", "how many", {g: counts[g] for g in want}, want)

# The arguments' order, and an evaluation of the answer: true and false are the constants.
check("more", "key and signature swapped", outcome(signature, message, key), refused("WrongKind"))
chosen = f"[ [ [ (force (builtin ifThenElse)) {call(key, message, signature)[15:-1]} ] (con string \"yes\") ] (con string \"no\") ]"
check("more", "ifThenElse on the answer", evaluate(patched, f"(program 1.1.0 {chosen})")[:2], ("value", '(con string "yes")'))
# The builtin runs when it is applied, even if nothing uses its answer.
bad = call("02" + key[2:], message, signature)[15:-1]
check("more", "a malformed key whose answer is not used", evaluate(patched, f"(program 1.1.0 [ (lam x (con unit ())) {bad} ])")[:2],
      refused("BadVersion"))

# 2. Flat.
bare = "(program 1.1.0 (builtin verifyMlDsaSignature))"
(tmp / "bare.uplc").write_text(bare, encoding="utf-8")
check("flat", "to flat", run(patched, "convert", "-i", "bare.uplc", "-o", "bare.flat"), (0, "", ""))
bits = "".join(f"{b:08b}" for b in (tmp / "bare.flat").read_bytes()) if (tmp / "bare.flat").exists() else ""
# Three bytes of version, four bits that say "a builtin", seven of its tag.
check("flat", "the tag", (bits[24:28], int(bits[28:35] or "0", 2)), ("0111", 106))
check("flat", "and back", run(patched, "convert", "-i", "bare.flat", "--of", "textual"), (0, bare + "\n", ""))
(tmp / "call.uplc").write_text(call(key, message, signature), encoding="utf-8")
check("flat", "a call to flat", run(patched, "convert", "-i", "call.uplc", "-o", "call.flat"), (0, "", ""))
check("flat", "evaluated from flat", evaluate(patched, tmp / "call.flat"), evaluate(patched, call(key, message, signature)))

# 3. The price. The machine's own share: 100 to start and 16,000 for each of the script's seven steps
# (three applications, three constants, one builtin); in memory 100 to start and 100 a step.
VARIANTS = "ABCDEFG"
want = {"cpu-arguments-intercept": price["cpu_constant"], "cpu-arguments-slope": price["cpu_per_word"],
        "memory-arguments": price["memory"]}
models = {}
for variant in VARIANTS:
    models[variant] = json.loads(run(patched, "dump-cost-model", "-S", variant)[1])
    mine = {k: models[variant].pop(k) for k in list(models[variant]) if k.startswith("verifyMlDsaSignature-")}
    check("price", f"cost model {variant}", mine, {f"verifyMlDsaSignature-{k}": v for k, v in want.items()})
for size, words in ((0, 1), (1, 1), (8, 1), (9, 2), (32, 4), (1024, 128), (16384, 2048), (65536, 8192)):
    got = evaluate(patched, call(key, "33" * size, signature))
    cpu = 100 + 7 * 16000 + price["cpu_constant"] + price["cpu_per_word"] * words
    check("price", f"message of {size} bytes", got, Answer("false", None, cpu, 100 + 7 * 100 + price["memory"]))
true = evaluate(patched, call(key, message, signature))
# A failed evaluation reports the builtin's price, and not the steps that the machine had yet to book.
cpu = 100 + price["cpu_constant"] + price["cpu_per_word"] * ((len(message) // 2 + 7) // 8)
check("price", "a refusal", evaluate(patched, call("02" + key[2:], message, signature))[2:], (cpu, 100 + price["memory"]))

# 4. Long messages. 65,536 bytes is Plutus's limit on a builtin's message.
for case in json.loads((here / "long-messages.json").read_text(encoding="utf-8"))["cases"]:
    size = case["bytes"]
    long = hashlib.shake_256(b"outcomes/mldsa44-verify msg" + size.to_bytes(8, "little")).digest(size)
    check("long messages", f"{size} bytes", outcome(case["key"], long.hex(), case["signature"]), ("true", None))
    other = long[:-1] + bytes([long[-1] ^ 1])
    check("long messages", f"{size} bytes, the last bit flipped", outcome(case["key"], other.hex(), case["signature"]), ("false", None))
check("long messages", "how many", counts["long messages"], 4)
check("long messages", "65,537 bytes", outcome(key, "33" * 65537, signature), ("refused", "verifyMlDsaSignature: ByteString overflow"))

# 5. The unpatched tool. What is left in models is without the new builtin's lines.
for variant in VARIANTS:
    before = json.loads(run(unpatched, "dump-cost-model", "-S", variant)[1])
    differ = sorted(k for k in {*before, *models[variant]} if before.get(k) != models[variant].get(k))
    check("both tools", f"cost model {variant}: its lines, more than 300", len(before) > 300, True)
    check("both tools", f"cost model {variant}: the lines that differ", differ, [])
(tmp / "verifier.flat").write_bytes(bytes.fromhex((here / "../../plutus-ml-dsa-44/verifier/program.flat.hex").read_text().strip()))
for n, x in (("pk", key[8:]), ("msg", message), ("sig", signature[8:])):
    (tmp / f"{n}.uplc").write_text(f"(program 1.1.0 (con data (B #{x})))", encoding="utf-8")
made = run(unpatched, "apply", "verifier.flat", "pk.uplc", "msg.uplc", "sig.uplc", "-o", "on-chain.flat", "--of", "flat")
check("both tools", "the on-chain verifier, applied", made, (0, "", ""))
ed25519 = ("3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c", "72",  # RFC 8032, test 2
           "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da"
           "085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00")
scripts = {
    "the on-chain ML-DSA-44 verifier": (tmp / "on-chain.flat", "true"),
    "verifyEd25519Signature": (call(*ed25519, "verifyEd25519Signature"), "true"),
    "verifyEd25519Signature, another message": (call(ed25519[0], "73", ed25519[2], "verifyEd25519Signature"), "false"),
    "sha3_256 and blake2b_256": ("(program 1.1.0 [ [ (builtin appendByteString) [ (builtin sha3_256) (con bytestring #0011) ] ]"
                                 " [ (builtin blake2b_256) (con bytestring #) ] ])", "value"),
    "dropPolicies, tag 105": ("(program 1.1.0 [ (builtin valueData) [ [ (builtin dropPolicies) (con (list bytestring) [#aa]) ]"
                              " (con value [(#aa, [(#01, 5)]), (#bb, [(#02, 7)])]) ] ])", "value"),
}
for name, (script, kind) in scripts.items():
    for variant in "EG":
        before = evaluate(unpatched, script, "-S", variant)
        check("both tools", f"{name}, {variant}: the unpatched one", before.kind, kind)
        check("both tools", f"{name}, {variant}: the same", evaluate(patched, script, "-S", variant), before)
unknown = evaluate(unpatched, call(key, message, signature))
check("both tools", "the unpatched one does not know the builtin",
      (unknown.kind, "exit 1: " in unknown.detail if unknown.detail else None), ("crash", True))

for group, n in counts.items():
    print(f"{group}: {n} checks")
print(f"SLH-DSA vectors, for another builtin: {others} not run")
on_chain = evaluate(patched, tmp / "on-chain.flat", "-S", "E")
print(f"the first vector, steps and memory: {on_chain.cpu} and {on_chain.mem} on chain; {true.cpu} and {true.mem} by the builtin ({price['status']})")
print(f"test.sh: {failures} FAILED" if failures else "test.sh: all passed")
sys.exit(1 if failures else 0)
PY
