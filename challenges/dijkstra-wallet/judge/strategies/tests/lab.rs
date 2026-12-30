//! The simple rules do what they do in the lab, and never make an invalid transaction.

mod common;

use common::{expected, on_two_threads, play, ports, Expected};
use strategies::{HalfAndHalf, LargestFirst, OneBig, RandomImprove};
use wallet::{Settings, Strategy};
use wallet_core::{score, Costs};

/// The same scenarios here: the first `games` of each class.
fn played<S: Strategy>(name: &str, games: u32) -> Vec<(Expected, Costs, String)> {
    let mut lab = expected(name);
    lab.retain(|e| e.number < games);
    assert_eq!(lab.len(), 3 * games as usize);
    let results = on_two_threads(&lab, |e| {
        play::<S>(&ports(e.class, e.number), Settings::SCORED)
            .unwrap_or_else(|why| panic!("{name}, {} {}: {why}", e.class.name(), e.number))
    });
    let both = lab.into_iter().zip(results);
    both.map(|(e, (costs, digest))| (e, costs, digest))
        .collect()
}

/// Every transaction is the lab's. The lab counts 36 bytes for every input, where one of index 24 or
/// more has 37, so a game that spends such a UTxO may differ and is left out.
fn same_transactions<S: Strategy>(name: &str, games: u32, least: usize) {
    let mut compared = 0;
    for (e, costs, digest) in played::<S>(name, games) {
        if e.index < 24 {
            let game = format!("{name}, {} {}", e.class.name(), e.number);
            assert_eq!(
                (costs.total(), costs.failed),
                (e.cost.into(), e.failed),
                "{game}"
            );
            assert_eq!(digest, e.digest, "{game}");
            compared += 1;
        }
    }
    assert!(
        compared >= least,
        "only {compared} games of {name} compared"
    );
}

#[test]
fn one_big_is_the_labs() {
    same_transactions::<OneBig>("one-big", 100, 290);
}

#[test]
fn half_and_half_is_the_labs() {
    same_transactions::<HalfAndHalf>("half-and-half", 100, 200);
}

#[test]
fn largest_first_is_the_labs() {
    same_transactions::<LargestFirst>("largest-first", 100, 290);
}

/// It draws other numbers than the lab's, so only its score can be compared.
#[test]
fn random_improve_costs_what_it_does_in_the_lab() {
    let games = played::<RandomImprove>("random-improve", 100);
    let ours: Vec<_> = games.iter().map(|(e, c, _)| (e.class, *c)).collect();
    let lab = games.iter().map(|(e, ..)| {
        let costs = Costs {
            over: e.cost,
            asked: e.asked,
            ..Costs::default()
        };
        (e.class, costs)
    });
    let lab: Vec<_> = lab.collect();
    let ratio = score(&ours) / score(&lab);
    assert!((ratio - 1.0).abs() < 0.03, "{ratio}");
}

/// Whatever the what-if settings.
#[test]
fn transactions_are_valid() {
    let settings = [(false, true), (true, false), (false, false)];
    for (change_at_once, deposits_at_once) in settings {
        let settings = Settings {
            change_at_once,
            deposits_at_once,
            ..Settings::SCORED
        };
        for e in expected("one-big").iter().filter(|e| e.number < 10) {
            let scenario = ports(e.class, e.number);
            play::<OneBig>(&scenario, settings).expect("valid transactions");
            play::<HalfAndHalf>(&scenario, settings).expect("valid transactions");
            play::<LargestFirst>(&scenario, settings).expect("valid transactions");
            play::<RandomImprove>(&scenario, settings).expect("valid transactions");
        }
    }
}

/// `src/one_big.rs` is the judge's own copy. Contestants start from the other one.
#[test]
fn one_big_is_the_baselines() {
    let ours = include_str!("../src/one_big.rs");
    let theirs = include_str!("../../../baseline/src/one_big.rs");
    let ours: Vec<&str> = ours.lines().skip(2).collect();
    assert!(ours == theirs.lines().collect::<Vec<_>>());
}
