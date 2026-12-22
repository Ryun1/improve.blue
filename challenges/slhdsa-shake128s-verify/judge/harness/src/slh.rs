//! FIPS 205 for the two 128s parameter sets (SLH-DSA-SHA2-128s and
//! SLH-DSA-SHAKE-128s): the case generator, and one of the two oracles that
//! check every case when it is made. The other is RustCrypto's `slh-dsa`
//! ([`crate_verify`]); `tests/vectors.rs` holds both to NIST's ACVP vectors.
//!
//! **Cheap accepted signatures.** An honest 128s signature costs about two
//! million hashes ([`Key::sign`]), too many for a workload. A key's holder can
//! do with one XMSS tree, the top one, which `Key` keeps: take *any* bytes for
//! the FORS signature and the six lower hypertree layers, compute the node a
//! verifier would reach, and sign that node with the honest top tree
//! ([`Key::sign_over`]). Algorithm 20 accepts the result (it checks one root,
//! the last), at the cost of any other signature, though no honest signer
//! would make it. Two things follow:
//!
//! - the path nodes of the lower layers are free, so each layer's WOTS+
//!   digest can be ground for long chains ([`Grind`]): inputs near the
//!   verifier's worst case that are *accepted*;
//! - the top tree's root does not depend on what PK.root the digest used, so
//!   a signature can be made whose computed root differs from the declared
//!   one in chosen bits only ([`Forge::root_mask`]).

use rand_chacha::ChaCha20Rng;
use rand_core::RngCore;

pub const N: usize = 16;
pub const D: usize = 7;
pub const HP: usize = 9;
pub const A: usize = 12;
pub const K: usize = 14;
pub const LEN: usize = 35;
pub const M: usize = 30;
pub const PK_LEN: usize = 32;
pub const MSG_LEN: usize = 32;
pub const SIG_LEN: usize = 7856;
/// 16-byte values of a signature: R, 14 x 13 of FORS, 7 x 44 of XMSS.
pub const CHUNKS: usize = SIG_LEN / N;
/// The steps of the longest set of chains a WOTS+ digest can ask for: 32
/// message digits 0, checksum 480 = 1, 14, 0.
pub const MAX_STEPS: usize = 32 * 15 + 14 + 1 + 15;

pub type Node = [u8; N];

/// Byte offsets in a signature.
pub mod off {
    use super::*;
    pub const FORS: usize = N;
    pub const HT: usize = N + K * (A + 1) * N;
    /// FORS tree `t`'s secret value (`level` 0) or path node `level` - 1.
    pub fn fors(t: usize, level: usize) -> usize {
        FORS + (t * (A + 1) + level) * N
    }
    /// Chain `i` of layer `l`'s WOTS+ signature.
    pub fn chain(l: usize, i: usize) -> usize {
        HT + (l * (LEN + HP) + i) * N
    }
    /// Path node `j` of layer `l`.
    pub fn path(l: usize, j: usize) -> usize {
        chain(l, LEN + j)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hash {
    Sha2,
    Shake,
}

impl Hash {
    pub fn other(self) -> Hash {
        match self {
            Hash::Sha2 => Hash::Shake,
            Hash::Shake => Hash::Sha2,
        }
    }

    /// Compressions (SHA-256) or permutations (Keccak-f) of one verify
    /// besides its WOTS+ chain steps, each of which is one: a straightforward
    /// verifier's, with the PK.seed block hashed once.
    /// SHA2: 1 + 4 (H_msg) + 14 x 13 + 4 (T_14) + 7 x (10 (T_35) + 9).
    /// SHAKE: 1 (H_msg) + 14 x 13 + 3 (T_14) + 7 x (5 (T_35) + 9).
    pub const fn fixed_calls(self) -> usize {
        match self {
            Hash::Sha2 => 1 + 4 + K * (A + 1) + 4 + D * (10 + HP),
            Hash::Shake => 1 + K * (A + 1) + 3 + D * (5 + HP),
        }
    }

    /// The most a verify can be made to compute.
    pub const fn max_calls(self) -> usize {
        self.fixed_calls() + D * MAX_STEPS
    }
}

/// FIPS 205's ADRS as eight big-endian words (layer, tree x 3, type, three
/// more).
#[derive(Clone, Copy, Debug, Default)]
pub struct Adrs([u32; 8]);

const WOTS_HASH: u32 = 0;
const WOTS_PK: u32 = 1;
const TREE: u32 = 2;
const FORS_TREE: u32 = 3;
const FORS_ROOTS: u32 = 4;
const WOTS_PRF: u32 = 5;
const FORS_PRF: u32 = 6;

impl Adrs {
    fn new(layer: usize, tree: u64, kind: u32, w: [u32; 3]) -> Adrs {
        Adrs([
            layer as u32,
            0,
            (tree >> 32) as u32,
            tree as u32,
            kind,
            w[0],
            w[1],
            w[2],
        ])
    }
    fn full(&self) -> [u8; 32] {
        let mut b = [0u8; 32];
        for (i, w) in self.0.iter().enumerate() {
            b[4 * i..4 * i + 4].copy_from_slice(&w.to_be_bytes());
        }
        b
    }
    fn compressed(&self) -> [u8; 22] {
        let f = self.full();
        let mut b = [0u8; 22];
        b[0] = f[3];
        b[1..9].copy_from_slice(&f[8..16]);
        b[9] = f[19];
        b[10..22].copy_from_slice(&f[20..32]);
        b
    }
}

const IV: [u32; 8] = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

/// SHA-256 of what `st` has absorbed (`before` bytes, whole blocks) and `m`.
fn sha256_from(mut st: [u32; 8], before: usize, m: &[u8]) -> [u8; 32] {
    let mut buf = [0u8; 1024];
    let total = (m.len() + 9).div_ceil(64) * 64;
    let mut heap;
    let b: &mut [u8] = if total <= buf.len() {
        &mut buf[..total]
    } else {
        heap = vec![0u8; total];
        &mut heap
    };
    b[..m.len()].copy_from_slice(m);
    b[m.len()] = 0x80;
    b[total - 8..].copy_from_slice(&(((before + m.len()) as u64) * 8).to_be_bytes());
    for block in b.chunks_exact(64) {
        sha2::compress256(
            &mut st,
            std::slice::from_ref(sha2::digest::generic_array::GenericArray::from_slice(block)),
        );
    }
    let mut out = [0u8; 32];
    for (i, w) in st.iter().enumerate() {
        out[4 * i..4 * i + 4].copy_from_slice(&w.to_be_bytes());
    }
    out
}

fn sha256(parts: &[&[u8]]) -> [u8; 32] {
    sha256_from(IV, 0, &parts.concat())
}

/// SHAKE256, `L` <= 136 bytes out.
fn shake256<const L: usize>(m: &[u8]) -> [u8; L] {
    const RATE: usize = 136;
    let mut s = [0u64; 25];
    let mut absorb = |b: &[u8; RATE]| {
        for (x, c) in s.iter_mut().zip(b.chunks_exact(8)) {
            *x ^= u64::from_le_bytes(c.try_into().unwrap());
        }
        keccak::f1600(&mut s);
    };
    let mut it = m.chunks_exact(RATE);
    for c in &mut it {
        absorb(c.try_into().unwrap());
    }
    let mut last = [0u8; RATE];
    let r = it.remainder();
    last[..r.len()].copy_from_slice(r);
    last[r.len()] = 0x1f;
    last[RATE - 1] |= 0x80;
    absorb(&last);
    std::array::from_fn(|i| (s[i / 8] >> (8 * (i % 8))) as u8)
}

/// The tweakable hashes under one PK.seed.
#[derive(Clone)]
pub struct Hasher {
    hash: Hash,
    seed: Node,
    mid: [u32; 8],
}

impl Hasher {
    pub fn new(hash: Hash, seed: &Node) -> Hasher {
        let mut b = [0u8; 64];
        b[..N].copy_from_slice(seed);
        let mut mid = IV;
        sha2::compress256(
            &mut mid,
            &[*sha2::digest::generic_array::GenericArray::from_slice(&b)],
        );
        Hasher {
            hash,
            seed: *seed,
            mid,
        }
    }

    /// F, H, T_l and PRF are all this, on 16, 32, 16 l and 16 bytes.
    fn t(&self, a: &Adrs, m: &[u8]) -> Node {
        let mut b = [0u8; 48 + LEN * N];
        match self.hash {
            Hash::Sha2 => {
                b[..22].copy_from_slice(&a.compressed());
                b[22..22 + m.len()].copy_from_slice(m);
                sha256_from(self.mid, 64, &b[..22 + m.len()])[..N]
                    .try_into()
                    .unwrap()
            }
            Hash::Shake => {
                b[..N].copy_from_slice(&self.seed);
                b[N..48].copy_from_slice(&a.full());
                b[48..48 + m.len()].copy_from_slice(m);
                shake256(&b[..48 + m.len()])
            }
        }
    }

    fn h(&self, a: &Adrs, l: &Node, r: &[u8]) -> Node {
        let mut b = [0u8; 2 * N];
        b[..N].copy_from_slice(l);
        b[N..].copy_from_slice(r);
        self.t(a, &b)
    }

    fn h_msg(&self, r: &[u8], root: &Node, m: &[u8]) -> [u8; M] {
        match self.hash {
            Hash::Sha2 => {
                let inner = sha256(&[r, &self.seed, root, m]);
                sha256(&[r, &self.seed, &inner, &[0; 4]])[..M]
                    .try_into()
                    .unwrap()
            }
            Hash::Shake => shake256(&[r, &self.seed, root, m].concat()),
        }
    }

    /// The steps `range` of a chain.
    fn chain(
        &self,
        x: &Node,
        layer: usize,
        tree: u64,
        leaf: u32,
        i: usize,
        range: std::ops::Range<u8>,
    ) -> Node {
        let mut v = *x;
        for j in range {
            v = self.t(
                &Adrs::new(layer, tree, WOTS_HASH, [leaf, i as u32, j as u32]),
                &v,
            );
        }
        v
    }

    /// The node above `node`, at height `height` (from 1) over leaf `leaf`.
    fn parent(
        &self,
        layer: usize,
        tree: u64,
        leaf: u32,
        height: usize,
        node: &Node,
        path: &[u8],
    ) -> Node {
        let a = Adrs::new(layer, tree, TREE, [0, height as u32, leaf >> height]);
        ordered(self, &a, leaf >> (height - 1), node, path)
    }
}

fn ordered(h: &Hasher, a: &Adrs, bit: u32, node: &Node, sibling: &[u8]) -> Node {
    if bit & 1 == 0 {
        h.h(a, node, sibling)
    } else {
        h.h(a, sibling.try_into().unwrap(), node)
    }
}

fn at(b: &[u8], o: usize) -> &[u8] {
    &b[o..o + N]
}

/// The 35 base-16 digits a node is signed by.
pub fn digits(m: &Node) -> [u8; LEN] {
    let mut d = [0u8; LEN];
    let mut sum = 0usize;
    for (i, b) in m.iter().enumerate() {
        d[2 * i] = b >> 4;
        d[2 * i + 1] = b & 15;
        sum += 30 - (b >> 4) as usize - (b & 15) as usize;
    }
    d[32] = (sum >> 8) as u8;
    d[33] = (sum >> 4 & 15) as u8;
    d[34] = (sum & 15) as u8;
    d
}

/// The chain steps a verifier computes for a node.
pub fn steps(m: &Node) -> usize {
    digits(m).iter().map(|d| 15 - *d as usize).sum()
}

/// What the message digest selects.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Path {
    pub fors: [u32; K],
    pub tree: u64,
    pub leaf: u32,
}

impl Path {
    pub fn of(d: &[u8; M]) -> Path {
        Path {
            fors: std::array::from_fn(|i| {
                let p = &d[3 * (i / 2)..];
                if i % 2 == 0 {
                    (p[0] as u32) << 4 | (p[1] as u32) >> 4
                } else {
                    ((p[1] & 15) as u32) << 8 | p[2] as u32
                }
            }),
            tree: d[21..28].iter().fold(0u64, |a, b| a << 8 | *b as u64) & ((1 << 54) - 1),
            leaf: (((d[28] as u32) << 8) | d[29] as u32) & 511,
        }
    }
    /// The tree and leaf at hypertree layer `l`.
    pub fn at(&self, l: usize) -> (u64, u32) {
        if l == 0 {
            (self.tree, self.leaf)
        } else {
            (
                self.tree >> (HP * l),
                (self.tree >> (HP * (l - 1)) & 511) as u32,
            )
        }
    }
}

/// What a verifier computes on an input.
pub struct Trace {
    pub root: Node,
    /// The nodes the seven WOTS+ signatures sign.
    pub signed: [Node; D],
}

impl Trace {
    pub fn steps(&self) -> usize {
        self.signed.iter().map(steps).sum()
    }
}

fn fors_root(h: &Hasher, p: &Path, t: usize, sig: &[u8], upto: usize) -> Node {
    let leaf = ((t as u32) << A) + p.fors[t];
    let a = |z: usize| Adrs::new(0, p.tree, FORS_TREE, [p.leaf, z as u32, leaf >> z]);
    let mut node = h.t(&a(0), at(sig, off::fors(t, 0)));
    for z in 1..=upto {
        node = ordered(
            h,
            &a(z),
            p.fors[t] >> (z - 1),
            &node,
            at(sig, off::fors(t, z)),
        );
    }
    node
}

fn fors_pk(h: &Hasher, p: &Path, roots: &[Node; K]) -> Node {
    h.t(
        &Adrs::new(0, p.tree, FORS_ROOTS, [p.leaf, 0, 0]),
        &roots.concat(),
    )
}

/// The node at height `upto` over the leaf that signs `m` in layer `l`.
fn xmss_node(h: &Hasher, p: &Path, l: usize, sig: &[u8], m: &Node, upto: usize) -> Node {
    let (tree, leaf) = p.at(l);
    let d = digits(m);
    let ends: Vec<Node> = (0..LEN)
        .map(|i| {
            let x = at(sig, off::chain(l, i)).try_into().unwrap();
            h.chain(&x, l, tree, leaf, i, d[i]..15)
        })
        .collect();
    let mut node = h.t(&Adrs::new(l, tree, WOTS_PK, [leaf, 0, 0]), &ends.concat());
    for z in 1..=upto {
        node = h.parent(l, tree, leaf, z, &node, at(sig, off::path(l, z - 1)));
    }
    node
}

/// The path the signature's R selects.
pub fn path_of(hash: Hash, pk: &[u8], m: &[u8], sig: &[u8]) -> Path {
    let h = Hasher::new(hash, pk[..N].try_into().unwrap());
    Path::of(&h.h_msg(&sig[..N], pk[N..].try_into().unwrap(), m))
}

/// Algorithm 20 without its last comparison, on the message M'.
pub fn trace(hash: Hash, pk: &[u8], m: &[u8], sig: &[u8]) -> Trace {
    let h = Hasher::new(hash, pk[..N].try_into().unwrap());
    let p = Path::of(&h.h_msg(&sig[..N], pk[N..].try_into().unwrap(), m));
    let roots = std::array::from_fn(|t| fors_root(&h, &p, t, sig, A));
    let mut node = fors_pk(&h, &p, &roots);
    let signed = std::array::from_fn(|l| {
        let m = node;
        node = xmss_node(&h, &p, l, sig, &m, HP);
        m
    });
    Trace { root: node, signed }
}

/// Algorithm 20 on M' (any length).
pub fn verify_internal(hash: Hash, pk: &[u8], m: &[u8], sig: &[u8]) -> bool {
    pk.len() == PK_LEN && sig.len() == SIG_LEN && trace(hash, pk, m, sig).root == pk[N..]
}

/// Algorithm 24's M' for the pure mode.
pub fn pure(ctx: &[u8], msg: &[u8]) -> Vec<u8> {
    [&[0u8, ctx.len() as u8][..], ctx, msg].concat()
}

/// The contract: pure mode, empty context.
pub fn verify(hash: Hash, pk: &[u8], msg: &[u8], sig: &[u8]) -> bool {
    verify_internal(hash, pk, &pure(b"", msg), sig)
}

/// The second oracle: RustCrypto's verifier on the same M'.
pub fn crate_verify_internal(hash: Hash, pk: &[u8], m: &[u8], sig: &[u8]) -> bool {
    fn go<P: slh_dsa::ParameterSet>(pk: &[u8], m: &[u8], sig: &[u8]) -> bool {
        let (Ok(vk), Ok(s)) = (
            slh_dsa::VerifyingKey::<P>::try_from(pk),
            slh_dsa::Signature::<P>::try_from(sig),
        ) else {
            return false;
        };
        vk.slh_verify_internal(&[m], &s).is_ok()
    }
    match hash {
        Hash::Sha2 => go::<slh_dsa::Sha2_128s>(pk, m, sig),
        Hash::Shake => go::<slh_dsa::Shake128s>(pk, m, sig),
    }
}

pub fn crate_verify(hash: Hash, pk: &[u8], msg: &[u8], sig: &[u8]) -> bool {
    crate_verify_internal(hash, pk, &pure(b"", msg), sig)
}

/// How [`Key::sign_over`] chooses each free path node.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Grind {
    /// The first drawn.
    None,
    /// Of this many, the one whose next WOTS+ digest asks for the most chain
    /// steps.
    Long(u32),
    /// ... the fewest.
    Short(u32),
}

/// The choices of [`Key::sign_over`].
#[derive(Clone, Copy, Debug)]
pub struct Forge {
    pub grind: Grind,
    /// PK.root as declared is the top tree's root xor this: with a mask other
    /// than 0 the signature is invalid, by exactly these bits.
    pub root_mask: Node,
}

pub const PLAIN: Forge = Forge {
    grind: Grind::None,
    root_mask: [0; N],
};

/// A secret key with its top XMSS tree: `top[z]` are the nodes at height z.
pub struct Key {
    pub hash: Hash,
    h: Hasher,
    sk_seed: Node,
    sk_prf: Node,
    pub pk: [u8; PK_LEN],
    top: Vec<Vec<Node>>,
}

fn drawn<const L: usize>(rng: &mut ChaCha20Rng) -> [u8; L] {
    let mut b = [0u8; L];
    rng.fill_bytes(&mut b);
    b
}

impl Key {
    /// Draws SK.seed, SK.prf, PK.seed (48 bytes).
    pub fn generate(hash: Hash, rng: &mut ChaCha20Rng) -> Key {
        Key::from_seeds(hash, &drawn(rng))
    }

    /// Algorithm 18.
    pub fn from_seeds(hash: Hash, seeds: &[u8; 48]) -> Key {
        let part = |i: usize| -> Node { seeds[i * N..(i + 1) * N].try_into().unwrap() };
        let h = Hasher::new(hash, &part(2));
        let mut k = Key {
            hash,
            h,
            sk_seed: part(0),
            sk_prf: part(1),
            pk: [0; PK_LEN],
            top: Vec::new(),
        };
        k.top = k.xmss_tree(D - 1, 0);
        k.pk[..N].copy_from_slice(&part(2));
        k.pk[N..].copy_from_slice(&k.top[HP][0]);
        k
    }

    fn wots_secret(&self, l: usize, tree: u64, leaf: u32, i: usize) -> Node {
        self.h.t(
            &Adrs::new(l, tree, WOTS_PRF, [leaf, i as u32, 0]),
            &self.sk_seed,
        )
    }

    fn xmss_tree(&self, l: usize, tree: u64) -> Vec<Vec<Node>> {
        let leaves: Vec<Node> = (0..1u32 << HP)
            .map(|leaf| {
                let ends: Vec<Node> = (0..LEN)
                    .map(|i| {
                        let s = self.wots_secret(l, tree, leaf, i);
                        self.h.chain(&s, l, tree, leaf, i, 0..15)
                    })
                    .collect();
                self.h
                    .t(&Adrs::new(l, tree, WOTS_PK, [leaf, 0, 0]), &ends.concat())
            })
            .collect();
        let mut t = vec![leaves];
        for z in 1..=HP {
            let below = &t[z - 1];
            let level = (0..below.len() / 2)
                .map(|i| {
                    let a = Adrs::new(l, tree, TREE, [0, z as u32, i as u32]);
                    self.h.h(&a, &below[2 * i], &below[2 * i + 1])
                })
                .collect();
            t.push(level);
        }
        t
    }

    /// Layer `l`'s part of `sig`: WOTS+ on `m` and the path from tree `t`.
    fn xmss_sign(&self, sig: &mut [u8], p: &Path, l: usize, t: &[Vec<Node>], m: &Node) {
        let (tree, leaf) = p.at(l);
        for (i, d) in digits(m).iter().enumerate() {
            let s = self.wots_secret(l, tree, leaf, i);
            let v = self.h.chain(&s, l, tree, leaf, i, 0..*d);
            sig[off::chain(l, i)..][..N].copy_from_slice(&v);
        }
        for (j, level) in t.iter().take(HP).enumerate() {
            sig[off::path(l, j)..][..N].copy_from_slice(&level[(leaf >> j ^ 1) as usize]);
        }
    }

    /// PRF_msg (section 11): R of an honest signature.
    fn randomizer(&self, opt_rand: &Node, m: &[u8]) -> Node {
        match self.hash {
            Hash::Sha2 => {
                let pad = |x: u8| {
                    let mut b = [x; 64];
                    for (b, k) in b.iter_mut().zip(self.sk_prf) {
                        *b ^= k;
                    }
                    b
                };
                let inner = sha256(&[&pad(0x36), opt_rand, m]);
                sha256(&[&pad(0x5c), &inner])[..N].try_into().unwrap()
            }
            Hash::Shake => shake256(&[&self.sk_prf[..], opt_rand, m].concat()),
        }
    }

    /// Algorithm 19 on M': every tree honest (seconds of hashing in all). With
    /// `opt_rand` = PK.seed, the deterministic variant.
    pub fn sign(&self, m: &[u8], opt_rand: &Node) -> Vec<u8> {
        let mut sig = vec![0u8; SIG_LEN];
        sig[..N].copy_from_slice(&self.randomizer(opt_rand, m));
        let root: Node = self.pk[N..].try_into().unwrap();
        let p = Path::of(&self.h.h_msg(&sig[..N], &root, m));
        for t in 0..K {
            let base = (t as u32) << A;
            let secret = |i: u32| {
                self.h.t(
                    &Adrs::new(0, p.tree, FORS_PRF, [p.leaf, 0, i]),
                    &self.sk_seed,
                )
            };
            sig[off::fors(t, 0)..][..N].copy_from_slice(&secret(base + p.fors[t]));
            let adrs = |z: usize, i: u32| Adrs::new(0, p.tree, FORS_TREE, [p.leaf, z as u32, i]);
            let mut level: Vec<Node> = (0..1u32 << A)
                .map(|i| self.h.t(&adrs(0, base + i), &secret(base + i)))
                .collect();
            for z in 0..A {
                sig[off::fors(t, z + 1)..][..N]
                    .copy_from_slice(&level[(p.fors[t] >> z ^ 1) as usize]);
                level = (0..level.len() / 2)
                    .map(|i| {
                        self.h.h(
                            &adrs(z + 1, (base >> (z + 1)) + i as u32),
                            &level[2 * i],
                            &level[2 * i + 1],
                        )
                    })
                    .collect();
            }
        }
        let roots = std::array::from_fn(|t| fors_root(&self.h, &p, t, &sig, A));
        let mut node = fors_pk(&self.h, &p, &roots);
        for l in 0..D {
            if l == D - 1 {
                self.xmss_sign(&mut sig, &p, l, &self.top, &node);
            } else {
                let t = self.xmss_tree(l, p.at(l).0);
                self.xmss_sign(&mut sig, &p, l, &t, &node);
                node = t[HP][0];
            }
        }
        sig
    }

    /// The path R selects under PK.root xor `mask`.
    pub fn path(&self, r: &Node, m: &[u8], mask: &Node) -> Path {
        let root = std::array::from_fn(|i| self.pk[N + i] ^ mask[i]);
        Path::of(&self.h.h_msg(r, &root, m))
    }

    /// Draws R until `want` holds of the path it selects.
    pub fn find_r(&self, m: &[u8], rng: &mut ChaCha20Rng, want: impl Fn(&Path) -> bool) -> Node {
        let mut r: Node = drawn(rng);
        for c in 0u64.. {
            let base = u64::from_le_bytes(r[..8].try_into().unwrap());
            let mut t = r;
            t[..8].copy_from_slice(&base.wrapping_add(c).to_le_bytes());
            if want(&self.path(&t, m, &[0; N])) {
                r = t;
                break;
            }
        }
        r
    }

    /// A signature over arbitrary lower layers (module documentation), with
    /// this R, on M'. Draws the 7,840 - 704 bytes below the top layer. The
    /// public key it is for is `self.pk` xor `f.root_mask` on PK.root.
    pub fn sign_over(&self, r: &Node, m: &[u8], f: &Forge, rng: &mut ChaCha20Rng) -> Vec<u8> {
        let mut sig = vec![0u8; SIG_LEN];
        rng.fill_bytes(&mut sig[off::FORS..off::chain(D - 1, 0)]);
        sig[..N].copy_from_slice(r);
        let p = self.path(r, m, &f.root_mask);
        // The FORS public key: the last tree's last path node is free.
        let mut roots: [Node; K] = std::array::from_fn(|t| fors_root(&self.h, &p, t, &sig, A));
        let below = fors_root(&self.h, &p, K - 1, &sig, A - 1);
        let last = (((K - 1) as u32) << A) + p.fors[K - 1];
        let a = Adrs::new(0, p.tree, FORS_TREE, [p.leaf, A as u32, last >> A]);
        let mut node = choose(&mut sig[off::fors(K - 1, A)..][..N], f.grind, |x| {
            roots[K - 1] = ordered(&self.h, &a, p.fors[K - 1] >> (A - 1), &below, x);
            fors_pk(&self.h, &p, &roots)
        });
        for l in 0..D - 1 {
            // The tree's root: its last path node is free.
            let below = xmss_node(&self.h, &p, l, &sig, &node, HP - 1);
            let (tree, leaf) = p.at(l);
            node = choose(&mut sig[off::path(l, HP - 1)..][..N], f.grind, |x| {
                self.h.parent(l, tree, leaf, HP, &below, x)
            });
        }
        self.xmss_sign(&mut sig, &p, D - 1, &self.top, &node);
        sig
    }
}

/// Sets `free` (its drawn value plus a counter) to the choice `g` asks for
/// of the nodes `node_of` gives, and returns that node.
fn choose(free: &mut [u8], g: Grind, mut node_of: impl FnMut(&[u8]) -> Node) -> Node {
    let (tries, long) = match g {
        Grind::None => return node_of(free),
        Grind::Long(t) => (t, true),
        Grind::Short(t) => (t, false),
    };
    let mut x: Node = (&*free).try_into().unwrap();
    let base = u32::from_le_bytes(x[..4].try_into().unwrap());
    let mut best: Option<(usize, u32, Node)> = None;
    for c in 0..tries {
        x[..4].copy_from_slice(&base.wrapping_add(c).to_le_bytes());
        let n = node_of(&x);
        let s = steps(&n);
        if best.is_none_or(|(b, _, _)| if long { s > b } else { s < b }) {
            best = Some((s, c, n));
        }
    }
    let (_, c, n) = best.expect("at least one try");
    free[..4].copy_from_slice(&base.wrapping_add(c).to_le_bytes());
    n
}

/// Moves the first chain value of layer `l` (from chain `from` on) whose
/// digit is under 15 one step along its chain, and says which.
pub fn advance_chain(
    hash: Hash,
    pk: &[u8],
    m: &[u8],
    sig: &mut [u8],
    l: usize,
    from: usize,
) -> String {
    let h = Hasher::new(hash, pk[..N].try_into().unwrap());
    let p = Path::of(&h.h_msg(&sig[..N], pk[N..].try_into().unwrap(), m));
    let d = digits(&trace(hash, pk, m, sig).signed[l]);
    let i = (from..LEN)
        .chain(0..from)
        .find(|i| d[*i] < 15)
        .expect("a digit under 15");
    let (tree, leaf) = p.at(l);
    let o = off::chain(l, i);
    let x = at(sig, o).try_into().unwrap();
    let y = h.chain(&x, l, tree, leaf, i, d[i]..d[i] + 1);
    sig[o..o + N].copy_from_slice(&y);
    format!("layer {l} chain {i} one step along")
}
