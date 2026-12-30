//! The planner and the simple rule that contestants start from: as good as in the lab, and never an
//! invalid transaction.

#[path = "../../strategies/tests/common/mod.rs"]
mod common;

use common::{expected, on_two_threads, play, ports};
use entry::{one_big::OneBig, planner::Planner};
use host::entry::{Entry, Limits, Used};
use host::run::play_all;
use host::wallets::{odd, with_entry, Wallet};
use wallet::{Settings, Strategy};
use wallet_core::{scenario, score, Class, Costs, GenSettings, Scenario};

/// The costs of these wallets, each of which must see valid transactions only.
fn costs<S: Strategy>(wallets: &[Scenario], settings: Settings) -> Vec<(Class, Costs)> {
    on_two_threads(wallets, |w| {
        let (costs, _) = play::<S>(w, settings).expect("valid transactions");
        (w.class, costs)
    })
}

/// `count` wallets of each class.
fn wallets(count: u32, prefix: &str, gen: &GenSettings) -> Vec<Scenario> {
    let wallet = |i| Class::ALL.map(|class| scenario(class, &format!("{prefix}/{i}"), gen));
    (0..count).flat_map(wallet).collect()
}

/// About 94% of its choices are the lab's. The others are ties, and what the planner leaves out to need
/// fewer instructions: ways to play the next payments, and searches in wallets with much in them. So
/// its score is compared. A few wallets full of tokens, where one early choice changes the whole game,
/// make most of the difference: over these 570 games its standard error is 0.17%, and the limit is
/// about three of them. In half of the games the planner here is better, in half it is worse.
#[test]
fn planner_scores_as_in_the_lab() {
    let lab = expected("planner");
    let wallets: Vec<Scenario> = lab.iter().map(|e| ports(e.class, e.number)).collect();
    let ours = costs::<Planner>(&wallets, Settings::SCORED);
    let theirs = lab.iter().map(|e| {
        let costs = Costs {
            over: e.cost,
            asked: e.asked,
            ..Costs::default()
        };
        (e.class, costs)
    });
    let ratio = score(&ours) / score(&theirs.collect::<Vec<_>>());
    println!("cost here / cost in the lab: {ratio:.5}");
    assert!((ratio - 1.0).abs() < 0.005, "{ratio}");
}

/// The planner does not know how long a wallet lives, and must not act as if it did.
#[test]
fn planner_is_better_in_long_games_too() {
    let gen = GenSettings {
        length: (240, 480),
        ..GenSettings::default()
    };
    let wallets = wallets(10, "long", &gen);
    let planner = score(&costs::<Planner>(&wallets, Settings::SCORED));
    let one_big = score(&costs::<OneBig>(&wallets, Settings::SCORED));
    println!("planner {planner:.0}, one big UTxO {one_big:.0}");
    assert!(planner < one_big, "{planner} {one_big}");
}

/// Whatever the what-if settings.
#[test]
fn transactions_are_valid() {
    let wallets = wallets(10, "valid", &GenSettings::default());
    for (change_at_once, deposits_at_once) in [(false, true), (true, false), (false, false)] {
        let settings = Settings {
            change_at_once,
            deposits_at_once,
            ..Settings::SCORED
        };
        costs::<Planner>(&wallets, settings);
        costs::<OneBig>(&wallets, settings);
    }
}

/// The wallets that need most of some thousands: hundreds of UTxOs, thousands of tokens, or both. And
/// the odd ones that `verify` always plays. An entry that needs more than the limit for one wallet is
/// rejected, so neither strategy that contestants start from may come near it.
#[test]
fn instructions_stay_within_the_limit() {
    const HEAVY: [(Class, &str); 12] = [
        (Class::Medium, "fuel/292"),
        (Class::Large, "bench:7:7"),
        (Class::Large, "verify:7:4"),
        (Class::Large, "fuel/65"),
        (Class::Large, "fuel/111"),
        (Class::Large, "fuel/218"),
        (Class::Large, "tail/146"),
        (Class::Large, "tail/251"),
        (Class::Large, "tail/893"),
        (Class::Large, "fit/198"),
        (Class::Large, "fit/388"),
        (Class::Large, "fit/444"),
    ];
    let heavy = HEAVY.map(|(class, name)| Wallet {
        label: name.into(),
        scenario: scenario(class, name, &GenSettings::default()),
    });
    let wallets: Vec<Wallet> = heavy.into_iter().chain(odd()).collect();
    let most = |line: &str| {
        let wasm = baseline_tests::compiled(line);
        let entry = Entry::load(&wasm, &Limits::SCORED).expect("a module that loads");
        let used = play_all(wallets.len(), 2, |i| with_entry(&entry, &wallets[i]));
        let used = used.unwrap_or_else(|stop| panic!("{stop}"));
        let millions = |used: &[(_, _, Used)]| {
            let millions = used.iter().map(|(.., used)| used.instructions / 1_000_000);
            millions.max().expect("wallets")
        };
        let (heavy, odd) = used.split_at(HEAVY.len());
        println!("heavy {}, odd {} million", millions(heavy), millions(odd));
        millions(&used)
    };
    let planner = most("pub use planner::Planner as Entry;");
    let one_big = most("pub use one_big::OneBig as Entry;");
    println!("at most: planner {planner} million, one big UTxO {one_big} million");
    assert!(planner < 850 && one_big < 850, "{planner} {one_big}");
}
