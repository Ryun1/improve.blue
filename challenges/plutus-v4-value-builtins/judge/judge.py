#!/usr/bin/env python3
"""Judge for plutus-v4-value-builtins (verify and score).

Runs the reference (.bin/reference) and the candidate (.bin/candidate) on a
workload generated from CB_SEED: verify compares their digests and what each
result leaves unevaluated; score counts instructions with Valgrind's Callgrind
and guards that with paired wall-time blocks. The source policy is cb's.

Exit codes:
  0 = verify passed / score JSON emitted
  1 = candidate refused
  2 = infrastructure error (missing CB_SEED, missing binary/valgrind, ref error)

From Cerkoryn's scaffold for this challenge, Apache-2.0 (NOTICE).
"""
from __future__ import annotations

import functools
import json
import math
import os
import pathlib
import random
import re
import resource
import shutil
import statistics
import subprocess
import sys
import tempfile
from collections.abc import Callable
from typing import Any, NamedTuple

CHALLENGE_DIR = pathlib.Path(__file__).resolve().parent.parent
BIN_DIR = CHALLENGE_DIR / ".bin"
REF_BIN = BIN_DIR / "reference"
CAND_BIN = BIN_DIR / "candidate"

# Pinned constants matching PlutusCore.Value and PlutusCore.Arrays @ 3aa9fa5
MAX_KEY_LEN = 32
MIN_QTY = -(1 << 127)
MAX_QTY = (1 << 127) - 1
POLICY_FILTER_MAX_IDS = 256
VALUE_DATA_MAX_SIZE = 40_000
MAX_INDEX_COUNT = 1024

WALL_REPS = int(os.environ.get("CB_WALL_REPS", "600"))
CALLGRIND_REPS = int(os.environ.get("CB_CALLGRIND_REPS", "20"))
WALL_ATTEMPTS = 3
# The counted runs' allocation area, not the timed ones'. With GHC's own 4 MB a
# major garbage collection falls in the counted part on some seeds, by chance,
# and is worth many times the bar. The counted part starts after a collection
# and has none while it allocates less than this (the reference: about 30 MB).
COUNT_AREA = "-A256m"
# The largest file that a program may write; one that goes on is killed. What it
# writes to stderr goes to a file. A Callgrind report is under 1 MB.
MAX_FILE_BYTES = 64 << 20
# Seconds for one run of a binary.
VERIFY_TIMEOUT = 120
CALLGRIND_TIMEOUT = 300
WALL_TIMEOUT = 15

REPETITIONS = 20  # each has names and amounts of its own, and verify checks them all
PASSES = ("", " on Values by pack", " on Values by insertCoin")
BUILTINS_ALL = (
    "insertCoin",
    "unionValue",
    "unValueData",
    "scaleValue",
    "keepPolicies",
    "dropPolicies",
    "policies",
    "assetCount",
    "lookupCoin",
    "valueContains",
    "valueData",
    "multiIndexArray",
    "accessors",
)


class InfraError(RuntimeError):
    """The reference, the judge or the machine is at fault (maps to exit code 2)."""


class Refusal(RuntimeError):
    """The candidate is at fault (maps to exit code 1)."""


# ---------------------------------------------------------------------------
# Salted workload generation (wire format shared with harness/src/Workload.hs)
# ---------------------------------------------------------------------------

def _hex(b: bytes) -> str:
    return "_" if not b else b.hex()


def _enc_data(node: tuple) -> str:
    tag = node[0]
    if tag == "I":
        return f"I {node[1]}"
    if tag == "B":
        return f"B {_hex(node[1])}"
    if tag == "M":
        pairs = node[1]
        parts = [f"M {len(pairs)}"]
        for k, v in pairs:
            parts.append(_enc_data(k))
            parts.append(_enc_data(v))
        return " ".join(parts)
    if tag == "L":
        items = node[1]
        return " ".join([f"L {len(items)}"] + [_enc_data(x) for x in items])
    if tag == "C":
        ctag, items = node[1], node[2]
        return " ".join([f"C {ctag} {len(items)}"] + [_enc_data(x) for x in items])
    raise ValueError(f"unknown Data node: {node!r}")


def _canonical_data_from_map(nested: dict[bytes, dict[bytes, int]]) -> tuple:
    outer_pairs = []
    for cur in sorted(nested):
        inner = nested[cur]
        inner_pairs = [(("B", tok), ("I", inner[tok])) for tok in sorted(inner)]
        outer_pairs.append((("B", cur), ("M", inner_pairs)))
    return ("M", outer_pairs)


def _rand_bytes(rng: random.Random, length: int) -> bytes:
    return bytes(rng.getrandbits(8) for _ in range(length))


def _make_value_map(
    rng: random.Random,
    policies: list[bytes],
    tokens: list[bytes],
    n_pols: int,
    max_toks: int,
    allow_neg: bool = True,
) -> dict[bytes, dict[bytes, int]]:
    chosen_p = rng.sample(policies, min(n_pols, len(policies)))
    out: dict[bytes, dict[bytes, int]] = {}
    for p in chosen_p:
        nt = rng.randint(1, min(max_toks, len(tokens)))
        chosen_t = rng.sample(tokens, nt)
        inner: dict[bytes, int] = {}
        for t in chosen_t:
            mag = rng.randint(1, 10**12)
            sign = -1 if (allow_neg and rng.random() < 0.35) else 1
            inner[t] = sign * mag
        out[p] = inner
    return out


def _fmt_val(nested: dict[bytes, dict[bytes, int]]) -> str:
    entries = []
    for c in sorted(nested):
        for t in sorted(nested[c]):
            entries.append(f"{_hex(c)}:{_hex(t)}={nested[c][t]}")
    return "NONE" if not entries else ";".join(entries)


Content = dict[tuple[bytes, bytes], int]  # a Value: (currency, token) -> amount


class Program:
    """The operations of a workload, and what each result holds, worked out here.

    An operation takes results of earlier ones, written "@" and the place. So
    every Value of the scored run is made by an operation that is counted.
    `ask` refuses a question that was asked before: the same operation on the same
    contents. A stored answer would pay there for what no script does.
    """

    def __init__(self) -> None:
        self.datas: dict[int, tuple] = {}
        self.ops: list[tuple[str, tuple[Any, ...]]] = []
        self.contents: dict[str, Content] = {}
        self._asked: set[tuple[Any, ...]] = set()

    def _result(self, kind: str, args: tuple[Any, ...]) -> Content | None:
        """What a result holds, or None if it is no Value."""
        of = self.contents
        if kind == "insertCoin":
            v, c, t, q = args
            out = {**of[v], (c, t): q}
        elif kind == "unionValue":
            out = dict(of[args[0]])
            for key, q in of[args[1]].items():
                out[key] = out.get(key, 0) + q
        elif kind == "scaleValue":
            out = {key: q * args[0] for key, q in of[args[1]].items()}
        elif kind in ("keepPolicies", "dropPolicies"):
            named = {*args[1]}
            out = {key: q for key, q in of[args[0]].items() if (key[0] in named) == (kind == "keepPolicies")}
        else:
            return None
        return {key: q for key, q in out.items() if q}

    def ask(self, kind: str, *args: Any) -> str | None:
        """Adds the operation, and gives its result's name; None if it was asked."""
        operands = [frozenset(self.contents[a].items()) if isinstance(a, str) else a for a in args]
        if kind == "unionValue":  # either way round
            operands = [frozenset(operands)]
        elif kind in ("keepPolicies", "dropPolicies"):  # in any order
            operands[1] = frozenset(operands[1])
        question = (kind, *(tuple(a) if isinstance(a, list) else a for a in operands))
        if question in self._asked:
            return None
        self._asked.add(question)
        self.ops.append((kind, args))
        name = f"@{len(self.ops) - 1}"
        content = self._result(kind, args)
        if content is not None:
            self.contents[name] = content
        return name

    def decode(self, nested: dict[bytes, dict[bytes, int]]) -> str:
        """unValueData of a Value's Data. It answers valueData of the Value too."""
        did = len(self.datas) + 1
        self.datas[did] = _canonical_data_from_map(nested)
        content = {(c, t): q for c, inner in nested.items() for t, q in inner.items()}
        name = self.ask("unValueData", did)
        self.contents[name] = content
        self._asked.add(("valueData", frozenset(content.items())))
        return name

    def policies(self, name: str) -> list[bytes]:
        return sorted({c for c, _ in self.contents[name]})


# The entries of a Value, from and to. The i-th operation of a kind takes one of
# TAKEN[i]: every seed has the same sizes, so that its count is much the same.
SMALL, MEDIUM, LARGE = (1, 24), (25, 110), (111, 420)
TAKEN = (MEDIUM, SMALL, LARGE, MEDIUM, SMALL, LARGE, SMALL, MEDIUM, LARGE, SMALL, MEDIUM)
LONG_LIST = 100  # ids; the builtins accept 256
# Scaling leaves an amount alone that is over this: a script's fit in 64 bits.
MAX_SCALED = 1 << 58


def generate_workload(seed: int, include_adversarial: bool) -> dict[str, Any]:
    """Generate deterministic salted definitions and operations from CB_SEED."""
    rng = random.Random(seed ^ 0x5634_5641_4C55_45)

    # Policy pool: empty (lovelace) + salted 28-byte currency symbols
    policies = [b""] + [_rand_bytes(rng, 28) for _ in range(79)]
    tokens = [b""] + [_rand_bytes(rng, rng.randint(1, 32)) for _ in range(39)]
    vals: dict[int, dict[bytes, dict[bytes, int]]] = {}
    arrs = {aid: [_rand_bytes(rng, 16) for _ in range(256)] for aid in range(1, 5)}
    prog = Program()
    ask, contents = prog.ask, prog.contents

    # --- 1. unValueData: the 17 Values that all others come from ---
    def wallet(n_pols: int, max_toks: int, allow_neg: bool = True) -> str:
        return prog.decode(_make_value_map(rng, policies, tokens, n_pols, max_toks, allow_neg))

    def utxo(n_pols: int) -> str:
        # Lovelace, alone under the empty policy, and nothing negative (CIP-0168 "A Note on Lovelace").
        nested = _make_value_map(rng, policies[1:], tokens, n_pols, 4, allow_neg=False)
        return prog.decode({**nested, b"": {b"": rng.randint(1_500_000, 50_000_000)}})

    small = [wallet(4, 4) for _ in range(4)]
    medium = [wallet(16, 6) for _ in range(4)]
    large = wallet(48, 8)
    positive = [wallet(12, 5, allow_neg=False) for _ in range(2)]
    utxos = [utxo(n) for n in (4, 12, 24, 48)]
    # Two Values of 128 policies with two tokens each, whose sum has 256.
    grid_policies = [_rand_bytes(rng, 28) for _ in range(256)]
    halves = [
        prog.decode(
            {
                c: {t: rng.randint(1, 10**12) * (-1 if (i + j) % 5 == 0 else 1) for j, t in enumerate(rng.sample(tokens, 2))}
                for i, c in enumerate(half)
            }
        )
        for half in (grid_policies[:128], grid_policies[128:])
    ]

    # --- 2. The same shape with 256, 32 and 8 policies, and sums of UTxOs ---
    grid = {128: halves[0], 256: ask("unionValue", *halves)}
    for m, n in ((128, 32), (32, 8)):
        grid[n] = ask("keepPolicies", grid[m], rng.sample(grid_policies[:n], n))
    parts = [(utxos[0], utxos[1]), (utxos[2], positive[0]), (utxos[3], positive[1]), (positive[0], positive[1])]
    sums = [ask("unionValue", a, b) for a, b in parts]

    # A long list for each filter, as the Plutus benchmarks price them (Benchmarks/Values.hs, keepDropArgs):
    # keepPolicies with repeats after the hits, dropPolicies with ids that the Value does not have before them.
    hits = rng.sample(grid_policies, LONG_LIST * 3 // 4)
    ask("keepPolicies", grid[256], hits + rng.sample(hits, LONG_LIST - len(hits)))
    misses = [_rand_bytes(rng, 28) for _ in range(LONG_LIST // 2)]
    ask("dropPolicies", grid[256], misses + rng.sample(grid_policies, LONG_LIST - len(misses)))

    # Values that later operations take, the latest ones last.
    pool = [*small, *medium, large, *positive, *utxos, grid[32], grid[128], *sums]

    def draw(i: int, attempt: int, fits: Callable[[Content], bool] = bool) -> str:
        """One of the pool, of the size for `i`, half the time a late one. After
        some attempts it may have any size."""
        low, high = TAKEN[i % len(TAKEN)]
        fitting = [n for n in pool if fits(contents[n])]
        sized = [n for n in fitting if attempt < 50 and low <= len(contents[n]) <= high] or fitting
        return rng.choice(sized[-8:] if rng.random() < 0.5 else sized)

    def ask_all(fixed: list[tuple[Any, ...]], drawn: list[Callable[[int], tuple[Any, ...]]]) -> None:
        """Asks the fixed questions, and then the drawn ones, in any order. Each of
        those is drawn until it is a new one."""
        rng.shuffle(fixed)
        rng.shuffle(drawn)
        for question in [lambda _, q=q: q for q in fixed] + drawn:
            name = next(filter(None, (ask(*question(attempt)) for attempt in range(1000))), None)
            if name is None:
                raise InfraError("the workload has no new question to ask")
            if name in contents and 1 <= len(contents[name]) <= LARGE[1]:
                pool.append(name)

    def an_entry(name: str) -> tuple[bytes, bytes]:
        return rng.choice(sorted(contents[name]))

    # --- 3. Operations that make Values, in any order, so that they form chains ---
    def insert(i: int) -> Callable[[int], tuple[Any, ...]]:
        def question(attempt: int) -> tuple[Any, ...]:
            v = draw(i, attempt)
            c, t = an_entry(v)
            q = rng.randint(1, 10**12)
            if i % 6 == 0:  # delete
                return "insertCoin", v, c, t, 0
            if i % 6 == 1:  # the other sign
                return "insertCoin", v, c, t, -q if contents[v][c, t] > 0 else q
            if i % 6 == 2:  # a policy that is there
                return "insertCoin", v, c, rng.choice(tokens), q
            return "insertCoin", v, rng.choice(policies), rng.choice(tokens), 0 if i == 3 else q if i % 3 else -q

        return question

    def union(i: int) -> Callable[[int], tuple[Any, ...]]:
        return lambda attempt: ("unionValue", draw(i, attempt), draw(3 * i + 1, attempt))

    def scale(i: int) -> Callable[[int], tuple[Any, ...]]:
        def question(attempt: int) -> tuple[Any, ...]:
            v = draw(i, attempt, lambda content: 0 < max(map(abs, content.values()), default=0) <= MAX_SCALED)
            return "scaleValue", 0 if i == 0 else rng.randint(1, 17) * (-1) ** i, v

        return question

    def filtered(kind: str, i: int) -> Callable[[int], tuple[Any, ...]]:
        def question(attempt: int) -> tuple[Any, ...]:
            v = draw(i, attempt)
            known = prog.policies(v)
            some = [rng.choice(known if rng.random() < 0.3 else policies) for _ in range(rng.randint(1, 12))]
            return kind, v, some

        return question

    # Four policies of 8, 32, 128 and 256: O(p log m).
    four = [*rng.sample(grid_policies[:8], 3), _rand_bytes(rng, 28)]
    fixed: list[tuple[Any, ...]] = [(kind, v, four) for kind in ("keepPolicies", "dropPolicies") for v in grid.values()]
    # Lovelace (CIP-0168), and one policy of a protocol beside it.
    fixed += [("dropPolicies", v, [b""]) for v in utxos]
    for v in (utxos[0], utxos[3]):
        fixed.append(("keepPolicies", v, [b"", prog.policies(v)[1]]))
        fixed += [("insertCoin", v, b"", b"", q) for q in (0, 2_500_000)]
    fixed.append(("insertCoin", grid[256], *an_entry(grid[256]), 99))
    drawn = [insert(i) for i in range(23)] + [union(i) for i in range(15)] + [scale(i) for i in range(16)]
    drawn += [filtered(kind, i) for kind in ("keepPolicies", "dropPolicies") for i in range(4)]
    ask_all(fixed, drawn)

    # --- 4. Operations that read Values, in any order ---
    def positives(content: Content) -> bool:
        return bool(content) and min(content.values()) > 0

    def lookup(i: int) -> Callable[[int], tuple[Any, ...]]:
        def question(attempt: int) -> tuple[Any, ...]:
            v = draw(i, attempt)
            c, t = an_entry(v) if i % 2 else (rng.choice(policies), rng.choice(tokens))
            return "lookupCoin", v, c, t

        return question

    fixed = [("accessors", v) for v in grid.values()]
    fixed.append(("lookupCoin", grid[256], *an_entry(grid[256])))
    fixed += [("lookupCoin", v, b"", b"") for v in utxos]
    fixed += [("valueContains", whole, part) for whole, (part, _) in zip(sums, parts, strict=True)]
    # 4 to 64 places of an array, and scattered lists of more (GHC.Compact variable-stride gaps, matching
    # upstream Benchmarks/Arrays.hs Note [Scattered index lists] cache-adversarial workload).
    arrays = [("multiIndexArray", i % 4 + 1, rng.randint(4, 64)) for i in range(12)]
    arrays += [("multiIndexArrayScattered", aid, 32 << aid) for aid in arrs]
    fixed += [(kind, aid, [rng.randrange(256) for _ in range(count)]) for kind, aid, count in arrays]
    drawn = [
        lambda n, k=kind, i=i: (k, draw(i, n))
        for kind, count in (("policies", 8), ("assetCount", 8), ("valueData", 8), ("accessors", 4))
        for i in range(count)
    ]
    drawn += [lookup(i) for i in range(11)]
    drawn += [lambda n, i=i: ("valueContains", draw(i, n, positives), draw(i + 1, n, positives)) for i in range(4)]
    ask_all(fixed, drawn)

    datas, ops, n_scored = prog.datas, prog.ops, len(prog.ops)
    # What the names of each repetition after the first are made with.
    names = [bytes(rng.sample(range(256), 256)) for _ in range(REPETITIONS - 1)]
    if include_adversarial:
        # --- Bookkeeping chains: guaranteed BOTH passing (drops only neg policy) AND failing (neg remains) ---
        for i, v in enumerate((positive[0], positive[1], utxos[1])):  # non-negative base
            p_neg = policies[50 + i]  # distinct policy guaranteed not to leave other negatives
            t_tok = tokens[1 + i]
            # Passing chain: insert neg into p_neg, drop p_neg -> 0 negatives -> valueContains succeeds!
            ops.append(("chainNegFilter", (v, p_neg, t_tok, -42, p_neg)))
            # Failing chain: insert neg into p_neg, drop a different policy -> neg remains -> valueContains fails!
            ops.append(("chainNegFilter", (v, p_neg, t_tok, -42, policies[60 + i])))

        # --- Explicit empty-list vs singleton-empty-bytestring encoding check (Seed 81 regression) ---
        nine = medium[0]
        ops.append(("keepPolicies", (nine, [])))
        ops.append(("keepPolicies", (nine, [b""])))
        ops.append(("dropPolicies", (nine, [])))
        ops.append(("dropPolicies", (nine, [b""])))

        # --- Signed 128-bit & key-length boundaries ---
        p1, t1 = policies[1], tokens[1]
        bad_key_33 = _rand_bytes(rng, MAX_KEY_LEN + 1)
        vals[0] = {}
        ops.append(("insertCoin", (0, p1, t1, MIN_QTY)))
        ops.append(("insertCoin", (0, p1, t1, MAX_QTY)))
        ops.append(("insertCoin", (0, p1, t1, MAX_QTY + 1)))     # overflow reject
        ops.append(("insertCoin", (0, p1, t1, MIN_QTY - 1)))     # underflow reject
        ops.append(("insertCoin", (0, bad_key_33, t1, 5)))       # >32B currency reject
        ops.append(("insertCoin", (0, p1, bad_key_33, 5)))       # >32B token reject
        ops.append(("lookupCoin", (small[0], bad_key_33, t1)))          # lookup >32B -> 0

        # Boundary Values for overflow & cancellation
        vals[100] = {p1: {t1: MAX_QTY}}
        vals[101] = {p1: {t1: 1}}
        vals[102] = {p1: {t1: MIN_QTY}}
        vals[103] = {p1: {t1: -MAX_QTY}}
        ops.append(("unionValue", (100, 101)))                   # overflow reject
        ops.append(("unionValue", (100, 103)))                   # exact cancel -> empty
        ops.append(("scaleValue", (-1, 102)))                    # -1 * (-2^127) overflow reject
        ops.append(("scaleValue", (2, 100)))                     # 2 * maxBound overflow reject

        # valueContains rejects negative values
        vals[104] = {p1: {t1: -1}}
        ops.append(("valueContains", (104, 0)))                  # reject (first neg)
        ops.append(("valueContains", (positive[0], 104)))                 # reject (second neg)

        # valueDataMaxSize = 40_000 (accepted) vs 40_001 (rejected)
        ops.append(("valueDataBoundary", (VALUE_DATA_MAX_SIZE,)))
        ops.append(("valueDataBoundary", (VALUE_DATA_MAX_SIZE + 1,)))

        # policyFilterMaxIds = 256 (accepted) vs 257 (rejected, incl. duplicates & >32B)
        p256 = [p1] * (POLICY_FILTER_MAX_IDS - 1) + [bad_key_33]
        p257 = [p1] * POLICY_FILTER_MAX_IDS + [bad_key_33]
        ops.append(("keepPolicies", (nine, p256)))
        ops.append(("keepPolicies", (nine, p257)))                  # reject (>256)
        ops.append(("dropPolicies", (nine, p256)))
        ops.append(("dropPolicies", (nine, p257)))                  # reject (>256)

        # multiIndexArray boundaries: 1024 ok, 1025 reject, -1, len, empty, and > Int64 bounds
        ops.append(("multiIndexArray", (1, [0] * MAX_INDEX_COUNT)))
        ops.append(("multiIndexArray", (1, [0] * (MAX_INDEX_COUNT + 1))))
        ops.append(("multiIndexArray", (1, [-1])))
        ops.append(("multiIndexArray", (1, [len(arrs[1])])))
        ops.append(("multiIndexArray", (1, [1 << 64])))           # beyond Int64 (fromInteger wrap trap!)
        ops.append(("multiIndexArray", (1, [-(1 << 64)])))       # beyond -Int64
        ops.append(("multiIndexArray", (1, [])))

        # Non-canonical unValueData mutants (MUST all be rejected!)
        k_lo, k_hi = b"\x01" * 28, b"\x02" * 28
        t_lo, t_hi = b"\x01", b"\x02"
        mutants = [
            # unsorted currencies
            ("M", [(("B", k_hi), ("M", [(("B", t_lo), ("I", 1))])),
                   (("B", k_lo), ("M", [(("B", t_lo), ("I", 2))]))]),
            # duplicate currencies
            ("M", [(("B", k_lo), ("M", [(("B", t_lo), ("I", 1))])),
                   (("B", k_lo), ("M", [(("B", t_hi), ("I", 2))]))]),
            # unsorted tokens
            ("M", [(("B", k_lo), ("M", [(("B", t_hi), ("I", 1)), (("B", t_lo), ("I", 2))]))]),
            # duplicate tokens
            ("M", [(("B", k_lo), ("M", [(("B", t_lo), ("I", 1)), (("B", t_lo), ("I", 2))]))]),
            # empty inner map
            ("M", [(("B", k_lo), ("M", []))]),
            # zero quantity
            ("M", [(("B", k_lo), ("M", [(("B", t_lo), ("I", 0))]))]),
            # out-of-bounds quantity
            ("M", [(("B", k_lo), ("M", [(("B", t_lo), ("I", MAX_QTY + 1))]))]),
            # >32B currency key
            ("M", [(("B", bad_key_33), ("M", [(("B", t_lo), ("I", 1))]))]),
            # non-Map outer constructor
            ("L", []),
            # non-B currency key
            ("M", [(("I", 7), ("M", [(("B", t_lo), ("I", 1))]))]),
            # non-I quantity
            ("M", [(("B", k_lo), ("M", [(("B", t_lo), ("B", b"\x01"))]))]),
        ]
        for idx, mnode in enumerate(mutants, start=200):
            datas[idx] = mnode
            ops.append(("unValueData", (idx,)))

    return {"vals": vals, "datas": datas, "arrs": arrs, "ops": ops, "n_scored": n_scored, "names": names}


def write_workload_file(wl: dict[str, Any], path: pathlib.Path) -> None:
    lines: list[str] = ["# Generated by judge/judge.py"]
    lines += [f"NAMES {names.hex()}" for names in wl["names"]]
    for vid in sorted(wl["vals"]):
        lines.append(f"DEFVAL {vid} {_fmt_val(wl['vals'][vid])}")
    for did in sorted(wl["datas"]):
        lines.append(f"DEFDATA {did} {_enc_data(wl['datas'][did])}")
    for aid in sorted(wl["arrs"]):
        arr = wl["arrs"][aid]
        spec = "NONE" if not arr else ",".join(_hex(x) for x in arr)
        lines.append(f"DEFARR {aid} {spec}")
    for i, (kind, args) in enumerate(wl["ops"]):
        if i == wl["n_scored"]:
            lines.append("ONCE")
        if kind == "insertCoin":
            vid, c, t, q = args
            lines.append(f"OP insertCoin {vid} {_hex(c)} {_hex(t)} {q}")
        elif kind == "unionValue":
            lines.append(f"OP unionValue {args[0]} {args[1]}")
        elif kind == "unValueData":
            lines.append(f"OP unValueData {args[0]}")
        elif kind == "scaleValue":
            lines.append(f"OP scaleValue {args[0]} {args[1]}")
        elif kind in ("keepPolicies", "dropPolicies"):
            vid, ps = args
            spec = "NONE" if not ps else ",".join(_hex(p) for p in ps)
            lines.append(f"OP {kind} {vid} {spec}")
        elif kind in ("policies", "assetCount", "valueData", "accessors"):
            lines.append(f"OP {kind} {args[0]}")
        elif kind == "valueDataBoundary":
            lines.append(f"OP valueDataBoundary {args[0]}")
        elif kind == "lookupCoin":
            vid, c, t = args
            lines.append(f"OP lookupCoin {vid} {_hex(c)} {_hex(t)}")
        elif kind == "valueContains":
            lines.append(f"OP valueContains {args[0]} {args[1]}")
        elif kind in ("multiIndexArray", "multiIndexArrayScattered"):
            aid, idxs = args
            spec = "NONE" if not idxs else ",".join(str(x) for x in idxs)
            lines.append(f"OP {kind} {aid} {spec}")
        elif kind == "chainNegFilter":
            vid, c, t, q, p = args
            lines.append(f"OP chainNegFilter {vid} {_hex(c)} {_hex(t)} {q} {_hex(p)}")
        else:
            raise ValueError(f"unknown op kind: {kind}")
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


# ---------------------------------------------------------------------------
# Subprocess runners (real Haskell binaries + Callgrind)
# ---------------------------------------------------------------------------

def _fault(is_ref: bool) -> type[RuntimeError]:
    """What to raise when a binary misbehaves."""
    return InfraError if is_ref else Refusal


def _run(cmd: list[str], exe: pathlib.Path, timeout: int, is_ref: bool) -> str:
    """The stdout of `cmd`, which runs `exe` (itself, or under valgrind) and has
    succeeded. Its stderr is for people: a candidate can write there, so nothing
    is decided by it, and only its end is read."""
    what = exe.name if cmd[0] == str(exe) else f"{exe.name} under {cmd[0]}"
    with tempfile.TemporaryFile() as err:
        try:
            proc = subprocess.run(
                cmd, stdout=subprocess.PIPE, stderr=err, text=True, errors="replace", timeout=timeout
            )
        except subprocess.TimeoutExpired:
            raise _fault(is_ref)(f"{what}: over {timeout} s") from None
        if proc.returncode != 0:
            err.seek(max(0, err.seek(0, os.SEEK_END) - 300))
            end = err.read().decode(errors="replace")
            raise _fault(is_ref)(f"{what} exited {proc.returncode}: {end}")
    return proc.stdout


def _run_bin_lines(exe: pathlib.Path, subcmd: str, wl_path: pathlib.Path, *, is_ref: bool = False) -> list[str]:
    return _run([str(exe), subcmd, str(wl_path)], exe, VERIFY_TIMEOUT, is_ref).splitlines()


def _parse_nf(line: str) -> tuple[int, int] | None:
    m = re.fullmatch(r"nf (\d+) (\d+)", line)
    return (int(m.group(1)), int(m.group(2))) if m else None


def _callgrind_ir(
    exe: pathlib.Path, wl_path: pathlib.Path, reps: int, twice: str | None = None, *, is_ref: bool = False
) -> int:
    """The instructions of a whole run of the harness, with every operation of the
    builtin `twice` run two times."""
    with tempfile.NamedTemporaryFile(suffix=".cg") as report:
        cmd = ["valgrind", "--tool=callgrind", f"--callgrind-out-file={report.name}"]
        cmd += [str(exe), "bench", str(wl_path), str(reps)]
        if twice:
            cmd.append(twice)
        cmd += ["+RTS", COUNT_AREA, "-RTS"]
        _run(cmd, exe, CALLGRIND_TIMEOUT, is_ref)
        m = re.search(rb"^(?:summary|totals):\s+(\d+)", pathlib.Path(report.name).read_bytes(), re.M)
    if not m:
        raise _fault(is_ref)(f"callgrind reported no total for {exe.name}")
    return int(m.group(1))


def _rts_figure(exe: pathlib.Path, wl_path: pathlib.Path, reps: int, name: str, *, is_ref: bool = False) -> int:
    """One figure of GHC's own statistics for a run with the counted runs' setting.
    GHC writes them to a file of the judge's, which no code of a candidate knows."""
    with tempfile.NamedTemporaryFile(suffix=".rts") as stats:
        rts = ["+RTS", COUNT_AREA, f"-t{stats.name}", "--machine-readable", "-RTS"]
        _run([str(exe), "bench", str(wl_path), str(reps), *rts], exe, WALL_TIMEOUT, is_ref)
        text = pathlib.Path(stats.name).read_text(encoding="utf-8", errors="replace")
    m = re.search(rf'\("{re.escape(name)}", "(\d+)"\)', text)
    if not m:
        raise _fault(is_ref)(f"{exe.name} reported no {name!r}, for what it allocates: {text[-100:]!r}")
    return int(m.group(1))


class Cost(NamedTuple):
    """What the operations cost both programs."""

    reference: int
    candidate: int


def _cost(what: str, measure: Callable[..., int]) -> Cost:
    """`measure(exe, reps, is_ref=)`, without what a run costs that does no operation.

    Such a run starts the program and reads the workload into plain data, and no
    code of a candidate runs in it. Nothing else is taken off. So whatever a
    candidate does for its operations is paid for, in whichever of them it is done.
    """
    spent = []
    for role, exe, is_ref in (("reference", REF_BIN, True), ("candidate", CAND_BIN, False)):
        spent.append(measure(exe, CALLGRIND_REPS, is_ref=is_ref) - measure(exe, 0, is_ref=is_ref))
        if spent[-1] <= 0:
            raise _fault(is_ref)(f"the operations cost the {role} no {what}: {spent[-1]}")
    return Cost(*spent)


def _wall_seconds(exe: pathlib.Path, wl_path: pathlib.Path, reps: int, *, is_ref: bool = False) -> float:
    out = _run([str(exe), "time", str(wl_path), str(reps)], exe, WALL_TIMEOUT, is_ref)
    try:
        seconds = float(out)
    except ValueError:
        seconds = math.nan
    if not 0 < seconds < math.inf:
        raise _fault(is_ref)(f"{exe.name} printed no time: {out[-100:]!r}")
    return seconds


# ---------------------------------------------------------------------------
# Statistical paired BCCB/CBBC wall-time guard (exact provably.fast v3 math)
# ---------------------------------------------------------------------------

def rel_mad(xs: list[float]) -> float:
    m = statistics.median(xs)
    if m <= 0:
        return float("inf")
    return statistics.median(abs(x - m) for x in xs) / m


def run_paired_wall_guard(
    measure_once: Callable[[bool], float],
    blocks: int,
    max_dispersion: float,
    max_attempts: int = WALL_ATTEMPTS,
) -> dict[str, Any]:
    """Run mirrored BCCB/CBBC paired wall-time blocks.

    Retries only unstable measurements (dispersion > max_dispersion). The first
    stable measurement decides pass vs regressed so a regression cannot be
    retried away.
    """
    measure_once(True)
    measure_once(False)

    stable = False
    wall_speedup = 0.0
    mad_c = float("inf")
    mad_b = float("inf")
    cross = float("inf")
    attempts = 0

    for attempt in range(1, max_attempts + 1):
        attempts = attempt
        all_b: list[float] = []
        all_c: list[float] = []
        ratios: list[float] = []
        for k in range(blocks):
            order = (
                [False, True, True, False]
                if k % 4 in (0, 3)
                else [True, False, False, True]
            )
            b_blk: list[float] = []
            c_blk: list[float] = []
            for is_cand in order:
                t = measure_once(is_cand)
                (c_blk if is_cand else b_blk).append(t)
            ratios.append(statistics.median(c_blk) / statistics.median(b_blk))
            all_b.extend(b_blk)
            all_c.extend(c_blk)
        g = statistics.geometric_mean(ratios)
        cross = max(abs(r / g - 1.0) for r in ratios)
        mad_c = rel_mad(all_c)
        mad_b = rel_mad(all_b)
        wall_speedup = 1.0 / g
        stable = mad_c <= max_dispersion and mad_b <= max_dispersion and cross <= max_dispersion
        if stable:
            break

    if not stable:
        guard = "unstable"
    elif wall_speedup < 1.0 - max_dispersion:
        guard = "regressed"
    else:
        guard = "pass"

    return {
        "wall_speedup": round(wall_speedup, 4),
        "wall_rel_mad_candidate": round(mad_c, 4),
        "wall_rel_mad_reference": round(mad_b, 4),
        "wall_cross_block": round(cross, 4),
        "wall_attempts": attempts,
        "guard": guard,
    }


# ---------------------------------------------------------------------------
# Public verify / score commands
# ---------------------------------------------------------------------------

def verify(seed: int) -> dict[str, Any]:
    wl = generate_workload(seed, include_adversarial=True)

    if not (REF_BIN.is_file() and os.access(REF_BIN, os.X_OK)):
        raise InfraError(f"missing reference binary at {REF_BIN} (run ./setup.sh)")
    if not (CAND_BIN.is_file() and os.access(CAND_BIN, os.X_OK)):
        raise InfraError(f"missing candidate binary at {CAND_BIN} (run ./build.sh)")
    with tempfile.TemporaryDirectory(prefix="pv4-verify-") as td:
        wl_path = pathlib.Path(td) / "verify.wl"
        write_workload_file(wl, wl_path)
        ref_dig = _run_bin_lines(REF_BIN, "digest", wl_path, is_ref=True)
        cand_dig = _run_bin_lines(CAND_BIN, "digest", wl_path, is_ref=False)
        return _compare_verify_outputs(wl, ref_dig, cand_dig, wl_path)


def _names_of_lines(wl: dict[str, Any]) -> list[str]:
    """What each line of digest and nf is about. The harness goes through all
    operations three times: as in the score, and once for each way to make their
    Values from the entries. Then it goes through the scored ones as each other
    repetition has them."""
    names = [f"{kind}{how}" for how in PASSES for kind, _ in wl["ops"]]
    scored = [kind for kind, _ in wl["ops"][: wl["n_scored"]]]
    return names + [f"{kind} in repetition {n}" for n in range(2, REPETITIONS + 1) for kind in scored]


def _other_answers(wl: dict[str, Any], ref_dig: list[str], cand_dig: list[str]) -> str | None:
    """What is wrong with the candidate's answers, if anything is."""
    names = _names_of_lines(wl)
    if len(ref_dig) != len(names):
        raise InfraError(f"reference emitted {len(ref_dig)} digest lines for {len(names)} ops")
    ref_bad = [(i, names[i], r) for i, r in enumerate(ref_dig) if r.startswith("inv-fail") or r == "exc"]
    if ref_bad:
        raise InfraError(f"reference invariant/exception failure: {ref_bad[:3]}")
    if len(cand_dig) != len(names):
        return f"candidate emitted {len(cand_dig)} digest lines for {len(names)} ops"
    others = [(i, names[i], r, c) for i, (r, c) in enumerate(zip(ref_dig, cand_dig, strict=True)) if r != c]
    if not others:
        return None
    sample = ", ".join(f"#{i} {k} ref={r[:24]!r} cand={c[:24]!r}" for i, k, r, c in others[:4])
    return f"the candidate has {len(others)}/{len(names)} digest/invariant mismatches; first: {sample}"


def _compare_verify_outputs(
    wl: dict[str, Any],
    ref_dig: list[str],
    cand_dig: list[str],
    wl_path: pathlib.Path,
) -> dict[str, Any]:
    why_not = _other_answers(wl, ref_dig, cand_dig)
    if why_not:
        return {"ok": False, "detail": why_not}

    # HeapWalk check (nf) over all successful ops
    names = _names_of_lines(wl)
    ok_indices = [i for i, r in enumerate(ref_dig) if r.startswith("ok ")]
    ref_nf_all = _run_bin_lines(REF_BIN, "nf", wl_path, is_ref=True)
    cand_nf_all = _run_bin_lines(CAND_BIN, "nf", wl_path, is_ref=False)

    if len(ref_nf_all) != len(names):
        raise InfraError(f"reference emitted {len(ref_nf_all)} nf lines for {len(names)} ops")
    if len(cand_nf_all) != len(names):
        return {
            "ok": False,
            "detail": f"candidate emitted {len(cand_nf_all)} nf lines for {len(names)} ops",
        }

    lazy = []
    for i in ok_indices:
        rn = _parse_nf(ref_nf_all[i])
        cn = _parse_nf(cand_nf_all[i])
        if rn is None:
            raise InfraError(f"reference nf unparseable at #{i}: {ref_nf_all[i]!r}")
        if cn is None or cn[0] > rn[0] or cn[1] > rn[1]:
            lazy.append((i, names[i], ref_nf_all[i], cand_nf_all[i]))

    if lazy:
        sample = ", ".join(
            f"#{i} {k} ref={r!r} cand={c!r}" for i, k, r, c in lazy[:4]
        )
        return {
            "ok": False,
            "detail": f"{len(lazy)}/{len(ok_indices)} ops left excess thunks/functions after rnf; first: {sample}",
        }

    n_err = sum(1 for r in ref_dig if r == "err")
    return {
        "ok": True,
        "detail": (
            f"all {len(wl['ops'])} ops matched in all three passes, and the {wl['n_scored']} "
            f"scored ones in all {REPETITIONS} repetitions ({len(ok_indices)} ok + {n_err} expected "
            f"rejections), invariants and HeapWalk clean"
        ),
    }


def score(seed: int) -> dict[str, Any]:
    blocks = int(os.environ.get("CB_PERF_BLOCKS", "4"))
    max_disp = float(os.environ.get("CB_PERF_MAX_DISPERSION", "0.08"))
    wl = generate_workload(seed, include_adversarial=False)

    if not shutil.which("valgrind"):
        raise InfraError("valgrind not found on PATH (required for Callgrind scoring)")
    if not (REF_BIN.is_file() and os.access(REF_BIN, os.X_OK)):
        raise InfraError(f"missing reference binary at {REF_BIN} (run ./setup.sh)")
    if not (CAND_BIN.is_file() and os.access(CAND_BIN, os.X_OK)):
        raise InfraError(f"missing candidate binary at {CAND_BIN} (run ./build.sh)")

    with tempfile.TemporaryDirectory(prefix="pv4-score-") as td:
        wl_path = pathlib.Path(td) / "score.wl"
        write_workload_file(wl, wl_path)
        # The answers of every repetition, from the file that is counted.
        ref, cand = (_run_bin_lines(exe, "digest", wl_path, is_ref=is_ref) for exe, is_ref in ((REF_BIN, True), (CAND_BIN, False)))
        why_not = _other_answers(wl, ref, cand)
        if why_not:
            raise Refusal(why_not)

        def instructions(exe: pathlib.Path, reps: int, twice: str | None = None, *, is_ref: bool) -> int:
            return _callgrind_ir(exe, wl_path, reps, twice, is_ref=is_ref)

        def allocation(exe: pathlib.Path, reps: int, *, is_ref: bool) -> int:
            return _rts_figure(exe, wl_path, reps, "bytes allocated", is_ref=is_ref)

        ir, allocated = _cost("instructions", instructions), _cost("bytes allocated", allocation)

        per_builtin: dict[str, dict[str, Any]] = {}
        if os.environ.get("CB_PER_BUILTIN") == "1":
            for b in BUILTINS_ALL:
                with_more = _cost("instructions", functools.partial(instructions, twice=b))
                one = Cost(*(more - once for more, once in zip(with_more, ir, strict=True)))
                if min(one) > 0:
                    per_builtin[b] = {
                        "reference_ir": one.reference,
                        "candidate_ir": one.candidate,
                        "speedup": round(one.reference / one.candidate, 4),
                    }

        wall_info = run_paired_wall_guard(
            lambda is_cand: _wall_seconds(
                CAND_BIN if is_cand else REF_BIN, wl_path, WALL_REPS, is_ref=not is_cand
            ),
            blocks=blocks,
            max_dispersion=max_disp,
        )

    return {
        "metrics": {
            "speedup": round(ir.reference / ir.candidate, 6),
            "instructions": ir.candidate,
            "reference_instructions": ir.reference,
            "allocated": allocated.candidate,
            "reference_allocated": allocated.reference,
            **wall_info,
            "n_ops": len(wl["ops"]),
            "per_builtin": per_builtin,
        }
    }


def _failed(cmd: str, detail: str, *, infra: bool) -> int:
    """Prints the JSON that cb reads and returns the exit code."""
    out: dict[str, Any] = {"ok": False, "detail": detail} if cmd == "verify" else {"error": detail}
    if infra:
        out["infra"] = True
        # cb's reason for a score without a verdict is stderr's last lines.
        print("judge.py:", " ".join(detail.split()), file=sys.stderr)
    print(json.dumps(out))
    return 2 if infra else 1


def main(argv: list[str]) -> int:
    if len(argv) != 2 or argv[1] not in ("verify", "score"):
        return _failed("verify", "usage: judge.py (verify|score)", infra=True)
    cmd = argv[1]
    seed_str = os.environ.get("CB_SEED")
    if seed_str is None:
        return _failed(cmd, "CB_SEED environment variable is required", infra=True)
    try:
        seed = int(seed_str)
    except ValueError:
        return _failed(cmd, f"invalid CB_SEED: {seed_str!r}", infra=True)

    _, hard = resource.getrlimit(resource.RLIMIT_FSIZE)  # the programs inherit the limit
    limit = MAX_FILE_BYTES if hard == resource.RLIM_INFINITY else min(MAX_FILE_BYTES, hard)
    resource.setrlimit(resource.RLIMIT_FSIZE, (limit, hard))
    try:
        res = verify(seed) if cmd == "verify" else score(seed)
    except Refusal as exc:
        return _failed(cmd, str(exc)[-400:], infra=False)
    except Exception as exc:  # InfraError, and whatever else goes wrong in the judge
        return _failed(cmd, f"infra: {exc or repr(exc)}"[-400:], infra=True)
    print(json.dumps(res))
    return 0 if cmd == "score" or res["ok"] else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
