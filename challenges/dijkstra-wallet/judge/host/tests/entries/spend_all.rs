//! An honest entry, dull but valid: it spends the 60 UTxOs with the most ADA in
//! every transaction and puts them back in one, or a few if there are many tokens.
//! It leaves out UTxOs beyond the first 200 kinds.

use wallet::ledger::{min_coin, Size, MAX_TX_SIZE};
use wallet::{Change, Output, Settings, Strategy, Tx, View};
use std::collections::BTreeMap;

pub struct Entry;

impl Strategy for Entry {
    fn new(_: &Settings) -> Entry {
        Entry
    }

    fn pay(&mut self, view: &View, payment: &[Output]) -> Option<Tx> {
        let mut spent: Vec<_> = view.utxos.iter().collect();
        spent.sort_by_key(|u| std::cmp::Reverse(u.coin));
        // Adding up some thousand kinds of token for each payment would take more
        // than the budget.
        let mut kinds = 0;
        spent.retain(|u| {
            kinds += u.assets.len();
            kinds <= 200
        });
        spent.truncate(60);
        let mut size = Size::of_payment(payment);
        let mut coin = 0;
        let mut held = BTreeMap::new();
        for u in &spent {
            size.input(u.index);
            coin += u.coin;
            for (id, n) in &u.assets {
                *held.entry(*id).or_insert(0) += n;
            }
        }
        size.keys = (0..view.keys)
            .filter(|k| spent.iter().any(|u| u.key == *k))
            .count();
        for o in payment {
            coin = coin.checked_sub(o.coin)?;
            for (id, n) in &o.assets {
                let left = held.get_mut(id)?;
                *left = left.checked_sub(*n)?;
            }
        }
        held.retain(|_, n| *n > 0);

        let held: Vec<_> = held.into_iter().collect();
        let mut change: Vec<Change> = held
            .chunks(60)
            .map(|assets| Change {
                key: 0,
                coin: min_coin(assets),
                assets: assets.to_vec(),
            })
            .collect();
        if change.is_empty() {
            change.push(Change {
                key: 0,
                coin: min_coin(&[]),
                assets: vec![],
            });
        }
        // Sizes as if the first one's coin were the longest number there is.
        size.change(u64::MAX, &change[0].assets);
        for c in &change[1..] {
            size.change(c.coin, &c.assets);
        }
        let fee = size.min_fee();
        let locked: u64 = change.iter().map(|c| c.coin).sum();
        change[0].coin += coin.checked_sub(locked + fee)?;
        (!spent.is_empty() && size.bytes(fee) <= MAX_TX_SIZE).then(|| Tx {
            inputs: spent.iter().map(|u| u.id).collect(),
            change,
            fee,
            withdraw: 0,
            deposit: 0,
        })
    }
}
