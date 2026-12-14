//! The Falcon-512 test-case generator: a stub until Task 3, which fills in
//! the signer (the `fn-dsa` crates) and the verifier every case is checked
//! against when it is made.

/// A Falcon-512 public key: `0x09 ‖ 512 × 14 bits`.
pub const PK_LEN: usize = 897;

/// A Falcon-512 signature: `0x39 ‖ r (40 bytes) ‖ compressed s2 (625 bytes,
/// zero padded)`.
pub const SIG_LEN: usize = 666;

/// A key pair; `pk` is the encoded public key ([`PK_LEN`] bytes).
pub struct Key {
    pub pk: Vec<u8>,
}

impl Key {
    /// A fresh key pair from `rng`.
    pub fn generate(_rng: &mut rand_chacha::ChaCha20Rng) -> Self {
        todo!("Task 3")
    }

    /// A signature of `msg` ([`SIG_LEN`] bytes).
    pub fn sign(&self, _msg: &[u8]) -> Vec<u8> {
        todo!("Task 3")
    }
}

/// Whether `sig` is a valid signature of `msg` under `pk`.
pub fn verify(_pk: &[u8], _msg: &[u8], _sig: &[u8]) -> bool {
    todo!("Task 3")
}
