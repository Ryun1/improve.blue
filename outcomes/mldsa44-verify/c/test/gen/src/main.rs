//! Test cases for the C library, made and judged by RustCrypto `ml-dsa` 0.1.2, an implementation that
//! shares no code with it.
//!
//! ```text
//! gen differential    every message length 0 to 1,024, then 4,096, 16,383 and 16,384: a valid
//!                     signature, then the same case with one bit flipped, then a few signatures of
//!                     another M' (a context, HashML-DSA's first byte, no prefix)
//! gen bench           16 valid cases for each of the lengths `make bench` times
//! ```
//!
//! A line is what `../lines.py` prints: name, 1 or 0, public key, message (`-` when empty), signature.
//! The 1 or 0 is always the crate's own answer. The way of making keys and signatures is that of
//! `challenges/mldsa44-verify/judge/harness/src/mldsa.rs`. Everything comes from SHAKE256 of a label, so
//! every run and every machine prints the same bytes.

use ml_dsa::signature::Keypair;
use ml_dsa::{EncodedVerifyingKey, MlDsa44, Signature, SigningKey, VerifyingKey, B32};
use sha3::digest::{ExtendableOutput, Update, XofReader};
use sha3::Shake256;
use std::io::{BufWriter, Write};

fn random(label: &str, n: usize, len: usize) -> Vec<u8> {
    let mut h = Shake256::default();
    h.update(b"outcomes/mldsa44-verify ");
    h.update(label.as_bytes());
    h.update(&(n as u64).to_le_bytes());
    let mut out = vec![0u8; len];
    h.finalize_xof().read(&mut out);
    out
}

fn b32(label: &str, n: usize) -> B32 {
    B32::try_from(&random(label, n, 32)[..]).expect("32 bytes")
}

/// The crate's answer: FIPS 204 verify, pure, empty context.
fn verify(pk: &[u8], msg: &[u8], sig: &[u8]) -> bool {
    let key = EncodedVerifyingKey::<MlDsa44>::try_from(pk).expect("a key of 1,312 bytes");
    match Signature::<MlDsa44>::try_from(sig) {
        Ok(s) => VerifyingKey::<MlDsa44>::decode(&key).verify_with_context(msg, &[], &s),
        Err(_) => false,
    }
}

struct Case {
    pk: Vec<u8>,
    msg: Vec<u8>,
    sig: Vec<u8>,
}

/// Key `key`, and its signature over the message bytes `parts` (M'), hedged with randomness of `n`.
fn sign(key: usize, n: usize, parts: &[&[u8]], msg: &[u8]) -> Case {
    let sk = SigningKey::<MlDsa44>::from_seed(&b32("key", key));
    let sig = sk.expanded_key().sign_internal(parts, &b32("rnd", n));
    Case {
        pk: sk.verifying_key().encode().to_vec(),
        msg: msg.to_vec(),
        sig: sig.encode().to_vec(),
    }
}

fn print(out: &mut impl Write, name: &str, c: &Case, want: Option<bool>) {
    let valid = verify(&c.pk, &c.msg, &c.sig);
    if let Some(w) = want {
        assert_eq!(valid, w, "{name}: the crate's answer");
    }
    let msg = if c.msg.is_empty() { "-".into() } else { hex::encode(&c.msg) };
    let (pk, sig) = (hex::encode(&c.pk), hex::encode(&c.sig));
    writeln!(out, "{name} {} {pk} {msg} {sig}", u8::from(valid)).expect("stdout");
}

fn differential(out: &mut impl Write) {
    for len in (0..=1024).chain([4096, 16383, 16384]) {
        let msg = random("msg", len, len);
        let mut c = sign(len, len, &[&[0, 0], &msg], &msg);
        print(out, &format!("len{len}.valid"), &c, Some(true));
        // One bit of the message, the signature or the key, in turn, at a place drawn for the length.
        let r = random("flip", len, 8);
        let at = u64::from_le_bytes(r.try_into().expect("8 bytes")) as usize;
        let (what, target) = match len % 3 {
            1 => ("message", &mut c.msg),
            2 => ("signature", &mut c.sig),
            _ => ("key", &mut c.pk),
        };
        let bit = at % (8 * target.len());
        target[bit / 8] ^= 1 << (bit % 8);
        print(out, &format!("len{len}.{what}-bit{bit}"), &c, None);
    }
    // Genuine signatures of the wrong M'. The right one is 00 00 msg.
    for len in [0, 1, 32, 67, 68, 69, 70, 71, 204, 205, 206, 1024] {
        let msg = random("msg", len, len);
        for (name, parts) in [
            ("context", &[&[0, 1, 7][..], &msg][..]),
            ("prehash-byte", &[&[1, 0][..], &msg][..]),
            ("no-prefix", &[&msg[..]][..]),
            ("one-zero", &[&[0][..], &msg][..]),
        ] {
            print(out, &format!("len{len}.{name}"), &sign(len, len, parts, &msg), Some(false));
        }
    }
}

fn bench(out: &mut impl Write) {
    for len in [32, 1024, 16384] {
        for i in 0..16 {
            let msg = random("bench", len + i, len);
            let c = sign(i, len + i, &[&[0, 0], &msg], &msg);
            print(out, &format!("bench{len}.{i}"), &c, Some(true));
        }
    }
}

fn main() {
    let mut out = BufWriter::new(std::io::stdout().lock());
    match std::env::args().nth(1).as_deref() {
        Some("differential") => differential(&mut out),
        Some("bench") => bench(&mut out),
        _ => {
            eprintln!("usage: gen differential|bench");
            std::process::exit(2);
        }
    }
    out.flush().expect("stdout");
}
