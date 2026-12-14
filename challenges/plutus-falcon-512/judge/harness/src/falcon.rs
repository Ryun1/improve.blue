//! Falcon-512 test material for the cases: deterministic keys and signatures over `fn-dsa` 0.2.0 in its
//! original-Falcon (round 3) mode, a from-spec verifier and constructor ([`spec`]), and the two official
//! vectors.
//!
//! The crate is the generator of record: every valid signature a case relies on that is not
//! constructed is made by it, with `HASH_ID_ORIGINAL_FALCON` (HashToPoint over r ‖ msg, no key hash, no
//! context; removed in 0.4.0) and the 666-byte padded form (header `0x39`). Its signer cannot give the
//! shapes some cases need (a norm exactly at the bound, an s2 value of ±2,048), so those come from
//! [`spec::construct`], which picks s1 and s2 and solves for the key. [`spec`] also verifies with the
//! round-3 reference code's behaviour and agrees with the crate on every input `tests/falcon_gen.rs`
//! tries. Everything here is a function of its inputs: a ChaCha20 stream drawn in a fixed order (the
//! crate draws its nonce and sampler seeds from it), no clock and no OS randomness. The `no_avx2`
//! feature on all five `fn-dsa` crates keeps the signer on the same portable path on every machine.

pub mod spec;

use fn_dsa::{
    sign_key_size, signature_size, vrfy_key_size, HashIdentifier, KeyPairGenerator,
    KeyPairGenerator512, SigningKey, SigningKey512, VerifyingKey, VerifyingKey512, DOMAIN_NONE,
    FN_DSA_LOGN_512, HASH_ID_ORIGINAL_FALCON, HASH_ID_RAW,
};
use rand_chacha::ChaCha20Rng;
use rand_core::{CryptoRng, RngCore};
use serde_json::Value;

/// A public key: `0x09 ‖ 512 × 14 bits`.
pub const PK_LEN: usize = 897;
/// A signature: `0x39 ‖ r (40 B) ‖ compressed s2 (625 B, zero padded)`.
pub const SIG_LEN: usize = 666;
/// The nonce r.
pub const NONCE_LEN: usize = 40;
/// ⌊β²⌋: a signature is valid when ‖s1‖² + ‖s2‖² ≤ BOUND.
pub const BOUND: u64 = 34_034_726;

/// Signature offsets: the header byte, the 40-byte nonce, then the 625-byte compressed s2.
pub mod sig_off {
    pub const HEADER: usize = 0;
    pub const NONCE: usize = 1;
    pub const BODY: usize = 41;
}

/// A Falcon-512 key pair from the crate's key generator.
pub struct Key {
    pub pk: [u8; PK_LEN],
    sk: Vec<u8>,
}

impl Key {
    /// The key the crate's generator makes from `rng`.
    pub fn generate(rng: &mut ChaCha20Rng) -> Key {
        let mut kg = KeyPairGenerator512::default();
        let mut sk = vec![0u8; sign_key_size(FN_DSA_LOGN_512)];
        let mut pk = [0u8; PK_LEN];
        assert_eq!(vrfy_key_size(FN_DSA_LOGN_512), PK_LEN);
        kg.keygen(FN_DSA_LOGN_512, rng, &mut sk, &mut pk);
        Key { pk, sk }
    }

    fn sign_mode<R: CryptoRng + RngCore>(
        &self,
        rng: &mut R,
        hash_id: &HashIdentifier,
        msg: &[u8],
    ) -> Vec<u8> {
        let mut s = SigningKey512::decode(&self.sk).expect("the generator's signing key decodes");
        let mut sig = vec![0u8; signature_size(FN_DSA_LOGN_512)];
        assert_eq!(sig.len(), SIG_LEN);
        s.sign(rng, &DOMAIN_NONE, hash_id, msg, &mut sig);
        sig
    }

    /// Original Falcon (round 3): HashToPoint(r ‖ msg), the 666-byte padded signature. The nonce and
    /// the sampler's seeds are drawn from `rng`.
    pub fn sign(&self, rng: &mut ChaCha20Rng, msg: &[u8]) -> Vec<u8> {
        let sig = self.sign_mode(rng, &HASH_ID_ORIGINAL_FALCON, msg);
        assert_eq!(sig[sig_off::HEADER], 0x39);
        sig
    }

    /// As [`Key::sign`], with the nonce r chosen (a searched nonce); the sampler's seeds still come
    /// from `rng`.
    pub fn sign_with_nonce(
        &self,
        rng: &mut ChaCha20Rng,
        nonce: &[u8; NONCE_LEN],
        msg: &[u8],
    ) -> Vec<u8> {
        let mut nr = NonceRng {
            nonce: Some(*nonce),
            inner: rng,
        };
        let sig = self.sign_mode(&mut nr, &HASH_ID_ORIGINAL_FALCON, msg);
        assert_eq!(&sig[sig_off::NONCE..sig_off::BODY], nonce);
        assert_eq!(sig[sig_off::HEADER], 0x39);
        sig
    }

    /// The FN-DSA draft's hashing (`HASH_ID_RAW`, empty context): a signature valid in that mode, which
    /// original Falcon refuses.
    pub fn sign_fndsa_raw(&self, rng: &mut ChaCha20Rng, msg: &[u8]) -> Vec<u8> {
        self.sign_mode(rng, &HASH_ID_RAW, msg)
    }
}

/// An RNG that hands out a fixed nonce on its first 40-byte request (the signer's nonce draw), then
/// defers to the inner stream.
struct NonceRng<'a, R: RngCore> {
    nonce: Option<[u8; NONCE_LEN]>,
    inner: &'a mut R,
}

impl<R: RngCore> RngCore for NonceRng<'_, R> {
    fn next_u32(&mut self) -> u32 {
        self.inner.next_u32()
    }
    fn next_u64(&mut self) -> u64 {
        self.inner.next_u64()
    }
    fn fill_bytes(&mut self, d: &mut [u8]) {
        if d.len() == NONCE_LEN {
            if let Some(n) = self.nonce.take() {
                d.copy_from_slice(&n);
                return;
            }
        }
        self.inner.fill_bytes(d)
    }
    fn try_fill_bytes(&mut self, d: &mut [u8]) -> Result<(), rand_core::Error> {
        self.fill_bytes(d);
        Ok(())
    }
}

impl<R: RngCore> CryptoRng for NonceRng<'_, R> {}

/// The crate's verifier, original-Falcon mode.
pub fn verify(pk: &[u8], msg: &[u8], sig: &[u8]) -> bool {
    match VerifyingKey512::decode(pk) {
        Some(vk) => vk.verify(sig, &DOMAIN_NONE, &HASH_ID_ORIGINAL_FALCON, msg),
        None => false,
    }
}

/// The crate's verifier in the FN-DSA draft's mode (`HASH_ID_RAW`, empty context).
pub fn verify_fndsa_raw(pk: &[u8], msg: &[u8], sig: &[u8]) -> bool {
    match VerifyingKey512::decode(pk) {
        Some(vk) => vk.verify(sig, &DOMAIN_NONE, &HASH_ID_RAW, msg),
        None => false,
    }
}

/// The from-spec verifier with every check on ([`spec::verify`], `Lax::default()`): the round-3
/// reference code's behaviour.
pub fn verify_spec(pk: &[u8], msg: &[u8], sig: &[u8]) -> bool {
    spec::verify(pk, msg, sig, spec::Lax::default())
}

// ---------------------------------------------------------------- official vectors
/// One official vector.
#[derive(Debug, Clone, PartialEq)]
pub struct Vector {
    pub name: &'static str,
    pub pk: Vec<u8>,
    pub msg: Vec<u8>,
    pub sig: Vec<u8>,
    pub valid: bool,
}

/// The two official cases, from include_str!("../../../vectors/official.json"): `kat0` and `kat1` of
/// the round-3 `falcon512-KAT.rsp`, re-wrapped to the 666-byte padded form, both valid.
pub fn vectors() -> Vec<Vector> {
    let v: Value = serde_json::from_str(include_str!("../../../vectors/official.json"))
        .expect("the vectors file is JSON");
    let list = v["vectors"].as_array().expect("a vectors array");
    list.iter()
        .map(|e| {
            let field = |key: &str| -> Vec<u8> {
                hex::decode(
                    e[key]
                        .as_str()
                        .unwrap_or_else(|| panic!("{key} is missing")),
                )
                .expect("hex")
            };
            let name = e["name"].as_str().expect("a name").to_owned();
            Vector {
                name: Box::leak(name.into_boxed_str()),
                pk: field("pk"),
                msg: field("msg"),
                sig: field("sig"),
                valid: e["valid"].as_bool().expect("valid is a bool"),
            }
        })
        .collect()
}
