//! The plutus-falcon-512 interface (`harness::iface`): the eleven verify classes have the design's
//! counts in order; every expectation agrees with the crate, with the from-spec module and with the
//! independent Python reference; the edge and norm cases have the shapes they are named for, and each
//! header, encoding and key-range case is refused by exactly the check it targets; the workload is 32
//! valid signatures of mixed lengths and its 32 twins cover the signature's four regions; the sets
//! are functions of the seed; the baseline's hex is pinned and is the reference's; the `cases` binary prints the
//! kit's format; and (ignored, a few minutes) the baseline passes every case of seed 1.

use harness::falcon::spec::{self, Lax, Poly, N};
use harness::falcon::{self, sig_off, vectors, BOUND, PK_LEN, SIG_LEN};
use harness::iface::{self, FalconCase, CLASSES, CONTRACT, WORKLOAD_CASES};
use harness::{check_expect, Case, Expect};
use serde_json::{json, Value};
use sha2::{Digest as _, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex, OnceLock};
use uplc_kit::costs::mainnet;

const BASE: &[u8] = include_bytes!("../../../baseline/program.flat.hex");
const REFERENCE: &[u8] = include_bytes!("../../../reference/program.flat.hex");
const CASES: &str = env!("CARGO_BIN_EXE_cases");

/// Where each class starts in a verify set (101 cases).
const OFFICIAL: usize = 0;
const SALTED: usize = 4;
const LENGTH: usize = 20;
const EDGE: usize = 26;
const SHAPE: usize = 35;
const HEADER: usize = 41;
const NORM: usize = 47;
const ENCODING: usize = 50;
const KEY: usize = 58;
const FOREIGN: usize = 63;
const MUTATION: usize = 66;
const N_CASES: usize = 101;

const DESIGN: [(&str, usize); 11] = [
    ("official", 4),
    ("salted", 16),
    ("length", 6),
    ("edge", 9),
    ("shape", 6),
    ("header", 6),
    ("norm", 3),
    ("encoding", 8),
    ("key", 5),
    ("foreign", 3),
    ("mutation", 35),
];

type Built = Arc<OnceLock<Arc<Vec<FalconCase>>>>;

/// `verify_falcon_cases(seed)`, built once per seed for the whole test binary.
fn cases_of(seed: u64) -> Arc<Vec<FalconCase>> {
    static CACHE: OnceLock<Mutex<HashMap<u64, Built>>> = OnceLock::new();
    let cell = CACHE
        .get_or_init(Default::default)
        .lock()
        .unwrap()
        .entry(seed)
        .or_default()
        .clone();
    cell.get_or_init(|| Arc::new(iface::verify_falcon_cases(seed)))
        .clone()
}

fn count_classes(cs: &[FalconCase]) -> Vec<(&'static str, usize)> {
    let mut counts: Vec<(&str, usize)> = Vec::new();
    for c in cs {
        match counts.iter_mut().find(|(k, _)| *k == c.class) {
            Some((_, n)) => *n += 1,
            None => counts.push((c.class, 1)),
        }
    }
    counts
}

/// `a` and `b` differ in exactly one bit; its byte.
fn one_bit(a: &[u8], b: &[u8], what: &str) -> usize {
    assert_eq!(a.len(), b.len(), "{what}");
    let d: Vec<usize> = (0..a.len()).filter(|&i| a[i] != b[i]).collect();
    assert_eq!(d.len(), 1, "{what}: {d:?}");
    assert_eq!((a[d[0]] ^ b[d[0]]).count_ones(), 1, "{what}");
    d[0]
}

fn sq(p: &Poly) -> u64 {
    p.iter().map(|&x| (x * x) as u64).sum()
}

/// s1, s2 and the squared norm of a signature whose key and s2 decode (whatever the norm).
fn halves(c: &FalconCase) -> (Poly, Poly, u64) {
    let h = spec::decode_pk(&c.pk, Lax::default()).expect("the key decodes");
    let s2 = spec::decompress(&c.sig[sig_off::BODY..], Lax::default()).expect("s2 decodes");
    let hp = spec::hash_to_point(&c.sig[sig_off::NONCE..sig_off::BODY], &c.msg);
    let s1 = spec::s1_of(&h, &hp.c, &s2);
    let norm = sq(&s1) + sq(&s2);
    (s1, s2, norm)
}

#[test]
fn class_counts() {
    assert_eq!(CLASSES, DESIGN);
    assert_eq!(CLASSES.iter().map(|(_, n)| n).sum::<usize>(), N_CASES);
    let starts: Vec<usize> = CLASSES
        .iter()
        .scan(0, |at, (_, n)| {
            let s = *at;
            *at += n;
            Some(s)
        })
        .collect();
    assert_eq!(
        starts,
        [OFFICIAL, SALTED, LENGTH, EDGE, SHAPE, HEADER, NORM, ENCODING, KEY, FOREIGN, MUTATION]
    );
    for seed in 1..=3u64 {
        let cs = cases_of(seed);
        assert_eq!(cs.len(), N_CASES, "seed {seed}");
        assert_eq!(count_classes(&cs), DESIGN, "seed {seed}");
        for (i, c) in cs.iter().enumerate() {
            let want = match c.class {
                "official" => Expect::Bool(i < 2),
                "salted" | "length" | "edge" => Expect::Bool(true),
                "shape" => Expect::BoolOrError(false),
                _ => Expect::Bool(false),
            };
            assert_eq!(c.expect, want, "{}", c.what);
            assert!(c.what.starts_with(&format!("{}.", c.class)), "{}", c.what);
            if c.class != "shape" {
                assert_eq!((c.pk.len(), c.sig.len()), (PK_LEN, SIG_LEN), "{}", c.what);
            }
        }
        // official: the two vectors, then kat0 with its message and its signature flipped.
        let off = &cs[OFFICIAL..SALTED];
        let vs = vectors();
        for (c, v) in off.iter().zip(&vs) {
            assert_eq!(
                (c.what.as_str(), &c.pk, &c.msg, &c.sig),
                (
                    format!("official.{}", v.name).as_str(),
                    &v.pk,
                    &v.msg,
                    &v.sig
                )
            );
        }
        assert_eq!(off[2].what, "official.kat0.msg_flip");
        assert_eq!(one_bit(&off[2].msg, &vs[0].msg, "msg_flip"), 0);
        assert_eq!(off[2].sig, vs[0].sig);
        assert_eq!(off[3].what, "official.kat0.sig_flip");
        assert_eq!(one_bit(&off[3].sig, &vs[0].sig, "sig_flip"), 100);
        assert_eq!(off[3].msg, vs[0].msg);
        // salted: four keys, key i mod 4; even i 32-byte messages, odd i 0..=1024.
        let salted = &cs[SALTED..LENGTH];
        for (i, c) in salted.iter().enumerate() {
            assert_eq!(c.pk, salted[i % 4].pk, "salted[{i}]");
            if i % 2 == 0 {
                assert_eq!(c.msg.len(), 32, "salted[{i}]");
            }
            assert!(c.msg.len() <= 1024);
            assert_eq!(c.what, format!("salted.{i}.len={}", c.msg.len()));
        }
        let keys: std::collections::HashSet<&Vec<u8>> = salted[..4].iter().map(|c| &c.pk).collect();
        assert_eq!(keys.len(), 4);
        let s0 = &salted[0];
        let length = &cs[LENGTH..EDGE];
        assert_eq!(
            length.iter().map(|c| c.msg.len()).collect::<Vec<_>>(),
            [0, 1, 4096, 95, 96, 97]
        );
        assert!(length.iter().all(|c| c.pk == s0.pk));
        // shape: from salted[0].
        let shape = &cs[SHAPE..HEADER];
        assert_eq!(
            shape
                .iter()
                .map(|c| (c.pk.len(), c.sig.len()))
                .collect::<Vec<_>>(),
            [
                (897, 665),
                (897, 667),
                (897, 0),
                (896, 666),
                (898, 666),
                (0, 666)
            ]
        );
        for c in shape {
            assert_eq!(c.msg, s0.msg);
            let n = c.pk.len().min(PK_LEN);
            assert_eq!(c.pk[..n], s0.pk[..n]);
            let m = c.sig.len().min(SIG_LEN);
            assert_eq!(c.sig[..m], s0.sig[..m]);
        }
        // header: salted[0] with one header byte replaced.
        let header = &cs[HEADER..NORM];
        for (c, (sig_head, pk_head)) in header.iter().zip([
            (0x29, 0x09),
            (0x59, 0x09),
            (0x3a, 0x09),
            (0x00, 0x09),
            (0x39, 0x0a),
            (0x39, 0x19),
        ]) {
            assert_eq!((c.sig[0], c.pk[0]), (sig_head, pk_head), "{}", c.what);
            assert_eq!(
                (&c.pk[1..], &c.msg, &c.sig[1..]),
                (&s0.pk[1..], &s0.msg, &s0.sig[1..])
            );
        }
        // key: salted[0]'s message and signature under its key with one value changed; then
        // salted[0]'s message signed under another key whose value 511 is re-encoded as itself + q.
        let h0 = spec::decode_pk(&s0.pk, Lax::default()).unwrap();
        let last = &cs[FOREIGN - 1];
        assert_eq!(last.what, "key.plus_q_last@511");
        assert_eq!(last.msg, s0.msg);
        let lax_range = Lax {
            key_range: true,
            ..Default::default()
        };
        let hq = spec::decode_pk(&last.pk, lax_range).unwrap();
        let raw = u16::from_be_bytes([last.pk[PK_LEN - 2], last.pk[PK_LEN - 1]]) & 0x3fff;
        assert_eq!(
            raw as u32,
            hq[N - 1] as u32 + spec::Q,
            "value 511 is itself + q"
        );
        let mut fixed = last.pk.clone();
        let v = hq[N - 1] as u16;
        fixed[PK_LEN - 2] = (fixed[PK_LEN - 2] & 0xc0) | (v >> 8) as u8;
        fixed[PK_LEN - 1] = v as u8;
        assert!(spec::decode_pk(&fixed, Lax::default()).is_some());
        assert!(
            falcon::verify(&fixed, &last.msg, &last.sig),
            "the signature is valid under the key"
        );
        for c in &cs[KEY..FOREIGN - 1] {
            assert_eq!((&c.msg, &c.sig), (&s0.msg, &s0.sig));
            let lax = Lax {
                key_range: true,
                ..Default::default()
            };
            let h = spec::decode_pk(&c.pk, lax).unwrap();
            let d: Vec<usize> = (0..N).filter(|&j| h[j] != h0[j]).collect();
            let plus_q = c.what.starts_with("key.plus_q@");
            assert_eq!(d.len(), usize::from(!plus_q), "{}", c.what);
        }
        // foreign
        let foreign = &cs[FOREIGN..MUTATION];
        assert_eq!(
            (&foreign[0].pk, &foreign[0].msg, &foreign[0].sig),
            (&salted[1].pk, &s0.msg, &s0.sig)
        );
        assert_eq!(
            (&foreign[1].pk, &foreign[1].msg, &foreign[1].sig),
            (&s0.pk, &salted[4].msg, &s0.sig)
        );
        assert_eq!((&foreign[2].pk, &foreign[2].msg), (&s0.pk, &s0.msg));
        // fndsa_raw differs from a valid signature only in its hashing: the same header and length,
        // an s2 that decodes, accepted by the FN-DSA verifier and refused by both original ones.
        let f = &foreign[2];
        assert_eq!((f.sig[0], f.sig.len()), (0x39, 666), "{}", f.what);
        assert!(spec::decompress(&f.sig[sig_off::BODY..], Lax::default()).is_some());
        assert!(falcon::verify_fndsa_raw(&s0.pk, &s0.msg, &f.sig));
        assert!(!falcon::verify(&f.pk, &f.msg, &f.sig));
        assert!(!falcon::verify_spec(&f.pk, &f.msg, &f.sig));
        // mutation: the message flips of salted[0], first, a random and the last byte.
        let flips = &cs[MUTATION + 32..];
        for (i, m) in flips.iter().enumerate() {
            assert_eq!((&m.pk, &m.sig), (&s0.pk, &s0.sig));
            let at = one_bit(&m.msg, &s0.msg, &m.what);
            let name = ["msg_first", "msg", "msg_last"][i];
            assert_eq!(m.what, format!("mutation.{name}@{at}"));
            match i {
                0 => assert_eq!(at, 0),
                2 => assert_eq!(at, s0.msg.len() - 1),
                _ => {}
            }
        }
    }
}

fn falcon_ref() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../crosscheck/falcon_ref.py")
}

#[test]
fn every_expectation_agrees() {
    for seed in 1..=3u64 {
        let mut lines = String::new();
        let mut n = 0;
        let mut add = |name: String, c: &FalconCase, expect: bool| {
            lines.push_str(
                &json!({"name": name, "pk": hex::encode(&c.pk), "msg": hex::encode(&c.msg),
                        "sig": hex::encode(&c.sig), "expect": expect})
                .to_string(),
            );
            lines.push('\n');
            n += 1;
        };
        for (i, c) in cases_of(seed).iter().enumerate() {
            let want = match c.expect {
                Expect::Bool(b) => b,
                Expect::BoolOrError(false) => false,
                ref e => panic!("{e:?}"),
            };
            let what = format!("seed {seed} [{i}] {}", c.what);
            assert_eq!(falcon::verify(&c.pk, &c.msg, &c.sig), want, "crate: {what}");
            assert_eq!(
                falcon::verify_spec(&c.pk, &c.msg, &c.sig),
                want,
                "spec: {what}"
            );
            add(format!("{seed}.{i}.{}", c.what), c, want);
        }
        for (i, c) in iface::workload_falcon_cases(seed).iter().enumerate() {
            assert!(falcon::verify(&c.pk, &c.msg, &c.sig));
            assert!(falcon::verify_spec(&c.pk, &c.msg, &c.sig));
            add(format!("{seed}.workload.{i}"), c, true);
        }
        let path =
            Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("falcon_iface_{seed}.jsonl"));
        std::fs::write(&path, lines).unwrap();
        let out = Command::new("python3")
            .args(["-I", "-B"])
            .env("PYTHONDONTWRITEBYTECODE", "1")
            .arg(falcon_ref())
            .arg("--check")
            .arg(&path)
            .output()
            .expect("python3 runs");
        let text = String::from_utf8(out.stdout).unwrap();
        let summary: Value = serde_json::from_str(text.lines().last().unwrap_or("")).unwrap();
        assert_eq!(
            (out.status.code(), &summary["n"], &summary["mismatches"]),
            (Some(0), &json!(n), &json!(0)),
            "seed {seed}: {summary}"
        );
        assert_eq!(n, N_CASES + WORKLOAD_CASES);
    }
}

#[test]
fn edge_cases_have_their_shapes() {
    for seed in 1..=3u64 {
        let cs = cases_of(seed);
        let edge = &cs[EDGE..SHAPE];
        let names: Vec<&str> = edge
            .iter()
            .map(|c| c.what.split('=').next().unwrap())
            .collect();
        assert_eq!(
            names,
            [
                "edge.norm_exact",
                "edge.s2_pos2047",
                "edge.s2_neg2047",
                "edge.s1_pos5833",
                "edge.s1_neg5833",
                "edge.s2_fills_625",
                "edge.h2p_61444_kept",
                "edge.h2p_61445_rejected",
                "edge.h2p_max_rejections"
            ]
        );
        let (s1, s2, norm) = halves(&edge[0]);
        assert_eq!(norm, BOUND, "seed {seed}: norm_exact");
        assert_eq!(
            spec::verify_info(&edge[0].pk, &edge[0].msg, &edge[0].sig, Lax::default())
                .unwrap()
                .norm,
            BOUND
        );
        assert_eq!(sq(&s1) + sq(&s2), BOUND);
        assert!(halves(&edge[1]).1.contains(&2047));
        assert!(halves(&edge[2]).1.contains(&-2047));
        assert!(halves(&edge[3]).0.contains(&5833));
        assert!(halves(&edge[4]).0.contains(&-5833));
        assert_eq!(spec::comp_bits(&halves(&edge[5]).1), 5000);
        let h2p =
            |c: &FalconCase| spec::hash_to_point(&c.sig[sig_off::NONCE..sig_off::BODY], &c.msg);
        assert!(h2p(&edge[6]).draws.contains(&61444));
        assert!(h2p(&edge[7]).draws.contains(&61445));
        let most = h2p(&edge[8]).rejections();
        assert_eq!(edge[8].what, format!("edge.h2p_max_rejections={most}"));
        let s0 = &cs[SALTED];
        for c in &edge[6..] {
            assert_eq!((&c.pk, &c.msg), (&s0.pk, &edge[6].msg));
        }

        // norm: exactly one over the bound; a norm of 2^32 or more whose low 32 bits are in bound;
        // a far one.
        let norm = &cs[NORM..ENCODING];
        assert_eq!(halves(&norm[0]).2, BOUND + 1, "seed {seed}: exact_plus1");
        let wrap = halves(&norm[1]).2;
        assert!(wrap >= 1 << 32 && (wrap & 0xffff_ffff) <= BOUND, "{wrap}");
        assert_eq!(wrap, (1 << 32) + 20_000_000);
        assert!(halves(&norm[2]).2 > BOUND);
        let lax = |w: &str| Lax::parse(w);
        let accepted = |c: &FalconCase, w: &str| spec::verify(&c.pk, &c.msg, &c.sig, lax(w));
        assert!(accepted(&norm[0], "bound_plus1"));
        assert!(accepted(&norm[1], "norm32"));

        // header, encoding and a key value + q: each accepted once its one check is off.
        let which = |c: &FalconCase| -> &str {
            let w = c.what.as_str();
            if w.starts_with("header.") {
                "header"
            } else if w.starts_with("encoding.neg_zero") {
                "neg_zero"
            } else if w.starts_with("encoding.pad_") || w == "encoding.sig_last_bit" {
                "padding"
            } else if w.starts_with("encoding.mag_") {
                "magnitude"
            } else if w == "encoding.terminator_past_end" {
                "eof"
            } else if w.starts_with("key.plus_q@") || w.starts_with("key.plus_q_last@") {
                "key_range"
            } else {
                panic!("{w}")
            }
        };
        // `encoding.value_past_end` runs out inside a value's low bits, which no `Lax` switch
        // relaxes (its shape is checked below).
        let past_end = ENCODING + 7;
        assert_eq!(cs[past_end].what, "encoding.value_past_end");
        for c in cs[HEADER..NORM]
            .iter()
            .chain(&cs[ENCODING..past_end])
            .chain(&cs[KEY..KEY + 1])
            .chain(&cs[FOREIGN - 1..FOREIGN])
        {
            let w = which(c);
            assert!(accepted(c, w), "seed {seed}: {} with lax {w}", c.what);
            for other in Lax::ALL.iter().filter(|&&o| o != w) {
                assert!(
                    !accepted(c, other),
                    "seed {seed}: {} with lax {other}",
                    c.what
                );
            }
        }
        let mag = |c: &FalconCase| {
            let lax = Lax {
                magnitude: true,
                ..Default::default()
            };
            spec::decompress(&c.sig[sig_off::BODY..], lax).unwrap()
        };
        assert!(mag(&cs[ENCODING + 4]).contains(&2048));
        assert!(mag(&cs[ENCODING + 5]).contains(&-2048));
        let c = &cs[past_end];
        for sw in Lax::ALL {
            assert!(!accepted(c, sw), "seed {seed}: {} with lax {sw}", c.what);
        }
        // Values 0 to 510 end at bit 4,996; the 4 bits left (the last value's sign and its low
        // bits' 3 high bits) are zero, so its 4 low bits and its terminator are past the end.
        assert_eq!(
            values_end(&c.sig[sig_off::BODY..], N - 1),
            4996,
            "seed {seed}"
        );
        assert_eq!(c.sig[SIG_LEN - 1] & 0x0f, 0, "seed {seed}");
        // pad_first_bit sets a bit inside a partly used byte, of the first workload signature
        // whose s2 does not end on a byte boundary.
        let work = iface::workload_falcon_cases(seed);
        let pad = &cs[ENCODING + 1];
        let (wi, w) = work
            .iter()
            .enumerate()
            .find(|(_, w)| !values_end(&w.sig[sig_off::BODY..], N).is_multiple_of(8))
            .unwrap();
        let used = values_end(&w.sig[sig_off::BODY..], N);
        assert_eq!(
            pad.what,
            format!("encoding.pad_first_bit@{used}"),
            "workload[{wi}]"
        );
        assert_eq!((&pad.pk, &pad.msg), (&w.pk, &w.msg));
        let at = one_bit(&pad.sig, &w.sig, &pad.what);
        assert_eq!(
            at,
            sig_off::BODY + used / 8,
            "seed {seed}: inside the last, partly used byte"
        );
    }
}

/// Where the first `n` compressed values of `body` end, in bits (Alg 18's reading, no checks).
fn values_end(body: &[u8], n: usize) -> usize {
    let bit = |p: usize| (body[p / 8] >> (7 - p % 8)) & 1;
    let mut p = 0;
    for _ in 0..n {
        p += 8;
        while bit(p) == 0 {
            p += 1;
        }
        p += 1;
    }
    p
}

#[test]
fn workload_is_32_valid_mixed_lengths() {
    assert_eq!(WORKLOAD_CASES, 32);
    for seed in [1u64, 1000] {
        let w = iface::workload_falcon_cases(seed);
        assert_eq!(w.len(), 32);
        for (i, c) in w.iter().enumerate() {
            assert_eq!((c.class, &c.expect), ("workload", &Expect::Bool(true)));
            assert_eq!((c.pk.len(), c.sig.len()), (PK_LEN, SIG_LEN));
            assert_eq!(c.pk, w[0].pk, "one key per seed");
            if i % 2 == 0 {
                assert_eq!(c.msg.len(), 32, "workload[{i}]");
            } else {
                assert!(c.msg.len() <= 1024, "workload[{i}]");
            }
            assert!(falcon::verify(&c.pk, &c.msg, &c.sig));
        }
        assert!(w.iter().skip(1).step_by(2).any(|c| c.msg.len() != 32));
        let cases: Vec<Case> = w.iter().map(FalconCase::to_case).collect();
        assert_eq!(cases, iface::workload(seed));
    }
}

#[test]
fn twins_cover_the_regions() {
    for seed in 1..=3u64 {
        let cs = cases_of(seed);
        let twins = &cs[MUTATION..MUTATION + 32];
        let work = iface::workload_falcon_cases(seed);
        for (i, (t, w)) in twins.iter().zip(&work).enumerate() {
            assert_eq!((&t.pk, &t.msg), (&w.pk, &w.msg), "twin {i}");
            let at = one_bit(&t.sig, &w.sig, &t.what);
            let s2 = spec::decompress(&w.sig[sig_off::BODY..], Lax::default()).unwrap();
            let used_bits = spec::comp_bits(&s2);
            let used = sig_off::BODY + used_bits.div_ceil(8);
            let (region, range) = match i % 4 {
                0 => ("header", 0..1),
                1 => ("nonce", sig_off::NONCE..sig_off::BODY),
                2 => ("body", sig_off::BODY..used),
                _ => ("padding", used..SIG_LEN),
            };
            assert!(range.contains(&at), "seed {seed}: {} at {at}", t.what);
            let bit = (t.sig[at] ^ w.sig[at]).trailing_zeros() as usize;
            if region == "body" {
                // The flipped bit is one the values use, never a padding bit of the last byte.
                let b = (at - sig_off::BODY) * 8 + (7 - bit);
                assert!(
                    b < used_bits,
                    "seed {seed}: {} flips bit {b} of {used_bits}",
                    t.what
                );
            }
            assert!(t.what.ends_with(&format!(".{bit}")), "{}", t.what);
            assert!(
                t.what
                    .starts_with(&format!("mutation.twin{i}.{region}@{at}.")),
                "{}",
                t.what
            );
            assert_eq!(t.expect, Expect::Bool(false));
            assert!(!falcon::verify(&t.pk, &t.msg, &t.sig), "{}", t.what);
            assert!(!falcon::verify_spec(&t.pk, &t.msg, &t.sig), "{}", t.what);
        }
    }
}

/// A case's (pk, msg, sig), to find repeats.
type Inputs<'a> = (&'a Vec<u8>, &'a Vec<u8>, &'a Vec<u8>);

#[test]
fn cases_are_pairwise_distinct() {
    for seed in 1..=3u64 {
        let cs = cases_of(seed);
        let mut seen: HashMap<Inputs, &str> = HashMap::new();
        for c in cs.iter() {
            if let Some(w) = seen.insert((&c.pk, &c.msg, &c.sig), &c.what) {
                panic!("seed {seed}: {} repeats {w}", c.what);
            }
        }
        assert_eq!(seen.len(), N_CASES);
    }
}

#[test]
fn seed_determinism() {
    assert_eq!(iface::verify_falcon_cases(1), *cases_of(1));
    assert_eq!(
        iface::workload_falcon_cases(1),
        iface::workload_falcon_cases(1)
    );
    let (a, b) = (cases_of(1), cases_of(2));
    for i in SALTED..N_CASES {
        assert_ne!(
            (&a[i].pk, &a[i].msg, &a[i].sig),
            (&b[i].pk, &b[i].msg, &b[i].sig),
            "[{i}] {}",
            a[i].what
        );
    }
    assert_eq!(a[OFFICIAL..SALTED], b[OFFICIAL..SALTED]);
    assert_ne!(
        iface::workload_falcon_cases(1),
        iface::workload_falcon_cases(2)
    );
    let cases: Vec<Case> = a.iter().map(FalconCase::to_case).collect();
    assert_eq!(cases, iface::verify_cases(1));
}

fn unhex(text: &[u8]) -> Vec<u8> {
    let s: String = String::from_utf8(text.to_vec())
        .unwrap()
        .split_whitespace()
        .collect();
    hex::decode(s).unwrap()
}

#[test]
fn baseline_hex_is_pinned_and_equals_the_reference() {
    let flat = unhex(BASE);
    assert_eq!(flat.len(), 10771);
    assert_eq!(
        hex::encode(Sha256::digest(&flat)),
        "3c8d0de9d19e5ab5d39623393ed2c6e908ae148133ea9cf19fb09c9e832f6bc3"
    );
    assert_eq!(REFERENCE, BASE, "reference/ and baseline/ differ");
    let text = std::str::from_utf8(BASE).unwrap();
    assert!(text.ends_with('\n') && !text.ends_with("\n\n"));
    let lines: Vec<&str> = text.lines().collect();
    assert!(lines[..lines.len() - 1].iter().all(|l| l.len() == 80));
    assert!(lines.iter().all(|l| l
        .bytes()
        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))));
}

fn run_cases(args: &[&str]) -> Value {
    let out = Command::new(CASES).args(args).output().unwrap();
    assert!(out.status.success(), "cases {args:?}: {out:?}");
    let text = String::from_utf8(out.stdout).unwrap();
    assert_eq!(text.lines().count(), 1);
    serde_json::from_str(&text).unwrap()
}

#[test]
fn cases_bin_prints_the_kit_format() {
    let all = cases_of(1);
    let v = run_cases(&["--seed", "1", "--set", "verify"]);
    let cases = v["cases"].as_array().unwrap();
    assert_eq!(cases.len(), N_CASES);
    assert_eq!(
        (
            &cases[0]["id"],
            &cases[SALTED]["id"],
            &cases[MUTATION]["id"],
            &cases[N_CASES - 1]["id"]
        ),
        (
            &json!("official.0"),
            &json!("salted.0"),
            &json!("mutation.0"),
            &json!("mutation.34")
        )
    );
    for (c, l) in cases.iter().zip(all.iter()) {
        let args = c["args"].as_array().unwrap();
        for (a, b) in args.iter().zip([&l.pk, &l.msg, &l.sig]) {
            assert_eq!(a, &json!({ "bytes": hex::encode(b) }));
        }
    }
    let w = run_cases(&["--seed", "1", "--set", "workload"]);
    assert_eq!(w["cases"].as_array().unwrap().len(), 32);
    let raw = run_cases(&["--seed", "1", "--set", "verify", "--raw"]);
    let raw = raw["cases"].as_array().unwrap();
    assert_eq!(
        raw.iter().filter(|c| c["expect"] == "false|error").count(),
        6
    );
    assert_eq!(
        raw.iter().filter(|c| c["expect"] == true).count(),
        2 + 16 + 6 + 9
    );
    let sub = run_cases(&["--seed", "1", "--set", "verify", "--classes", "norm,key"]);
    let ids: Vec<&str> = sub["cases"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["id"].as_str().unwrap())
        .collect();
    assert_eq!(
        ids,
        ["norm.0", "norm.1", "norm.2", "key.0", "key.1", "key.2", "key.3", "key.4"]
    );
    let out = Command::new(CASES)
        .args(["--seed", "1", "--set", "verify", "--classes", "nope"])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(2));
    let err = String::from_utf8(out.stderr).unwrap();
    assert!(
        err.contains(
            "this set has official,salted,length,edge,shape,header,norm,encoding,key,foreign,mutation"
        ) && err.contains(CONTRACT),
        "{err}"
    );
}

/// Slow (about 101 × 3 s): the baseline gives every case of seed 1 its expected value, including the
/// `length` class's six messages (0, 1, 95, 96, 97 and 4,096 bytes) and an exact `False`, not an
/// evaluation error, for `encoding.terminator_past_end` and `encoding.value_past_end`. Prints each class's cpu and mem means.
#[test]
#[ignore]
fn baseline_passes_verify() {
    use uplc_kit::eval::evaluate_cases;
    use uplc_kit::program::read_program;
    let costs = mainnet().unwrap();
    let program = read_program(BASE, &costs).unwrap();
    let fc = iface::verify_falcon_cases(1);
    let cases = iface::verify_cases(1);
    assert_eq!(cases.len(), N_CASES);
    for what in ["encoding.terminator_past_end", "encoding.value_past_end"] {
        let past_end = fc.iter().position(|c| c.what == what).unwrap();
        assert_eq!(cases[past_end].expect, Expect::Bool(false), "{what}");
    }
    assert!(cases[LENGTH..EDGE]
        .iter()
        .all(|c| c.expect == Expect::Bool(true)));
    let args: Vec<_> = cases.iter().map(|c| c.args.clone()).collect();
    let t = std::time::Instant::now();
    let evs = evaluate_cases(&program, None, &args, &costs, costs.eval_cap()).unwrap();
    let secs = t.elapsed().as_secs_f64();
    assert_eq!(evs.len(), N_CASES);
    let mut bad = Vec::new();
    for (i, (c, e)) in fc.iter().zip(&evs).enumerate() {
        if let Err(m) = check_expect(&cases[i].expect, &e.outcome) {
            bad.push(format!("[{i}] {}: {m}", c.what));
        }
    }
    let mut per: Vec<(&str, usize, i128, i128)> = Vec::new();
    for (c, e) in cases.iter().zip(&evs) {
        match per.iter_mut().find(|(k, ..)| *k == c.class) {
            Some((_, n, cpu, mem)) => {
                *n += 1;
                *cpu += e.used.cpu as i128;
                *mem += e.used.mem as i128;
            }
            None => per.push((c.class, 1, e.used.cpu as i128, e.used.mem as i128)),
        }
    }
    eprintln!("baseline on seed 1: {N_CASES} cases in {secs:.1} s");
    for (k, n, cpu, mem) in &per {
        eprintln!(
            "  {k:<9} {n:>2}  cpu mean {:>16}  mem mean {:>14}",
            cpu / *n as i128,
            mem / *n as i128
        );
    }
    let cap = costs.eval_cap();
    let (cpu_max, mem_max) = evs
        .iter()
        .fold((0, 0), |(c, m), e| (c.max(e.used.cpu), m.max(e.used.mem)));
    eprintln!(
        "  max per case: cpu {cpu_max} ({:.1}% of the cap), mem {mem_max} ({:.1}% of the cap)",
        100.0 * cpu_max as f64 / cap.cpu as f64,
        100.0 * mem_max as f64 / cap.mem as f64
    );
    assert!(bad.is_empty(), "{bad:#?}");
}
