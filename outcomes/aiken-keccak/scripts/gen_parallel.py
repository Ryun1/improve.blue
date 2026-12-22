"""Writes ../lib/keccak/parallel.ak: Keccak-f[1600], SHAKE and the sponge on w states at once
(w = 2, 4, 8, 16, 32), bit-interleaved.

    python3 -B scripts/gen_parallel.py && aiken fmt

Edit this generator, not the generated file. The layouts and the transposition are described
(and checked against a model) in transpose.py.
"""
import pathlib

from model import RC, RHO, pi_source
from transpose import steps

OUT = pathlib.Path(__file__).resolve().parent.parent / "lib" / "keccak" / "parallel.ak"
WIDTHS = [2, 4, 8, 16, 32]
RC_BITS = [0, 1, 3, 7, 15, 31, 63]          # the only bits a round constant can have


def cat(a, b):
    return f"builtin.append_bytearray({a}, {b})"


def balanced(terms):
    while len(terms) > 1:
        nxt = [cat(terms[i], terms[i + 1]) for i in range(0, len(terms) - 1, 2)]
        if len(terms) % 2:
            nxt.append(terms[-1])
        terms = nxt
    return terms[0]


def kit(w):
    k = w.bit_length() - 1
    LB = 8 * w            # bytes per lane
    SB = 256 * w          # bytes of w separate states (200 bytes and 56 zero bytes each)
    VB = 200 * w          # bytes of the interleaved state
    # A rotation of the whole state by whole bytes is cheaper as a slice of the state appended
    # to itself once the state is long (w >= 4): s, u and b are doubled; c only from w = 8,
    # where its rotations by 65 w and w bits are whole bytes too.
    doubled = {"ss", "uu", "bb"} if w >= 4 else set()
    if w >= 8:
        doubled.add("cc")
    sliced = bool(doubled)

    def rot(x, xx, bits):
        """x rotated left by `bits`; xx is x appended to itself, if it is in `doubled`."""
        if xx in doubled and bits % 8 == 0:
            return f"builtin.slice_bytearray({(bits // 8) % VB}, {VB}, {xx})"
        return f"builtin.rotate_bytearray({x}, {bits})"

    L = []
    a = L.append
    a(f"/// The width-{w} kit: builds the constants of the round and of the transposition")
    a("/// once, and passes the closures that use them to `k`.")
    a(f"fn kit_x{w}(k: fn(Int, Perm, Perm, Perm) -> result) -> result {{")
    a(f"  // bit 0 of a lane of all {w} states, and that pattern in all 25 lanes")
    a(f"  let run0 = builtin.integer_to_bytearray(True, {LB}, {(1 << w) - 1})")
    a("  let run2 = builtin.append_bytearray(run0, run0)")
    a("  let run4 = builtin.append_bytearray(run2, run2)")
    a("  let run8 = builtin.append_bytearray(run4, run4)")
    a("  let run16 = builtin.append_bytearray(run8, run8)")
    a("  let lsb_mask =")
    a("    builtin.append_bytearray(builtin.append_bytearray(run16, run8), run0)")
    a("  // the lanes with x = 4, and with x = 3 or 4, of every plane")
    a(f"  let p4 = builtin.append_bytearray(builtin.replicate_byte({4 * LB}, 0), builtin.replicate_byte({LB}, 255))")
    a("  let p4_2 = builtin.append_bytearray(p4, p4)")
    a("  let x4_mask = builtin.append_bytearray(builtin.append_bytearray(p4_2, p4_2), p4)")
    a(f"  let p34 = builtin.append_bytearray(builtin.replicate_byte({3 * LB}, 0), builtin.replicate_byte({2 * LB}, 255))")
    a("  let p34_2 = builtin.append_bytearray(p34, p34)")
    a("  let x34_mask = builtin.append_bytearray(builtin.append_bytearray(p34_2, p34_2), p34)")
    a("  // the round constants: bit z of RC becomes bit z of the lane in every state")
    for z in RC_BITS[1:]:
        a(f"  let b{z} = builtin.shift_bytearray(run0, {w * z})")
    names = {0: "run0", **{z: f"b{z}" for z in RC_BITS[1:]}}
    for r, rc in enumerate(RC):
        bits = [z for z in RC_BITS if rc >> z & 1]
        assert sum(1 << z for z in bits) == rc
        t = names[bits[0]]
        for z in bits[1:]:
            t = f"builtin.xor_bytearray(False, {t}, {names[z]})"
        a(f"  let rc{r} = {t}")
    # rho and pi: lane L is bytes [LB L, LB (L + 1)); the new lanes in order 0 to 24
    lanes = []
    for d in range(25):
        X, Y = d % 5, d // 5
        x, y = pi_source(X, Y)
        s = x + 5 * y
        lane = f"builtin.slice_bytearray({LB * s}, {LB}, a)"
        r = RHO[x][y]
        lanes.append(lane if r == 0 else f"builtin.rotate_bytearray({lane}, {r * w})")
    a("  let round =")
    a("    fn(s: ByteArray, rc: ByteArray) -> ByteArray {")
    if sliced:
        a("      let ss = builtin.append_bytearray(s, s)")
    a(f"      let u = builtin.xor_bytearray(False, s, {rot('s', 'ss', 320 * w)})")
    if sliced:
        a("      let uu = builtin.append_bytearray(u, u)")
    a(f"      let c = builtin.xor_bytearray(False, builtin.xor_bytearray(False, u, {rot('u', 'uu', 640 * w)}), {rot('s', 'ss', 1280 * w)})")
    if "cc" in doubled:
        a("      let cc = builtin.append_bytearray(c, c)")
    a(f"      let p = {rot('c', 'cc', 65 * w)}")
    a(f"      let a = builtin.xor_bytearray(False, s, builtin.xor_bytearray(False, builtin.xor_bytearray(False, {rot('c', 'cc', -64 * w)}, p), builtin.and_bytearray(False, builtin.xor_bytearray(False, p, {rot('c', 'cc', w)}), lsb_mask)))")
    a(f"      let b = {balanced(lanes)}")
    if sliced:
        a("      let bb = builtin.append_bytearray(b, b)")
    a(f"      let n1 = {rot('b', 'bb', 64 * w)}")
    a(f"      let n2 = {rot('b', 'bb', 128 * w)}")
    a("      builtin.xor_bytearray(True, builtin.xor_bytearray(False, b, "
      "builtin.and_bytearray(False, builtin.complement_bytearray(builtin.xor_bytearray(False, n1, "
      f"builtin.and_bytearray(False, builtin.xor_bytearray(False, n1, {rot('b', 'bb', -256 * w)}), x4_mask))), "
      "builtin.xor_bytearray(False, n2, builtin.and_bytearray(False, builtin.xor_bytearray(False, n2, "
      f"{rot('b', 'bb', -192 * w)}), x34_mask)))), rc)")
    a("    }")
    a("  let permute =")
    a("    fn(s: ByteArray) -> ByteArray {")
    a("      s")
    for r in range(24):
        a(f"        |> round(rc{r})")
    a("    }")
    # the transposition
    st = steps(k)
    need = sorted({c for _, (hi, lo) in st for c in (hi, lo) if c is not None})
    a("  // the transposition: sel_c holds the positions whose bit index has bit c set")
    for c in need:
        if c < 3:
            a(f"  let sel{c} = builtin.replicate_byte({SB}, {(0xAA, 0xCC, 0xF0)[c]})")
        else:
            u = 1 << (c - 3)
            t = f"builtin.append_bytearray(builtin.replicate_byte({u}, 255), builtin.replicate_byte({u}, 0))"
            size = 2 * u
            a(f"  let sel{c} =")
            a(f"    {t}")
            while size < SB:
                a("      |> fn(x) { builtin.append_bytearray(x, x) }")
                size *= 2
            assert size == SB
    # the swap masks; for a swap by whole bytes (d = 8 D), only the mask from byte D on
    for j, (d, (hi, lo)) in enumerate(st):
        m = (f"builtin.complement_bytearray(sel{hi})" if lo is None else
             f"builtin.and_bytearray(False, builtin.complement_bytearray(sel{hi}), sel{lo})")
        if d % 8 == 0:
            a(f"  let m{j} = builtin.slice_bytearray({d // 8}, {SB - d // 8}, {m})")
        else:
            a(f"  let m{j} = {m}")
    for D in sorted({d // 8 for d, _ in st if d % 8 == 0}):
        a(f"  let z{D} = builtin.replicate_byte({D}, 0)")
    a("  // a delta swap by d bits: t = ((x >> d) xor x) and m; x xor t xor (t << d)")
    a("  let swap =")
    a("    fn(x: ByteArray, m: ByteArray, d: Int) -> ByteArray {")
    a("      let t = builtin.and_bytearray(False, builtin.xor_bytearray(False, builtin.shift_bytearray(x, -d), x), m)")
    a("      builtin.xor_bytearray(False, builtin.xor_bytearray(False, x, t), builtin.shift_bytearray(t, d))")
    a("    }")
    a("  // the same by whole bytes (d = 8 dd), with slices instead of shifts: m holds the mask")
    a("  // from byte dd on, rest = the length minus dd, z = dd zero bytes")
    a("  let bswap =")
    a("    fn(x: ByteArray, m: ByteArray, z: ByteArray, dd: Int, rest: Int) -> ByteArray {")
    a("      let t = builtin.and_bytearray(False, builtin.xor_bytearray(False, builtin.slice_bytearray(0, rest, x), builtin.slice_bytearray(dd, rest, x)), m)")
    a("      builtin.xor_bytearray(False, builtin.xor_bytearray(True, x, t), builtin.append_bytearray(z, t))")
    a("    }")

    def step(j):
        d = st[j][0]
        if d % 8 == 0:
            return f"bswap(m{j}, z{d // 8}, {d // 8}, {SB - d // 8})"
        return f"swap(m{j}, {d})"
    a("  let to_wide =")
    a("    fn(x: ByteArray) -> ByteArray {")
    a("      let y =")
    a("        x")
    for j in range(len(st)):
        a(f"          |> {step(j)}")
    a(f"      builtin.slice_bytearray(0, {VB}, y)")
    a("    }")
    a("  let from_wide =")
    a("    fn(v: ByteArray) -> ByteArray {")
    a(f"      builtin.append_bytearray(v, builtin.replicate_byte({SB - VB}, 0))")
    for j in reversed(range(len(st))):
        a(f"        |> {step(j)}")
    a("    }")
    a(f"  k({w}, permute, to_wide, from_wide)")
    a("}")
    a("")
    a(f"/// Keccak-f[1600] on up to {w} states at once, each 200 bytes in FIPS 202 order. Returns")
    a("/// the permuted states in the same order. Fails on a state of any other length, on no")
    a(f"/// states or on more than {w}.")
    a(f"pub fn keccak_f1600_x{w}(states: List<ByteArray>) -> List<ByteArray> {{")
    a(f"  kit_x{w}(fn(width, permute, to_wide, from_wide) {{ permute_with(width, permute, to_wide, from_wide, states) }})")
    a("}")
    a("")
    def sponge_call(rate, domain):
        return (f"  kit_x{w}(fn(width, permute, to_wide, from_wide) {{ sponge_with(width, permute, "
                f"to_wide, from_wide, msgs, {rate}, {domain}, n) }})")
    a(f"/// `keccak.sponge` on up to {w} messages of one length at once: the n-byte outputs, in")
    a("/// the order of the messages. Fails if the messages differ in length, if there are none")
    a(f"/// or if there are more than {w}, on a rate outside 1 to 199, on a domain outside 0x01 to")
    a("/// 0x7f and on a negative n.")
    a(f"pub fn sponge_x{w}(msgs: List<ByteArray>, rate: Int, domain: Int, n: Int) -> List<ByteArray> {{")
    a("  expect good_parameters(rate, domain)")
    a(sponge_call("rate", "domain"))
    a("}")
    a("")
    a(f"/// SHAKE128 of up to {w} messages of one length at once, n bytes each. Fails as")
    a(f"/// `sponge_x{w}` does.")
    a(f"pub fn shake128_x{w}(msgs: List<ByteArray>, n: Int) -> List<ByteArray> {{")
    a(sponge_call(168, "0x1f"))
    a("}")
    a("")
    a(f"/// SHAKE256 of up to {w} messages of one length at once, n bytes each. Fails as")
    a(f"/// `sponge_x{w}` does.")
    a(f"pub fn shake256_x{w}(msgs: List<ByteArray>, n: Int) -> List<ByteArray> {{")
    a(sponge_call(136, "0x1f"))
    a("}")
    a("")
    return "\n".join(L)


HEADER = '''\
//// Keccak-f[1600], SHAKE and the Keccak sponge on several states at once (FIPS 202).
////
//// Generated by scripts/gen_parallel.py; edit the generator, not this file.
////
//// The w states (w = 2, 4, 8, 16 or 32) are bit-interleaved into one string of 200 w
//// bytes: lane L of all w states is bytes [8 w L, 8 w (L + 1)), big-endian, and bit z of
//// lane L of state i is bit w z + i of that lane. Then the FIPS 202 rotation of a lane by
//// r is `rotate_bytearray` by w r, and the round of `keccak` runs on all w states at once:
//// about the same number of builtin calls on longer strings, so the cost per state falls
//// as w grows (see this package's README for numbers). From w = 4 most rotations of the
//// whole state, and from w = 8 all of them, move whole bytes: they are slices of the
//// state appended to itself, much cheaper than `rotate_bytearray` on a long string.
////
//// The states go in and out of that layout by a bit transposition of 14 to 18 delta
//// swaps on the whole string (scripts/transpose.py describes and checks it). The masks
//// and round constants are built at the start of every call, a few dozen builtin calls,
//// rather than stored in the script, which keeps the script small.

use aiken/builtin

// A width's kit is three closures that share its constants: `permute` (Keccak-f[1600] on
// the interleaved state), `to_wide` (w separate states, 256 w bytes, to the interleaved
// state, 200 w bytes) and `from_wide` (back). They are passed as arguments: Aiken
// v1.1.21's `aiken check` fails without a message on a record or tuple that holds
// functions.
type Perm =
  fn(ByteArray) -> ByteArray

// ---- separate states ------------------------------------------------------------
// w states of 256 bytes, state w - 1 first: each its 200 FIPS 202 state bytes and then
// 56 zero bytes.

/// The list xs, extended to w entries with copies of its first entry.
fn fill(xs: List<ByteArray>, w: Int) -> List<ByteArray> {
  expect [first, ..] = xs
  do_fill(xs, w, first)
}

fn do_fill(xs: List<ByteArray>, w: Int, first: ByteArray) -> List<ByteArray> {
  if w == 0 {
    expect [] = xs
    []
  } else {
    when xs is {
      [] -> [first, ..do_fill([], w - 1, first)]
      [x, ..rest] -> [x, ..do_fill(rest, w - 1, first)]
    }
  }
}

/// The bytes [at, at + len) of every x, each followed by 256 - len zero bytes, appended
/// in reverse order (the last x first) before acc.
fn gather(xs: List<ByteArray>, at: Int, len: Int, acc: ByteArray) -> ByteArray {
  when xs is {
    [] -> acc
    [x, ..rest] ->
      gather(
        rest,
        at,
        len,
        builtin.append_bytearray(
          builtin.append_bytearray(
            builtin.slice_bytearray(at, len, x),
            builtin.replicate_byte(256 - len, 0),
          ),
          acc,
        ),
      )
  }
}

/// The first len bytes of states 0 to count - 1 of w separate states.
fn scatter(sep: ByteArray, i: Int, w: Int, count: Int, len: Int) -> List<ByteArray> {
  if i == count {
    []
  } else {
    [
      builtin.slice_bytearray(256 * ( w - 1 - i ), len, sep),
      ..scatter(sep, i + 1, w, count, len)
    ]
  }
}

fn length(xs: List<ByteArray>) -> Int {
  when xs is {
    [] -> 0
    [_, ..rest] -> 1 + length(rest)
  }
}

fn all_of_length(xs: List<ByteArray>, len: Int) -> Bool {
  when xs is {
    [] -> True
    [x, ..rest] -> builtin.length_of_bytearray(x) == len && all_of_length(rest, len)
  }
}

fn permute_with(
  width: Int,
  permute: Perm,
  to_wide: Perm,
  from_wide: Perm,
  states: List<ByteArray>,
) -> List<ByteArray> {
  let count = length(states)
  expect count <= width
  let all = fill(states, width)
  expect all_of_length(all, 200)
  let v = to_wide(gather(all, 0, 200, #""))
  scatter(from_wide(permute(v)), 0, width, count, 200)
}

// ---- the sponge, w messages wide ---------------------------------------------------

fn pad(msg: ByteArray, rate: Int, domain: Int) -> ByteArray {
  let room = rate - builtin.mod_integer(builtin.length_of_bytearray(msg), rate)
  if room == 1 {
    builtin.append_bytearray(msg, builtin.cons_bytearray(domain + 128, #""))
  } else {
    builtin.append_bytearray(
      builtin.append_bytearray(
        msg,
        builtin.cons_bytearray(domain, builtin.replicate_byte(room - 2, 0)),
      ),
      #"80",
    )
  }
}

fn pad_all(msgs: List<ByteArray>, rate: Int, domain: Int) -> List<ByteArray> {
  when msgs is {
    [] -> []
    [m, ..rest] -> [pad(m, rate, domain), ..pad_all(rest, rate, domain)]
  }
}

fn absorb_wide(
  permute: Perm,
  to_wide: Perm,
  v: ByteArray,
  padded: List<ByteArray>,
  at: Int,
  len: Int,
  rate: Int,
) -> ByteArray {
  if at == len {
    v
  } else {
    let block = to_wide(gather(padded, at, rate, #""))
    absorb_wide(
      permute,
      to_wide,
      permute(builtin.xor_bytearray(False, v, block)),
      padded,
      at + rate,
      len,
      rate,
    )
  }
}

fn append_all(xs: List<ByteArray>, ys: List<ByteArray>) -> List<ByteArray> {
  when xs is {
    [] -> []
    [x, ..xr] -> {
      expect [y, ..yr] = ys
      [builtin.append_bytearray(x, y), ..append_all(xr, yr)]
    }
  }
}

fn squeeze_wide(
  width: Int,
  permute: Perm,
  from_wide: Perm,
  v: ByteArray,
  rate: Int,
  n: Int,
  count: Int,
) -> List<ByteArray> {
  let sep = from_wide(v)
  if n <= rate {
    scatter(sep, 0, width, count, n)
  } else {
    append_all(
      scatter(sep, 0, width, count, rate),
      squeeze_wide(width, permute, from_wide, permute(v), rate, n - rate, count),
    )
  }
}

/// The rates and domain bytes of `keccak.sponge`. Only `sponge_xW` checks them: SHAKE's
/// are fixed.
fn good_parameters(rate: Int, domain: Int) -> Bool {
  0 < rate && rate < 200 && 0 < domain && domain < 0x80
}

fn sponge_with(
  width: Int,
  permute: Perm,
  to_wide: Perm,
  from_wide: Perm,
  msgs: List<ByteArray>,
  rate: Int,
  domain: Int,
  n: Int,
) -> List<ByteArray> {
  expect n >= 0
  let count = length(msgs)
  expect count <= width
  expect [first, ..] = msgs
  let len = builtin.length_of_bytearray(first)
  expect all_of_length(msgs, len)
  let padded = fill(pad_all(msgs, rate, domain), width)
  let plen = len + rate - builtin.mod_integer(len, rate)
  let v =
    absorb_wide(
      permute,
      to_wide,
      builtin.replicate_byte(200 * width, 0),
      padded,
      0,
      plen,
      rate,
    )
  squeeze_wide(width, permute, from_wide, v, rate, n, count)
}

'''


def generate():
    return HEADER + "\n".join(kit(w) for w in WIDTHS)


if __name__ == "__main__":
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(generate())
    print(f"wrote {OUT}")
