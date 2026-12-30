//! The wallet as a payment finds it: all that is the same for every transaction that could make it.

use super::future::Future;
use super::kinds::{Bundle, Kinds, Token};
use super::{Planner, BYTE, INPUT};
use crate::math::power;
use std::cell::OnceCell;
use wallet::ledger::{min_coin_for, Size};
use wallet::{Output, View};

/// How long a split of tokens lasts, in times between two payments of nearly everything. More than
/// one, since such a payment does not always join all of them.
const SPLIT_LASTS: f64 = 8.0;
/// Bytes that a UTxO with tokens will cost, besides what [`Kinds::waiting_cost`] counts.
pub const TOKEN_UTXO: f64 = 60.0 * BYTE;
/// Minimum of lovelace that comes free when one token UTxO joins another.
pub const FREED: f64 = 950_000.0;
/// The number of payment sizes that stand for all.
const SIZES: usize = 64;

/// A UTxO, and what is known about it.
pub struct Coin<'a> {
    pub key: u8,
    pub coin: i64,
    /// `None` for an ADA-only UTxO.
    pub bundle: Option<&'a Bundle>,
    /// What the next three say is for one kind of UTxO only, and 0 for the other.
    pub spare: Spare,
    /// Lovelace that it is expected to cost to keep these tokens together.
    /// Known once somebody asks, because wallets with thousands of tokens take long to go through.
    waiting_cost: OnceCell<f64>,
    /// The share of payments that this ADA-only UTxO could make alone.
    pub useful: f64,
}

/// The ADA that a UTxO with tokens gives when it is spent and its tokens join others.
#[derive(Clone, Copy, Default, PartialEq, PartialOrd)]
pub struct Spare {
    /// Lovelace that come free for each that it costs. The field that decides the order.
    pub yields: f64,
    /// What writing its tokens out again costs.
    pub rewriting: f64,
    /// Lovelace above the minimum for its tokens.
    pub coin: f64,
}

impl Spare {
    pub fn new(coin: f64, rewriting: f64) -> Spare {
        Spare {
            yields: (coin + FREED) / (rewriting + INPUT),
            rewriting,
            coin,
        }
    }
}

pub struct Wallet<'a> {
    pub view: &'a View,
    pub kinds: &'a Kinds,
    /// Lovelace and tokens to send, the latter in the ledger's order.
    pub sends: i64,
    pub needed: Vec<Token>,
    /// The payment's part of the transaction's length.
    pub size: Size,
    /// How many payments a split of tokens will see.
    pub split_lasts: f64,

    /// In the order of `view.utxos`. A number that says which UTxO is a place in this list.
    pub utxos: Vec<Coin<'a>>,
    /// The ADA-only ones by coin, smallest first, and those with tokens by what they yield.
    pub ada: Vec<usize>,
    pub tokens: Vec<usize>,
    /// Change that cannot be spent yet. Only in what-if runs.
    pub pending_ada: Vec<f64>,
    pub pending_tokens: Vec<Spare>,
    /// What [`Coin::useful`] adds up to.
    pub useful_in_all: f64,
    /// UTxOs on each payment key, pending ones included.
    pub on_key: Vec<u32>,
    /// Lovelace in the account that this transaction cannot withdraw. Only in what-if runs.
    pub hidden_deposits: i64,

    /// What payments of all sizes ask for, about: lovelace with a fee, smallest first.
    amounts: [f64; SIZES],
    pub future: Future<'a>,
}

impl<'a> Wallet<'a> {
    pub fn new(
        planner: &'a Planner,
        view: &'a View,
        payment: &[Output],
        needed: Vec<Token>,
        pending: &[Option<Bundle>],
        to_come: usize,
        held: i64,
    ) -> Wallet<'a> {
        let kinds = &planner.kinds;
        let spare_of = |coin: u64, bundle: &Bundle| {
            let least = min_coin_for(bundle.bytes);
            Spare::new(coin as f64 - least as f64, BYTE * bundle.bytes as f64)
        };
        let sends = payment.iter().map(|o| o.coin as i64).sum::<i64>();
        let wealth = (held - sends) as f64;
        let shares: [f64; SIZES] = std::array::from_fn(|i| {
            let evenly = (i as f64 + 0.5) / SIZES as f64;
            planner.habits.payment_share_at(evenly)
        });
        // The sender must also have a minimum of ADA for change, and the fee.
        let amounts = shares.map(|share| share * wealth + 1_200_000.0);

        let bundles = planner.bundles.iter().map(|(_, bundle)| bundle.as_ref());
        let utxos: Vec<Coin> = view
            .utxos
            .iter()
            .zip(bundles)
            .map(|(u, bundle)| Coin {
                key: u.key,
                coin: u.coin as i64,
                bundle,
                spare: bundle.map_or(Spare::default(), |b| spare_of(u.coin, b)),
                waiting_cost: OnceCell::new(),
                useful: if bundle.is_none() {
                    share_below(&amounts, u.coin as f64)
                } else {
                    0.0
                },
            })
            .collect();
        let (mut ada, mut tokens): (Vec<usize>, Vec<usize>) =
            (0..utxos.len()).partition(|i| utxos[*i].bundle.is_none());
        ada.sort_by_key(|i| utxos[*i].coin);
        tokens.sort_by(|a, b| by_yield(&utxos[*a].spare, &utxos[*b].spare));
        let mut pending_ada = vec![];
        let mut pending_tokens = vec![];
        for (change, bundle) in view.pending.iter().zip(pending) {
            match bundle {
                Some(bundle) => pending_tokens.push(spare_of(change.coin, bundle)),
                None => pending_ada.push(change.coin as f64),
            }
        }

        // What the wallet can pay without joining tokens, and the share of payments that ask for
        // more than that.
        let mut free = (view.account as i64 + planner.hidden_deposits - sends) as f64;
        free += ada.iter().map(|i| utxos[*i].coin as f64).sum::<f64>();
        free += tokens.iter().map(|i| utxos[*i].spare.coin).sum::<f64>();
        free += pending_ada.iter().sum::<f64>();
        free += pending_tokens.iter().map(|s| s.coin).sum::<f64>();
        let too_large = shares.iter().filter(|s| *s * wealth + 400_000.0 > free);
        let joins = too_large.count() as f64 / SIZES as f64;
        let split_lasts = split_lasts(joins, to_come);

        let mut on_key = vec![0; view.keys as usize];
        let keys = view.utxos.iter().map(|u| u.key);
        keys.chain(view.pending.iter().map(|c| c.key))
            .for_each(|key| on_key[key as usize] += 1);
        let pending_useful = pending_ada.iter().map(|coin| share_below(&amounts, *coin));
        let useful = utxos.iter().map(|u| u.useful).chain(pending_useful).sum();
        Wallet {
            useful_in_all: useful,
            view,
            kinds,
            sends,
            needed,
            size: Size::of_payment(payment),
            split_lasts,
            utxos,
            ada,
            tokens,
            pending_ada,
            pending_tokens,
            on_key,
            hidden_deposits: planner.hidden_deposits,
            future: Future::new(planner, wealth, &amounts, to_come),
            amounts,
        }
    }

    /// The share of payments that an ADA-only UTxO of this size could make alone.
    pub fn useful(&self, coin: f64) -> f64 {
        share_below(&self.amounts, coin)
    }

    /// What it is expected to cost to keep the tokens of this UTxO together.
    pub fn waiting_cost(&self, utxo: usize) -> f64 {
        let u = &self.utxos[utxo];
        let Some(bundle) = u.bundle else { return 0.0 };
        *u.waiting_cost
            .get_or_init(|| TOKEN_UTXO + self.kinds.waiting_cost(bundle, false, self.split_lasts))
    }

    /// Lovelace in the account that this transaction may withdraw.
    pub fn account(&self) -> i64 {
        self.view.account as i64
    }
}

/// How many of the payments `to_come` a split of tokens sees, if this share of payments joins them.
fn split_lasts(joins: f64, to_come: usize) -> f64 {
    let all = to_come as f64;
    if joins == 0.0 {
        return all;
    }
    // The expected number up to and with the first that does.
    let until_first = (1.0 - power(1.0 - joins, to_come)) / joins;
    all.min(until_first * SPLIT_LASTS)
}

fn share_below(amounts: &[f64], coin: f64) -> f64 {
    amounts.partition_point(|a| *a <= coin) as f64 / amounts.len() as f64
}

/// Least first.
pub fn by_yield(a: &Spare, b: &Spare) -> std::cmp::Ordering {
    a.yields
        .total_cmp(&b.yields)
        .then(a.rewriting.total_cmp(&b.rewriting))
}
