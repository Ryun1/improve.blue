//! What arrives from others, matched to what a wallet that keeps its balance
//! spends.

use super::books::RESERVE;
use super::stream::{quantile, sum_from, Stream};
use super::traffic::{Habits, Shape};
use crate::model;

const ADA: u64 = 1_000_000;
/// A wallet with less than this above its minimums cannot play.
pub const FREE: u64 = 5 * ADA;

pub struct Income<'a> {
    habits: &'a Habits,
    /// The balance to keep, on average.
    pub level: u64,
    /// The mean of an income, while the wallet is at its level.
    mean: f64,
    /// The mean of `payment_share`.
    average: f64,
    /// Whether every arrival is income: the pool has none that must be.
    any: bool,
}

impl<'a> Income<'a> {
    /// For a wallet that starts with `held`, of which `locked` is what its
    /// token UTxOs must hold. `direct` is the share that goes to the account.
    pub fn new(habits: &'a Habits, held: u64, locked: u64, direct: f64) -> Income<'a> {
        let level = held.max(locked + FREE);
        let free = level - locked - RESERVE;
        let grid = (0..200).map(|i| quantile(&habits.payment_share, (i as f64 + 0.5) / 200.0));
        let grid: Vec<f64> = grid.collect();
        let paid = grid.iter().map(|s| {
            let amount = (s * level as f64).min(free as f64);
            amount.max(ADA as f64)
        });
        // Python adds the first numbers as integers, while they are the least,
        // and the first float to them without keeping what is lost.
        let mut paid = paid.peekable();
        let mut start = 0.0;
        while paid.next_if_eq(&(ADA as f64)).is_some() {
            start += ADA as f64;
        }
        start += paid.next().unwrap_or(0.0);
        // A payment and its fee.
        let spend = 200_000.0 + sum_from(start, paid) / 200.0;

        let pool = &habits.arrival_pool;
        let n = pool.len() as f64;
        let mut income = Income {
            habits,
            level,
            mean: 0.0,
            average: sum_from(0.0, grid.iter().copied()) / 200.0,
            any: !pool.iter().any(rich),
        };
        let paying = pool.iter().filter(|u| income.is_income(u)).count() as f64;
        let paying = paying / n * (1.0 - direct) + direct;
        let dust = pool.iter().filter(|u| !income.is_income(u) && u.kinds == 0);
        let dust = dust.map(|u| u.coin).sum::<u64>() as f64 / n * (1.0 - direct);
        let mean = (spend / habits.arrivals_per_payment - dust) / paying;
        income.mean = mean.max(ADA as f64);
        income
    }

    /// Whether the amount of this arrival is drawn anew: what it holds in the
    /// pool says nothing about this wallet.
    pub fn is_income(&self, u: &Shape) -> bool {
        self.any || rich(u)
    }

    /// An amount for a wallet that has `have` now: more if that is below its
    /// level, less if above.
    pub fn amount(&self, r: &mut Stream, have: u64) -> u64 {
        let lean = self.level as f64 / have.max(1) as f64;
        let lean = lean.clamp(1.0 / 6.0, 6.0);
        let share = quantile(&self.habits.payment_share, r.unit());
        let amount = self.mean * lean * share / self.average;
        (amount as u64).max(model::min_coin(model::BASE_ADDRESS, 0))
    }
}

/// Holds more than about twice its minimum.
fn rich(u: &Shape) -> bool {
    u.coin > 2 * u.rough_min_ada()
}
