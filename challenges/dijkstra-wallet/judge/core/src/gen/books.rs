//! The books: the generator plays every scenario itself with a dull wallet that
//! spends all its ADA in every transaction and puts it back in one UTxO. A
//! payment is only asked for if that wallet can make it and has [`RESERVE`]
//! left over, with real sizes, fees and limits. So every payment of every
//! scenario can be made; the books never look at the strategy that is scored.

use crate::model::{self, uint_len};
use std::collections::BTreeMap;
use wallet::{AssetId, Payee};

/// What the books keep free after every payment: 1 ADA, and 0.5 for the fee.
pub const RESERVE: u64 = 1_500_000;
/// A fee of 5 bytes, as every real one is.
const SOME_FEE: u64 = 1 << 31;

/// Kinds of token, by their place in the wallet's list, and quantities. In no
/// order but the one in which they were drawn, which sometimes matters.
pub type Held = Vec<(usize, u64)>;

/// A UTxO of the books' wallet.
#[derive(Clone, Debug)]
pub struct Coin {
    pub key: u8,
    pub coin: u64,
    pub assets: Held,
    /// What the assets add to the length of its value.
    pub size: usize,
    /// Its least lovelace.
    pub least: u64,
}

impl Coin {
    /// With `coin` lovelace, or as much as it must have if that is more.
    pub fn new(ids: &[AssetId], key: u8, coin: u64, assets: Held) -> Coin {
        let size = assets_size(ids, &assets);
        let least = model::min_coin(model::BASE_ADDRESS, size);
        Coin {
            key,
            coin: coin.max(least),
            assets,
            size,
            least,
        }
    }

    pub fn holds(&self, kind: usize) -> u64 {
        let found = self.assets.iter().find(|a| a.0 == kind);
        found.map_or(0, |a| a.1)
    }
}

/// An output of a payment. Only what-if runs have [`Payee::Account`], and only
/// after the books are done with the payment.
#[derive(Clone, Debug)]
pub struct Out {
    pub payee: Payee,
    pub coin: u64,
    pub assets: Held,
}

impl Out {
    fn address(&self) -> usize {
        match self.payee {
            Payee::NoStake => model::SHORT_ADDRESS,
            _ => model::BASE_ADDRESS,
        }
    }
}

/// What the assets add to the length of a bare coin.
pub fn assets_size(ids: &[AssetId], assets: &[(usize, u64)]) -> usize {
    let mut policies: Vec<_> = assets.iter().map(|a| &ids[a.0].policy).collect();
    policies.sort_unstable();
    model::assets_size_of(
        policies.chunk_by(|a, b| a == b).map(<[_]>::len),
        assets
            .iter()
            .map(|(k, n)| (ids[*k].name.as_bytes().len(), *n)),
    )
}

/// The assets in few outputs, each within the limit on values; policies stay
/// together where they can.
fn pack(ids: &[AssetId], mut assets: Held) -> Vec<Held> {
    // As Python sorts them: names byte by byte, not the shorter ones first.
    let order = |a: &(usize, u64)| (&ids[a.0].policy, ids[a.0].name.as_bytes());
    assets.sort_unstable_by(|a, b| order(a).cmp(&order(b)));
    let mut groups: Vec<Held> = vec![];
    let (mut size, mut last) = (0, None);
    for (k, n) in assets {
        let policy = Some(ids[k].policy);
        let own = model::bytes_len(ids[k].name.as_bytes().len()) + uint_len(n);
        let more = own + if policy == last { 0 } else { 32 };
        // 14: map, coin and policy count.
        match groups.last_mut() {
            Some(group) if size + more <= model::MAX_VALUE_SIZE - 14 => {
                group.push((k, n));
                size += more;
            }
            _ => {
                groups.push(vec![(k, n)]);
                size = own + 32;
            }
        }
        last = policy;
    }
    groups
}

/// The books' transaction: the places of the UTxOs it spends, its change, all
/// on key 0. It withdraws the whole account, and its fee is what is left.
#[derive(Clone, Debug)]
pub struct Paid {
    pub inputs: Vec<usize>,
    pub change: Vec<Coin>,
}

/// Makes the payment, or `None`. It spends the 250 largest ADA-only UTxOs, the
/// token UTxOs that it needs (most of the kind first) and those with ADA to
/// spare while there is room.
///
/// With `ask`, a total and weights, it first gives `outs` their coins: the
/// total, or as much as leaves [`RESERVE`].
pub fn pay(
    ids: &[AssetId],
    utxos: &[Coin],
    account: u64,
    outs: &mut [Out],
    ask: Option<(f64, &[f64])>,
) -> Option<Paid> {
    let holds_tokens = |i: &usize| !utxos[*i].assets.is_empty();
    let (with_tokens, mut inputs): (Vec<usize>, Vec<usize>) =
        (0..utxos.len()).partition(holds_tokens);
    inputs.sort_by_key(|i| (std::cmp::Reverse(utxos[*i].coin), *i));
    inputs.truncate(250);

    let mut spent = vec![false; utxos.len()];
    let mut left: BTreeMap<usize, u64> = BTreeMap::new();
    let mut spend = |i: usize, inputs: &mut Vec<usize>, left: &mut BTreeMap<usize, u64>| {
        if !std::mem::replace(&mut spent[i], true) {
            inputs.push(i);
            for (k, n) in &utxos[i].assets {
                *left.entry(*k).or_default() += n;
            }
        }
    };
    let want = add_up(outs.iter().map(|o| &o.assets));
    let has = |left: &BTreeMap<usize, u64>, k| left.get(&k).copied().unwrap_or(0);
    for (k, n) in &want {
        let holders = with_tokens.iter().map(|i| (utxos[*i].holds(*k), *i));
        let mut holders: Vec<(u64, usize)> = holders.filter(|h| h.0 > 0).collect();
        holders.sort_by_key(|(n, i)| (std::cmp::Reverse(*n), *i));
        for (_, i) in holders {
            if has(&left, *k) >= *n {
                break;
            }
            spend(i, &mut inputs, &mut left);
        }
        if has(&left, *k) < *n {
            return None;
        }
    }
    let in_hand: Held = left.iter().map(|(k, n)| (*k, *n)).collect();
    let mut room = 11_000
        - 36 * inputs.len() as i64
        - 60 * outs.len() as i64
        - 1
        - assets_size(ids, &in_hand) as i64;
    let spare = |i: &usize| utxos[*i].coin - utxos[*i].least;
    let mut others: Vec<usize> = with_tokens.into_iter().filter(|i| !spent[*i]).collect();
    others.retain(|i| spare(i) >= 300_000);
    others.sort_by_key(|i| (std::cmp::Reverse(spare(i)), *i));
    for i in others {
        room -= 100 + 1 + utxos[i].size as i64;
        if room < 0 {
            break;
        }
        inputs.push(i);
        for (k, n) in &utxos[i].assets {
            *left.entry(*k).or_default() += n;
        }
    }
    if inputs.is_empty() {
        return None;
    }

    for (k, n) in &want {
        *left.get_mut(k).expect("spent above") -= n;
    }
    let rest = left.into_iter().filter(|a| a.1 > 0).collect();
    let groups = pack(ids, rest).into_iter();
    let mut change: Vec<Coin> = groups.map(|g| Coin::new(ids, 0, 0, g)).collect();

    let coins = inputs.iter().map(|i| utxos[*i].coin).sum::<u64>() + account;
    let mut have = coins as i128 - change.iter().map(|c| c.coin as i128).sum::<i128>();
    // The lengths of everything but the payment. What ADA is left is at most
    // `have`; inputs have indexes below 24 here.
    let mut shape = model::Shape {
        inputs: inputs.len(),
        input_bytes: 36 * inputs.len(),
        fee: SOME_FEE,
        withdraw: account,
        ..Default::default()
    };
    let mut keys = [false; 256];
    inputs
        .iter()
        .for_each(|i| keys[utxos[*i].key as usize] = true);
    shape.keys = keys.iter().filter(|k| **k).count();
    let output = |coin: u64, size: usize| model::output_size(57, uint_len(coin) + size);
    change
        .iter()
        .for_each(|c| shape.output(output(c.coin, c.size)));
    let at_most = have.max(0) as u64;
    shape.output(output(at_most, 0));
    let sizes: Vec<usize> = outs.iter().map(|o| assets_size(ids, &o.assets)).collect();
    if let Some((total, weights)) = ask {
        let base = outs.iter().zip(&sizes);
        let base: Vec<u64> = base
            .map(|(o, size)| model::min_coin(o.address(), *size))
            .collect();
        let size = with_payment(shape, outs, &sizes, |_| at_most);
        let taken = RESERVE + model::min_fee(size) + base.iter().sum::<u64>();
        let most = have - taken as i128;
        if most < 0 {
            return None;
        }
        let extra = weights.iter().zip(&base);
        let mut extra: Vec<i128> = extra
            .map(|(w, b)| ((total * w) as i128 - *b as i128).max(0))
            .collect();
        let all: i128 = extra.iter().sum();
        if all > most {
            extra.iter_mut().for_each(|x| *x = *x * most / all);
        }
        for ((o, b), x) in outs.iter_mut().zip(base).zip(extra) {
            o.coin = b + x as u64;
        }
    }
    let size = with_payment(shape, outs, &sizes, |o| o.coin);
    have -= outs.iter().map(|o| o.coin as i128).sum::<i128>();
    let ada = have - model::min_fee(size) as i128;
    if size > model::MAX_TX_SIZE || ada < model::min_coin(model::BASE_ADDRESS, 0) as i128 {
        return None;
    }
    change.push(Coin::new(ids, 0, ada as u64, vec![]));
    Some(Paid { inputs, change })
}

/// The length of the transaction with the payment's outputs added: `sizes` are
/// those of their assets.
fn with_payment(
    mut shape: model::Shape,
    outs: &[Out],
    sizes: &[usize],
    coin: impl Fn(&Out) -> u64,
) -> usize {
    for (o, size) in outs.iter().zip(sizes) {
        shape.output(model::output_size(o.address(), uint_len(coin(o)) + size));
    }
    shape.size()
}

/// The sum of each kind, in the order in which they first come.
pub fn add_up<'a>(all: impl Iterator<Item = &'a Held>) -> Held {
    let mut total: Held = vec![];
    for (k, n) in all.flatten() {
        match total.iter_mut().find(|t| t.0 == *k) {
            Some(t) => t.1 += n,
            None => total.push((*k, *n)),
        }
    }
    total
}
