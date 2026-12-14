//! Falcon-512 verification, written from the round-3 specification v1.2
//! (falcon.pdf, 2020-10-01), integer arithmetic only. Section and algorithm
//! numbers refer to that document.
//!
//! - Public key (3.11.4): header 0x00 + logn = 0x09, then 512 values of 14
//!   bits, big-endian bit order (3.11.1), each in 0..q-1. 1 + 896 = 897 bytes.
//! - Signature (3.11.3): header 0cc1nnnn = 0x39 (cc = 01 compressed, logn 9),
//!   the 40-byte nonce r, then Compress(s2, slen) (Alg 17) with
//!   slen = 8 * sbytelen - 328 = 5000 bits for sbytelen = 666 (Table 3.3).
//! - HashToPoint (Alg 3): SHAKE256(r || m), 16-bit big-endian draws t, keep
//!   t mod q when t < floor(2^16 / q) * q = 61445.
//! - Verify (Alg 16): s1 = c - s2 h mod q, centred to [-6144, 6144]; accept
//!   when ||s1||^2 + ||s2||^2 <= floor(beta^2) = 34,034,726 (Table 3.3).
//! - Decompress (Alg 18) plus the reference code's |s| <= 2047 check
//!   (codec.c `comp_decode`, "m > 2047"): Alg 18 itself has no magnitude
//!   check.
//!
//! Where the pseudo-code and the round-3 reference C code differ, this
//! module follows the reference code (the challenge's contract): a key value
//! of q or more, an s2 magnitude over 2,047, a header other than 0x09 / 0x39
//! and running out of bits inside a value are all rejections.
//!
//! `Lax` switches turn individual checks off (the mutant verifiers).
//! [`construct`] builds a key and signature body for chosen s1 and s2, for
//! the shapes the crate's signer cannot give.

// The ring arithmetic indexes several polynomials by the same i, as the
// specification writes it.
#![allow(clippy::needless_range_loop)]

use sha3::digest::{ExtendableOutput, Update, XofReader};
use sha3::Shake256;

pub use super::{BOUND, PK_LEN, SIG_LEN};

pub const N: usize = 512;
pub const Q: u32 = 12289;
pub const QI: i64 = 12289;
pub const COMP_LEN: usize = SIG_LEN - super::sig_off::BODY; // 625 bytes
pub const SLEN_BITS: usize = 8 * SIG_LEN - 328; // 5000
pub const PK_HEAD: u8 = 0x09;
pub const SIG_HEAD: u8 = 0x39;
pub const H2P_LIMIT: u32 = 61445; // floor(65536 / q) * q = 5 * 12289

pub type Poly = [i64; N];

#[derive(Clone, Copy, Debug, Default)]
pub struct Lax {
    /// key values >= q accepted and reduced mod q
    pub key_range: bool,
    /// a zero coefficient with the sign bit set is accepted (as 0)
    pub neg_zero: bool,
    /// bits after the last coefficient (unused bits of its byte and the zero padding) not checked
    pub padding: bool,
    /// no |s2_i| <= 2047 check in the decoder
    pub magnitude: bool,
    /// squared norm summed in a wrapping u32
    pub norm32: bool,
    /// accept norm <= bound + 1
    pub bound_plus1: bool,
    /// accept norm < bound (a stricter, wrong comparison)
    pub bound_lt: bool,
    /// header bytes of key and signature not checked
    pub header: bool,
    /// running out of bits inside a unary part ends the coefficient (as if the 1 were there)
    pub eof: bool,
}

impl Lax {
    pub fn parse(s: &str) -> Lax {
        let mut l = Lax::default();
        for w in s.split(',').filter(|w| !w.is_empty()) {
            match w {
                "key_range" => l.key_range = true,
                "neg_zero" => l.neg_zero = true,
                "padding" => l.padding = true,
                "magnitude" => l.magnitude = true,
                "norm32" => l.norm32 = true,
                "bound_plus1" => l.bound_plus1 = true,
                "bound_lt" => l.bound_lt = true,
                "header" => l.header = true,
                "eof" => l.eof = true,
                _ => panic!("unknown lax switch {w}"),
            }
        }
        l
    }
    pub const ALL: [&'static str; 9] = [
        "key_range",
        "neg_zero",
        "padding",
        "magnitude",
        "norm32",
        "bound_plus1",
        "bound_lt",
        "header",
        "eof",
    ];
}

// ---------------------------------------------------------------- bits

struct BitReader<'a> {
    d: &'a [u8],
    pos: usize,
}
impl<'a> BitReader<'a> {
    fn total(&self) -> usize {
        self.d.len() * 8
    }
    fn bit(&mut self) -> Option<u32> {
        if self.pos >= self.total() {
            return None;
        }
        let b = (self.d[self.pos >> 3] >> (7 - (self.pos & 7))) & 1;
        self.pos += 1;
        Some(b as u32)
    }
}

#[derive(Default)]
pub struct BitWriter {
    pub bits: Vec<u8>, // one bit per entry
}
impl BitWriter {
    pub fn push(&mut self, b: u32) {
        self.bits.push(b as u8 & 1);
    }
    pub fn push_n(&mut self, v: u32, n: u32) {
        for j in (0..n).rev() {
            self.push((v >> j) & 1);
        }
    }
    /// Pack into exactly `nbytes` bytes (zero-padded); None if it does not fit.
    pub fn bytes(&self, nbytes: usize) -> Option<Vec<u8>> {
        if self.bits.len() > nbytes * 8 {
            return None;
        }
        let mut out = vec![0u8; nbytes];
        for (i, &b) in self.bits.iter().enumerate() {
            out[i >> 3] |= b << (7 - (i & 7));
        }
        Some(out)
    }
}

// ---------------------------------------------------------------- keys

/// Decode an 897-byte public key (3.11.4).
pub fn decode_pk(pk: &[u8], lax: Lax) -> Option<[u16; N]> {
    if pk.len() != PK_LEN {
        return None;
    }
    if !lax.header && pk[0] != PK_HEAD {
        return None;
    }
    let mut r = BitReader {
        d: &pk[1..],
        pos: 0,
    };
    let mut h = [0u16; N];
    for hi in h.iter_mut() {
        let mut v = 0u32;
        for _ in 0..14 {
            v = (v << 1) | r.bit()?;
        }
        if v >= Q {
            if !lax.key_range {
                return None;
            }
            v %= Q;
        }
        *hi = v as u16;
    }
    Some(h)
}

/// Encode 512 values (each < 2^14; values >= q allowed, for the traps) with a header.
pub fn encode_pk_raw(head: u8, vals: &[u16]) -> Vec<u8> {
    assert_eq!(vals.len(), N);
    let mut w = BitWriter::default();
    for &v in vals {
        assert!(v < 16384);
        w.push_n(v as u32, 14);
    }
    let mut out = vec![head];
    out.extend(w.bytes(896).unwrap());
    out
}

pub fn encode_pk(h: &Poly) -> Vec<u8> {
    let v: Vec<u16> = h.iter().map(|&x| x.rem_euclid(QI) as u16).collect();
    encode_pk_raw(PK_HEAD, &v)
}

// ---------------------------------------------------------------- compression

/// Compress (Alg 17) to a bit list, no length limit and no range check
/// (the caller decides; used to build malformed cases too).
pub fn compress_bits(s: &[i64]) -> BitWriter {
    let mut w = BitWriter::default();
    for &x in s {
        w.push((x < 0) as u32);
        let a = x.unsigned_abs() as u32;
        w.push_n(a & 0x7F, 7);
        let k = a >> 7;
        for _ in 0..k {
            w.push(0);
        }
        w.push(1);
    }
    w
}

/// Compress (Alg 17) into exactly `COMP_LEN` bytes; None if a coefficient is
/// outside [-2047, 2047] (reference codec.c) or the encoding exceeds 5,000 bits.
pub fn compress(s: &[i64]) -> Option<Vec<u8>> {
    if s.iter().any(|&x| !(-2047..=2047).contains(&x)) {
        return None;
    }
    compress_bits(s).bytes(COMP_LEN)
}

/// Number of bits Compress uses for s (without padding).
pub fn comp_bits(s: &[i64]) -> usize {
    s.iter()
        .map(|&x| 9 + (x.unsigned_abs() >> 7) as usize)
        .sum()
}

/// Decompress (Alg 18) of the 625-byte body, with the reference |s| <= 2047 check.
pub fn decompress(body: &[u8], lax: Lax) -> Option<Poly> {
    if body.len() != COMP_LEN {
        return None; // Alg 18 lines 1-2
    }
    let mut r = BitReader { d: body, pos: 0 };
    let mut s = [0i64; N];
    for si in s.iter_mut() {
        let sign = r.bit()?;
        let mut low = 0u32;
        for _ in 0..7 {
            low = (low << 1) | r.bit()?;
        }
        let mut k = 0u32;
        loop {
            match r.bit() {
                Some(1) => break,
                Some(_) => {
                    k += 1;
                    if !lax.magnitude && low + 128 * k > 2047 {
                        return None; // reference: m > 2047
                    }
                }
                None => {
                    if lax.eof {
                        break;
                    }
                    return None;
                }
            }
        }
        let m = (low + 128 * k) as i64;
        if m == 0 && sign == 1 && !lax.neg_zero {
            return None; // Alg 18 lines 9-10
        }
        *si = if sign == 1 { -m } else { m };
    }
    if !lax.padding {
        while let Some(b) = r.bit() {
            if b != 0 {
                return None; // Alg 18 lines 12-13; 3.11.3 padding bytes must be zero
            }
        }
    }
    Some(s)
}

// ---------------------------------------------------------------- HashToPoint

pub struct H2P {
    pub c: Poly,
    /// every 16-bit value drawn, in order (accepted and rejected)
    pub draws: Vec<u16>,
}
impl H2P {
    pub fn rejections(&self) -> usize {
        self.draws.len() - N
    }
    /// SHAKE256 output blocks (136 bytes each) the squeeze touches.
    pub fn squeeze_blocks(&self) -> usize {
        (2 * self.draws.len()).div_ceil(136)
    }
}

/// HashToPoint (Alg 3) over nonce || msg.
pub fn hash_to_point(nonce: &[u8], msg: &[u8]) -> H2P {
    let mut h = Shake256::default();
    h.update(nonce);
    h.update(msg);
    let mut rd = h.finalize_xof();
    let mut c = [0i64; N];
    let mut draws = Vec::with_capacity(560);
    let mut i = 0;
    while i < N {
        let mut b = [0u8; 2];
        rd.read(&mut b);
        let t = ((b[0] as u32) << 8) | b[1] as u32;
        draws.push(t as u16);
        if t < H2P_LIMIT {
            c[i] = (t % Q) as i64;
            i += 1;
        }
    }
    H2P { c, draws }
}

// ---------------------------------------------------------------- ring arithmetic

pub fn modq(x: i64) -> i64 {
    x.rem_euclid(QI)
}

/// Centre into [-6144, 6144] (Alg 16 line 5: ceil(-q/2) .. floor(q/2)).
pub fn centre(x: i64) -> i64 {
    let v = modq(x);
    if v > (QI / 2) {
        v - QI
    } else {
        v
    }
}

/// a * b mod (x^512 + 1, q), schoolbook.
pub fn mul(a: &Poly, b: &Poly) -> Poly {
    let mut acc = [0i64; 2 * N];
    for i in 0..N {
        if a[i] == 0 {
            continue;
        }
        let ai = modq(a[i]);
        for j in 0..N {
            acc[i + j] += ai * modq(b[j]);
        }
    }
    let mut r = [0i64; N];
    for i in 0..N {
        r[i] = modq(acc[i] - acc[i + N]);
    }
    r
}

fn powmod(mut b: i64, mut e: u64) -> i64 {
    let mut r = 1i64;
    b = modq(b);
    while e > 0 {
        if e & 1 == 1 {
            r = r * b % QI;
        }
        b = b * b % QI;
        e >>= 1;
    }
    r
}

/// psi: a primitive 1024th root of unity mod q (so psi^512 = -1).
fn psi() -> i64 {
    for g in 2..QI {
        // 12288 = 2^12 * 3
        if powmod(g, 6144) != 1 && powmod(g, 4096) != 1 {
            return powmod(g, 12288 / 1024);
        }
    }
    unreachable!()
}

/// Inverse of s in Z_q[x]/(x^512+1), or None if not invertible. Naive
/// evaluation at the 512 roots psi^(2i+1) of x^512+1 and interpolation.
pub fn inverse(s: &Poly) -> Option<Poly> {
    let p = psi();
    let mut pw = vec![1i64; 2 * N];
    for k in 1..2 * N {
        pw[k] = pw[k - 1] * p % QI;
    }
    let mut ev = vec![0i64; N];
    for i in 0..N {
        let e = 2 * i + 1;
        let mut acc = 0i64;
        for j in 0..N {
            acc = (acc + modq(s[j]) * pw[(e * j) % (2 * N)]) % QI;
        }
        if acc == 0 {
            return None;
        }
        ev[i] = powmod(acc, (QI - 2) as u64);
    }
    let ninv = powmod(N as i64, (QI - 2) as u64);
    let mut r = [0i64; N];
    for j in 0..N {
        let mut acc = 0i64;
        for i in 0..N {
            let e = ((2 * i + 1) * j) % (2 * N);
            acc = (acc + ev[i] * pw[(2 * N - e) % (2 * N)]) % QI;
        }
        r[j] = acc * ninv % QI;
    }
    Some(r)
}

/// h = (c - s1) * s2^-1: a key under which (nonce, s2) is a signature of a
/// message hashing to c with s1 as its first half (3.10: s1 = c - s2 h).
fn solve_h(c: &Poly, s1: &Poly, s2: &Poly) -> Option<Poly> {
    let inv = inverse(s2)?;
    let mut d = [0i64; N];
    for i in 0..N {
        d[i] = modq(c[i] - s1[i]);
    }
    Some(mul(&d, &inv))
}

/// The 897-byte key h = (c - s1) * s2^-1 and the 625-byte signature body
/// Compress(s2), for a chosen s1 (centred, |s1_i| <= 6144) and s2: with any
/// nonce and message whose HashToPoint is c, `sig_bytes(SIG_HEAD, nonce,
/// body)` verifies to exactly these s1 and s2 (when the norm is in bound and
/// every |s2_i| <= 2047). None when s2 is not invertible mod (x^512 + 1, q).
///
/// The body is Compress(s2) with no range check ([`compress_bits`]) cut to
/// its first 5,000 bits and zero padded: an s2 of magnitude 2,048 is encoded
/// as written, and one that needs more than 5,000 bits loses its last bits
/// (an s2 needing 5,001 gives a body whose final terminator is missing).
pub fn construct(c: &Poly, s1: &Poly, s2: &Poly) -> Option<(Vec<u8>, Vec<u8>)> {
    let h = solve_h(c, s1, s2)?;
    let mut bits = compress_bits(s2);
    bits.bits.truncate(SLEN_BITS);
    let body = bits.bytes(COMP_LEN).expect("5,000 bits fit 625 bytes");
    Some((encode_pk(&h), body))
}

// ---------------------------------------------------------------- verify

#[derive(Debug, Clone)]
pub struct Info {
    pub norm: u64,
    pub s2_bits: usize,
    pub blocks: usize,
    pub rejections: usize,
}

/// Verify (Alg 16) with the padded 666-byte signature; Err(reason) on reject.
pub fn verify_info(pk: &[u8], msg: &[u8], sig: &[u8], lax: Lax) -> Result<Info, &'static str> {
    if sig.len() != SIG_LEN {
        return Err("sig length");
    }
    if !lax.header && sig[0] != SIG_HEAD {
        return Err("sig header");
    }
    let h = decode_pk(pk, lax).ok_or("pk decode")?;
    let s2 = decompress(&sig[41..], lax).ok_or("sig decode")?;
    let hp = hash_to_point(&sig[1..41], msg);
    let mut hh = [0i64; N];
    for i in 0..N {
        hh[i] = h[i] as i64;
    }
    let s2h = mul(&s2, &hh);
    let mut norm: u64 = 0;
    let mut n32: u32 = 0;
    for i in 0..N {
        let s1 = centre(hp.c[i] - s2h[i]);
        norm += (s1 * s1) as u64;
        n32 = n32.wrapping_add((s1 * s1) as u32);
    }
    for &x in s2.iter() {
        norm += (x * x) as u64;
        n32 = n32.wrapping_add((x * x) as u32);
    }
    let info = Info {
        norm,
        s2_bits: comp_bits(&s2),
        blocks: hp.squeeze_blocks(),
        rejections: hp.rejections(),
    };
    let n = if lax.norm32 { n32 as u64 } else { norm };
    let ok = if lax.bound_lt {
        n < BOUND
    } else if lax.bound_plus1 {
        n <= BOUND + 1
    } else {
        n <= BOUND
    };
    if ok {
        Ok(info)
    } else {
        Err("norm")
    }
}

pub fn verify(pk: &[u8], msg: &[u8], sig: &[u8], lax: Lax) -> bool {
    verify_info(pk, msg, sig, lax).is_ok()
}

/// s1 of a signature under a key (centred), for statistics and mutation.
pub fn s1_of(h: &[u16; N], c: &Poly, s2: &Poly) -> Poly {
    let mut hh = [0i64; N];
    for i in 0..N {
        hh[i] = h[i] as i64;
    }
    let s2h = mul(s2, &hh);
    let mut s1 = [0i64; N];
    for i in 0..N {
        s1[i] = centre(c[i] - s2h[i]);
    }
    s1
}

/// Build the 666-byte signature from a nonce and a compressed body.
pub fn sig_bytes(head: u8, nonce: &[u8], body: &[u8]) -> Vec<u8> {
    assert_eq!(nonce.len(), 40);
    assert_eq!(body.len(), COMP_LEN);
    let mut s = vec![head];
    s.extend_from_slice(nonce);
    s.extend_from_slice(body);
    s
}
