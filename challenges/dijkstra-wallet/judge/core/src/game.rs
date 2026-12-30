//! The rules of the game and its score.
//!
//! A step, in this order:
//!
//! 1. UTxOs arrive, and what others paid into the account is credited; both can
//!    be spent at once;
//! 2. payments are asked for one at a time, and each transaction takes effect
//!    before the next is asked for: its change can be spent, and what it
//!    deposited in the wallet's account withdrawn, though it has not confirmed;
//! 3. at the end everything confirms.
//!
//! Within one transaction a deposit does not help a withdrawal: it may take no
//! more than the account held before it. In the what-if settings change waits,
//! seen but not spendable, or deposits wait, unseen, until 3; deposits always
//! do if change does.
//!
//! cost of a wallet = sum of (fee - floor of that payment) + price of the
//! payments not made + sweep.

use crate::model::{self, Shape};
use std::fmt;
use wallet::{AssetId, Assets, Change, Output, Payee, Settings, Tx, Utxo, View};

/// The wallet's size at the start. Each counts a third in the score.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Class {
    Small,
    Medium,
    Large,
}

impl Class {
    pub const ALL: [Class; 3] = [Class::Small, Class::Medium, Class::Large];

    pub fn name(self) -> &'static str {
        match self {
            Class::Small => "small",
            Class::Medium => "medium",
            Class::Large => "large",
        }
    }

    pub fn from_name(name: &str) -> Option<Class> {
        Class::ALL.into_iter().find(|c| c.name() == name)
    }
}

/// A UTxO from somebody else.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Arrival {
    pub key: u8,
    pub index: u16,
    pub coin: u64,
    pub assets: Assets,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Step {
    pub arrive: Vec<Arrival>,
    /// Lovelace paid into the wallet's account by others.
    pub credit: u64,
    pub payments: Vec<Vec<Output>>,
}

/// One wallet's story. What arrives in the first step is the starting wallet.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Scenario {
    pub class: Class,
    pub keys: u8,
    pub steps: Vec<Step>,
}

impl Scenario {
    /// The lovelace that the wallet starts with, in UTxOs and in its account.
    pub fn starts_with(&self) -> u64 {
        let first = self.steps.first();
        first.map_or(0, |s| {
            s.credit + s.arrive.iter().map(|a| a.coin).sum::<u64>()
        })
    }
}

/// The first thing found wrong with a transaction. It may have other faults.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    /// No input, one that is there twice, or one that cannot be spent.
    Inputs,
    /// More than the account holds.
    Withdrawal,
    /// Change to a key that the wallet does not have.
    ChangeKey,
    /// Change assets out of order, repeated, or with a quantity of 0.
    ChangeAssets,
    /// Change with less lovelace than the ledger demands.
    MinAda,
    /// Change with a value above the ledger's limit.
    ValueSize,
    /// What goes in is not what goes out.
    Balance,
    /// The transaction is too long.
    TxSize,
    /// The fee is too low for its size.
    Fee,
}

impl Reason {
    pub const ALL: [Reason; 9] = [
        Reason::Inputs,
        Reason::Withdrawal,
        Reason::ChangeKey,
        Reason::ChangeAssets,
        Reason::MinAda,
        Reason::ValueSize,
        Reason::Balance,
        Reason::TxSize,
        Reason::Fee,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Reason::Inputs => "inputs",
            Reason::Withdrawal => "withdrawal",
            Reason::ChangeKey => "change-key",
            Reason::ChangeAssets => "change-assets",
            Reason::MinAda => "min-ada",
            Reason::ValueSize => "value-size",
            Reason::Balance => "balance",
            Reason::TxSize => "tx-size",
            Reason::Fee => "fee",
        }
    }
}

/// An invalid transaction. It rejects the whole entry.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Invalid {
    /// Which payment of the game, from 0.
    pub payment: u32,
    pub reason: Reason,
}

impl fmt::Display for Invalid {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        write!(
            f,
            "payment {}: invalid transaction ({})",
            self.payment,
            self.reason.name()
        )
    }
}

impl std::error::Error for Invalid {}

/// What a wallet's game cost, in lovelace, and what the cost is made of.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Costs {
    /// Fees above the cheapest possible for each payment that was made.
    pub over: u64,
    /// The price of sweeping up what is left at the end.
    pub sweep: u64,
    /// How many payments were not made, and the price of each.
    pub failed: u64,
    pub failed_payment: u64,
    /// How many payments were asked for.
    pub asked: u64,
}

impl Costs {
    pub fn total(&self) -> u128 {
        self.over as u128 + self.sweep as u128 + self.failed as u128 * self.failed_payment as u128
    }
}

/// Numbers that are shown and never ranked, summed over the ends of all steps.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Shown {
    pub steps: u64,
    pub utxos: u64,
    /// Lovelace that the UTxOs must hold: their minimums.
    pub locked: u128,
}

/// The cost of a class: every payment counts the same, whichever wallet asked
/// for it. `None` if there was none.
pub fn class_cost(games: &[(Class, Costs)], class: Class) -> Option<f64> {
    let games = games.iter().filter(|g| g.0 == class);
    let (cost, asked) = games.fold((0, 0), |(cost, asked), (_, c)| {
        (cost + c.total(), asked + c.asked)
    });
    (asked > 0).then(|| cost as f64 / asked as f64)
}

/// What these games cost over what `reference` cost the same wallets, lower is
/// better: the mean of the three classes' own ratios. So a hundredth saved counts
/// the same in every class, though a large wallet's payments cost twice a small one's.
///
/// Panics if a class has no payments, as [`score`] does.
pub fn relative_cost(games: &[(Class, Costs)], reference: &[(Class, Costs)]) -> f64 {
    let cost = |games, class| class_cost(games, class).expect("every class is played");
    let ratio = |class| cost(games, class) / cost(reference, class);
    Class::ALL.into_iter().map(ratio).sum::<f64>() / 3.0
}

/// Lovelace per payment, lower is better: the mean of the three classes. Shown;
/// what is ranked is [`relative_cost`].
///
/// Panics if a class has no payments, which no scoring run may let happen.
pub fn score(games: &[(Class, Costs)]) -> f64 {
    let cost = |class| class_cost(games, class).expect("every class is played");
    Class::ALL.into_iter().map(cost).sum::<f64>() / 3.0
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Now {
    /// Ready for `next`.
    Between,
    /// A payment waits for its `reply`.
    Asked,
    Played,
    Rejected,
}

/// One wallet's game. Call [`next`](Game::next) and [`reply`](Game::reply) in
/// turn until `next` gives `None`, then [`finish`](Game::finish). Calling them
/// in another order is a mistake of the judge, and panics; no reply does.
#[derive(Clone, Debug)]
pub struct Game<'a> {
    scenario: &'a Scenario,
    settings: Settings,
    now: Now,
    step: usize,
    /// The payment of the step that is asked for next, or waits for its reply.
    payment: usize,
    /// How many UTxOs there have been: the next one's id.
    made: u32,
    /// By ascending id.
    utxos: Vec<Utxo>,
    account: u64,
    /// Own change and deposits that wait for the end of the step.
    pending: Vec<(u16, Change)>,
    deposited: u64,
    costs: Costs,
    shown: Shown,
}

impl<'a> Game<'a> {
    /// Panics if the scenario is not one that can be played: that would be a
    /// mistake of the judge.
    pub fn new(scenario: &'a Scenario, settings: Settings) -> Game<'a> {
        let steps = &scenario.steps;
        assert!(!steps.is_empty() && scenario.keys > 0);
        for a in steps.iter().flat_map(|s| &s.arrive) {
            assert!(a.key < scenario.keys && model::is_canonical(&a.assets));
        }
        for o in steps.iter().flat_map(|s| s.payments.iter().flatten()) {
            // Only ADA can be deposited in an account.
            assert!(model::is_canonical(&o.assets));
            assert!(o.payee != Payee::Account || o.assets.is_empty());
        }
        // No rule makes lovelace, so with this no sum of what the wallet has or
        // has paid can overflow.
        let coins = steps.iter().flat_map(|s| s.arrive.iter().map(|a| a.coin));
        let supply = coins.chain(steps.iter().map(|s| s.credit)).map(u128::from);
        assert!(supply.sum::<u128>() <= u64::MAX.into());
        let mut game = Game {
            scenario,
            settings,
            now: Now::Between,
            step: 0,
            payment: 0,
            made: 0,
            utxos: vec![],
            account: 0,
            pending: vec![],
            deposited: 0,
            costs: Costs {
                failed_payment: settings.failed_payment,
                ..Costs::default()
            },
            shown: Shown::default(),
        };
        game.arrive();
        game
    }

    /// The next payment and the wallet that must make it. `None` once every
    /// payment has had its reply, and after an invalid one.
    #[allow(clippy::should_implement_trait)]
    pub fn next(&mut self) -> Option<(View, Vec<Output>)> {
        assert_ne!(self.now, Now::Asked, "the last payment has no reply yet");
        if self.now != Now::Between {
            return None;
        }
        while self.payment == self.scenario.steps[self.step].payments.len() {
            self.confirm();
            if self.step + 1 == self.scenario.steps.len() {
                self.now = Now::Played;
                return None;
            }
            self.step += 1;
            self.payment = 0;
            self.arrive();
        }
        self.now = Now::Asked;
        self.costs.asked += 1;
        let view = View {
            step: self.step as u32,
            keys: self.scenario.keys,
            account: self.account,
            utxos: self.utxos.clone(),
            pending: self.pending.iter().map(|(_, c)| c.clone()).collect(),
        };
        Some((view, self.asked().to_vec()))
    }

    /// Plays the answer to the payment that [`next`](Game::next) gave; `None`
    /// is "cannot pay". After an error the game is over and has no costs.
    pub fn reply(&mut self, tx: Option<Tx>) -> Result<(), Invalid> {
        assert_eq!(self.now, Now::Asked, "no payment waits for a reply");
        match tx {
            None => self.costs.failed += 1,
            Some(tx) => {
                if let Err(reason) = self.check(&tx) {
                    self.now = Now::Rejected;
                    return Err(Invalid {
                        payment: self.costs.asked as u32 - 1,
                        reason,
                    });
                }
                self.apply(tx);
            }
        }
        self.payment += 1;
        self.now = Now::Between;
        Ok(())
    }

    /// What the whole game cost. Panics if it was not played to its end.
    pub fn finish(self) -> Costs {
        assert_eq!(self.now, Now::Played, "the game is not over");
        let sweep = 37 * self.utxos.len() as u64
            + 101 * distinct_keys(self.utxos.iter())
            + 139 * u64::from(self.account > 0);
        Costs {
            sweep: model::FEE_PER_BYTE * sweep,
            ..self.costs
        }
    }

    /// Up to the last step that has ended.
    pub fn shown(&self) -> Shown {
        self.shown
    }

    /// The payment that waits for a reply.
    fn asked(&self) -> &'a [Output] {
        &self.scenario.steps[self.step].payments[self.payment]
    }

    /// 1: what the step brings.
    fn arrive(&mut self) {
        let step = &self.scenario.steps[self.step];
        for a in &step.arrive {
            self.add(a.index, a.key, a.coin, a.assets.clone(), false);
        }
        self.account += step.credit;
    }

    /// 3: the end of the step.
    fn confirm(&mut self) {
        self.utxos.iter_mut().for_each(|u| u.fresh = false);
        for (index, c) in std::mem::take(&mut self.pending) {
            self.add(index, c.key, c.coin, c.assets, false);
        }
        self.account += std::mem::take(&mut self.deposited);
        self.shown.steps += 1;
        self.shown.utxos += self.utxos.len() as u64;
        let least = |u: &Utxo| model::min_coin(model::BASE_ADDRESS, model::assets_size(&u.assets));
        self.shown.locked += self.utxos.iter().map(|u| least(u) as u128).sum::<u128>();
    }

    fn add(&mut self, index: u16, key: u8, coin: u64, assets: Assets, fresh: bool) {
        self.utxos.push(Utxo {
            id: self.made,
            key,
            index,
            coin,
            assets,
            fresh,
        });
        self.made += 1;
    }

    /// Whether `tx` is a valid transaction that makes the payment. Any `tx`
    /// may come in. What is cheap is checked first, and it bounds the rest: the
    /// work is at most proportional to the length of the reply and the wallet.
    fn check(&self, tx: &Tx) -> Result<(), Reason> {
        let need = |ok: bool, why| if ok { Ok(()) } else { Err(why) };

        // Longer than the wallet's list, some input is twice there or unknown.
        need(
            !tx.inputs.is_empty() && tx.inputs.len() <= self.utxos.len(),
            Reason::Inputs,
        )?;
        let mut ids = tx.inputs.clone();
        ids.sort_unstable();
        need(ids.windows(2).all(|w| w[0] < w[1]), Reason::Inputs)?;
        let inputs: Option<Vec<&Utxo>> = ids.iter().map(|id| self.utxo(*id)).collect();
        let inputs = inputs.ok_or(Reason::Inputs)?;
        need(tx.withdraw <= self.account, Reason::Withdrawal)?;

        need(
            tx.change.len() <= model::MAX_TX_SIZE / model::LEAST_CHANGE,
            Reason::TxSize,
        )?;
        let mut shape = payment_shape(self.asked());
        for c in &tx.change {
            need(c.key < self.scenario.keys, Reason::ChangeKey)?;
            need(model::is_canonical(&c.assets), Reason::ChangeAssets)?;
            let value = model::value_size(c.coin, &c.assets);
            need(value <= model::MAX_VALUE_SIZE, Reason::ValueSize)?;
            let size = model::output_size(model::BASE_ADDRESS, value);
            need(c.coin >= model::min_ada(size), Reason::MinAda)?;
            shape.output(size);
        }

        inputs.iter().for_each(|u| shape.input(u.index));
        shape.keys = distinct_keys(inputs.iter().copied()) as usize;
        shape.fee = tx.fee;
        shape.withdraw = tx.withdraw;
        if tx.deposit > 0 {
            shape.deposit(tx.deposit);
        }
        let size = shape.size();
        need(size <= model::MAX_TX_SIZE, Reason::TxSize)?;
        need(tx.fee >= model::min_fee(size), Reason::Fee)?;

        need(self.balances(tx, &inputs), Reason::Balance)
    }

    /// Whether all that goes in goes out, no more and no less.
    fn balances(&self, tx: &Tx, inputs: &[&Utxo]) -> bool {
        // 2^64 numbers below 2^64 fit in 128 bits: these sums cannot overflow.
        let sum = |coins: &mut dyn Iterator<Item = u64>| coins.map(u128::from).sum::<u128>();
        let paid = self.asked();
        let coin_in = sum(&mut inputs.iter().map(|u| u.coin).chain([tx.withdraw]));
        let change = tx.change.iter().map(|c| c.coin);
        let coin_out = sum(&mut paid
            .iter()
            .map(|o| o.coin)
            .chain(change)
            .chain([tx.deposit, tx.fee]));
        let assets_in = total(inputs.iter().map(|u| &u.assets));
        let change = tx.change.iter().map(|c| &c.assets);
        let assets_out = total(paid.iter().map(|o| &o.assets).chain(change));
        coin_in == coin_out && assets_in == assets_out
    }

    /// Applies a transaction that `check` has passed.
    fn apply(&mut self, tx: Tx) {
        let payment = self.asked();
        // No valid transaction is shorter than the floor's, so none is cheaper.
        self.costs.over += tx.fee - floor_fee(payment);
        let mut spent = tx.inputs;
        spent.sort_unstable();
        self.utxos.retain(|u| spent.binary_search(&u.id).is_err());

        self.account -= tx.withdraw;
        if self.settings.change_at_once && self.settings.deposits_at_once {
            self.account += tx.deposit;
        } else {
            self.deposited += tx.deposit;
        }

        // Direct deposits are not among a transaction's outputs. The length of
        // a transaction keeps the index far below 2^16.
        let first = payment.iter().filter(|o| o.payee != Payee::Account).count();
        for (index, c) in (first as u16..).zip(tx.change) {
            if self.settings.change_at_once {
                self.add(index, c.key, c.coin, c.assets, true);
            } else {
                self.pending.push((index, c));
            }
        }
    }

    fn utxo(&self, id: u32) -> Option<&Utxo> {
        let at = self.utxos.binary_search_by_key(&id, |u| u.id).ok()?;
        Some(&self.utxos[at])
    }
}

/// How many payment keys these are locked by.
fn distinct_keys<'a>(utxos: impl Iterator<Item = &'a Utxo>) -> u64 {
    let mut seen = [false; 256];
    utxos.for_each(|u| seen[u.key as usize] = true);
    seen.iter().filter(|s| **s).count() as u64
}

/// The sum of each kind, in order. None is 0, as no canonical quantity is.
fn total<'a>(all: impl Iterator<Item = &'a Assets>) -> Vec<(AssetId, u128)> {
    let mut each: Vec<(AssetId, u128)> = all.flatten().map(|a| (a.0, a.1.into())).collect();
    each.sort_unstable_by_key(|a| a.0);
    each.dedup_by(|next, kept| {
        let same = next.0 == kept.0;
        if same {
            kept.1 += next.1;
        }
        same
    });
    each
}

/// The outputs and direct deposits of a payment.
fn payment_shape(payment: &[Output]) -> Shape {
    let mut shape = Shape::default();
    for o in payment {
        let address = match o.payee {
            Payee::Base => model::BASE_ADDRESS,
            Payee::NoStake => model::SHORT_ADDRESS,
            Payee::Account => {
                shape.deposit(o.coin);
                continue;
            }
        };
        let value = model::value_size(o.coin, &o.assets);
        shape.output(model::output_size(address, value));
    }
    shape
}

/// The least fee of any transaction that makes this payment: one input of the
/// shortest kind, one key, no change, no withdrawal, no deposit.
pub fn floor_fee(payment: &[Output]) -> u64 {
    let mut shape = payment_shape(payment);
    shape.input(0);
    shape.keys = 1;
    // Every fee from 155,381 to 2^32 - 1 is 5 bytes long.
    shape.fee = model::FEE_FIXED;
    model::min_fee(shape.size())
}
