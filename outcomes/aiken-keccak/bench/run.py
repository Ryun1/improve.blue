"""Benchmarks lib/keccak.ak and lib/keccak/parallel.ak against the Keccak of the
plutus-ml-dsa-44 baseline (bench/lib/baseline_keccak.ak) and, where Plutus has one, the builtin.

    cd outcomes/aiken-keccak && python3 -B bench/run.py

Copies ../lib/keccak.ak and ../lib/keccak/parallel.ak into bench/lib, writes the cases as Aiken
tests (bench/lib/cases.ak; every case also checks its result against Python's hashlib), runs
`aiken check` and `aiken export`, and writes results/benchmarks.json and results/benchmarks.md.
Needs aiken v1.1.21 on PATH and Python 3.9+ (standard library only).
"""
import hashlib
import json
import pathlib
import random
import shutil
import subprocess
import sys

HERE = pathlib.Path(__file__).resolve().parent
PKG = HERE.parent
sys.path.insert(0, str(PKG / "scripts"))
from model import permute_state, sponge  # noqa: E402
from transpose import to_wide  # noqa: E402

PRICE_MEM = 0.0577        # lovelace per memory unit (mainnet, protocol version 11)
PRICE_CPU = 0.0000721     # lovelace per cpu step
TX_MEM = 16_500_000       # maxTxExecutionUnits
TX_CPU = 10_000_000_000


def msg(n):
    return bytes((7 * i + 3 * (i >> 8) + 1) % 256 for i in range(n))


def h(b):
    return '#"' + b.hex() + '"'


def lst(xs):
    return "[" + ", ".join(h(x) for x in xs) + "]"


def shake(alg, m, k):
    return (hashlib.shake_128 if alg == "shake128" else hashlib.shake_256)(m).digest(k)


# ---- single hashes: (id, description, {impl: expression}) --------------------------

def single_cases():
    out = []
    z = bytes(200)
    p1 = permute_state(z)
    p2 = permute_state(p1)
    zl = "[" + ", ".join(['#"0000000000000000"'] * 25) + "]"

    def lanes_be(state):
        return "[" + ", ".join(h(state[8 * i:8 * i + 8][::-1]) for i in range(25)) + "]"

    out.append(("perm_1", "Keccak-f[1600], 1 permutation", {
        "new": f"keccak.keccak_f1600(builtin.replicate_byte(200, 0)) == {h(p1)}",
        "baseline": f"baseline_keccak.keccak_f({zl}) == {lanes_be(p1)}",
    }))
    out.append(("perm_2", "Keccak-f[1600], 2 permutations", {
        "new": f"keccak.keccak_f1600(keccak.keccak_f1600(builtin.replicate_byte(200, 0))) == {h(p2)}",
        "baseline": f"baseline_keccak.keccak_f(baseline_keccak.keccak_f({zl})) == {lanes_be(p2)}",
    }))
    for (alg, n, k, why) in [
        ("shake128", 32, 32, ""),
        ("shake128", 34, 840, "ML-DSA RejNTTPoly: 5 blocks"),
        ("shake256", 32, 32, ""),
        ("shake256", 1312, 64, "ML-DSA tr = H(pk): 10 blocks"),
    ]:
        m, ref = msg(n), shake(alg, msg(n), k)
        out.append((f"{alg}_{n}_{k}", f"{alg.upper()}, {n} B message, {k} B output"
                    + (f" ({why})" if why else ""), {
                        "new": f"keccak.{alg}({h(m)}, {k}) == {h(ref)}",
                        "baseline": f"baseline_keccak.{alg}({h(m)}, {k}) == {h(ref)}",
                    }))
    m = msg(32)
    out.append(("sha3_256_32", "SHA3-256, 32 B message", {
        "new": f"keccak.sha3_256({h(m)}) == {h(hashlib.sha3_256(m).digest())}",
        "builtin": f"builtin.sha3_256({h(m)}) == {h(hashlib.sha3_256(m).digest())}",
    }))
    out.append(("keccak256_32", "Keccak-256 (Ethereum), 32 B message", {
        "new": f"keccak.sponge({h(m)}, 136, 0x01, 32) == {h(sponge(m, 136, 0x01, 32))}",
        "builtin": f"builtin.keccak_256({h(m)}) == {h(sponge(m, 136, 0x01, 32))}",
    }))
    m = msg(64)
    out.append(("sha3_512_64", "SHA3-512, 64 B message (no builtin)", {
        "new": f"keccak.sha3_512({h(m)}) == {h(hashlib.sha3_512(m).digest())}",
    }))
    return out


# ---- many hashes of one length: (id, description, count, alg, mlen, k, widths) ------

BATCHES = [
    ("expand_a_44", "ML-DSA-44 ExpandA: 16 × SHAKE128, 34 B → 840 B", 16, "shake128", 34, 840,
     [4, 8, 16]),
    ("sample_ntt_768", "ML-KEM-768 matrix: 9 × SHAKE128, 34 B → 504 B", 9, "shake128", 34, 504,
     [4, 8, 16]),
    ("slh_f_32", "SLH-DSA-SHAKE-128 F: 32 × SHAKE256, 48 B → 16 B", 32, "shake256", 48, 16,
     [8, 16, 32]),
    ("perm_16", "16 × Keccak-f[1600] on separate states", 16, "perm", 200, 200, [4, 8, 16]),
]


WIDTHS = [2, 4, 8, 16, 32]


def width_cases():
    """One and two bare permutations of the interleaved state at each width (zero states)."""
    p1 = permute_state(bytes(200))
    p2 = permute_state(p1)
    out = []
    for w in WIDTHS:
        k = w.bit_length() - 1
        for t, st in ((1, p1), (2, p2)):
            v = to_wide([st] * w, k)
            out.append((f"width_{w}_{t}", f"{t} permutation(s), width {w}", {
                f"x{w}": f"p.bench_permute_x{w}(builtin.replicate_byte({200 * w}, 0), {t}) == {h(v)}",
            }))
    return out


def batch_cases():
    rng = random.Random(44)
    out = []
    for (cid, desc, count, alg, mlen, k, widths) in BATCHES:
        msgs = [bytes(rng.randrange(256) for _ in range(mlen)) for _ in range(count)]
        if alg == "perm":
            ref = [permute_state(m) for m in msgs]
            impls = {"new": f"map_perm({lst(msgs)}) == {lst(ref)}"}
            for w in widths:
                parts = [f"p.keccak_f1600_x{w}({lst(msgs[i:i + w])})" for i in range(0, count, w)]
                impls[f"x{w}"] = f"{concat(parts)} == {lst(ref)}"
        else:
            ref = [shake(alg, m, k) for m in msgs]
            impls = {
                "baseline": f"map_base_{alg}({lst(msgs)}, {k}) == {lst(ref)}",
                "new": f"map_{alg}({lst(msgs)}, {k}) == {lst(ref)}",
            }
            for w in widths:
                parts = [f"p.{alg}_x{w}({lst(msgs[i:i + w])}, {k})" for i in range(0, count, w)]
                impls[f"x{w}"] = f"{concat(parts)} == {lst(ref)}"
        out.append((cid, desc, impls))
    return out


def concat(parts):
    t = parts[-1]
    for p in reversed(parts[:-1]):
        t = f"concat({p}, {t})"
    return t


PRELUDE = """//// Generated by bench/run.py: one test per (case, implementation).

use aiken/builtin
use baseline_keccak
use keccak
use keccak/parallel as p

fn concat(xs: List<ByteArray>, ys: List<ByteArray>) -> List<ByteArray> {
  when xs is {
    [] -> ys
    [x, ..rest] -> [x, ..concat(rest, ys)]
  }
}

fn map_perm(ms: List<ByteArray>) -> List<ByteArray> {
  when ms is {
    [] -> []
    [m, ..rest] -> [keccak.keccak_f1600(m), ..map_perm(rest)]
  }
}
"""
for _alg in ("shake128", "shake256"):
    PRELUDE += f"""
fn map_{_alg}(ms: List<ByteArray>, n: Int) -> List<ByteArray> {{
  when ms is {{
    [] -> []
    [m, ..rest] -> [keccak.{_alg}(m, n), ..map_{_alg}(rest, n)]
  }}
}}

fn map_base_{_alg}(ms: List<ByteArray>, n: Int) -> List<ByteArray> {{
  when ms is {{
    [] -> []
    [m, ..rest] -> [baseline_keccak.{_alg}(m, n), ..map_base_{_alg}(rest, n)]
  }}
}}
"""
PRELUDE += """
test control() {
  #"00" == #"00"
}
"""


def write_cases(groups):
    lines = [PRELUDE]
    for cases in groups:
        for cid, _, impls in cases:
            for impl, expr in impls.items():
                lines += [f"test {cid}__{impl}() {{", f"  {expr}", "}", ""]
    (HERE / "lib" / "cases.ak").write_text("\n".join(lines))


def aiken_check():
    r = subprocess.run(["aiken", "check"], cwd=HERE, capture_output=True, text=True)
    txt = r.stdout
    if "{" not in txt:
        raise SystemExit(f"aiken check failed (exit {r.returncode}):\n{r.stderr[-3000:]}")
    data = json.loads(txt[txt.index("{"):])
    units = {}
    for mod in data["modules"]:
        for t in mod["tests"]:
            if t["status"] != "pass":
                raise SystemExit(f"benchmark case failed: {t['title']}")
            units[t["title"]] = t["execution_units"]
    return units


def script_size(module, name):
    r = subprocess.run(["aiken", "export", "-m", module, "-n", name], cwd=HERE,
                       capture_output=True, text=True, check=True)
    return len(json.loads(r.stdout)["compiledCode"]) // 2


def fee(mem, cpu):
    return round(mem * PRICE_MEM + cpu * PRICE_CPU)


def rows_of(cases, units, ctl):
    rows = []
    for cid, desc, impls in cases:
        for impl in impls:
            u = units[f"{cid}__{impl}"]
            mem, cpu = u["mem"] - ctl["mem"], u["cpu"] - ctl["cpu"]
            rows.append({"case": cid, "description": desc, "impl": impl, "mem": mem, "cpu": cpu,
                         "fee_lovelace": fee(mem, cpu),
                         "share_of_tx_mem": mem / TX_MEM, "share_of_tx_cpu": cpu / TX_CPU})
    return rows


def main():
    (HERE / "lib" / "keccak").mkdir(parents=True, exist_ok=True)
    shutil.copyfile(PKG / "lib" / "keccak.ak", HERE / "lib" / "keccak.ak")
    # the copy gets one more function per width, to time the bare permutation of a width
    hook = "".join(
        f"\npub fn bench_permute_x{w}(v: ByteArray, times: Int) -> ByteArray {{\n"
        f"  kit_x{w}(fn(_w, permute, _t, _f) {{ repeat(permute, v, times) }})\n}}\n"
        for w in WIDTHS)
    hook += ("\nfn repeat(f: fn(ByteArray) -> ByteArray, v: ByteArray, times: Int) -> ByteArray {\n"
             "  if times == 0 {\n    v\n  } else {\n    repeat(f, f(v), times - 1)\n  }\n}\n")
    (HERE / "lib" / "keccak" / "parallel.ak").write_text(
        (PKG / "lib" / "keccak" / "parallel.ak").read_text() + hook)
    single, batch, widths = single_cases(), batch_cases(), width_cases()
    write_cases([single, batch, widths])
    units = aiken_check()
    ctl = units["control"]
    single_rows, batch_rows = rows_of(single, units, ctl), rows_of(batch, units, ctl)
    by = {(r["case"], r["impl"]): r for r in single_rows}
    for impl in ("new", "baseline"):
        a, b = by[("perm_1", impl)], by[("perm_2", impl)]
        mem, cpu = b["mem"] - a["mem"], b["cpu"] - a["cpu"]
        single_rows.insert(0, {"case": "perm_marginal", "impl": impl,
                               "description": "Keccak-f[1600], one more permutation (2 minus 1)",
                               "mem": mem, "cpu": cpu, "fee_lovelace": fee(mem, cpu),
                               "share_of_tx_mem": mem / TX_MEM, "share_of_tx_cpu": cpu / TX_CPU})
    width_rows = []
    wr = rows_of(widths, units, ctl)
    wby = {r["case"]: r for r in wr}
    scalar = next(r for r in single_rows if r["case"] == "perm_marginal" and r["impl"] == "new")
    for w in WIDTHS:
        a, b = wby[f"width_{w}_1"], wby[f"width_{w}_2"]
        mem, cpu = b["mem"] - a["mem"], b["cpu"] - a["cpu"]
        f = fee(mem, cpu)
        width_rows.append({"width": w, "mem": mem, "cpu": cpu, "fee_lovelace": f,
                           "fee_per_state": f / w, "kit_fee_lovelace": fee(a["mem"] - mem, a["cpu"] - cpu),
                           "vs_scalar_per_state": scalar["fee_lovelace"] / (f / w)})
    sizes = {
        "baseline_keccak.keccak_f": script_size("baseline_keccak", "keccak_f"),
        "baseline_keccak.shake128": script_size("baseline_keccak", "shake128"),
        "keccak.keccak_f1600": script_size("keccak", "keccak_f1600"),
        "keccak.shake128": script_size("keccak", "shake128"),
        "keccak.sha3_256": script_size("keccak", "sha3_256"),
    }
    for w in (4, 8, 16, 32):
        sizes[f"keccak/parallel.shake128_x{w}"] = script_size("keccak/parallel", f"shake128_x{w}")
    aiken_version = subprocess.run(["aiken", "--version"], capture_output=True, text=True).stdout.strip()
    result = {
        "aiken": aiken_version,
        "prices": {"mem": PRICE_MEM, "cpu": PRICE_CPU, "tx_mem": TX_MEM, "tx_cpu": TX_CPU},
        "note": "mem and cpu are the execution units `aiken check` reports, minus those of a "
                "constant test. They come from the Plutus V3 cost model, so they are exact and "
                "the same on every machine. Every case checks its output against Python's hashlib.",
        "single": single_rows,
        "batch": batch_rows,
        "widths": width_rows,
        "script_bytes": sizes,
    }
    out = PKG / "results"
    out.mkdir(exist_ok=True)
    (out / "benchmarks.json").write_text(json.dumps(result, indent=2) + "\n")
    (out / "benchmarks.md").write_text(markdown(result))
    print((out / "benchmarks.md").read_text())


IMPL_NAMES = {
    "baseline": "baseline (list of lanes)",
    "new": "`keccak` (one string)",
    "builtin": "Plutus builtin",
}


def impl_name(impl):
    if impl.startswith("x"):
        return f"`keccak/parallel`, {impl}"
    return IMPL_NAMES[impl]


def markdown(res):
    L = ["# Benchmarks", "",
         f"Generated by `bench/run.py` with `{res['aiken']}`. Costs are the execution units "
         "of the Plutus V3 cost model as Aiken's evaluator counts them, minus those of a "
         "constant test: exact, and the same on any machine. Fee is "
         "`mem × 0.0577 + cpu × 0.0000721` lovelace (mainnet prices); the last column is the "
         "share of one transaction's 16,500,000 memory units, the limit that binds first. "
         "Every case also checks its output against Python's hashlib.", "",
         "- **baseline**: the Keccak of the plutus-ml-dsa-44 baseline "
         "(`challenges/plutus-ml-dsa-44/baseline/src/lib/keccak.ak`, unchanged), the state "
         "a list of 25 lanes.",
         "- **`keccak`**: `lib/keccak.ak`, the state one 200-byte string.",
         "- **`keccak/parallel`, xW**: `lib/keccak/parallel.ak` at width W, W states "
         "bit-interleaved in one string; a batch larger than W is split into calls of W.", "",
         "## One hash", "",
         "| Case | Implementation | mem | cpu | fee (lovelace) | vs baseline | tx mem |",
         "| --- | --- | ---: | ---: | ---: | ---: | ---: |"]
    single = res["single"]
    base = {r["case"]: r for r in single if r["impl"] == "baseline"}
    for r in single:
        b = base.get(r["case"])
        ratio = f"{b['fee_lovelace'] / r['fee_lovelace']:.2f}×" if b and r["impl"] != "baseline" else ""
        L.append(f"| {r['description']} | {impl_name(r['impl'])} | {r['mem']:,} | {r['cpu']:,} | "
                 f"{r['fee_lovelace']:,} | {ratio} | {100 * r['share_of_tx_mem']:.1f}% |")
    L += ["", "## Many hashes of one length", "",
          "| Workload | Implementation | mem | cpu | fee (lovelace) | vs baseline | vs `keccak` | tx mem |",
          "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |"]
    batch = res["batch"]
    base = {r["case"]: r for r in batch if r["impl"] == "baseline"}
    new = {r["case"]: r for r in batch if r["impl"] == "new"}
    for r in batch:
        b, n = base.get(r["case"]), new[r["case"]]
        rb = f"{b['fee_lovelace'] / r['fee_lovelace']:.2f}×" if b and r["impl"] != "baseline" else ""
        rn = f"{n['fee_lovelace'] / r['fee_lovelace']:.2f}×" if r["impl"].startswith("x") else ""
        L.append(f"| {r['description']} | {impl_name(r['impl'])} | {r['mem']:,} | {r['cpu']:,} | "
                 f"{r['fee_lovelace']:,} | {rb} | {rn} | {100 * r['share_of_tx_mem']:.1f}% |")
    L += ["", "## One permutation per state, by width", "",
          "One more permutation of the interleaved state (two minus one, `keccak/parallel` "
          "internals), and what building a width's constants costs once per call. The scalar "
          f"permutation (one more, two minus one) is "
          f"{next(r for r in res['single'] if r['case'] == 'perm_marginal' and r['impl'] == 'new')['fee_lovelace']:,}"
          " lovelace.", "",
          "| Width | mem | cpu | fee (lovelace) | per state | vs `keccak` per state | constants, once per call |",
          "| ---: | ---: | ---: | ---: | ---: | ---: | ---: |"]
    for r in res["widths"]:
        L.append(f"| {r['width']} | {r['mem']:,} | {r['cpu']:,} | {r['fee_lovelace']:,} | "
                 f"{r['fee_per_state']:,.0f} | {r['vs_scalar_per_state']:.2f}× | {r['kit_fee_lovelace']:,} |")
    L += ["", "## Script size", "",
          "Bytes of one exported function with everything it calls (CBOR-wrapped flat, as "
          "`aiken export` writes it):", "", "| Function | bytes |", "| --- | ---: |"]
    for f, n in res["script_bytes"].items():
        L.append(f"| `{f}` | {n:,} |")
    return "\n".join(L) + "\n"


if __name__ == "__main__":
    main()
