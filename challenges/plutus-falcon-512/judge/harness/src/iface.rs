//! The plutus-falcon-512 interface.
//!
//! **Scaffold (Task 1).** This file is plutus-ml-dsa-44's with its
//! ML-DSA-specific bodies replaced by `todo!("Task 3")`; the documentation,
//! the constants ([`TIME_LIMITS`], [`CONTRACT`], [`CLASSES`]) and the names
//! are still ML-DSA-44's, kept so that Task 3 can see what each item was
//! for. Task 3 rewrites them for Falcon-512.
//!
//! **The contract** ([`CONTRACT`]). A program takes three Data byte
//! strings, a public key, a message and a signature, and returns a V3
//! `bool` constant.
//! - A valid FIPS 204 ML-DSA-44 signature of the message under the
//!   1,312-byte key (ρ ‖ t1), in pure mode with an empty context
//!   (M′ = 0x00 ‖ 0x00 ‖ msg), a 2,420-byte signature (c̃ ‖ z ‖ h): `True`.
//! - Anything else of the right lengths (a changed bit anywhere, another
//!   key, another message, a signature made in another mode or with a
//!   context, a z over the norm bound, a hint encoded other than FIPS 204
//!   allows, a c̃ that only agrees in a prefix): `False`.
//! - A key that is not 1,312 bytes or a signature that is not 2,420 bytes:
//!   `False` or an evaluation error (the `shape` class).
//!
//! Every case is a function of the seed: one ChaCha20 stream drawn in a
//! fixed order (see [`verify_mldsa_cases`]; drawing in another order changes
//! the cases), plus the workload's own stream ([`workload_mldsa_cases`]),
//! whose signatures the mutation twins alter. Every case is checked against
//! the `ml-dsa` crate's verifier when it is made (a case the crate does not
//! answer as expected panics), and the tests check every expectation
//! against the FIPS 204 module (`mldsa::fips`) and the independent Python
//! reference (`crosscheck/mldsa_ref.py`). `ml-dsa` only builds cases: a
//! candidate's verdict is its result compared with the case's expected
//! value.
//!
//! **The order of draws** (verify, from
//! `ChaCha20Rng::seed_from_u64(seed ^ 0x5645_5249_4659)`):
//! 1. `official`: no draws (the five vectors);
//! 2. `salted`: four keys (`Key::generate`), then for i in 0..16: the
//!    message length (`next_u32() % 1025`, odd i only), the message, and for
//!    a hedged i its 32-byte rnd;
//! 3. `length`: the messages of 0, 1 and 4,096 bytes;
//! 4. `edge`: `search_edge` for ZMax, ZMin, HintHeaviest, HintLightest,
//!    DecomposeWrap, in that order (each draws its message, then its rnds);
//! 5. `shape`, `foreign`: no draws;
//! 6. `norm`: `search_norm` for ExactPos, ExactNeg, FarPos, FarNeg;
//! 7. `hint`: the five mauls of the base draw nothing; then
//!    `search_count_over_omega_base`;
//! 8. `ctilde`: `grind_ctilde_prefix` for 1 byte, then for 2;
//! 9. `mutation`: per twin i: the region (`below(13)`, i ≥ 13 only), the
//!    byte in it, the bit; then the message flips: the bit of byte 0; the
//!    byte, then its bit; the bit of the last byte;
//! 10. `trap`: the mask of ρ byte 0, of ρ byte 31; the random ρ byte, then
//!     its mask; per t1 polynomial, its byte, then its mask.

// Until Task 3: the stubs leave helpers and parameters unused.
#![allow(dead_code, unused_variables)]

use crate::falcon::{self, Key};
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
/// total 120 s + 9 s per case (`uplc_kit::watchdog`), for `verify`'s run and
/// for each of `bench`'s phases (reference, candidate, then the wrapper's).
///
/// For plutus-ml-dsa-44: verify (94 cases) has 120 + 94 x 9 = 966 s, each
/// bench scoring phase (32 cases) 120 + 32 x 9 = 408 s, and the wrapper's
/// phase (4 cases) 156 s: 966 s for verify and 972 s for bench. The binding
/// limit is the 45-minute Submission score job (Accept's score job has 75
/// minutes; worst case about 1,938 s of limits plus the build), not `cb`'s hour.
///
/// Measured on the maker's laptop (Apple M2, the release binaries `setup.sh`
/// builds), the baseline as the candidate. A valid case takes t = 3.16 s on
/// an idle machine. The evaluation cap is 100 x a transaction's (1e12 steps,
/// 1.65e9 memory). Per case, the largest over the 94 verify cases of seed 1
/// is 5.255e11 steps (52.6% of the cap) and 1.579e9 memory (95.7%, the
/// `official.0` case: acvp2, an 8,192-byte message, expected `False`, the
/// same for every seed). The seed-dependent maxima are lower: `length.2` at
/// most 90.7% (memory 1.4844e9 to 1.4976e9 over seeds 1 to 21), `edge` at
/// most 85.4% (1.3848e9 to 1.4083e9 over seeds 2 to 16); `official.1`, a
/// 6,142-byte message, is 93.25%. Over the 32 workload cases of seeds 1 and
/// 1000 it is 4.69e11 steps (46.9%) and 1.428e9 memory (86.5%), the mean
/// 1.402e9 (85%). Memory binds for the baseline, so a correct program of its
/// kind at the cap takes t_cap = 3.16 x 1.65 / 1.402 = 3.72 s a case (3.75 s;
/// `tests/time_limits.rs`
/// pins it). That scaling assumes a candidate spends its budget the way the
/// baseline does: scaling by cpu instead gives 6.8 s a case, which the
/// 45-minute job cannot accommodate, so a correct candidate that uses mostly
/// cpu near the cpu cap is not covered. The loops that run to the cap (`tests/time_limits.rs`) take at
/// most 1.2 s: verification work is the slow kind. The exception is a loop
/// consing onto a list, which uplc copies on every cons, so n conses take
/// n^2 time: 17.5 s at a tenth of the cap, about 29 minutes at the cap. Only
/// the per-case limit stops it, and a verifier that conses a million-element
/// list is not an honest one.
///
/// The rule: the total is at least 2.5 x (cases x t_cap) on this laptop, a
/// 2-vCPU GitHub runner being taken as 2 x slower with the rest as slack:
/// verify 2.5 x 94 x 3.75 = 881 s <= 966 s, a bench phase 2.5 x 32 x 3.75
/// = 300 s <= 408 s, and the per-case limit is at least 3 x t_cap and is 90 s.
/// On a runner a run of 94 cases at the cap takes about 2 x 94 x 3.75 = 705 s
/// (73% of 966 s), 32 about 240 s (59% of 408 s). A correct program near the
/// cap gets a verdict, not a time-limit kill.
///
/// Runs of the baseline: `verifier/run` with CB_SEED=1 took 319.7 s of wall
/// time, `bench/run` with CB_SEED=1000 461.7 s (368 s of cpu), both while
/// other jobs kept the laptop's load average near 10 (an idle machine: about
/// 300 s for 94 verify cases and 3.16 s x 68 evaluations for bench).
pub const TIME_LIMITS: TimeLimits = TimeLimits {
    case: Duration::from_secs(90),
    base: Duration::from_secs(120),
    per_case: Duration::from_secs(9),
};

/// The contract in one sentence (see the module doc), for messages and the
/// docs.
pub const CONTRACT: &str = "a valid ML-DSA-44 signature (FIPS 204, pure, empty context: \
M' = 00 00 msg) of msg under the 1,312-byte pk returns True; anything else of the right lengths \
returns False; a pk that is not 1,312 bytes or a sig that is not 2,420 bytes returns False or \
fails with an evaluation error";

/// The verify classes, in order, with their counts (94 cases).
pub const CLASSES: [(&str, usize); 11] = [
    ("official", 5),
    ("salted", 16),
    ("length", 3),
    ("edge", 5),
    ("shape", 6),
    ("foreign", 4),
    ("norm", 4),
    ("hint", 6),
    ("ctilde", 2),
    ("mutation", 36),
    ("trap", 7),
];

/// The workload's one class.
pub const WORKLOAD_CLASS: &str = "workload";

/// The number of workload cases (the spike's `gen <seed> 32`).
pub const WORKLOAD_CASES: usize = 32;

/// The number of wrapper cases ([`wrapper_cases`]).
pub const WRAPPER_CASES: usize = 4;

/// Mixed into the seed of the verify cases ("VERIFY").
const VERIFY_SALT: u64 = 0x5645_5249_4659;

/// One case as byte strings: what `verify_cases`/`workload` turn into Data
/// arguments, and what the `cases` binary prints. `what` names the case
/// inside its class (`len=603 hedged`, `z_max`, `repeat poly0`,
/// `z2 byte 1201 ^ 0x10`) for messages only.
#[derive(Debug, Clone, PartialEq)]
pub struct MlDsaCase {
    pub class: &'static str,
    pub what: String,
    pub pk: Vec<u8>,
    pub msg: Vec<u8>,
    pub sig: Vec<u8>,
    pub expect: Expect,
}

impl MlDsaCase {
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
            ref e => panic!("{class} {what}: no ML-DSA case expects {e:?}"),
        };
        assert_eq!(
            falcon::verify(pk, msg, sig),
            want,
            "{class} {what}: the crate disagrees"
        );
        MlDsaCase {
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
        MlDsaCase::new(class, what, pk, msg, sig, Expect::Bool(true))
    }

    /// A case expecting `False`.
    fn invalid(
        class: &'static str,
        what: impl Into<String>,
        pk: &[u8],
        msg: &[u8],
        sig: &[u8],
    ) -> Self {
        MlDsaCase::new(class, what, pk, msg, sig, Expect::Bool(false))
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

/// A one-bit mask: `1 << (rng.next_u32() % 8)`.
fn bit(rng: &mut ChaCha20Rng) -> u8 {
    1u8 << (rng.next_u32() % 8)
}

/// A non-zero byte: `1 + rng.next_u32() % 255`.
fn nonzero(rng: &mut ChaCha20Rng) -> u8 {
    1 + (rng.next_u32() % 255) as u8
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

/// The cumulative hint counts of a signature (its last 4 bytes).
fn hint_counts(sig: &[u8]) -> [usize; 4] {
    todo!("Task 3")
}

/// The 13 regions of a signature the first 13 mutation twins take in turn,
/// as (name, byte range): `ctilde`; `z0`…`z3` (576 bytes each);
/// `h0.idx`…`h3.idx`, the index bytes of each hint polynomial (the
/// polynomial's count byte, `h{p}.cnt`, if it has no hints, which no honest
/// signature has been seen to have); `h0.cnt`…`h3.cnt`, the count bytes.
fn regions(sig: &[u8]) -> Vec<(String, std::ops::Range<usize>)> {
    todo!("Task 3")
}

/// The verify cases as byte strings, 94 in the classes' order. The order of
/// draws is the module doc's; per class:
/// 1. `official`: [`vectors`] in order (acvp2, acvp6, cip0206.v0, v1, v2).
/// 2. `salted[i]`, i in 0..16: key i mod 4 of four fresh keys, a 32-byte
///    message if i is even, else of `next_u32() % 1025` bytes; signed
///    deterministically (`Key::sign`) for i in 0..4 and 8..12, hedged with a
///    drawn rnd (`Key::sign_hedged`) for i in 4..8 and 12..16, so each key
///    has two of each.
/// 3. `length`: key 0, messages of 0, 1 and 4,096 bytes, `Key::sign`.
/// 4. `edge` (True): key 0's `search_edge`: `z_max` (a z coefficient of
///    γ1−β−1), `z_min` (−(γ1−β−1)), `hint_heaviest` (ω ones),
///    `hint_lightest` (lightest of 256 candidates), `decompose_wrap` (a hinted
///    coefficient where Decompose wraps).
/// 5. `shape`, from `salted[0]`: sig[..2419]; sig ‖ 0x00; an empty sig;
///    pk[..1311]; pk ‖ 0x00; an empty pk.
/// 6. `foreign`, `salted[0]`'s key and message: `context` (context 0x01),
///    `prehash` (HashML-DSA with SHA-512), `internal` (Sign_internal over the
///    raw message), `wrong_key` (`salted[1]`'s message and signature, made
///    by key 1).
/// 7. `norm`: key 0's `search_norm`: `exact_pos`, `exact_neg` (‖z‖∞ exactly
///    γ1−β), `far_pos`, `far_neg` (a z within 8 of ±γ1).
/// 8. `hint`, malformed encodings of the same hint vector: from the first
///    salted case whose hint weight is below ω − 1 (`salted[0]` for nearly
///    every seed), `unordered_first`, `unordered_last`, `repeat`,
///    `tail_first`, `tail_last` ([`maul_hint`]); then `count_over_omega`, on
///    a base key 0's `search_count_over_omega_base` finds.
/// 9. `ctilde`: `prefix1`, `prefix2` ([`grind_ctilde_prefix`], key 0).
/// 10. `mutation`: twin i of `workload_mldsa_cases(seed)[i]` (key and
///     message unchanged) with one bit flipped in region i of [`regions`]
///     for i < 13, in region `below(13)` for i in 13..32 (a byte
///     `below(len)` of the region, a bit [`bit`]); then `salted[0]` with a bit
///     of its message's byte 0 flipped (`msg_first`), of a byte `below(32)`
///     (`msg`), of its last byte (`msg_last`); then `msg_extend`, `length[2]`
///     with 0x00 appended to its 4,096-byte message.
/// 11. `trap`, `salted[0]`'s message and signature under a key with one
///     byte xored with [`nonzero`]: ρ byte 0, byte 31, byte `1 + below(30)`;
///     then t1 polynomial p's byte `32 + 320p + below(320)` for p in 0..4.
pub fn verify_mldsa_cases(seed: u64) -> Vec<MlDsaCase> {
    todo!("Task 3")
}

/// The workload as byte strings: the spike's `gen <seed> 32`, draw for
/// draw. RNG: `ChaCha20Rng::seed_from_u64(seed)`; one key
/// (`Key::generate`); then for case i in 0..32: the message length (32 if i
/// is even, else `next_u32() % 1025`), the message, a 32-byte rnd; signed
/// hedged (`Key::sign_hedged`). Class "workload", each expecting `True`.
pub fn workload_mldsa_cases(seed: u64) -> Vec<MlDsaCase> {
    todo!("Task 3")
}

/// Class order and counts: official 5, salted 16, length 3, edge 5, shape 6,
/// foreign 4, norm 4, hint 6, ctilde 2, mutation 36, trap 7 (94), args
/// [B pk, B msg, B sig]. RNG: ChaCha20Rng::seed_from_u64(seed ^
/// 0x5645_5249_4659), drawn as [`verify_mldsa_cases`] says.
pub fn verify_cases(seed: u64) -> Vec<Case> {
    verify_mldsa_cases(seed)
        .iter()
        .map(MlDsaCase::to_case)
        .collect()
}

/// [`workload_mldsa_cases`] as cases of class "workload", args [B pk, B msg,
/// B sig], expect Bool(true).
pub fn workload(seed: u64) -> Vec<Case> {
    workload_mldsa_cases(seed)
        .iter()
        .map(MlDsaCase::to_case)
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
/// (28) and the payee's key hash (28). Each case spends one input, the lock
/// (5 ada, inline datum `B pk`), at `own_ref` index 0, to one output, the
/// payee's 4.7 ada with no datum; fee 0.3 ada; no signatories; the
/// redeemer is `B sig`, `Key::sign` over [`lock_message`].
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
