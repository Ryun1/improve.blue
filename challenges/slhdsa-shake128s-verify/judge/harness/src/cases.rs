//! The cases: what `verify` checks, what `bench` measures, and the
//! differential set two implementations must agree on.
//!
//! **The contract** ([`contract`]): the entry returns 1 for a signature FIPS
//! 205 Algorithm 24 accepts (pure mode, empty context: M' = 00 00 msg) of the
//! 32-byte msg under the 32-byte pk (PK.seed, PK.root), and 0 for anything
//! else. All three lengths are fixed by the interface, and every bit string
//! of these lengths decodes, so the only rejection is the last comparison.
//!
//! Every case is a function of the seed (ChaCha20 streams, one per case, so
//! that they are made on every core) and is checked against RustCrypto's
//! `slh-dsa` when it is made (a case the crate does not answer as expected
//! panics). At run time the frozen reference C must give every expected
//! answer too.
//!
//! Most accepted cases are made by [`Key::sign_over`] (`slh`'s module
//! documentation): honest in the top XMSS tree only, so cheap to make, and
//! ground for long chains where the case is a costly one.
//!
//! **Presentation.** Each set is made class by class, each case numbered
//! within its class ([`Case::name`]), then presented in an order drawn from
//! the seed ([`present`]).

use crate::family::{HASH, SYMBOL};
use crate::slh::{
    self, off, pure, Forge, Grind, Key, Node, Path, A, CHUNKS, D, HP, K, LEN, MSG_LEN, N, PK_LEN,
    PLAIN, SIG_LEN,
};
use ckit::runner::Input;
use rand_chacha::ChaCha20Rng;
use rand_core::{RngCore, SeedableRng};

pub fn contract() -> String {
    format!(
        "{SYMBOL} returns 1 for a signature FIPS 205 accepts (pure, empty context: M' = 00 00 \
         msg) of the 32-byte msg under the 32-byte pk, and 0 for anything else"
    )
}

/// The verify classes, in the order they are made, with their counts.
pub const CLASSES: [(&str, usize); 8] = [
    ("honest", 4),
    ("valid", 12),
    ("costly", 8),
    ("index", INDEX.len()),
    ("root", 8 * N),
    ("foreign", FOREIGN.len()),
    ("mutation", MUTATIONS),
    ("chain", 4),
];

/// The digest paths `index` searches R for: the ends of each index's range.
pub const INDEX: [&str; 8] = [
    "leaf 0",
    "leaf 511",
    "top leaf 0",
    "top leaf 511",
    "FORS index 0",
    "FORS index 4095",
    "tree bits 32..41 all 0",
    "tree bits 32..41 all 1",
];

/// `foreign`: well-formed inputs that are valid somewhere else.
pub const FOREIGN: [&str; 9] = [
    "another key",
    "another message",
    "signed with context 00",
    "signed as the internal interface (M' = msg)",
    "signed in the pre-hash mode (M' = 01 00 msg)",
    "signed with the other hash family",
    "PK.root and PK.seed exchanged",
    "a signature of zeros",
    "a signature of ones",
];

/// `mutation`: one bit flipped in R, in each FORS secret value, in a path
/// node of each FORS tree, in two message chains and each checksum chain of
/// each layer, in two path nodes of each layer (one the top), in PK.seed,
/// PK.root and each 8-byte lane of msg.
pub const MUTATIONS: usize = 1 + 2 * K + D * (2 + 3 + 2) + 2 + 4;

/// The scored workload: every case under its own key, no input repeated.
/// Half are random and half ground for long WOTS+ chains; a quarter of each
/// half are invalid by one bit. A verify's cost is its input's, so half the
/// score's weight is on inputs near the worst an attacker would send.
pub const WORKLOAD_CASES: usize = 256;
/// The tries a layer of a ground case takes: its chains come to about 370
/// steps a layer (267 at random; 510 at most, out of anyone's reach).
pub const WORKLOAD_TRIES: u32 = 1 << 14;

/// The differential classes, in the order they are made, with their counts.
pub const DIFFERENTIAL: [(&str, usize); 8] = [
    ("valid", 256),
    ("costly", 64),
    ("cheap", 64),
    ("sig_flip", 2 * CHUNKS),
    ("pk_flip", 8 * PK_LEN),
    ("msg_flip", 8 * MSG_LEN),
    ("root", 8 * N),
    ("foreign", 8 * FOREIGN.len()),
];
/// Keys of the differential set (each case of the workload has its own).
pub const DIFF_KEYS: usize = 16;

const VERIFY_SALT: u64 = 0x5645_5249_4659; // "VERIFY"
const WORKLOAD_SALT: u64 = 0x0042_454e_4348; // "BENCH"
const DIFFERENTIAL_SALT: u64 = 0x4449_4646_4552; // "DIFFER"
const ORDER_SALT: u64 = 0x004f_5244_4552; // "ORDER"

#[derive(Debug, Clone, PartialEq)]
pub struct Case {
    pub class: &'static str,
    pub what: String,
    /// The case's number within its class, in the order the class was made.
    pub index: usize,
    pub pk: Vec<u8>,
    pub msg: Vec<u8>,
    pub sig: Vec<u8>,
    pub expect: bool,
}

impl Case {
    fn new(
        class: &'static str,
        what: impl Into<String>,
        pk: &[u8],
        msg: &[u8],
        sig: &[u8],
        expect: bool,
    ) -> Case {
        let what = what.into();
        assert_eq!(
            (pk.len(), msg.len(), sig.len()),
            (PK_LEN, MSG_LEN, SIG_LEN),
            "{class} {what}: lengths"
        );
        Case {
            class,
            what,
            index: 0,
            pk: pk.to_vec(),
            msg: msg.to_vec(),
            sig: sig.to_vec(),
            expect,
        }
    }

    pub fn input(&self) -> Input {
        Input {
            pk: self.pk.clone(),
            msg: self.msg.clone(),
            sig: self.sig.clone(),
        }
    }

    /// `class[index] (what)`: the same whatever position the case is
    /// presented at.
    pub fn name(&self) -> String {
        format!("{}[{}] ({})", self.class, self.index, self.what)
    }

    /// The hash calls a straightforward verify of this input makes.
    pub fn hash_calls(&self) -> usize {
        HASH.fixed_calls() + slh::trace(HASH, &self.pk, &pure(b"", &self.msg), &self.sig).steps()
    }
}

/// Every case checked against the crate's verifier: one it does not answer
/// as `expect` says is a bug in the generator, and panics.
pub fn check_with_crate(cases: &[Case]) {
    par_map(cases, |c| {
        assert_eq!(
            slh::crate_verify(HASH, &c.pk, &c.msg, &c.sig),
            c.expect,
            "{} {}: the crate disagrees",
            c.class,
            c.what
        )
    });
}

fn number(cases: &mut [Case]) {
    let mut seen = std::collections::HashMap::new();
    for c in cases.iter_mut() {
        let k = seen.entry(c.class).or_insert(0usize);
        c.index = *k;
        *k += 1;
    }
}

/// The cases in an order drawn from `seed` (a Fisher-Yates shuffle).
pub fn present(mut cases: Vec<Case>, seed: u64, salt: u64) -> Vec<Case> {
    let mut rng = ChaCha20Rng::seed_from_u64(seed ^ ORDER_SALT ^ salt);
    for i in (1..cases.len()).rev() {
        let j = below(&mut rng, i + 1);
        cases.swap(i, j);
    }
    cases
}

fn below(rng: &mut ChaCha20Rng, n: usize) -> usize {
    (rng.next_u32() % n as u32) as usize
}

fn drawn<const L: usize>(rng: &mut ChaCha20Rng) -> [u8; L] {
    let mut b = [0u8; L];
    rng.fill_bytes(&mut b);
    b
}

/// `b` with one drawn bit of `b[at..at + len]` flipped.
fn flipped(rng: &mut ChaCha20Rng, b: &[u8], at: usize, len: usize) -> Vec<u8> {
    let mut v = b.to_vec();
    v[at + below(rng, len)] ^= 1 << below(rng, 8);
    v
}

/// The stream of case `i` of set `salt`: independent of every other case's.
fn stream(seed: u64, salt: u64, i: usize) -> ChaCha20Rng {
    let mut r = ChaCha20Rng::seed_from_u64(seed ^ salt);
    r.set_stream(i as u64 + 1);
    r
}

/// `f` on each item, on every core, in order.
pub fn par_map<T: Sync, U: Send>(items: &[T], f: impl Fn(&T) -> U + Sync) -> Vec<U> {
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get());
    let next = std::sync::atomic::AtomicUsize::new(0);
    let (f, next) = (&f, &next);
    let mut out: Vec<(usize, U)> = std::thread::scope(|s| {
        let parts: Vec<_> = (0..threads)
            .map(|_| {
                s.spawn(move || {
                    let mut v = Vec::new();
                    loop {
                        let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        let Some(x) = items.get(i) else { return v };
                        v.push((i, f(x)));
                    }
                })
            })
            .collect();
        parts
            .into_iter()
            .flat_map(|h| h.join().expect("a generator thread panicked"))
            .collect()
    });
    out.sort_by_key(|(i, _)| *i);
    out.into_iter().map(|(_, u)| u).collect()
}

/// `n` items made by `f(i)` on every core.
fn par_make<U: Send>(n: usize, f: impl Fn(usize) -> U + Sync) -> Vec<U> {
    par_map(&(0..n).collect::<Vec<_>>(), |i| f(*i))
}

/// A valid case of `key` on a drawn message, by [`Key::sign_over`].
fn made(class: &'static str, what: &str, key: &Key, grind: Grind, rng: &mut ChaCha20Rng) -> Case {
    let (msg, r): ([u8; MSG_LEN], Node) = (drawn(rng), drawn(rng));
    let sig = key.sign_over(&r, &pure(b"", &msg), &Forge { grind, ..PLAIN }, rng);
    Case::new(class, what, &key.pk, &msg, &sig, true)
}

/// A signature whose computed root differs from PK.root in bit `bit` only.
fn root_case(key: &Key, bit: usize, rng: &mut ChaCha20Rng) -> Case {
    let mut root_mask = [0u8; N];
    root_mask[bit / 8] = 1 << (bit % 8);
    let (msg, r): ([u8; MSG_LEN], Node) = (drawn(rng), drawn(rng));
    let f = Forge { root_mask, ..PLAIN };
    let sig = key.sign_over(&r, &pure(b"", &msg), &f, rng);
    let mut pk = key.pk;
    for (p, m) in pk[N..].iter_mut().zip(root_mask) {
        *p ^= m;
    }
    let what = format!("computed root off by bit {} of byte {}", bit % 8, bit / 8);
    Case::new("root", what, &pk, &msg, &sig, false)
}

fn foreign_case(keys: [&Key; 2], other_family: &Key, k: usize, rng: &mut ChaCha20Rng) -> Case {
    let (key, what) = (keys[0], FOREIGN[k]);
    let (mut msg, r): ([u8; MSG_LEN], Node) = (drawn(rng), drawn(rng));
    let mut pk = key.pk;
    let mut over = |key: &Key, m: &[u8]| key.sign_over(&r, m, &PLAIN, rng);
    let sig = match k {
        0 => over(keys[1], &pure(b"", &msg)),
        1 => {
            let s = over(key, &pure(b"", &msg));
            msg = drawn(rng);
            s
        }
        2 => over(key, &pure(b"\0", &msg)),
        3 => over(key, &msg),
        4 => over(key, &[&[1u8, 0], &msg[..]].concat()),
        5 => {
            pk = other_family.pk;
            over(other_family, &pure(b"", &msg))
        }
        6 => {
            let s = over(key, &pure(b"", &msg));
            pk.rotate_left(N);
            s
        }
        7 => vec![0; SIG_LEN],
        _ => vec![0xff; SIG_LEN],
    };
    Case::new("foreign", what, &pk, &msg, &sig, false)
}

fn index_wanted(k: usize, p: &Path) -> bool {
    let top = p.at(D - 1).1;
    match k {
        0 => p.leaf == 0,
        1 => p.leaf == 511,
        2 => top == 0,
        3 => top == 511,
        4 => p.fors[0] == 0,
        5 => p.fors[K - 1] == 4095,
        6 => p.tree >> 32 & 511 == 0,
        _ => p.tree >> 32 & 511 == 511,
    }
}

/// The places [`MUTATIONS`] flips a bit in the signature: (what, offset).
fn mutation_places(rng: &mut ChaCha20Rng) -> Vec<(String, usize)> {
    let mut v = vec![("R".to_string(), 0)];
    for t in 0..K {
        let z = 1 + below(rng, A);
        v.push((format!("FORS tree {t} secret"), off::fors(t, 0)));
        v.push((format!("FORS tree {t} path node {z}"), off::fors(t, z)));
    }
    for l in 0..D {
        for i in [below(rng, 16), 16 + below(rng, 16), 32, 33, 34] {
            v.push((format!("layer {l} chain {i}"), off::chain(l, i)));
        }
        for j in [below(rng, HP - 1), HP - 1] {
            v.push((format!("layer {l} path node {j}"), off::path(l, j)));
        }
    }
    v
}

/// The verify cases class by class ([`CLASSES`]).
pub fn verify_cases_by_class(seed: u64) -> Vec<Case> {
    let s = |i: usize| stream(seed, VERIFY_SALT, i);
    let keys = par_make(6, |i| Key::generate(HASH, &mut s(i)));
    let other = Key::generate(HASH.other(), &mut s(6));
    let mut v = par_make(4, |i| {
        let mut rng = s(10 + i);
        let msg: [u8; MSG_LEN] = drawn(&mut rng);
        let key = &keys[i];
        let (what, opt): (_, Node) = if i % 2 == 0 {
            ("deterministic", key.pk[..N].try_into().unwrap())
        } else {
            ("hedged", drawn(&mut rng))
        };
        let sig = key.sign(&pure(b"", &msg), &opt);
        Case::new("honest", what, &key.pk, &msg, &sig, true)
    });
    v.extend(par_make(12, |i| {
        made(
            "valid",
            "random lower layers",
            &keys[i % 6],
            Grind::None,
            &mut s(20 + i),
        )
    }));
    v.extend(par_make(8, |i| {
        let (what, g) = if i < 6 {
            ("long chains in every layer", Grind::Long(1 << 16))
        } else {
            ("short chains in every layer", Grind::Short(1 << 16))
        };
        made("costly", what, &keys[i % 6], g, &mut s(40 + i))
    }));
    v.extend(par_make(INDEX.len(), |k| {
        let (key, mut rng) = (&keys[k % 6], s(60 + k));
        let msg: [u8; MSG_LEN] = drawn(&mut rng);
        let m = pure(b"", &msg);
        let r = key.find_r(&m, &mut rng, |p| index_wanted(k, p));
        let sig = key.sign_over(&r, &m, &PLAIN, &mut rng);
        Case::new("index", INDEX[k], &key.pk, &msg, &sig, true)
    }));
    v.extend(par_make(8 * N, |b| {
        root_case(&keys[b % 6], b, &mut s(100 + b))
    }));
    v.extend(par_make(FOREIGN.len(), |k| {
        foreign_case(
            [&keys[k % 6], &keys[(k + 1) % 6]],
            &other,
            k,
            &mut s(300 + k),
        )
    }));

    // Each mutation from its own valid signature.
    let mut rng = s(400);
    let places = mutation_places(&mut rng);
    v.extend(par_make(MUTATIONS, |i| {
        let mut rng = s(500 + i);
        let mut c = made("mutation", "", &keys[i % 6], Grind::None, &mut rng);
        c.expect = false;
        if let Some((what, at)) = places.get(i) {
            c.what = what.clone();
            c.sig = flipped(&mut rng, &c.sig, *at, N);
            return c;
        }
        match i - places.len() {
            k @ (0 | 1) => {
                c.what = ["PK.seed", "PK.root"][k].into();
                c.pk = flipped(&mut rng, &c.pk, k * N, N);
            }
            k => {
                c.what = format!("msg lane {}", k - 2);
                c.msg = flipped(&mut rng, &c.msg, 8 * (k - 2), 8);
            }
        }
        c
    }));
    // A chain value moved one step along its chain: what a forger can
    // compute from a signature without the key.
    v.extend(par_make(4, |i| {
        let mut rng = s(700 + i);
        let mut c = made("chain", "", &keys[i], Grind::None, &mut rng);
        let l = [0, 3, D - 1, D - 1][i];
        let from = 32 * (i / 3);
        c.what = slh::advance_chain(HASH, &c.pk, &pure(b"", &c.msg), &mut c.sig, l, from);
        c.expect = false;
        c
    }));
    number(&mut v);
    let counts: Vec<(&str, usize)> = CLASSES.to_vec();
    assert_counts(&v, &counts);
    check_with_crate(&v);
    v
}

fn assert_counts(v: &[Case], want: &[(&str, usize)]) {
    for (class, n) in want {
        let got = v.iter().filter(|c| c.class == *class).count();
        assert_eq!(got, *n, "{class}");
    }
    assert_eq!(v.len(), want.iter().map(|(_, n)| n).sum::<usize>());
}

/// The verify cases, in the order verify presents them.
pub fn verify_cases(seed: u64) -> Vec<Case> {
    present(verify_cases_by_class(seed), seed, VERIFY_SALT)
}

/// The differential set class by class ([`DIFFERENTIAL`]).
pub fn differential_by_class(seed: u64) -> Vec<Case> {
    let s = |i: usize| stream(seed, DIFFERENTIAL_SALT, i);
    let keys = par_make(DIFF_KEYS, |i| Key::generate(HASH, &mut s(i)));
    let other = Key::generate(HASH.other(), &mut s(DIFF_KEYS));
    let key = |i: usize| &keys[i % DIFF_KEYS];
    let mut v = par_make(256, |i| {
        made(
            "valid",
            "random lower layers",
            key(i),
            Grind::None,
            &mut s(1000 + i),
        )
    });
    v.extend(par_make(64, |i| {
        let g = Grind::Long(1 << 12);
        made("costly", "long chains", key(i), g, &mut s(2000 + i))
    }));
    v.extend(par_make(64, |i| {
        let g = Grind::Short(1 << 12);
        made("cheap", "short chains", key(i), g, &mut s(3000 + i))
    }));
    let mut flips = |class: &'static str, n: usize, salt: usize| {
        v.extend(par_make(n, |i| {
            let mut rng = s(salt + i);
            let mut c = made(class, "", key(i), Grind::None, &mut rng);
            c.expect = false;
            match class {
                "sig_flip" => {
                    c.what = format!("16-byte value {} of the signature", i % CHUNKS);
                    c.sig = flipped(&mut rng, &c.sig, i % CHUNKS * N, N);
                }
                "pk_flip" => {
                    c.what = format!("bit {i} of pk");
                    c.pk[i / 8] ^= 1 << (i % 8);
                }
                _ => {
                    c.what = format!("bit {i} of msg");
                    c.msg[i / 8] ^= 1 << (i % 8);
                }
            }
            c
        }));
    };
    flips("sig_flip", 2 * CHUNKS, 4000);
    flips("pk_flip", 8 * PK_LEN, 6000);
    flips("msg_flip", 8 * MSG_LEN, 7000);
    v.extend(par_make(8 * N, |b| root_case(key(b), b, &mut s(8000 + b))));
    v.extend(par_make(8 * FOREIGN.len(), |i| {
        foreign_case(
            [key(i), key(i + 1)],
            &other,
            i % FOREIGN.len(),
            &mut s(9000 + i),
        )
    }));
    number(&mut v);
    assert_counts(&v, &DIFFERENTIAL);
    check_with_crate(&v);
    v
}

/// The differential cases, in the order verify presents them.
pub fn differential(seed: u64) -> Vec<Case> {
    present(differential_by_class(seed), seed, DIFFERENTIAL_SALT)
}

/// The scored workload ([`WORKLOAD_CASES`]), in the order it is timed. A
/// random invalid case has one bit flipped in any 16-byte value of the
/// signature, in PK.root or in msg; a ground one in the top layer, so that
/// its long chains stay (anything lower re-rolls every digest above it).
pub fn workload(seed: u64) -> Vec<Case> {
    let mut v = par_make(WORKLOAD_CASES, |i| {
        let mut rng = stream(seed, WORKLOAD_SALT, i);
        let key = Key::generate(HASH, &mut rng);
        let ground = i % 2 == 1;
        let (class, g) = if ground {
            ("ground", Grind::Long(WORKLOAD_TRIES))
        } else {
            ("random", Grind::None)
        };
        let mut c = made(class, "valid", &key, g, &mut rng);
        if i % 8 >= 6 {
            c.expect = false;
            let top = off::chain(D - 1, 0) / N;
            let at = if ground {
                top + below(&mut rng, LEN + HP)
            } else {
                below(&mut rng, CHUNKS + 2)
            };
            if at < CHUNKS {
                c.what = format!("bit flipped in value {at} of the signature");
                c.sig = flipped(&mut rng, &c.sig, at * N, N);
            } else if at == CHUNKS {
                c.what = "bit flipped in PK.root".into();
                c.pk = flipped(&mut rng, &c.pk, N, N);
            } else {
                c.what = "bit flipped in msg".into();
                c.msg = flipped(&mut rng, &c.msg, 0, MSG_LEN);
            }
        }
        c
    });
    number(&mut v);
    check_with_crate(&v);
    present(v, seed, WORKLOAD_SALT)
}
