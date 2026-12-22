//! The case sets are what cases.rs says: counted, deterministic, answered as
//! expected by both oracles, and each trap is accepted by the verifier it is
//! a trap for.
use harness::cases::{self, Case, CLASSES, DIFFERENTIAL, INDEX, WORKLOAD_CASES};
use harness::family::HASH;
use harness::slh::{self, pure, Path, CHUNKS, D, K, N};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::OnceLock;

fn verify1() -> &'static [Case] {
    static C: OnceLock<Vec<Case>> = OnceLock::new();
    C.get_or_init(|| cases::verify_cases(1))
}
fn diff1() -> &'static [Case] {
    static C: OnceLock<Vec<Case>> = OnceLock::new();
    C.get_or_init(|| cases::differential(1))
}
fn work1() -> &'static [Case] {
    static C: OnceLock<Vec<Case>> = OnceLock::new();
    C.get_or_init(|| cases::workload(1))
}

fn counts(c: &[Case]) -> BTreeMap<&'static str, usize> {
    let mut m = BTreeMap::new();
    for x in c {
        *m.entry(x.class).or_default() += 1;
    }
    m
}

fn root(c: &Case) -> [u8; N] {
    slh::trace(HASH, &c.pk, &pure(b"", &c.msg), &c.sig).root
}

#[test]
fn counted_and_named_once() {
    assert_eq!(counts(verify1()), BTreeMap::from(CLASSES));
    assert_eq!(counts(diff1()), BTreeMap::from(DIFFERENTIAL));
    assert_eq!(work1().len(), WORKLOAD_CASES);
    for set in [verify1(), diff1(), work1()] {
        let names: BTreeSet<_> = set.iter().map(Case::name).collect();
        assert_eq!(names.len(), set.len());
        let inputs: BTreeSet<_> = set.iter().map(|c| (&c.pk, &c.msg, &c.sig)).collect();
        assert_eq!(inputs.len(), set.len(), "an input is repeated");
    }
}

/// Both oracles (the crate's half ran when the cases were made).
#[test]
fn both_oracles_agree() {
    for set in [verify1(), diff1(), work1()] {
        for (c, got) in set.iter().zip(cases::par_map(set, |c| {
            (
                slh::verify(HASH, &c.pk, &c.msg, &c.sig),
                slh::crate_verify(HASH, &c.pk, &c.msg, &c.sig),
            )
        })) {
            assert_eq!(got, (c.expect, c.expect), "{}", c.name());
        }
    }
}

#[test]
fn a_seed_fixes_the_set_and_its_order() {
    assert!(cases::verify_cases(1) == verify1());
    assert!(cases::workload(1) == work1());
    assert!(cases::differential(1) == diff1());
    let two = cases::verify_cases(2);
    let order = |v: &[Case]| v.iter().map(Case::name).collect::<Vec<_>>();
    assert_ne!(order(&two), order(verify1()));
    assert!(two.iter().all(|c| verify1().iter().all(|d| c.msg != d.msg)));
}

/// Every bit of the root is the only wrong one in one case, so a verifier
/// that skips any part of the comparison accepts a case it must not.
#[test]
fn root_cases_are_off_by_one_bit_each() {
    for set in [verify1(), diff1()] {
        let mut bits = BTreeSet::new();
        for c in set.iter().filter(|c| c.class == "root") {
            let d: Vec<u8> = root(c).iter().zip(&c.pk[N..]).map(|(a, b)| a ^ b).collect();
            assert_eq!(
                d.iter().map(|x| x.count_ones()).sum::<u32>(),
                1,
                "{}",
                c.name()
            );
            let i = d.iter().position(|x| *x != 0).unwrap();
            bits.insert(8 * i + d[i].trailing_zeros() as usize);
        }
        assert_eq!(bits.len(), 8 * N);
    }
}

#[test]
fn index_cases_are_what_they_say() {
    for c in verify1().iter().filter(|c| c.class == "index") {
        let p: Path = slh::path_of(HASH, &c.pk, &pure(b"", &c.msg), &c.sig);
        let top = p.at(D - 1).1;
        let ok = match INDEX.iter().position(|w| *w == c.what).unwrap() {
            0 => p.leaf == 0,
            1 => p.leaf == 511,
            2 => top == 0,
            3 => top == 511,
            4 => p.fors[0] == 0,
            5 => p.fors[K - 1] == 4095,
            6 => (p.tree >> 32) & 511 == 0,
            _ => (p.tree >> 32) & 511 == 511,
        };
        assert!(ok, "{}: {p:?}", c.name());
    }
}

/// Every 16-byte value of a signature is wrong on its own in some case.
#[test]
fn every_value_of_the_signature_is_flipped() {
    let mut seen = BTreeSet::new();
    for c in diff1().iter().filter(|c| c.class == "sig_flip") {
        let at: usize = c.what.split(' ').nth(2).unwrap().parse().unwrap();
        assert!(at < CHUNKS);
        seen.insert(at);
    }
    assert_eq!(seen.len(), CHUNKS);
}

/// The workload: half of it ground, a quarter of each half invalid, a key
/// per case, and the ground half's cost well over the random half's and
/// under the bound.
#[test]
fn workload_composition() {
    let w = work1();
    let of = |class: &str, valid: bool| -> Vec<&Case> {
        w.iter()
            .filter(|c| c.class == class && c.expect == valid)
            .collect()
    };
    for class in ["random", "ground"] {
        assert_eq!(
            (of(class, true).len(), of(class, false).len()),
            (96, 32),
            "{class}"
        );
    }
    assert_eq!(
        w.iter().map(|c| &c.pk[..N]).collect::<BTreeSet<_>>().len(),
        w.len()
    );
    let mean = |v: &[&Case]| {
        let c = cases::par_map(v, |c| c.hash_calls());
        assert!(*c.iter().max().unwrap() <= HASH.max_calls());
        c.iter().sum::<usize>() as f64 / c.len() as f64
    };
    let fixed = HASH.fixed_calls() as f64;
    let (r, g, gi) = (
        mean(&of("random", true)),
        mean(&of("ground", true)),
        mean(&of("ground", false)),
    );
    println!(
        "hash calls: random {r:.0}, ground {g:.0} (invalid {gi:.0}), bound {}",
        HASH.max_calls()
    );
    assert!((r - fixed - 7.0 * 267.0).abs() < 40.0, "{r}");
    assert!(g - fixed > 7.0 * 345.0, "{g}");
    assert!(gi - fixed > 7.0 * 335.0, "{gi}");
}

/// A chain value moved along its chain: what a forger can compute from a
/// signature without the key, refused because its digit says otherwise.
#[test]
fn chain_cases_are_one_step_along() {
    for c in verify1().iter().filter(|c| c.class == "chain") {
        assert_ne!(root(c), c.pk[N..], "{}", c.name());
        assert!(c.what.ends_with("one step along"));
    }
}
