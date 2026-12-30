//! The wallets of a run, and playing one of them with an entry or with a
//! strategy that is part of the judge.

use crate::entry::{Entry, Game as Asks, Stop, Used};
use wallet::{AssetId, AssetName, Assets, Output, Payee, Settings, Strategy, Tx, View};
use wallet_core::game::{Arrival, Shown, Step};
use wallet_core::{scenario, Class, Costs, Game, GenSettings, Scenario};

/// A wallet: what it is called in messages, and its story.
pub struct Wallet {
    /// Its class and number, such as "medium 17".
    pub label: String,
    pub scenario: Scenario,
}

/// Wallet `i` of a run. The classes take turns, so that any first part of a run
/// has as many of each. `play --class medium --name bench:SEED:17` plays
/// "medium 17" of a `bench` run again.
pub fn drawn(run: &str, seed: u64, i: usize) -> Wallet {
    let (class, n) = (Class::ALL[i % 3], i / 3);
    Wallet {
        label: format!("{} {n}", class.name()),
        scenario: scenario(class, &format!("{run}:{seed}:{n}"), &GenSettings::default()),
    }
}

/// The game, with every reply written down for a transcript.
pub struct Recorded<'a> {
    game: Game<'a>,
    replies: &'a mut Vec<Option<Tx>>,
}

impl<'a> Recorded<'a> {
    pub fn new(game: Game<'a>, replies: &'a mut Vec<Option<Tx>>) -> Recorded<'a> {
        Recorded { game, replies }
    }
}

impl Asks for Game<'_> {
    type Costs = (Costs, Shown);
    fn next(&mut self) -> Option<(View, Vec<Output>)> {
        Game::next(self)
    }
    fn reply(&mut self, tx: Option<Tx>) -> Result<(), String> {
        Game::reply(self, tx).map_err(|invalid| invalid.reason.name().into())
    }
    fn finish(self) -> Self::Costs {
        let shown = self.shown();
        (Game::finish(self), shown)
    }
}

impl Asks for Recorded<'_> {
    type Costs = (Costs, Shown);
    fn next(&mut self) -> Option<(View, Vec<Output>)> {
        self.game.next()
    }
    fn reply(&mut self, tx: Option<Tx>) -> Result<(), String> {
        self.replies.push(tx.clone());
        Asks::reply(&mut self.game, tx)
    }
    fn finish(self) -> Self::Costs {
        Asks::finish(self.game)
    }
}

/// Plays a wallet with an entry, by the scored rules.
pub fn with_entry(entry: &Entry, w: &Wallet) -> Result<(Costs, Shown, Used), Stop> {
    let game = Game::new(&w.scenario, Settings::SCORED);
    let ((costs, shown), used) = entry.play(&w.label, &Settings::SCORED, game)?;
    Ok((costs, shown, used))
}

/// Plays a game with a strategy that the judge trusts. An invalid transaction is
/// the judge's own mistake.
pub fn with_strategy<S: Strategy, G: Asks>(label: &str, mut game: G) -> Result<G::Costs, Stop> {
    let mut strategy = S::new(&Settings::SCORED);
    while let Some((view, payment)) = game.next() {
        let tx = strategy.pay(&view, &payment);
        game.reply(tx)
            .map_err(|rule| Stop::Judge(format!("the reference on wallet {label}: {rule}")))?;
    }
    Ok(game.finish())
}

/// What a wallet costs that the entry failed in, by an invalid transaction or
/// by running out of instructions, say: as if it had made none of its payments.
///
/// Scoring runs charge this and go on. If they rejected the entry instead, a
/// record that fails now and then would keep others from being compared with it:
/// a run in which the record is rejected decides nothing. This way it only makes
/// itself worse, by about 4% for one wallet of 3,000.
pub fn forfeit(scenario: &Scenario, settings: &Settings) -> Costs {
    let asked = scenario.steps.iter().map(|s| s.payments.len() as u64).sum();
    Costs {
        failed: asked,
        failed_payment: settings.failed_payment,
        asked,
        ..Costs::default()
    }
}

/// Wallets that are seldom drawn, the same in every `verify`. In each a strategy
/// may have to say "cannot pay", which rejects nobody.
pub fn odd() -> Vec<Wallet> {
    let ada = 1_000_000;
    let wallet = |label: &str, class, keys, arrive: Vec<Arrival>, credit, payments| Wallet {
        label: format!("odd ({label})"),
        scenario: Scenario {
            class,
            keys,
            // As in drawn wallets, nothing is asked before step 1.
            steps: vec![
                Step {
                    arrive,
                    ..Step::default()
                },
                Step {
                    credit,
                    payments,
                    ..Step::default()
                },
            ],
        },
    };
    let coin = |i: usize, coin, assets| Arrival {
        key: (i % 8) as u8,
        index: (i % 2) as u16,
        coin,
        assets,
    };
    let pay = |coin, assets| {
        vec![Output {
            payee: Payee::Base,
            coin,
            assets,
        }]
    };
    let small = |n: usize| vec![pay(2 * ada, vec![]); n];

    // Kinds 0 to 39, five to a policy, with names of every length.
    let kind = |k: usize| AssetId {
        policy: [(k / 5) as u8; 28],
        name: AssetName::new(&[b'a' + (k % 5) as u8; 32][..k % 33]).expect("at most 32 bytes"),
    };
    let tokens = |from: usize, n: usize| {
        let mut all: Assets = (from..from + n)
            .map(|k| (kind(k % 40), 1 + k as u64 * 1_000_003))
            .collect();
        all.sort();
        all
    };
    let everywhere: Vec<_> = (0..50)
        .map(|i| coin(i, 12 * ada, tokens(i, 1 + i % 30)))
        .collect();
    let many: Vec<_> = (0..500)
        .map(|i| coin(i, 5 * ada + i as u64, tokens(i, i % 20)))
        .collect();

    vec![
        wallet(
            "one UTxO",
            Class::Small,
            1,
            vec![coin(0, 40 * ada, vec![])],
            0,
            small(5),
        ),
        wallet(
            "tokens in every UTxO",
            Class::Large,
            8,
            everywhere,
            0,
            vec![
                pay(2 * ada, vec![]),
                pay(3 * ada, vec![(kind(7), 1)]),
                pay(100 * ada, vec![]),
            ],
        ),
        wallet("500 UTxOs", Class::Large, 8, many, 0, small(10)),
        // What is left is too little for change: it goes to the fee or the account.
        wallet(
            "nearly everything",
            Class::Small,
            2,
            vec![coin(0, 60 * ada, vec![]), coin(1, 40 * ada, vec![])],
            0,
            vec![pay(99 * ada, vec![]), pay(ada, vec![])],
        ),
        // A transaction needs a UTxO: nobody can pay from this.
        wallet(
            "only an account",
            Class::Small,
            1,
            vec![],
            50 * ada,
            small(2),
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What the interface promises about [`View`], in every wallet of a run.
    #[test]
    fn views_keep_their_promises() {
        let wallets = odd()
            .into_iter()
            .chain((0..30).map(|i| drawn("test", 1, i)));
        for w in wallets {
            let mut game = Game::new(&w.scenario, Settings::SCORED);
            let mut asked = 0;
            while let Some((view, payment)) = Game::next(&mut game) {
                assert!(
                    view.step >= 1 && (1..=8).contains(&view.keys),
                    "{}",
                    w.label
                );
                assert!(view.pending.is_empty() && !payment.is_empty());
                assert!(view.utxos.windows(2).all(|u| u[0].id < u[1].id));
                assert!(view.utxos.iter().all(|u| u.key < view.keys));
                Game::reply(&mut game, None).unwrap();
                asked += 1;
            }
            assert!(asked > 0, "{}", w.label);
        }
    }
}
