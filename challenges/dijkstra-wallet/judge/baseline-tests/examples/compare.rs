//! Finds where a strategy here first differs from the lab's.
//!
//! ```text
//! python3 -B ../strategies/tests/expected.py dump planner 0 5 > games.jsonl
//! cargo run --release --example compare planner < games.jsonl
//! ```
//!
//! Both are asked for the same payments with the same wallet, which goes on as the lab's strategy
//! left it, so that one difference does not make all later ones. The lab counts 36 bytes for every
//! input, so here every index is shown as 0.

use entry::{one_big::OneBig, planner::Planner};
use strategies::{HalfAndHalf, LargestFirst};
use wallet::Strategy;
use wallet_core::{transcript, Game};

fn compare<S: Strategy>(show: usize) {
    let (mut asked, mut differ, mut stopped) = (0, 0, 0);
    for (number, line) in std::io::stdin().lines().enumerate() {
        let t = transcript::read(&line.expect("text")).expect("a transcript");
        let mut game = Game::new(&t.scenario, t.settings);
        let mut strategy = S::new(&t.settings);
        for (i, theirs) in t.replies.iter().enumerate() {
            let (mut view, payment) = game.next().expect("a payment for every reply");
            view.utxos.iter_mut().for_each(|u| u.index = 0);
            let mut ours = strategy.pay(&view, &payment);
            let mut theirs = theirs.clone();
            for tx in [&mut ours, &mut theirs].into_iter().flatten() {
                tx.inputs.sort_unstable();
            }
            asked += 1;
            if ours != theirs {
                differ += 1;
                if differ <= show {
                    let class = t.scenario.class.name();
                    println!(
                        "game {number} ({class}), payment {i}, {} UTxOs",
                        view.utxos.len()
                    );
                    println!("  lab  {theirs:?}\n  here {ours:?}");
                }
            }
            // One that spends a UTxO of index 24 or more with the least fee is refused, rightly.
            if game.reply(theirs).is_err() {
                stopped += 1;
                break;
            }
        }
    }
    println!("{asked} payments, {differ} differ; {stopped} games not played to the end");
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let show = args
        .get(1)
        .map_or(3, |n| n.parse().expect("how many to show"));
    match args[0].as_str() {
        "one-big" => compare::<OneBig>(show),
        "half-and-half" => compare::<HalfAndHalf>(show),
        "largest-first" => compare::<LargestFirst>(show),
        "planner" => compare::<Planner>(show),
        other => panic!("no strategy {other}"),
    }
}
