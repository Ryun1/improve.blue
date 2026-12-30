//! Compiles strategies as the judge does and counts the WebAssembly instructions and the memory
//! that they need for a wallet, on two threads:
//!
//! ```text
//! cargo run --release --example instructions WALLETS_PER_CLASS PREFIX [planner|one-big]
//! ```
//!
//! Also plays every wallet natively, and stops if that gives other transactions.

#[path = "../../strategies/tests/common/mod.rs"]
mod common;

use common::text;
use entry::{one_big::OneBig, planner::Planner};
use host::entry::{Entry, Game as Asks, Limits};
use host::run::play_all;
use wallet::{Output, Settings, Strategy, Tx, View};
use wallet_core::{scenario, Class, Game, GenSettings};

/// A game that also plays the native strategy and compares the replies.
struct Both<'a, S> {
    game: Game<'a>,
    native: S,
    expected: Option<Tx>,
}

impl<S: Strategy> Asks for Both<'_, S> {
    type Costs = u64;

    fn next(&mut self) -> Option<(View, Vec<Output>)> {
        let (view, payment) = self.game.next()?;
        self.expected = self.native.pay(&view, &payment);
        Some((view, payment))
    }

    fn reply(&mut self, tx: Option<Tx>) -> Result<(), String> {
        assert_eq!(text(&tx), text(&self.expected), "WebAssembly differs");
        self.game.reply(tx).map_err(|e| e.to_string())
    }

    fn finish(self) -> u64 {
        self.game.finish().asked
    }
}

fn measure<S: Strategy>(name: &str, line: &str, wallets: usize, prefix: &str) {
    let wasm = baseline_tests::compiled(line);
    println!("{name}: {} bytes", wasm.len());
    let limits = Limits {
        instructions: 1 << 40,
        ..Limits::SCORED
    };
    let entry = Entry::load(&wasm, &limits).expect("a module that loads");

    for class in Class::ALL {
        let used = play_all(wallets, 2, |i| {
            let scenario = scenario(class, &format!("{prefix}/{i}"), &GenSettings::default());
            let settings = Settings::SCORED;
            let both = Both {
                game: Game::new(&scenario, settings),
                native: S::new(&settings),
                expected: None,
            };
            entry.play(&format!("{} {i}", class.name()), &settings, both)
        });
        let used = used.unwrap_or_else(|e| panic!("{e:?}"));
        let millions = |i: usize| used[i].1.instructions as f64 / 1e6;
        let largest = (0..used.len()).max_by_key(|i| used[*i].1.instructions);
        let largest = largest.expect("a wallet");
        println!(
            "  {:6} {:6.1} million instructions a wallet, {:4.2} a payment; at most {:6.1} \
             (wallet {largest}, {} payments); {:5.1} MiB at most",
            class.name(),
            (0..used.len()).map(millions).sum::<f64>() / used.len() as f64,
            (0..used.len()).map(millions).sum::<f64>()
                / used.iter().map(|u| u.0).sum::<u64>() as f64,
            millions(largest),
            used[largest].0,
            used.iter().map(|u| u.1.memory).max().unwrap_or(0) as f64 / (1 << 20) as f64,
        );
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let wallets = args[0].parse().expect("how many wallets");
    let only = args.get(2).map(String::as_str);
    if only != Some("one-big") {
        let line = "pub use planner::Planner as Entry;";
        measure::<Planner>("planner", line, wallets, &args[1]);
    }
    if only != Some("planner") {
        let line = "pub use one_big::OneBig as Entry;";
        measure::<OneBig>("one big UTxO", line, wallets, &args[1]);
    }
}
