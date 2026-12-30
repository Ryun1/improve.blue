//! The generator against `lab/gen.py`.
mod common;

/// 600 scenarios as the judge plays them and 540 under what-if settings, by
/// the hashes that `scenarios.py` wrote. This is also what holds the generator
/// to the same answer on every machine.
#[test]
fn the_same_as_the_lab() {
    let (all, differ) = common::compare(include_str!("scenarios.txt"));
    assert_eq!(all, 1140);
    assert!(differ.is_empty(), "{differ:?}");
}

/// The lab keeps the original.
#[test]
fn traffic_is_the_labs() {
    let lab = concat!(env!("CARGO_MANIFEST_DIR"), "/../../lab/traffic.json");
    let lab = std::fs::read_to_string(lab).expect("the lab's file");
    assert!(lab == include_str!("../traffic.json"), "copy it again");
}
