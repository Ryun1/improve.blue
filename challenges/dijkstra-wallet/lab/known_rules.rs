//! What the known rules score, compared class by class as bench does: the `[[targets]]` of
//! challenge.toml. Not part of the judge, whose files are pinned. To run it, in a copy of the
//! challenge's directory:
//!
//!   cp lab/known_rules.rs judge/host/src/bin/
//!   cd judge && cargo run --release --locked -p host --bin known_rules 1000 1 2 3 4 5 6 7 8
//!
//! That is 1,000 wallets of each class for each of the seeds 1 to 8, about two minutes.
use host::entry::Stop;
use host::run::{play_all, threads};
use strategies::{HalfAndHalf, LargestFirst, OneBig, RandomImprove};
use wallet::{Settings, Strategy};
use wallet_core::{relative_cost, scenario, score, Class, Costs, Game, GenSettings, Scenario};
type Played = Vec<(Class, Costs)>;
fn native<S: Strategy>(stories: &[Scenario], rules: &Settings) -> Played {
    play_all(stories.len(), threads(), |i| {
        let mut s = S::new(rules);
        let mut g = Game::new(&stories[i], *rules);
        while let Some((v, p)) = g.next() {
            g.reply(s.pay(&v, &p)).map_err(|e| Stop::Judge(format!("{e:?}")))?;
        }
        Ok((stories[i].class, g.finish()))
    }).map_err(|e| e.to_string()).unwrap()
}
fn main() {
    let rules = Settings::SCORED;
    let gen = GenSettings::default();
    let n: usize = std::env::args().nth(1).unwrap().parse().unwrap();
    for seed in std::env::args().skip(2) {
        let st: Vec<Scenario> = (0..3 * n).map(|i| scenario(Class::ALL[i % 3], &format!("rules:{seed}:{}", i / 3), &gen)).collect();
        let one = native::<OneBig>(&st, &rules);
        for (name, p) in [("half", native::<HalfAndHalf>(&st, &rules)), ("largest", native::<LargestFirst>(&st, &rules)), ("random", native::<RandomImprove>(&st, &rules))] {
            println!("{seed} {name} cost_ratio {:.4} lovelace {:.0} one_big {:.0}", 1.0 / relative_cost(&p, &one), score(&p), score(&one));
        }
    }
}
