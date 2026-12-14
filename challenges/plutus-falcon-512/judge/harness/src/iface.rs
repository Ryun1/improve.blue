//! The plutus-falcon-512 interface.
//!
//! **The contract** ([`CONTRACT`]). A program takes three Data byte
//! strings, a public key, a message and a signature, and returns a V3
//! `bool` constant.
//! - A valid original Falcon-512 (round 3) signature of the message under
//!   the 897-byte key (`0x09 ‖ 512 × 14 bits`), in the 666-byte padded form
//!   (`0x39 ‖ r (40 B) ‖ compressed s2 (625 B, zero padded)`), HashToPoint
//!   over r ‖ msg: `True`.
//! - Anything else of the right lengths (a changed bit anywhere, another
//!   key or message, a norm over ⌊β²⌋ = 34,034,726, a wrong header byte, a
//!   key value of q = 12,289 or more, an s2 value over 2,047 in magnitude, a
//!   negative zero, a non-zero padding bit, a value that runs past the end
//!   of the 5,000 bits, a signature made with the FN-DSA draft's hashing):
//!   `False`, never an evaluation error. Where the specification's
//!   pseudo-code and the round-3 reference verifier differ, the reference
//!   verifier is the contract.
//! - A key that is not 897 bytes or a signature that is not 666 bytes:
//!   `False` or an evaluation error (the `shape` class).
//!
//! Every case is a function of the seed: one ChaCha20 stream drawn in a
//! fixed order (see below; drawing in another order changes the cases),
//! plus the workload's own stream ([`workload_falcon_cases`]), whose
//! signatures the `encoding` and `mutation` cases alter. Every case is
//! checked against the `fn-dsa` crate's verifier (original-Falcon mode) when
//! it is made (a case the crate does not answer as expected panics), and the
//! tests check every expectation against the from-spec module
//! (`falcon::spec`) and the independent Python reference
//! (`crosscheck/falcon_ref.py`). `fn-dsa` only builds cases: a candidate's
//! verdict is its result compared with the case's expected value.
//!
//! **Constructed cases.** The crate's signer cannot give some shapes (a norm
//! exactly at the bound, an s2 value of ±2,047 or ±2,048, a compressed s2
//! of exactly 5,000 or 5,001 bits), so those choose s1 and s2 and solve for
//! the key ([`falcon::spec::construct`]). One try of a construction draws
//! what its recipe draws, then a 32-byte message and a 40-byte nonce; a try
//! whose recipe refuses its draws, or whose s2 is not invertible, is
//! dropped and the next try starts.
//!
//! **The order of draws** (verify, from
//! `ChaCha20Rng::seed_from_u64(seed ^ 0x4641_4c43_4f4e)`, "FALCON"):
//! 1. `official`: no draws (the two vectors and two flips of the first);
//! 2. `salted`: four keys (`Key::generate`), then for i in 0..16: the
//!    message length (`next_u32() % 1025`, odd i only), the message, then
//!    the signer's draws (its nonce and sampler seeds);
//! 3. `length`: for each length, the message, then the signer's draws;
//! 4. `edge`: the constructions `norm_exact`, `s2_pos2047`, `s2_neg2047`,
//!    `s1_pos5833`, `s1_neg5833`, `s2_fills_625`; then one 32-byte message;
//!    for 61,444 and then 61,445, nonces until one's HashToPoint draws the
//!    value, then the signer's draws; then 256 nonces, then the signer's
//!    draws;
//! 5. `shape`, `header`: no draws;
//! 6. `norm`: the constructions `exact_plus1`, `wrap32`, `far`;
//! 7. `encoding`: the constructions `mag_pos2048`, `mag_neg2048`,
//!    `terminator_past_end` (the other four alter workload signatures and
//!    draw nothing);
//! 8. `key`: the index of the random changed value (1 to 510);
//! 9. `foreign`: the FN-DSA signer's draws;
//! 10. `mutation`: per twin i, the byte in its region then the bit (for
//!     `header` the bit only; for `body` one draw, the bit among those the
//!     values use); then the random message byte; then, for the first,
//!     random and last message byte in turn, the bit.

use crate::falcon::spec::{self, Lax, Poly, BOUND, N, Q, SIG_HEAD, SLEN_BITS};
use crate::falcon::{self, sig_off, vectors, Key, NONCE_LEN, PK_LEN, SIG_LEN};
use crate::{Case, Expect, WrapperCase};
use pallas_primitives::conway::PlutusData;
use rand_chacha::ChaCha20Rng;
use rand_core::{RngCore, SeedableRng};
use std::time::Duration;
use uplc_kit::context::{
    out_ref_data, serialise_data, tx_out_data, Address, Credential, OutDatum, OutRef, SpendContext,
    TxOut,
};
use uplc_kit::data;
use uplc_kit::watchdog::TimeLimits;

/// The wall-clock limits of `verify` and `bench`: 90 s per case, and in
/// total 120 s + 44 s per case (`uplc_kit::watchdog`), for `verify`'s run
/// and for each of `bench`'s phases (reference, candidate, then the
/// wrapper's).
///
/// For plutus-falcon-512: verify (99 cases) has 120 + 99 x 44 = 4,476 s,
/// each bench scoring phase (32 cases) 120 + 32 x 44 = 1,528 s, and the
/// wrapper's phase (4 cases) 296 s: 3,352 s for bench. Verify's total is
/// over `cb`'s 3,600 s per run, and both are over the 45-minute Submission
/// score job (2,700 s, the build included): a candidate slow enough to need
/// them is cut off by `cb` or the job, as infra, before the judge's own
/// message (below).
///
/// Measured on the maker's Mac (Apple Silicon, release build), in CPU
/// seconds (user + sys; the machine is shared, and its wall time follows
/// its load), by `tests/time_limits.rs` (`measure_the_baseline`,
/// `measure_loops_that_run_to_the_cap`). The evaluation cap is 100 x a
/// transaction's (1e12 steps, 1.65e9 memory).
///
/// The baseline: a valid case takes t = 2.03 s (the 33 valid verify cases
/// of seed 1 and the workload cases of seeds 1 and 1000). Per case, the
/// largest over the 99 verify cases of seed 1 is 1.554e11 steps (15.5% of
/// the cap) and 4.655e8 memory (28.2%), both `length.len=4096`; over the
/// workloads it is 1.305e11 steps (13.0%) and 3.975e8 memory (24.1%), the
/// mean 3.79e8 (23%). Memory binds, so a valid case scaled to the cap takes
/// 2.03 x 1.65 / 0.3793 = 8.85 s. Not every part of the program is as fast
/// per unit: the `encoding` cases, refused while s2 is decoded, take 1.1 to
/// 1.3 s for 6 to 7.4% of the memory cap, and the largest of any case's
/// time scaled to the cap by the resource it would exhaust first is 17.12 s
/// (`encoding.mag_neg2048`; 17.87 s in a run on an earlier version of the
/// cases). A correct program that spends its budget the way the baseline
/// decodes takes that long at the cap: t_cap = 18 s (`tests/time_limits.rs`
/// pins it).
///
/// Loops that run to the cap: the cheap builtins, the bitwise and
/// conversion builtins on a 200-byte keccak state and on the 666- and
/// 897-byte signature and key (`xorByteString`, `andByteString`,
/// `complementByteString`, `rotateByteString`, `shiftByteString`,
/// `integerToByteString`, `byteStringToInteger`, `replicateByte`,
/// `sliceByteString` and others), `quotientInteger`, `remainderInteger` and
/// `modInteger` on NTT-sized and 1,600-bit integers, and walks over a
/// 512-element list all take 0.2 to 1.9 s. Two kinds are slower, because
/// uplc does work the cost model charges as constant:
/// - `unListData` of a 512-element Data list, which converts the whole
///   list: 13.5 s at the cap;
/// - an application inside k enclosing bindings, where uplc copies the
///   environment (`Rc::make_mut`) on every application: omega takes 1.0 s
///   at the cap with none, 2.5 s under 30, 5.1 s under 100, 12.1 s under
///   300 and about 52 to 67 s under 1,000. An Aiken program's definitions
///   are such bindings, which is why the baseline is slower per unit than
///   any builtin loop, and a program with more of them is slower still.
/// So t_cap bounds programs like the baseline, not every program: a correct
/// candidate with a much deeper environment can take longer than 18 s a
/// case at the cap, and only the per-case limit stops it. A loop consing
/// onto a list (uplc copies the list on every cons, so n conses take n^2
/// time: 19.6 s at a tenth of the cap) is the same.
///
/// The rule (plutus-ml-dsa-44's): the total is at least 2.5 x (cases x
/// t_cap) on this Mac, a 2-vCPU GitHub runner being taken as 2 x slower with
/// the rest as slack: verify 2.5 x 99 x 18 = 4,455 s <= 4,476 s, a bench
/// phase 2.5 x 32 x 18 = 1,440 s <= 1,528 s, and the per-case limit is at
/// least 3 x t_cap = 54 s and is 90 s. On a runner a run of 99 cases at the
/// cap the slow way takes about 2 x 99 x 18 = 3,564 s, 32 about 1,152 s.
///
/// What cuts a run off first is then `cb` and the job, not these limits. On
/// a runner taken as 2 x slower, the 45-minute Submission job (verify, then
/// bench's 2 x 32 + 4 evaluations, plus the build) runs out when every case
/// uses about 85 to 90% of the cap the way the baseline's valid cases spend
/// it (2 x 167 x 8.85 s x 0.9 = 2,660 s), or about 45% of it the way the
/// baseline decodes. The baseline itself uses 23 to 28% and is far from
/// either.
///
/// Runs of the baseline (`/usr/bin/time -l`): `verifier/run` with CB_SEED=1
/// took 178.8 s of CPU (200.1 s of wall time), of which about 146 s is the
/// 99 evaluations and the rest building the cases; `bench/run` with
/// CB_SEED=1000 171.3 s of CPU (190.3 s of wall time) for its 68
/// evaluations, both while other jobs kept the Mac's load average near 20.
pub const TIME_LIMITS: TimeLimits = TimeLimits {
    case: Duration::from_secs(90),
    base: Duration::from_secs(120),
    per_case: Duration::from_secs(44),
};

/// The contract in one sentence (see the module doc), for messages and the
/// docs.
pub const CONTRACT: &str = "a valid Falcon-512 signature (round 3, the 666-byte padded form) of \
msg under the 897-byte pk returns True; anything else of the right lengths returns False; a pk \
that is not 897 bytes or a sig that is not 666 bytes returns False or fails with an evaluation \
error";

/// The verify classes, in order, with their counts (99 cases).
pub const CLASSES: [(&str, usize); 11] = [
    ("official", 4),
    ("salted", 16),
    ("length", 6),
    ("edge", 9),
    ("shape", 6),
    ("header", 6),
    ("norm", 3),
    ("encoding", 7),
    ("key", 4),
    ("foreign", 3),
    ("mutation", 35),
];

/// The workload's one class.
pub const WORKLOAD_CLASS: &str = "workload";

/// The number of workload cases.
pub const WORKLOAD_CASES: usize = 32;

/// The number of wrapper cases ([`wrapper_cases`]).
pub const WRAPPER_CASES: usize = 4;

/// Mixed into the seed of the verify cases ("FALCON").
const VERIFY_SALT: u64 = 0x4641_4c43_4f4e;

/// One case as byte strings: what `verify_cases`/`workload` turn into Data
/// arguments, and what the `cases` binary prints. `what` names the case
/// (`salted.3.len=616`, `edge.norm_exact=34034726`,
/// `mutation.twin5.nonce@1.0`), for messages only.
#[derive(Debug, Clone, PartialEq)]
pub struct FalconCase {
    pub class: &'static str,
    pub what: String,
    pub pk: Vec<u8>,
    pub msg: Vec<u8>,
    pub sig: Vec<u8>,
    pub expect: Expect,
}

impl FalconCase {
    /// A case, checked against the crate's verifier: a case it does not
    /// answer as `expect` says is a bug in the generator, and panics.
    fn new(
        class: &'static str,
        what: impl Into<String>,
        pk: &[u8],
        msg: &[u8],
        sig: &[u8],
        expect: Expect,
    ) -> Self {
        let what = what.into();
        let want = match expect {
            Expect::Bool(b) | Expect::BoolOrError(b) => b,
            ref e => panic!("{class} {what}: no Falcon case expects {e:?}"),
        };
        assert_eq!(
            falcon::verify(pk, msg, sig),
            want,
            "{class} {what}: the crate disagrees"
        );
        FalconCase {
            class,
            what,
            pk: pk.to_vec(),
            msg: msg.to_vec(),
            sig: sig.to_vec(),
            expect,
        }
    }

    /// A case expecting `True`.
    fn valid(
        class: &'static str,
        what: impl Into<String>,
        pk: &[u8],
        msg: &[u8],
        sig: &[u8],
    ) -> Self {
        FalconCase::new(class, what, pk, msg, sig, Expect::Bool(true))
    }

    /// A case expecting `False`.
    fn invalid(
        class: &'static str,
        what: impl Into<String>,
        pk: &[u8],
        msg: &[u8],
        sig: &[u8],
    ) -> Self {
        FalconCase::new(class, what, pk, msg, sig, Expect::Bool(false))
    }

    /// The kit case: arguments `[B pk, B msg, B sig]` (Data byte strings).
    pub fn to_case(&self) -> Case {
        let args: Vec<PlutusData> = [&self.pk, &self.msg, &self.sig]
            .into_iter()
            .map(|b| data::bytes(b))
            .collect();
        Case {
            class: self.class,
            args,
            expect: self.expect.clone(),
        }
    }
}

/// `rng.next_u32() % n`.
fn below(rng: &mut ChaCha20Rng, n: usize) -> usize {
    (rng.next_u32() % n as u32) as usize
}

/// `len` bytes from `rng.fill_bytes`.
fn drawn(rng: &mut ChaCha20Rng, len: usize) -> Vec<u8> {
    let mut b = vec![0u8; len];
    rng.fill_bytes(&mut b);
    b
}

fn drawn_array<const L: usize>(rng: &mut ChaCha20Rng) -> [u8; L] {
    let mut b = [0u8; L];
    rng.fill_bytes(&mut b);
    b
}

/// A bell-shaped integer from integer draws only: the sum of three
/// uniforms in [−a, a] (standard deviation a).
fn bell(rng: &mut ChaCha20Rng, a: i64) -> i64 {
    (0..3)
        .map(|_| (rng.next_u32() % (2 * a as u32 + 1)) as i64 - a)
        .sum()
}

/// 512 [`bell`] values.
fn bell_poly(rng: &mut ChaCha20Rng, a: i64) -> Poly {
    let mut p = [0i64; N];
    for x in p.iter_mut() {
        *x = bell(rng, a);
    }
    p
}

/// The squared norm of a polynomial.
fn sq(p: &Poly) -> u64 {
    p.iter().map(|&x| (x * x) as u64).sum()
}

/// ⌊√x⌋.
fn isqrt(x: u64) -> u64 {
    let (mut r, mut bit, mut n) = (0u64, 1u64 << 62, x);
    while bit > n {
        bit >>= 2;
    }
    while bit != 0 {
        if n >= r + bit {
            n -= r + bit;
            r = (r >> 1) + bit;
        } else {
            r >>= 1;
        }
        bit >>= 2;
    }
    r
}

/// Puts squares summing to exactly `rem` at the (zero) positions `pos` of
/// `s1`, greedily, each value at most 6,144 and of a drawn sign (one
/// `next_u32` per value placed); false if `pos` runs out first.
fn fill_exact(rng: &mut ChaCha20Rng, s1: &mut Poly, pos: &[usize], mut rem: u64) -> bool {
    for &j in pos {
        if rem == 0 {
            break;
        }
        let v = isqrt(rem).min(6144);
        rem -= v * v;
        s1[j] = if rng.next_u32() & 1 == 1 {
            -(v as i64)
        } else {
            v as i64
        };
    }
    rem == 0
}

/// Whether s2's compressed form fits the 5,000 bits.
fn fits(s2: &Poly) -> bool {
    spec::comp_bits(s2) <= SLEN_BITS
}

/// A constructed `(pk, msg, sig)`: tries `recipe` until it gives (s1, s2)
/// with an invertible s2 (see the module doc), then signs a drawn 32-byte
/// message with a drawn nonce by [`spec::construct`].
fn constructed<F>(rng: &mut ChaCha20Rng, mut recipe: F) -> (Vec<u8>, Vec<u8>, Vec<u8>)
where
    F: FnMut(&mut ChaCha20Rng) -> Option<(Poly, Poly)>,
{
    loop {
        if let Some((s1, s2)) = recipe(rng) {
            let msg = drawn(rng, 32);
            let nonce = drawn(rng, NONCE_LEN);
            let c = spec::hash_to_point(&nonce, &msg).c;
            if let Some((pk, body)) = spec::construct(&c, &s1, &s2) {
                return (pk, msg, spec::sig_bytes(SIG_HEAD, &nonce, &body));
            }
        }
    }
}

/// s2 of [`bell_poly`] 150 and s1 of [`bell_poly`] 150 with 12 positions
/// (every 41st) filled so that the squared norm is exactly `target`.
fn norm_target(rng: &mut ChaCha20Rng, target: u64) -> Option<(Poly, Poly)> {
    let s2 = bell_poly(rng, 150);
    let mut s1 = bell_poly(rng, 150);
    let pos: Vec<usize> = (0..12).map(|i| i * 41).collect();
    for &j in &pos {
        s1[j] = 0;
    }
    let base = sq(&s1) + sq(&s2);
    if base > target || !fill_exact(rng, &mut s1, &pos, target - base) {
        return None;
    }
    fits(&s2).then_some((s1, s2))
}

/// An s2 whose compressed form is exactly `bits` long (values of
/// [`bell_poly`] 150 pushed out by 128 at drawn positions, one bit each),
/// and an s1 of [`bell_poly`] 100, the norm in bound.
fn s2_bits_exact(rng: &mut ChaCha20Rng, bits: usize) -> Option<(Poly, Poly)> {
    let mut s2 = bell_poly(rng, 150);
    let mut b = spec::comp_bits(&s2);
    if b > bits {
        return None;
    }
    while b < bits {
        let j = below(rng, N);
        if s2[j].abs() + 128 > 2047 {
            continue;
        }
        s2[j] += if s2[j] < 0 { -128 } else { 128 };
        b += 1;
    }
    let s1 = bell_poly(rng, 100);
    (sq(&s1) + sq(&s2) <= BOUND).then_some((s1, s2))
}

/// s2 and s1 of [`bell_poly`] 120 with `v` at a drawn position of s2, the
/// norm in bound and the compressed s2 within 5,000 bits.
fn s2_with(rng: &mut ChaCha20Rng, v: i64) -> Option<(Poly, Poly)> {
    let mut s2 = bell_poly(rng, 120);
    let s1 = bell_poly(rng, 120);
    s2[below(rng, N)] = v;
    (sq(&s1) + sq(&s2) <= BOUND && fits(&s2)).then_some((s1, s2))
}

/// `sig` with bit `at` of its compressed s2 (counted from the body's first
/// bit, most significant first) set.
fn body_bit_set(sig: &[u8], at: usize) -> Vec<u8> {
    let mut s = sig.to_vec();
    s[sig_off::BODY + at / 8] |= 0x80 >> (at % 8);
    s
}

/// The bits the compressed s2 of a valid signature uses.
fn s2_bits(sig: &[u8]) -> usize {
    let s2 = spec::decompress(&sig[sig_off::BODY..], Lax::default()).expect("a valid signature");
    spec::comp_bits(&s2)
}

/// The verify cases as byte strings, 99 in the classes' order, each named
/// as the spike that designed them named it. The order of draws is the
/// module doc's; per class:
/// 1. `official` (4): the two vectors ([`vectors`]: `kat0`, `kat1`), then
///    `kat0` with bit 0 of its message's byte 0 flipped (`msg_flip`) and
///    with its signature's byte 100 xored with 0x10 (`sig_flip`).
/// 2. `salted[i]` (16), i in 0..16: key i mod 4 of four fresh keys, a
///    32-byte message if i is even, else of `next_u32() % 1025` bytes;
///    `Key::sign`.
/// 3. `length` (6): key 0, messages of 0, 1, 4,096, 95, 96 and 97 bytes.
/// 4. `edge` (9, True): constructed, a norm of exactly ⌊β²⌋
///    (`norm_exact`), an s2 value of 2,047 and of −2,047, an s1 value of
///    5,833 and of −5,833 (the largest a valid signature can hold; s2 a
///    monomial), a compressed s2 of exactly 5,000 bits (`s2_fills_625`);
///    then key 0 with searched nonces over one message: a HashToPoint that
///    keeps a draw of 61,444 (`h2p_61444_kept`), one that rejects a draw of
///    61,445 (`h2p_61445_rejected`), and the most rejections of 256 nonces.
/// 5. `shape` (6), from `salted[0]`: sig of 665 bytes, of 667 (‖ 0x00),
///    empty; pk of 896, of 898 (‖ 0x00), empty.
/// 6. `header` (6), `salted[0]` with the signature's header 0x29, 0x59,
///    0x3A, 0x00, then the key's header 0x0A, 0x00.
/// 7. `norm` (3, constructed): a norm of exactly ⌊β²⌋ + 1, a norm of
///    2^32 + 20,000,000 (whose low 32 bits are in bound), and a far one.
/// 8. `encoding` (7): the first workload signature with a zero s2 value,
///    its sign bit set (`neg_zero`); workload[0] with the first bit after
///    its last value set (`pad_first_bit`), with the first bit of its first
///    byte that holds no value bit set (`pad_first_byte`), and with the
///    signature's last bit set (`sig_last_bit`); constructed, an s2 value of
///    2,048 and of −2,048, and a compressed s2 of 5,001 bits cut to 5,000,
///    so that its last value's unary terminator is missing
///    (`terminator_past_end`).
/// 9. `key` (4), `salted[0]`'s message and signature under its key with
///    one value re-encoded as itself + q (`plus_q`, the first value ≤
///    4,094), then with value 0, a random one of 1 to 510 and value 511
///    changed by +1 mod q.
/// 10. `foreign` (3), `salted[0]`'s message and signature under key 1
///     (`other_key`); `salted[0]`'s signature over `salted[4]`'s message
///     (`other_msg`); `salted[0]`'s message signed in the FN-DSA draft's
///     mode (`fndsa_raw`, which the crate's FN-DSA verifier accepts).
/// 11. `mutation` (35): twin i of `workload_falcon_cases(seed)[i]` (key and
///     message unchanged) with one bit flipped in region i mod 4: the
///     header byte, a nonce byte, one of the bits the s2 values use, a
///     padding byte; then `salted[0]` with a bit flipped in its message's
///     first byte, a random byte strictly between them and its last byte.
pub fn verify_falcon_cases(seed: u64) -> Vec<FalconCase> {
    let mut rng = ChaCha20Rng::seed_from_u64(seed ^ VERIFY_SALT);
    let mut out: Vec<FalconCase> = Vec::with_capacity(99);

    // 1. official
    let off = vectors();
    for v in &off {
        let expect = Expect::Bool(v.valid);
        out.push(FalconCase::new(
            "official",
            format!("official.{}", v.name),
            &v.pk,
            &v.msg,
            &v.sig,
            expect,
        ));
    }
    let v0 = &off[0];
    out.push(FalconCase::invalid(
        "official",
        format!("official.{}.msg_flip", v0.name),
        &v0.pk,
        &xored(&v0.msg, 0, 0x01),
        &v0.sig,
    ));
    out.push(FalconCase::invalid(
        "official",
        format!("official.{}.sig_flip", v0.name),
        &v0.pk,
        &v0.msg,
        &xored(&v0.sig, 100, 0x10),
    ));

    // 2. salted
    let keys: Vec<Key> = (0..4).map(|_| Key::generate(&mut rng)).collect();
    let key0 = &keys[0];
    let salted_at = out.len();
    for i in 0..16 {
        let len = if i % 2 == 0 {
            32
        } else {
            below(&mut rng, 1025)
        };
        let msg = drawn(&mut rng, len);
        let key = &keys[i % 4];
        let sig = key.sign(&mut rng, &msg);
        let what = format!("salted.{i}.len={len}");
        out.push(FalconCase::valid("salted", what, &key.pk, &msg, &sig));
    }
    let salted: Vec<FalconCase> = out[salted_at..].to_vec();
    let s0 = &salted[0];

    // 3. length
    for len in [0, 1, 4096, 95, 96, 97] {
        let msg = drawn(&mut rng, len);
        let sig = key0.sign(&mut rng, &msg);
        let what = format!("length.len={len}");
        out.push(FalconCase::valid("length", what, &key0.pk, &msg, &sig));
    }

    // 4. edge
    let mut edge = |what: &str, (pk, msg, sig): (Vec<u8>, Vec<u8>, Vec<u8>)| {
        out.push(FalconCase::valid("edge", what, &pk, &msg, &sig));
    };
    let c = constructed(&mut rng, |r| norm_target(r, BOUND));
    edge("edge.norm_exact=34034726", c);
    for (what, v) in [("edge.s2_pos2047", 2047i64), ("edge.s2_neg2047", -2047)] {
        let c = constructed(&mut rng, |r| s2_with(r, v));
        edge(what, c);
    }
    for (what, v) in [("edge.s1_pos5833", 5833i64), ("edge.s1_neg5833", -5833)] {
        let c = constructed(&mut rng, |r| {
            let mut s2 = [0i64; N];
            s2[below(r, N)] = 1;
            let mut s1 = [0i64; N];
            for x in s1.iter_mut() {
                *x = (r.next_u32() % 9) as i64 - 4;
            }
            s1[below(r, N)] = v;
            (sq(&s1) + sq(&s2) <= BOUND).then_some((s1, s2))
        });
        edge(what, c);
    }
    let c = constructed(&mut rng, |r| s2_bits_exact(r, SLEN_BITS));
    assert_eq!(c.2[SIG_LEN - 1] & 1, 1, "the 5,000th bit is a terminator");
    edge("edge.s2_fills_625", c);
    let msg = drawn(&mut rng, 32);
    for (what, want) in [
        ("edge.h2p_61444_kept", 61444u16),
        ("edge.h2p_61445_rejected", 61445),
    ] {
        let nonce = loop {
            let n = drawn_array::<NONCE_LEN>(&mut rng);
            if spec::hash_to_point(&n, &msg).draws.contains(&want) {
                break n;
            }
        };
        let sig = key0.sign_with_nonce(&mut rng, &nonce, &msg);
        edge(what, (key0.pk.to_vec(), msg.clone(), sig));
    }
    let mut most = (0usize, [0u8; NONCE_LEN]);
    for _ in 0..256 {
        let n = drawn_array::<NONCE_LEN>(&mut rng);
        let r = spec::hash_to_point(&n, &msg).rejections();
        if r > most.0 {
            most = (r, n);
        }
    }
    let sig = key0.sign_with_nonce(&mut rng, &most.1, &msg);
    let what = format!("edge.h2p_max_rejections={}", most.0);
    edge(&what, (key0.pk.to_vec(), msg.clone(), sig));

    // 5. shape
    let shape = |what: &str, pk: &[u8], sig: &[u8]| {
        FalconCase::new("shape", what, pk, &s0.msg, sig, Expect::BoolOrError(false))
    };
    out.extend([
        shape("shape.sig_len=665", &s0.pk, &s0.sig[..SIG_LEN - 1]),
        shape("shape.sig_len=667", &s0.pk, &with_zero(&s0.sig)),
        shape("shape.sig_len=0", &s0.pk, &[]),
        shape("shape.pk_len=896", &s0.pk[..PK_LEN - 1], &s0.sig),
        shape("shape.pk_len=898", &with_zero(&s0.pk), &s0.sig),
        shape("shape.pk_len=0", &[], &s0.sig),
    ]);

    // 6. header
    for hd in [0x29u8, 0x59, 0x3A, 0x00] {
        let mut sig = s0.sig.clone();
        sig[sig_off::HEADER] = hd;
        let what = format!("header.sig=0x{hd:02X}");
        out.push(FalconCase::invalid("header", what, &s0.pk, &s0.msg, &sig));
    }
    for hd in [0x0Au8, 0x00] {
        let mut pk = s0.pk.clone();
        pk[0] = hd;
        let what = format!("header.pk=0x{hd:02X}");
        out.push(FalconCase::invalid("header", what, &pk, &s0.msg, &s0.sig));
    }

    // 7. norm
    let mut norm = |what: &str, (pk, msg, sig): (Vec<u8>, Vec<u8>, Vec<u8>)| {
        out.push(FalconCase::invalid("norm", what, &pk, &msg, &sig));
    };
    let c = constructed(&mut rng, |r| norm_target(r, BOUND + 1));
    norm("norm.exact_plus1=34034727", c);
    let wrap = (1u64 << 32) + 20_000_000;
    let c = constructed(&mut rng, |r| {
        let s2 = bell_poly(r, 150);
        let mut s1 = [0i64; N];
        for x in s1.iter_mut() {
            *x = (r.next_u32() % 10001) as i64 - 5000;
        }
        let pos: Vec<usize> = (0..64).map(|i| i * 8).collect();
        for &j in &pos {
            s1[j] = 0;
        }
        let base = sq(&s1) + sq(&s2);
        (base <= wrap && fill_exact(r, &mut s1, &pos, wrap - base) && fits(&s2)).then_some((s1, s2))
    });
    norm("norm.wrap32=2^32+20000000", c);
    let c = constructed(&mut rng, |r| {
        let s2 = bell_poly(r, 150);
        let s1 = bell_poly(r, 400);
        fits(&s2).then_some((s1, s2))
    });
    norm("norm.far", c);

    // 8. encoding
    let work = workload_falcon_cases(seed);
    let (w, s2, j) = work
        .iter()
        .find_map(|w| {
            let s2 = spec::decompress(&w.sig[sig_off::BODY..], Lax::default()).unwrap();
            let j = s2.iter().position(|&x| x == 0)?;
            Some((w, s2, j))
        })
        .expect("a zero s2 value in one of the 32 workload signatures");
    let sign_bit = spec::comp_bits(&s2[..j]);
    out.push(FalconCase::invalid(
        "encoding",
        format!("encoding.neg_zero@{j}"),
        &w.pk,
        &w.msg,
        &body_bit_set(&w.sig, sign_bit),
    ));
    let w0 = &work[0];
    let used = s2_bits(&w0.sig);
    out.push(FalconCase::invalid(
        "encoding",
        format!("encoding.pad_first_bit@{used}"),
        &w0.pk,
        &w0.msg,
        &body_bit_set(&w0.sig, used),
    ));
    // The first bit of the first byte that holds no value bit (the next
    // byte when the values end on a byte boundary).
    let free = (used / 8 + 1) * 8;
    assert!(free < SLEN_BITS);
    out.push(FalconCase::invalid(
        "encoding",
        format!("encoding.pad_first_byte@{free}"),
        &w0.pk,
        &w0.msg,
        &body_bit_set(&w0.sig, free),
    ));
    // Like `free` above and the padding twins below, these assume workload[0]'s s2 leaves the
    // last byte unused (it panics otherwise, about seven standard deviations above the mean length).
    let mut last = w0.sig.clone();
    last[SIG_LEN - 1] |= 0x01;
    out.push(FalconCase::invalid(
        "encoding",
        "encoding.sig_last_bit",
        &w0.pk,
        &w0.msg,
        &last,
    ));
    for (what, v) in [
        ("encoding.mag_pos2048", 2048i64),
        ("encoding.mag_neg2048", -2048),
    ] {
        let (pk, msg, sig) = constructed(&mut rng, |r| s2_with(r, v));
        out.push(FalconCase::invalid("encoding", what, &pk, &msg, &sig));
    }
    let (pk, msg, sig) = constructed(&mut rng, |r| s2_bits_exact(r, SLEN_BITS + 1));
    out.push(FalconCase::invalid(
        "encoding",
        "encoding.terminator_past_end",
        &pk,
        &msg,
        &sig,
    ));

    // 9. key
    let h = spec::decode_pk(&s0.pk, Lax::default()).expect("a generated key decodes");
    let j = h
        .iter()
        .position(|&x| x <= 4094)
        .expect("a key value of at most 4,094");
    let mut raw = h.to_vec();
    raw[j] += Q as u16;
    out.push(FalconCase::invalid(
        "key",
        format!("key.plus_q@{j}"),
        &spec::encode_pk_raw(spec::PK_HEAD, &raw),
        &s0.msg,
        &s0.sig,
    ));
    // Strictly inside, so that the case is never `change_first` or `change_last`.
    let rj = 1 + below(&mut rng, N - 2);
    for (what, j) in [("first", 0usize), ("random", rj), ("last", N - 1)] {
        let mut raw = h.to_vec();
        raw[j] = ((raw[j] as u32 + 1) % Q) as u16;
        out.push(FalconCase::invalid(
            "key",
            format!("key.change_{what}@{j}"),
            &spec::encode_pk_raw(spec::PK_HEAD, &raw),
            &s0.msg,
            &s0.sig,
        ));
    }

    // 10. foreign
    out.push(FalconCase::invalid(
        "foreign",
        "foreign.other_key",
        &keys[1].pk,
        &s0.msg,
        &s0.sig,
    ));
    out.push(FalconCase::invalid(
        "foreign",
        "foreign.other_msg",
        &s0.pk,
        &salted[4].msg,
        &s0.sig,
    ));
    let fsig = key0.sign_fndsa_raw(&mut rng, &s0.msg);
    assert!(
        falcon::verify_fndsa_raw(&s0.pk, &s0.msg, &fsig),
        "the FN-DSA signature verifies in its own mode"
    );
    out.push(FalconCase::invalid(
        "foreign",
        "foreign.fndsa_raw",
        &s0.pk,
        &s0.msg,
        &fsig,
    ));

    // 11. mutation
    for (i, w) in work.iter().enumerate() {
        let used_bits = s2_bits(&w.sig);
        let used = used_bits.div_ceil(8);
        let (region, at, bit) = match i % 4 {
            0 => ("header", sig_off::HEADER, below(&mut rng, 8)),
            1 => {
                let at = sig_off::NONCE + below(&mut rng, NONCE_LEN);
                ("nonce", at, below(&mut rng, 8))
            }
            // One of the bits the values use (never a padding bit of the last, partly used byte).
            2 => {
                let b = below(&mut rng, used_bits);
                ("body", sig_off::BODY + b / 8, 7 - b % 8)
            }
            // Panics (`% 0`) only if a workload s2 uses all 625 bytes, about seven standard
            // deviations above the mean length; the workload's stream cannot be redrawn here.
            _ => {
                let at = sig_off::BODY + used + below(&mut rng, spec::COMP_LEN - used);
                ("padding", at, below(&mut rng, 8))
            }
        };
        out.push(FalconCase::invalid(
            "mutation",
            format!("mutation.twin{i}.{region}@{at}.{bit}"),
            &w.pk,
            &w.msg,
            &xored(&w.sig, at, 1 << bit),
        ));
    }
    let len = s0.msg.len();
    // Strictly inside, so that the case is never `msg_first` or `msg_last`.
    let rb = 1 + below(&mut rng, len - 2);
    for (what, at) in [("msg_first", 0usize), ("msg", rb), ("msg_last", len - 1)] {
        let mask = 1u8 << below(&mut rng, 8);
        out.push(FalconCase::invalid(
            "mutation",
            format!("mutation.{what}@{at}"),
            &s0.pk,
            &xored(&s0.msg, at, mask),
            &s0.sig,
        ));
    }

    assert_eq!(out.len(), CLASSES.iter().map(|(_, n)| n).sum::<usize>());
    out
}

/// `b ‖ 0x00`.
fn with_zero(b: &[u8]) -> Vec<u8> {
    [b, &[0x00]].concat()
}

/// `b` with `mask` xored into byte `at`.
fn xored(b: &[u8], at: usize, mask: u8) -> Vec<u8> {
    let mut v = b.to_vec();
    v[at] ^= mask;
    v
}

/// The workload as byte strings. RNG: `ChaCha20Rng::seed_from_u64(seed)`;
/// one key (`Key::generate`); then for case i in 0..32: the message length
/// (32 if i is even, else `next_u32() % 1025`), the message, then the
/// signer's draws (`Key::sign`). Class "workload", each expecting `True`.
pub fn workload_falcon_cases(seed: u64) -> Vec<FalconCase> {
    let mut rng = ChaCha20Rng::seed_from_u64(seed);
    let key = Key::generate(&mut rng);
    (0..WORKLOAD_CASES)
        .map(|i| {
            let len = if i % 2 == 0 {
                32
            } else {
                below(&mut rng, 1025)
            };
            let msg = drawn(&mut rng, len);
            let sig = key.sign(&mut rng, &msg);
            FalconCase::valid(WORKLOAD_CLASS, format!("len={len}"), &key.pk, &msg, &sig)
        })
        .collect()
}

/// Class order and counts: official 4, salted 16, length 6, edge 9, shape
/// 6, header 6, norm 3, encoding 7, key 4, foreign 3, mutation 35 (99), args
/// [B pk, B msg, B sig]. RNG: ChaCha20Rng::seed_from_u64(seed ^
/// 0x4641_4c43_4f4e), drawn as [`verify_falcon_cases`] says.
pub fn verify_cases(seed: u64) -> Vec<Case> {
    verify_falcon_cases(seed)
        .iter()
        .map(FalconCase::to_case)
        .collect()
}

/// [`workload_falcon_cases`] as cases of class "workload", args [B pk, B
/// msg, B sig], expect Bool(true).
pub fn workload(seed: u64) -> Vec<Case> {
    workload_falcon_cases(seed)
        .iter()
        .map(FalconCase::to_case)
        .collect()
}

/// The wrapper `bench` applies the candidate to, relative to the challenge
/// directory: the stateless lock (`judge/wrapper/wrapper.uplc`, see
/// [`wrapper_cases`]). Missing or unreadable, `bench` still scores and
/// reports `fidelity_wrapper_fee: null` with the reason.
pub const WRAPPER: &str = "judge/wrapper/wrapper.flat.hex";

/// Mixed into the seed of the wrapper cases ("WRAP").
const WRAPPER_SALT: u64 = 0x5752_4150;

/// The lock's ada, in each case's spent input.
const LOCKED_LOVELACE: u64 = 5_000_000;

/// Each case's fee, and so the payee's output (the lock's ada less it).
const SPEND_FEE: u64 = 300_000;

/// What the lock's spender signs, as the wrapper computes it (its step 3):
/// blake2b-256 of `serialiseData (List [ownRef, List outputs])`, where the
/// caller passes `out_ref_data(own_ref)` and each output's `tx_out_data`.
pub fn lock_message(own_ref: &PlutusData, outputs: &[PlutusData]) -> [u8; 32] {
    use blake2::digest::consts::U32;
    use blake2::{Blake2b, Digest as _};
    let signed = data::list(vec![own_ref.clone(), data::list(outputs.to_vec())]);
    Blake2b::<U32>::digest(serialise_data(&signed)).into()
}

/// The spends [`wrapper_cases`] is made of, with the key that signed them.
///
/// RNG: `ChaCha20Rng::seed_from_u64(seed ^ 0x5752_4150)`, then
/// `Key::generate`; then for case k in 0..4, in this order: the transaction
/// id (32 bytes), `own_ref`'s transaction id (32), the lock's script hash
/// (28), the payee's key hash (28), then the signer's draws (its nonce and
/// sampler seeds). Each case spends one input, the lock (5 ada, inline
/// datum `B pk`, an 897-byte Falcon-512 key), at `own_ref` index 0, to one
/// output, the payee's 4.7 ada with no datum; fee 0.3 ada; no signatories;
/// the redeemer is `B sig`, the 666-byte `Key::sign` over [`lock_message`].
pub fn lock_spends(seed: u64) -> (Key, Vec<SpendContext>) {
    let mut rng = ChaCha20Rng::seed_from_u64(seed ^ WRAPPER_SALT);
    let key = Key::generate(&mut rng);
    let spends = (0..WRAPPER_CASES)
        .map(|_| {
            let tx_id = drawn_array::<32>(&mut rng);
            let own_ref = OutRef {
                tx_id: drawn_array::<32>(&mut rng),
                index: 0,
            };
            let lock = Address {
                payment: Credential::Script(drawn_array::<28>(&mut rng)),
                stake: None,
            };
            let payee = Address {
                payment: Credential::PubKey(drawn_array::<28>(&mut rng)),
                stake: None,
            };
            let datum = data::bytes(&key.pk);
            let input = TxOut {
                address: lock,
                lovelace: LOCKED_LOVELACE,
                datum: OutDatum::Inline(datum.clone()),
            };
            let outputs = vec![TxOut {
                address: payee,
                lovelace: LOCKED_LOVELACE - SPEND_FEE,
                datum: OutDatum::None,
            }];
            let msg = lock_message(
                &out_ref_data(&own_ref),
                &outputs.iter().map(tx_out_data).collect::<Vec<_>>(),
            );
            let sig = key.sign(&mut rng, &msg);
            SpendContext {
                tx_id,
                inputs: vec![(own_ref.clone(), input)],
                outputs,
                fee: SPEND_FEE,
                signatories: vec![],
                own_ref,
                datum: Some(datum),
                redeemer: data::bytes(&sig),
            }
        })
        .collect();
    (key, spends)
}

/// The mock ScriptContexts `bench` runs `[[wrapper candidate] context]` on
/// (`fidelity_wrapper_fee`, reported, never ranked): four spends of the
/// stateless lock ([`lock_spends`]). The wrapper reads the lock's datum
/// `B pk`, computes the message with [`lock_message`], calls the candidate
/// on `(B pk, B message, redeemer)`, and accepts only if it returns `True`.
pub fn wrapper_cases(seed: u64) -> Vec<WrapperCase> {
    lock_spends(seed)
        .1
        .iter()
        .map(|c| WrapperCase {
            context: c.to_data(),
        })
        .collect()
}
