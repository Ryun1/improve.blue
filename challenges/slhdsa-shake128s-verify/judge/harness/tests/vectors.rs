//! The generator's FIPS 205 module and RustCrypto's `slh-dsa` against
//! published answers: NIST's ACVP verify vectors (vectors/acvp-sigver.json,
//! vectors/SOURCE.md), and against each other's signatures.
use harness::family::HASH;
use harness::slh::{self, pure, Hash, Key, Node, PK_LEN, SIG_LEN};
use rand_chacha::ChaCha20Rng;
use rand_core::{RngCore, SeedableRng};
use std::path::Path;

/// The parameter set and the pinned sha256 of the vectors file.
fn pinned() -> (&'static str, &'static str) {
    match HASH {
        Hash::Sha2 => (
            "SLH-DSA-SHA2-128s",
            "fefcfb0d1862fe2fed9c6c7a77e42685a039984017d01ebcaffc4618b8affbf2",
        ),
        Hash::Shake => (
            "SLH-DSA-SHAKE-128s",
            "e4b8fc93f75ecb5d0cdf8eedf17871a0048caa8813f59a8f767c098137a2bd5e",
        ),
    }
}

#[test]
fn acvp_vectors() {
    use sha2::{Digest, Sha256};
    let p = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../vectors/acvp-sigver.json");
    let raw = std::fs::read(p).unwrap();
    let (set, sha) = pinned();
    assert_eq!(hex::encode(Sha256::digest(&raw)), sha);
    let v: serde_json::Value = serde_json::from_slice(&raw).unwrap();
    assert_eq!(v["parameterSet"], set);
    let list = v["vectors"].as_array().unwrap();
    let mut seen = std::collections::BTreeMap::new();
    for t in list {
        let b = |k: &str| hex::decode(t[k].as_str().unwrap()).unwrap();
        let (pk, sig) = (b("pk"), b("signature"));
        assert_eq!((pk.len(), sig.len()), (PK_LEN, SIG_LEN));
        let m = match t["interface"].as_str().unwrap() {
            "external" => pure(&b("context"), &b("message")),
            "internal" => b("message"),
            x => panic!("{x}"),
        };
        let want = t["valid"].as_bool().unwrap();
        let id = &t["tcId"];
        assert_eq!(slh::verify_internal(HASH, &pk, &m, &sig), want, "{id}");
        assert_eq!(
            slh::crate_verify_internal(HASH, &pk, &m, &sig),
            want,
            "{id}: crate"
        );
        *seen.entry(want).or_insert(0) += 1;
    }
    assert!(seen[&true] >= 2 && seen[&false] >= 7, "{seen:?}");
}

/// For both families: this module's signer and RustCrypto's give the same
/// bytes from the same seeds, deterministic and hedged.
#[test]
fn signs_as_the_crate_does() {
    fn crate_sign<P: slh_dsa::ParameterSet>(
        seeds: &[u8; 48],
        m: &[u8],
        opt: Option<&[u8]>,
    ) -> (Vec<u8>, Vec<u8>) {
        let sk = slh_dsa::SigningKey::<P>::slh_keygen_internal(
            &seeds[..16],
            &seeds[16..32],
            &seeds[32..],
        );
        let vk: &slh_dsa::VerifyingKey<P> = sk.as_ref();
        (vk.to_vec(), sk.slh_sign_internal(&[m], opt).to_vec())
    }
    std::thread::scope(|s| {
        for hash in [Hash::Sha2, Hash::Shake] {
            for hedged in [false, true] {
                s.spawn(move || {
                    let mut rng = ChaCha20Rng::seed_from_u64(205 + hedged as u64);
                    let mut seeds = [0u8; 48];
                    rng.fill_bytes(&mut seeds);
                    let mut msg = [0u8; 32];
                    rng.fill_bytes(&mut msg);
                    let m = pure(b"", &msg);
                    let key = Key::from_seeds(hash, &seeds);
                    let mut opt: Node = seeds[32..].try_into().unwrap();
                    if hedged {
                        rng.fill_bytes(&mut opt);
                    }
                    let o = hedged.then_some(&opt[..]);
                    let (pk, sig) = match hash {
                        Hash::Sha2 => crate_sign::<slh_dsa::Sha2_128s>(&seeds, &m, o),
                        Hash::Shake => crate_sign::<slh_dsa::Shake128s>(&seeds, &m, o),
                    };
                    assert_eq!(key.pk[..], pk[..], "{hash:?}: public key");
                    assert!(
                        key.sign(&m, &opt) == sig,
                        "{hash:?} hedged {hedged}: signature"
                    );
                });
            }
        }
    });
}
