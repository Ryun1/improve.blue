//! Plays one wallet and writes its transcript, for finding out what a strategy
//! did and for the independent checker (`judge/oracle/oracle.py replay`).
//!
//!   play --class medium --name bench:1:17 --entry .bin/entry.wasm --transcript game.jsonl
//!
//! `--entry reference` plays the judge's own. A transcript is one line, added to
//! the end of the file. A game that ends other than by an invalid transaction (a
//! trap, say) has none.

use host::entry::{Entry, Limits, Stop};
use host::run::play_all;
use host::wallets::{with_strategy, Recorded};
use std::io::Write;
use strategies::OneBig;
use wallet::Settings;
use wallet_core::{scenario, transcript, Class, Game, GenSettings};

fn main() {
    if let Err(e) = run() {
        eprintln!("play: {e}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let option = |name: &str| {
        let i = args.iter().position(|a| a == name);
        i.and_then(|i| args.get(i + 1).cloned())
            .ok_or(format!("{name} is missing"))
    };
    let class = Class::from_name(&option("--class")?).ok_or("no such class")?;
    let name = option("--name")?;
    let story = scenario(class, &name, &GenSettings::default());
    let entry = match option("--entry")?.as_str() {
        "reference" => None,
        file => {
            let wasm = std::fs::read(file).map_err(|e| format!("{file}: {e}"))?;
            Some(Entry::load(&wasm, &Limits::SCORED).map_err(|e| e.0)?)
        }
    };

    let label = format!("{} {name}", class.name());
    let mut played = play_all(1, 1, |_| {
        let mut replies = vec![];
        let game = Recorded::new(Game::new(&story, Settings::SCORED), &mut replies);
        let end = match &entry {
            Some(entry) => entry.play(&label, &Settings::SCORED, game),
            None => with_strategy::<OneBig, _>(&label, game).map(|c| (c, Default::default())),
        };
        Ok((replies, end))
    })
    .map_err(|e| e.to_string())?;
    let (replies, end) = played.remove(0);

    if let Ok((_, used)) = &end {
        eprintln!(
            "{} instructions, {} bytes of memory",
            used.instructions, used.memory
        );
    }
    if let Err(stop) = &end {
        eprintln!("{stop}");
    }
    // The result in a transcript is what the rules say to these replies.
    let mut t = transcript::Transcript {
        scenario: story.clone(),
        settings: Settings::SCORED,
        replies,
        result: Ok(Default::default()),
    };
    let asked: usize = story.steps.iter().map(|s| s.payments.len()).sum();
    let invalid = matches!(&end, Err(Stop::Rejected(r)) if r.reason.starts_with("invalid"));
    if t.replies.len() < asked && !invalid {
        return Err("the game did not end, so there is no transcript".into());
    }
    t.result = transcript::replay(&t);
    println!("{:?}", t.result);
    let line = transcript::write(&t.scenario, &t.settings, &t.replies, &t.result);
    let file = option("--transcript")?;
    std::fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(&file)
        .and_then(|mut f| writeln!(f, "{line}"))
        .map_err(|e| format!("{file}: {e}"))
}
