//! The Falcon-512 test-case generator (`harness::falcon`): the two official vectors verify under the
//! crate (`fn-dsa` 0.2.0, original Falcon) and under the from-spec module (`harness::falcon::spec`), and
//! their bit flips do not; generation is a function of its seed; the two verifiers agree on fresh and
//! flipped signatures; `spec::construct` builds the shapes the edge cases need (a norm exactly at the
//! bound, an s2 value of ±2,047, an s1 value of 5,833) and those just past them, which both refuse;
//! and the encoding checks the round-3 reference code makes (a key value ≥ q and a wrong header, which
//! the specification's pseudo-code does not check; a negative zero and a non-zero padding bit, which it
//! does) are made by both verifiers, and the from-spec one accepts each once its `Lax` switch is on.
//! The Python reference (`crosscheck/falcon_ref.py`, stdlib only) gives the same answers on the
//! official vectors and on the fresh and flipped signatures. The bytes of seed 1's workload and verify
//! cases, and of seed 1000's workload (the targets' workload), are pinned by their sha256, so that a
//! machine whose signer gives other bytes fails.

use harness::falcon::spec::{self, Lax, Poly, N, Q};
use harness::falcon::{
    sig_off, vectors, verify, verify_spec, Key, BOUND, NONCE_LEN, PK_LEN, SIG_LEN,
};
use rand_chacha::ChaCha20Rng;
use rand_core::{RngCore, SeedableRng};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Command;

fn falcon_ref() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../crosscheck/falcon_ref.py")
}

type Case = (String, Vec<u8>, Vec<u8>, Vec<u8>, bool);

/// Writes `cases` as JSON lines and runs `python3 -I -B falcon_ref.py --check` on them; returns the
/// per-case verdicts and the summary line.
fn python_check(file: &str, cases: &[Case]) -> (Vec<bool>, Value) {
    let path = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("{file}.jsonl"));
    let text: String = cases
        .iter()
        .map(|(n, pk, m, s, e)| {
            format!(
                "{}\n",
                json!({"name": n, "pk": hex::encode(pk), "msg": hex::encode(m), "sig": hex::encode(s), "expect": e})
            )
        })
        .collect();
    std::fs::write(&path, text).unwrap();
    let out = Command::new("python3")
        .args(["-I", "-B"])
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .arg(falcon_ref())
        .args(["--check", path.to_str().unwrap()])
        .output()
        .expect("python3 runs");
    let stdout = String::from_utf8(out.stdout).unwrap();
    assert!(
        out.status.code().is_some(),
        "falcon_ref.py was killed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let mut verdicts = Vec::new();
    let mut summary = Value::Null;
    for l in stdout.lines() {
        let v: Value = serde_json::from_str(l).unwrap_or_else(|e| panic!("{e}: {stdout}"));
        if v["summary"] == json!(true) {
            summary = v;
        } else {
            verdicts.push(v["ref"].as_bool().unwrap());
        }
    }
    (verdicts, summary)
}

fn drawn(rng: &mut ChaCha20Rng, n: usize) -> Vec<u8> {
    let mut v = vec![0u8; n];
    rng.fill_bytes(&mut v);
    v
}

fn below(rng: &mut ChaCha20Rng, n: usize) -> usize {
    (rng.next_u32() % n as u32) as usize
}

fn flip_bit(v: &[u8], bit: usize) -> Vec<u8> {
    let mut t = v.to_vec();
    t[bit / 8] ^= 0x80 >> (bit % 8);
    t
}

#[test]
fn official_vectors() {
    let vs = vectors();
    let names: Vec<&str> = vs.iter().map(|v| v.name).collect();
    assert_eq!(names, ["kat0", "kat1"]);
    let mut cases: Vec<Case> = Vec::new();
    for v in &vs {
        assert!(v.valid);
        assert_eq!((v.pk.len(), v.sig.len()), (PK_LEN, SIG_LEN));
        assert_eq!((v.pk[0], v.sig[sig_off::HEADER]), (0x09, 0x39));
        assert!(verify(&v.pk, &v.msg, &v.sig), "{}: crate", v.name);
        assert!(verify_spec(&v.pk, &v.msg, &v.sig), "{}: spec", v.name);
        cases.push((
            v.name.to_string(),
            v.pk.clone(),
            v.msg.clone(),
            v.sig.clone(),
            true,
        ));
    }
    // The KAT's message lengths are 33·(count+1).
    assert_eq!((vs[0].msg.len(), vs[1].msg.len()), (33, 66));
    let v0 = &vs[0];
    let msg_flip = flip_bit(&v0.msg, 7);
    let sig_flip = flip_bit(&v0.sig, 8 * 100 + 3);
    for (what, msg, sig) in [
        ("msg_flip", &msg_flip, &v0.sig),
        ("sig_flip", &v0.msg, &sig_flip),
    ] {
        assert!(!verify(&v0.pk, msg, sig), "kat0.{what}: crate");
        assert!(!verify_spec(&v0.pk, msg, sig), "kat0.{what}: spec");
        cases.push((
            format!("kat0.{what}"),
            v0.pk.clone(),
            msg.clone(),
            sig.clone(),
            false,
        ));
    }
    let (verdicts, summary) = python_check("official", &cases);
    assert_eq!(verdicts, [true, true, false, false], "{summary}");
    assert_eq!(summary["mismatches"], json!(0), "{summary}");
}

#[test]
fn deterministic() {
    let run = || {
        let mut rng = ChaCha20Rng::seed_from_u64(7);
        let k = Key::generate(&mut rng);
        let msg = drawn(&mut rng, 32);
        let sig = k.sign(&mut rng, &msg);
        let nonce: [u8; NONCE_LEN] = drawn(&mut rng, NONCE_LEN).try_into().unwrap();
        let sig2 = k.sign_with_nonce(&mut rng, &nonce, &msg);
        let raw = k.sign_fndsa_raw(&mut rng, &msg);
        (k.pk, msg, sig, nonce, sig2, raw)
    };
    let a = run();
    assert_eq!(a, run());
    let (pk, msg, sig, nonce, sig2, raw) = a;
    assert_eq!(sig.len(), SIG_LEN);
    assert_eq!(sig[sig_off::HEADER], 0x39);
    assert!(verify(&pk, &msg, &sig) && verify_spec(&pk, &msg, &sig));
    // sign_with_nonce puts the chosen nonce in the signature.
    assert_eq!(&sig2[sig_off::NONCE..sig_off::BODY], &nonce);
    assert!(verify(&pk, &msg, &sig2) && verify_spec(&pk, &msg, &sig2));
    // The FN-DSA draft's hashing gives a signature original Falcon refuses.
    assert_eq!(raw.len(), SIG_LEN);
    assert!(!verify(&pk, &msg, &raw) && !verify_spec(&pk, &msg, &raw));
    assert!(harness::falcon::verify_fndsa_raw(&pk, &msg, &raw));
}

#[test]
fn spec_and_crate_agree() {
    let mut rng = ChaCha20Rng::seed_from_u64(0x5345_4544);
    let keys: Vec<Key> = (0..5).map(|_| Key::generate(&mut rng)).collect();
    let mut cases: Vec<Case> = Vec::new();
    for i in 0..50 {
        let k = &keys[i % keys.len()];
        let len = if i % 2 == 0 {
            32
        } else {
            below(&mut rng, 1025)
        };
        let msg = drawn(&mut rng, len);
        let sig = k.sign(&mut rng, &msg);
        assert!(verify(&k.pk, &msg, &sig), "fresh {i}");
        assert_eq!(
            verify(&k.pk, &msg, &sig),
            verify_spec(&k.pk, &msg, &sig),
            "fresh {i}"
        );
        cases.push((
            format!("fresh{i}"),
            k.pk.to_vec(),
            msg.clone(),
            sig.clone(),
            true,
        ));
        // One bit of pk ‖ msg ‖ sig.
        let total = 8 * (PK_LEN + msg.len() + SIG_LEN);
        let b = below(&mut rng, total);
        let (pk, m, s) = if b < 8 * PK_LEN {
            (flip_bit(&k.pk, b), msg.clone(), sig.clone())
        } else if b < 8 * (PK_LEN + msg.len()) {
            (k.pk.to_vec(), flip_bit(&msg, b - 8 * PK_LEN), sig.clone())
        } else {
            (
                k.pk.to_vec(),
                msg.clone(),
                flip_bit(&sig, b - 8 * (PK_LEN + msg.len())),
            )
        };
        let c = verify(&pk, &m, &s);
        assert_eq!(c, verify_spec(&pk, &m, &s), "flip {i} at bit {b}");
        cases.push((format!("flip{i}@{b}"), pk, m, s, c));
    }
    let (verdicts, summary) = python_check("agree", &cases);
    assert_eq!(verdicts.len(), 100, "{summary}");
    assert_eq!(summary["mismatches"], json!(0), "{summary}");
}

/// Integer-only bell-shaped draw: the sum of three uniforms in [-a, a].
fn bell_poly(rng: &mut ChaCha20Rng, a: i64) -> Poly {
    let mut p = [0i64; N];
    for x in p.iter_mut() {
        *x = (0..3)
            .map(|_| (rng.next_u32() % (2 * a as u32 + 1)) as i64 - a)
            .sum();
    }
    p
}

fn sq(p: &Poly) -> u64 {
    p.iter().map(|&x| (x * x) as u64).sum()
}

/// (pk, msg, sig) for chosen s1 and s2: a fresh message and nonce, c = HashToPoint, then
/// `spec::construct`. Panics when s2 is not invertible (not for these draws).
fn build(rng: &mut ChaCha20Rng, s1: &Poly, s2: &Poly) -> (Vec<u8>, Vec<u8>, Vec<u8>) {
    let msg = drawn(rng, 32);
    let nonce = drawn(rng, NONCE_LEN);
    let c = spec::hash_to_point(&nonce, &msg).c;
    let (pk, body) = spec::construct(&c, s1, s2).expect("s2 is invertible");
    (pk, msg, spec::sig_bytes(spec::SIG_HEAD, &nonce, &body))
}

/// s1 and s2 with ‖s1‖² + ‖s2‖² exactly `target`: twelve s1 slots zeroed and refilled greedily.
fn norm_exact(rng: &mut ChaCha20Rng, target: u64) -> (Poly, Poly) {
    loop {
        let s2 = bell_poly(rng, 150);
        let mut s1 = bell_poly(rng, 150);
        let pos: Vec<usize> = (0..12).map(|i| i * 41).collect();
        for &j in &pos {
            s1[j] = 0;
        }
        let base = sq(&s1) + sq(&s2);
        if base > target {
            continue;
        }
        let mut rem = target - base;
        for &j in &pos {
            let v = (rem as f64).sqrt() as u64;
            let v = (v.saturating_sub(2)..=v + 2)
                .filter(|x| x * x <= rem)
                .max()
                .unwrap()
                .min(6144);
            rem -= v * v;
            s1[j] = v as i64;
        }
        if rem == 0 && spec::comp_bits(&s2) <= spec::SLEN_BITS {
            return (s1, s2);
        }
    }
}

fn both(pk: &[u8], msg: &[u8], sig: &[u8]) -> (bool, bool) {
    (verify(pk, msg, sig), verify_spec(pk, msg, sig))
}

#[test]
fn constructed_cases_hit_their_shapes() {
    let mut rng = ChaCha20Rng::seed_from_u64(0x434f_4e53);
    let lax = |s: &str| Lax::parse(s);

    // The norm exactly at the bound: accepted; one over: refused (but by a `<= bound + 1` verifier).
    let (s1, s2) = norm_exact(&mut rng, BOUND);
    let (pk, msg, sig) = build(&mut rng, &s1, &s2);
    assert_eq!(
        spec::verify_info(&pk, &msg, &sig, Lax::default())
            .unwrap()
            .norm,
        BOUND
    );
    assert_eq!(both(&pk, &msg, &sig), (true, true), "norm = bound");
    assert!(!spec::verify(&pk, &msg, &sig, lax("bound_lt")));
    let (s1, s2) = norm_exact(&mut rng, BOUND + 1);
    let (pk, msg, sig) = build(&mut rng, &s1, &s2);
    assert_eq!(both(&pk, &msg, &sig), (false, false), "norm = bound + 1");
    assert!(spec::verify(&pk, &msg, &sig, lax("bound_plus1")));

    // An s2 value of 2,047 is accepted; 2,048 is refused (the reference decoder's cap) with the norm in bound.
    for (v, ok) in [
        (2047i64, true),
        (-2047, true),
        (2048, false),
        (-2048, false),
    ] {
        let s1 = bell_poly(&mut rng, 120);
        let mut s2 = bell_poly(&mut rng, 120);
        s2[below(&mut rng, N)] = v;
        assert!(sq(&s1) + sq(&s2) <= BOUND);
        let (pk, msg, sig) = build(&mut rng, &s1, &s2);
        assert_eq!(both(&pk, &msg, &sig), (ok, ok), "s2 value {v}");
        assert!(
            spec::verify(&pk, &msg, &sig, lax("magnitude")),
            "s2 value {v}, lax magnitude"
        );
    }

    // An s1 value of 5,833 (5,833² = 34,023,889, the largest a valid signature can hold), s2 a monomial.
    for v in [5833i64, -5833] {
        let mut s2 = [0i64; N];
        s2[below(&mut rng, N)] = 1;
        let mut s1 = [0i64; N];
        for x in s1.iter_mut() {
            *x = (rng.next_u32() % 9) as i64 - 4;
        }
        s1[below(&mut rng, N)] = v;
        assert!(sq(&s1) + sq(&s2) <= BOUND);
        let (pk, msg, sig) = build(&mut rng, &s1, &s2);
        assert_eq!(both(&pk, &msg, &sig), (true, true), "s1 value {v}");
        assert_eq!(
            spec::verify_info(&pk, &msg, &sig, Lax::default())
                .unwrap()
                .norm,
            sq(&s1) + 1
        );
    }
}

#[test]
fn reference_code_checks() {
    let mut rng = ChaCha20Rng::seed_from_u64(0x5245_4643);
    let k = Key::generate(&mut rng);
    // A signature with a zero s2 value (most have one).
    let (msg, sig, s2, j) = loop {
        let msg = drawn(&mut rng, 32);
        let sig = k.sign(&mut rng, &msg);
        let s2 = spec::decompress(&sig[sig_off::BODY..], Lax::default()).unwrap();
        if let Some(j) = s2.iter().position(|&x| x == 0) {
            break (msg, sig, s2, j);
        }
    };
    assert_eq!(both(&k.pk, &msg, &sig), (true, true));
    let refused = |what: &str, pk: &[u8], s: &[u8], sw: &str| {
        assert_eq!(both(pk, &msg, s), (false, false), "{what}");
        assert!(
            spec::verify(pk, &msg, s, Lax::parse(sw)),
            "{what}: accepted with lax {sw}"
        );
    };

    // A key value re-encoded as itself + q (still 14 bits).
    let h = spec::decode_pk(&k.pk, Lax::default()).unwrap();
    let i = h.iter().position(|&x| x as u32 + Q < 16384).unwrap();
    let mut raw = h.to_vec();
    raw[i] += Q as u16;
    refused(
        "key value + q",
        &spec::encode_pk_raw(spec::PK_HEAD, &raw),
        &sig,
        "key_range",
    );

    // A zero with its sign bit set.
    let pos: usize = s2[..j]
        .iter()
        .map(|&x| 9 + (x.unsigned_abs() >> 7) as usize)
        .sum();
    refused(
        "negative zero",
        &k.pk,
        &flip_bit(&sig, 8 * sig_off::BODY + pos),
        "neg_zero",
    );

    // The first bit after the last value (a padding bit).
    let used = spec::comp_bits(&s2);
    refused(
        "padding bit",
        &k.pk,
        &flip_bit(&sig, 8 * sig_off::BODY + used),
        "padding",
    );

    // Header 0x29 (the NIST API's inner header).
    let mut s = sig.clone();
    s[sig_off::HEADER] = 0x29;
    refused("header 0x29", &k.pk, &s, "header");
}

/// sha256 over pk ‖ msg ‖ sig of every case of `iface::workload_falcon_cases(1)`, in order.
const WORKLOAD_1_SHA256: &str = "cb175dab1a937b761323733e631d147089b6ca4476ce702e83c41ab613c2a2fb";
/// sha256 over pk ‖ msg ‖ sig of every case of `iface::workload_falcon_cases(1000)`, in order: the
/// workload the targets are computed from.
const WORKLOAD_1000_SHA256: &str =
    "1fd46645e7c2ee826166875d9e8efb0cb8737165f1bd8062664202eeca9cdd00";
/// sha256 over pk ‖ msg ‖ sig of every case of `iface::verify_falcon_cases(1)`, in order.
const VERIFY_1_SHA256: &str = "3fa87b372aaafc19d086aa551a52e7f307b955b632a770784ef994804a083311";

/// The signer gives the same bytes on every machine (the `no_avx2` path): the workload and the verify
/// cases of seed 1 and the workload of seed 1000 hash to constants computed on the maker's laptop
/// (macOS, Apple M2), which the Linux CI run of this test checks.
#[test]
fn workload_bytes_are_pinned() {
    use harness::iface::{verify_falcon_cases, workload, workload_falcon_cases, FalconCase};
    use sha2::{Digest as _, Sha256};
    let digest = |cs: &[FalconCase]| {
        let mut h = Sha256::new();
        for c in cs {
            h.update(&c.pk);
            h.update(&c.msg);
            h.update(&c.sig);
        }
        hex::encode(h.finalize())
    };
    let w = workload_falcon_cases(1);
    assert_eq!(w.len(), 32);
    let cases: Vec<_> = w.iter().map(FalconCase::to_case).collect();
    assert_eq!(cases, workload(1), "workload(1) holds these bytes");
    assert_eq!(digest(&w), WORKLOAD_1_SHA256, "workload(1)");
    assert_eq!(
        digest(&workload_falcon_cases(1000)),
        WORKLOAD_1000_SHA256,
        "workload(1000)"
    );
    assert_eq!(
        digest(&verify_falcon_cases(1)),
        VERIFY_1_SHA256,
        "verify cases of seed 1"
    );
}
