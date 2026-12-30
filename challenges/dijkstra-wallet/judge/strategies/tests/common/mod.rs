//! Plays strategies, and reads what expected.py wrote about the lab's.
#![allow(dead_code)]

use sha2::{Digest, Sha256};
use std::fmt::Write;
use wallet::{Settings, Strategy, Tx};
use wallet_core::{scenario, Class, Costs, Game, GenSettings, Invalid, Scenario};

/// What one of the lab's strategies did in one game.
#[derive(Clone, Debug)]
pub struct Expected {
    pub class: Class,
    /// The scenario is named `ports/number`.
    pub number: u32,
    pub cost: u64,
    pub asked: u64,
    pub failed: u64,
    /// The highest index of any UTxO that it spent. The lab counts 36 bytes for every input, where
    /// the judge counts 37 if this is above 23.
    pub index: u32,
    /// Of all its transactions, as [`text`] writes them.
    pub digest: String,
}

/// The lines about this strategy.
pub fn expected(strategy: &str) -> Vec<Expected> {
    let lines = include_str!("../expected.txt").lines();
    let ours = lines.filter_map(|l| l.strip_prefix(strategy)?.strip_prefix(' '));
    let read = |line: &str| {
        let fields: Vec<&str> = line.split(' ').collect();
        let number = |i: usize| fields[i].parse().expect("a number");
        Expected {
            class: Class::from_name(fields[0]).expect("a class"),
            number: number(1) as u32,
            cost: number(2),
            asked: number(3),
            failed: number(4),
            index: number(5) as u32,
            digest: fields[6].into(),
        }
    };
    ours.map(read).collect()
}

pub fn ports(class: Class, number: u32) -> Scenario {
    scenario(class, &format!("ports/{number}"), &GenSettings::default())
}

/// One wallet's game: its costs and the digest of its transactions.
pub fn play<S: Strategy>(
    scenario: &Scenario,
    settings: Settings,
) -> Result<(Costs, String), Invalid> {
    let mut strategy = S::new(&settings);
    let mut game = Game::new(scenario, settings);
    let mut all = String::new();
    while let Some((view, payment)) = game.next() {
        let tx = strategy.pay(&view, &payment);
        all += &text(&tx);
        game.reply(tx)?;
    }
    let digest = Sha256::digest(all.as_bytes());
    let digest = digest[..6].iter().map(|b| format!("{b:02x}")).collect();
    Ok((game.finish(), digest))
}

/// As expected.py writes it. The order in which inputs are named means nothing.
pub fn text(tx: &Option<Tx>) -> String {
    let Some(tx) = tx else {
        return "none\n".into();
    };
    let mut inputs = tx.inputs.clone();
    inputs.sort_unstable();
    let inputs: Vec<String> = inputs.iter().map(u32::to_string).collect();
    let mut line = format!(
        "{} fee {} withdraw {} deposit {}",
        inputs.join(","),
        tx.fee,
        tx.withdraw,
        tx.deposit
    );
    for c in &tx.change {
        write!(line, " {}:{}", c.key, c.coin).unwrap();
        for (id, n) in &c.assets {
            write!(line, "+{id:?}={n}").unwrap();
        }
    }
    line + "\n"
}

/// `one` of each item, on two threads, in order. The laptop is shared.
pub fn on_two_threads<T: Sync, R: Send>(items: &[T], one: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let next = std::sync::atomic::AtomicUsize::new(0);
    let work = || {
        let mut done = vec![];
        loop {
            let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let Some(item) = items.get(i) else {
                return done;
            };
            done.push((i, one(item)));
        }
    };
    let mut done = std::thread::scope(|scope| {
        let threads = [scope.spawn(work), scope.spawn(work)];
        let done = threads.map(|t| t.join().expect("a game that ends"));
        done.into_iter().flatten().collect::<Vec<_>>()
    });
    done.sort_by_key(|(i, _)| *i);
    done.into_iter().map(|(_, r)| r).collect()
}
