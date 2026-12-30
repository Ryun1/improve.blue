//! The two algorithms of CIP-2 (2020), extended to what it does not know: tokens, whose UTxOs are
//! chosen first, and the account, which helps if the UTxOs are not enough. CIP-2 was not meant for
//! either, so what they cost here says little about CIP-2 itself.

use crate::one_big::{coins, outputs, Inputs, ADA};
use std::cmp::Reverse;
use wallet::ledger::{min_coin, min_fee, Size, FEE_FIXED, MAX_TX_SIZE, MAX_VALUE_SIZE};
use wallet::{ledger, quantity, Change, Output, Settings, Strategy, Tx, Utxo, View};

/// The largest UTxOs until there is enough.
pub struct LargestFirst;

impl Strategy for LargestFirst {
    fn new(_: &Settings) -> LargestFirst {
        LargestFirst
    }

    fn pay(&mut self, view: &View, payment: &[Output]) -> Option<Tx> {
        let mut inputs = with_tokens(view, payment)?;
        let mut rest = inputs.others();
        rest.sort_by_key(|u| Reverse(spare(u)));
        let mut rest = rest.into_iter();
        loop {
            if let Some(tx) = finish(&inputs, &[1], true) {
                return Some(tx);
            }
            if inputs.utxos.len() > 150 {
                return None;
            }
            inputs.add(rest.next()?);
        }
    }
}

/// UTxOs at random until there is enough; then more at random as long as they bring the change
/// closer to the size of the payment. The change is cut as the payment is.
pub struct RandomImprove {
    dice: Dice,
}

impl Strategy for RandomImprove {
    fn new(_: &Settings) -> RandomImprove {
        RandomImprove { dice: Dice(1) }
    }

    fn pay(&mut self, view: &View, payment: &[Output]) -> Option<Tx> {
        let mut inputs = with_tokens(view, payment)?;
        let mut rest = inputs.others();
        self.dice.shuffle(&mut rest);
        let shape: Vec<u64> = payment.iter().map(|o| o.coin).collect();

        let mut best = loop {
            if let Some(tx) = finish(&inputs, &shape, false) {
                break tx;
            }
            match rest.pop() {
                Some(utxo) if inputs.utxos.len() <= 60 => inputs.add(utxo),
                // As CIP-2 says.
                _ => return LargestFirst.pay(view, payment),
            }
        };

        let goal: u64 = shape.iter().sum();
        let mut has: u64 = inputs.utxos.iter().map(|u| u.coin).sum();
        for utxo in rest {
            let more = has + utxo.coin;
            let closer = (2 * goal).abs_diff(more) < (2 * goal).abs_diff(has);
            if more > 3 * goal || !closer {
                continue;
            }
            let mut improved = inputs.clone();
            improved.add(utxo);
            if let Some(tx) = finish(&improved, &shape, false) {
                (best, inputs, has) = (tx, improved, more);
            }
        }
        Some(best)
    }
}

/// UTxOs with the tokens to send, those with most of a kind first. `None` if there are not enough.
fn with_tokens<'a>(view: &'a View, payment: &'a [Output]) -> Option<Inputs<'a>> {
    let mut inputs = Inputs::new(view, payment);
    for (id, needed) in inputs.needed.clone() {
        let mut holders = inputs.others();
        holders.retain(|u| quantity(&u.assets, &id) > 0);
        holders.sort_by_key(|u| Reverse(quantity(&u.assets, &id)));
        let mut holders = holders.into_iter();
        while inputs.held(&id) < needed {
            inputs.add(holders.next()?);
        }
    }
    Some(inputs)
}

/// Lovelace that a UTxO does not need for its own tokens.
fn spare(u: &Utxo) -> i64 {
    match u.assets.is_empty() {
        true => u.coin as i64,
        false => u.coin as i64 - min_coin(&u.assets) as i64,
    }
}

/// The transaction that spends exactly these inputs, with the spare ADA in outputs of the
/// proportions of `shape`. Fewer if they would be small; none if there is too little, which then
/// becomes fee. `account_helps`: the account pays what is short.
fn finish(inputs: &Inputs, shape: &[u64], account_helps: bool) -> Option<Tx> {
    if inputs.utxos.is_empty() {
        return None;
    }
    let tokens = outputs(&inputs.token_change(), usize::MAX);
    let tx = with_change(inputs, &tokens, shape, 0);
    let tx = tx.or_else(|| without_change(inputs, &tokens));
    if tx.is_some() || !account_helps {
        return tx;
    }

    // What is short, with one ADA-only output if there is no other, or if that is not enough.
    let mut size = size_of(inputs, &tokens);
    size.output_bytes += 70;
    size.outputs += 1;
    size.withdraw = 1 << 33;
    let fee = min_fee(size.bytes(FEE_FIXED)) as i64;
    let least = min_coin(&[]) as i64;
    let extra = [0, least];
    let extra = if tokens.is_empty() {
        &extra[1..]
    } else {
        &extra[..]
    };
    extra.iter().find_map(|extra| {
        let withdraw = coins(&tokens) + extra + fee - over(inputs);
        let possible = 0 < withdraw && withdraw <= inputs.view.account as i64;
        possible.then(|| with_change(inputs, &tokens, shape, withdraw))?
    })
}

/// Lovelace in the inputs above what is sent.
fn over(inputs: &Inputs) -> i64 {
    inputs.over() + crate::one_big::FEE_GUESS
}

fn size_of(inputs: &Inputs, change: &[Change]) -> Size {
    let mut size = Size::of_payment(inputs.payment);
    inputs.utxos.iter().for_each(|u| size.input(u.index));
    change.iter().for_each(|c| size.change(c.coin, &c.assets));
    let mut keys: Vec<u8> = inputs.utxos.iter().map(|u| u.key).collect();
    keys.sort_unstable();
    keys.dedup();
    size.keys = keys.len();
    size
}

fn with_change(inputs: &Inputs, tokens: &[Change], shape: &[u64], withdraw: i64) -> Option<Tx> {
    let mut fee = FEE_FIXED as i64;
    for _ in 0..8 {
        let left_over = over(inputs) + withdraw - fee - coins(tokens);
        if left_over < 0 {
            return None;
        }
        let change = place_ada(tokens, left_over as u64, shape)?;
        let mut size = size_of(inputs, &change);
        size.withdraw = withdraw as u64;
        let bytes = size.bytes(fee as u64);
        let least = min_fee(bytes) as i64;
        if least <= fee {
            let fits = |c: &Change| ledger::value_size(c.coin, &c.assets) <= MAX_VALUE_SIZE;
            let valid = bytes <= MAX_TX_SIZE && change.iter().all(fits);
            return valid.then(|| Tx {
                inputs: inputs.utxos.iter().map(|u| u.id).collect(),
                change,
                fee: fee as u64,
                withdraw: withdraw as u64,
                deposit: 0,
            });
        }
        fee = least;
    }
    None
}

/// The change with `left_over` lovelace added to it.
fn place_ada(tokens: &[Change], left_over: u64, shape: &[u64]) -> Option<Vec<Change>> {
    let mut change = tokens.to_vec();
    // As many outputs as the payment has, if each can get 2 ADA.
    let most = left_over / (2 * ADA as u64);
    let count = shape.len().min(most as usize).max(1);
    if count == 1 && !change.is_empty() {
        change[0].coin += left_over;
        return Some(change);
    }
    let shape = &shape[..count];
    let whole: u128 = shape.iter().map(|w| *w as u128).sum();
    let part = |w: &u64| (left_over as u128 * *w as u128 / whole) as u64;
    let mut parts: Vec<u64> = shape.iter().map(part).collect();
    parts[0] += left_over - parts.iter().sum::<u64>();
    let least = min_coin(&[]);
    if parts.iter().any(|coin| *coin < least) {
        parts = vec![left_over];
    }
    if left_over < least {
        return None;
    }
    change.extend(
        parts
            .into_iter()
            .map(|coin| crate::one_big::ada_only(coin as i64)),
    );
    Some(change)
}

/// All that is left over becomes fee.
fn without_change(inputs: &Inputs, tokens: &[Change]) -> Option<Tx> {
    let fee = over(inputs).try_into().ok()?;
    let bytes = size_of(inputs, &[]).bytes(fee);
    let valid = tokens.is_empty() && fee >= min_fee(bytes) && bytes <= MAX_TX_SIZE;
    valid.then(|| Tx {
        inputs: inputs.utxos.iter().map(|u| u.id).collect(),
        fee,
        ..Tx::default()
    })
}

/// SplitMix64: numbers that look random and are the same in every run.
struct Dice(u64);

impl Dice {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut x = self.0;
        x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        x ^ (x >> 31)
    }

    fn shuffle<T>(&mut self, items: &mut [T]) {
        for i in (1..items.len()).rev() {
            // The remainder is not quite even, by less than one part in 2^50.
            items.swap(i, (self.next() % (i as u64 + 1)) as usize);
        }
    }
}
