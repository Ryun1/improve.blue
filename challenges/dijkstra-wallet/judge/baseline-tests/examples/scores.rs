//! Plays all strategies on the same fresh wallets, on two threads:
//!
//! ```text
//! cargo run --release --example scores WALLETS_PER_CLASS PREFIX [SETTING..]
//! ```
//!
//! Prints the score, the cost of each class, payments that were not made, and processor time for a
//! wallet. Stops at an invalid transaction. SETTING: `change-waits`, `deposits-wait`, `many-kinds`,
//! `no-kinds`, `payee-accounts`, or the name of a strategy, if not all are to play.

#[path = "../../strategies/tests/common/mod.rs"]
mod common;

use common::{on_two_threads, play};
use entry::{one_big::OneBig, planner::Planner};
use std::time::Instant;
use strategies::{HalfAndHalf, LargestFirst, RandomImprove};
use wallet::Settings;
use wallet_core::game::class_cost;
use wallet_core::{scenario, score, Class, Costs, GenSettings, Invalid, Kinds, Scenario};

type Play = fn(&Scenario, Settings) -> Result<(Costs, String), Invalid>;
const ALL: [(&str, Play); 5] = [
    ("planner", play::<Planner>),
    ("one-big", play::<OneBig>),
    ("half-and-half", play::<HalfAndHalf>),
    ("largest-first", play::<LargestFirst>),
    ("random-improve", play::<RandomImprove>),
];

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let wallets: u32 = args[0].parse().expect("how many wallets");
    let has = |name: &str| args[2..].iter().any(|a| a == name);
    let settings = Settings {
        change_at_once: !has("change-waits"),
        deposits_at_once: !has("deposits-wait"),
        ..Settings::SCORED
    };
    let gen = GenSettings {
        payee_accounts: has("payee-accounts"),
        kinds: match (has("many-kinds"), has("no-kinds")) {
            (true, _) => Kinds::Many,
            (_, true) => Kinds::None,
            _ => Kinds::Mainnet,
        },
        ..GenSettings::default()
    };
    let games = (0..wallets).flat_map(|i| Class::ALL.map(|class| (class, i)));
    let games: Vec<(Class, u32)> = games.collect();
    let one_is_named = ALL.iter().any(|(name, _)| has(name));

    println!("strategy            score    small   medium    large  failed  ms/wallet (slowest)");
    for (name, play) in ALL {
        if one_is_named && !has(name) {
            continue;
        }
        let results = on_two_threads(&games, |(class, i)| {
            let scenario = scenario(*class, &format!("{}/{i}", args[1]), &gen);
            let start = Instant::now();
            let (costs, _) = play(&scenario, settings)
                .unwrap_or_else(|e| panic!("{name}, {} {i}: {e}", class.name()));
            ((*class, costs), start.elapsed().as_secs_f64() * 1e3)
        });
        let (costs, times): (Vec<_>, Vec<f64>) = results.into_iter().unzip();
        let class = |class| class_cost(&costs, class).expect("every class is played");
        println!(
            "{name:14} {:10.1} {:8.0} {:8.0} {:8.0} {:7} {:10.2} ({:.1})",
            score(&costs),
            class(Class::Small),
            class(Class::Medium),
            class(Class::Large),
            costs.iter().map(|c| c.1.failed).sum::<u64>(),
            times.iter().sum::<f64>() / times.len() as f64,
            times.iter().copied().fold(0.0, f64::max),
        );
    }
}
