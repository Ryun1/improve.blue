// A copy of baseline/src/one_big.rs, which a test holds the same but for these two lines: the judge
// must not depend on baseline/, which contestants' patches are applied to.
//! One big UTxO: the best simple rule that we know, and what scores are measured against.
//!
//! 1. Tokens to send come from the UTxO with the fewest kinds that has enough, else from those with
//!    the most of the kind.
//! 2. ADA comes from the smallest ADA-only UTxO that is enough, best on a key that signs anyway;
//!    else from the account, carried by the smallest UTxO, since every transaction must spend one;
//!    else from the largest UTxOs, the account making up the rest.
//! 3. Spare ADA becomes a UTxO if that would be the largest ADA-only one, else it goes into the
//!    account. If the account pays and no ADA-only UTxO is left, all of the account moves into one.
//! 4. Tokens that come back are cut into several outputs if there is ADA for it, so that sending one
//!    kind later does not write out all the others again. Kinds that were sent before are likely to
//!    be sent again, and get outputs of fewer kinds.
//! 5. If that fails, the payment asks for nearly everything: the UTxOs with the most spare ADA per
//!    byte, as many as fit in a transaction.

use std::collections::{BTreeMap, BTreeSet};
use wallet::ledger::{self, Size, FEE_FIXED, MAX_TX_SIZE, MAX_VALUE_SIZE};
use wallet::{quantity, AssetId, Assets, Change, Output, Settings, Strategy, Tx, Utxo, View};

/// Lovelace. Amounts are signed here, because what is left over may be less than nothing.
pub const ADA: i64 = 1_000_000;
/// The smallest ADA-only UTxO worth making.
const LEAST: i64 = 3 * ADA;
/// Kinds that were sent before are put in outputs of this many.
const TOGETHER: usize = 3;
/// The others in outputs of this many times the square root of the kinds held.
const CUT: f64 = 2.0;
/// Set aside for the fee while UTxOs are chosen.
pub const FEE_GUESS: i64 = 200_000;

pub struct OneBig {
    /// Every kind that was asked for so far.
    sent: BTreeSet<AssetId>,
    kinds: KindsHeld,
}

impl Strategy for OneBig {
    fn new(_: &Settings) -> OneBig {
        OneBig {
            sent: BTreeSet::new(),
            kinds: KindsHeld::default(),
        }
    }

    fn pay(&mut self, view: &View, payment: &[Output]) -> Option<Tx> {
        let assets = payment.iter().flat_map(|o| &o.assets);
        self.sent.extend(assets.map(|(id, _)| *id));
        self.kinds.update(view);
        self.choose(view, payment, false)
            .or_else(|| self.choose(view, payment, true))
    }
}

impl OneBig {
    /// Adds inputs until a transaction works. `all_in`: rule 5 instead of rule 2.
    fn choose(&self, view: &View, payment: &[Output], all_in: bool) -> Option<Tx> {
        let mut inputs = Inputs::with_tokens(view, payment)?;
        let mut rest = inputs.others();
        if all_in {
            best_first(&mut rest, |u| (false, spare_per_byte(u)));
        } else {
            largest_first(&mut rest);
        }
        let few = self.kinds.per_output(CUT);
        let most_inputs = if all_in { 450 } else { 150 };
        let mut look_for_one = !all_in;
        // The least lovelace that token change needs. More inputs do not make it less.
        let mut least = 0;
        loop {
            // Nothing can be built yet: saves looking at all the tokens for each input.
            let hopeless = inputs.over() + (view.account as i64) < least;
            if hopeless && !look_for_one && !rest.is_empty() && inputs.utxos.len() <= most_inputs {
                inputs.add(rest.remove(0));
                continue;
            }

            let tokens = inputs.token_change();
            let (known, unknown): (Assets, Assets) =
                tokens.iter().partition(|(id, _)| self.sent.contains(id));
            let mut cut = outputs(&known, TOGETHER);
            cut.extend(outputs(&unknown, few));
            let together = outputs(&tokens, usize::MAX);
            least = coins(&together);
            let bytes = together.iter().map(|c| ledger::assets_size(&c.assets));
            if 36 * inputs.utxos.len() + bytes.sum::<usize>() > MAX_TX_SIZE {
                // Too long, and more inputs only make it longer.
                return None;
            }
            let plans = affordable(view, inputs.over(), [cut, together]);

            let short = coins(&plans[0]) - inputs.over();
            if look_for_one && short > 0 {
                look_for_one = false;
                if let Some(i) = inputs.one_that_is_enough(&rest, short) {
                    inputs.add(rest.remove(i));
                    continue;
                }
            }
            for change in plans {
                if let Some(tx) = place_ada(&inputs, change) {
                    return Some(tx);
                }
            }
            if rest.is_empty() || inputs.utxos.len() > most_inputs {
                return None;
            }
            inputs.add(rest.remove(0));
        }
    }
}

/// Rule 3: the transaction with these outputs for the tokens, and the spare ADA where it is of most
/// use. `None` if there is not enough ADA, or the transaction is too long.
fn place_ada(inputs: &Inputs, tokens: Vec<Change>) -> Option<Tx> {
    let view = inputs.view;
    let over = inputs.over() - coins(&tokens);
    if inputs.utxos.is_empty() || over + (view.account as i64) < 0 {
        return None;
    }
    let mut with_utxo = tokens.clone();
    with_utxo.push(ada_only(ADA));

    // The largest ADA-only UTxO that stays in the wallet.
    let largest = inputs.ada_only_left().into_iter().max();
    let withdraw = match largest {
        None if over < 0 => view.account as i64,
        _ => 0,
    };
    let spare = over + withdraw;
    if spare >= LEAST && spare > largest.unwrap_or(0) {
        if let Some(tx) = settle(inputs, &with_utxo, withdraw, 0, Rest::LastChange) {
            return Some(tx);
        }
    }
    // Without a UTxO the wallet could not pay again, however much the account holds.
    let none_left = inputs.utxos.len() == view.utxos.len() && view.pending.is_empty();
    if tokens.is_empty() && none_left {
        if let Some(tx) = settle(inputs, &with_utxo, 0, 0, Rest::LastChange) {
            return Some(tx);
        }
    }
    // A deposit costs bytes, which a little ADA is not worth.
    if !tokens.is_empty() && over < LEAST {
        return settle(inputs, &tokens, 0, 0, Rest::LastChange);
    }
    settle(inputs, &tokens, 0, 0, Rest::Account)
        .or_else(|| settle(inputs, &tokens, 0, 0, Rest::LastChange))
}

/// UTxOs chosen to be spent, and the payment they are for.
#[derive(Clone)]
pub struct Inputs<'a> {
    pub view: &'a View,
    pub payment: &'a [Output],
    pub utxos: Vec<&'a Utxo>,
    /// Tokens in the UTxOs that are chosen, and tokens to be sent.
    held: BTreeMap<AssetId, u64>,
    pub needed: BTreeMap<AssetId, u64>,
}

impl<'a> Inputs<'a> {
    /// None chosen yet.
    pub fn new(view: &'a View, payment: &'a [Output]) -> Inputs<'a> {
        let mut needed = BTreeMap::new();
        for (id, n) in payment.iter().flat_map(|o| &o.assets) {
            *needed.entry(*id).or_default() += n;
        }
        Inputs {
            view,
            payment,
            utxos: vec![],
            held: BTreeMap::new(),
            needed,
        }
    }

    /// Rule 1. `None` if the wallet does not have the tokens.
    pub fn with_tokens(view: &'a View, payment: &'a [Output]) -> Option<Inputs<'a>> {
        let mut inputs = Inputs::new(view, payment);
        for (id, needed) in inputs.needed.clone() {
            let short = needed.saturating_sub(inputs.held(&id));
            let mut holders = inputs.others();
            holders.retain(|u| quantity(&u.assets, &id) > 0);
            // Those that are enough count the same, and the fewest kinds decide.
            holders.sort_by_key(|u| {
                let useful = quantity(&u.assets, &id).min(short);
                (std::cmp::Reverse(useful), u.assets.len())
            });
            for utxo in holders {
                if inputs.held(&id) < needed {
                    inputs.add(utxo);
                }
            }
            if inputs.held(&id) < needed {
                return None;
            }
        }
        Some(inputs)
    }

    pub fn add(&mut self, utxo: &'a Utxo) {
        self.utxos.push(utxo);
        for (id, n) in &utxo.assets {
            *self.held.entry(*id).or_default() += n;
        }
    }

    /// How much of a kind is in the UTxOs that are chosen.
    pub fn held(&self, id: &AssetId) -> u64 {
        self.held.get(id).copied().unwrap_or(0)
    }

    /// The UTxOs that are not chosen, oldest first.
    pub fn others(&self) -> Vec<&'a Utxo> {
        let chosen: BTreeSet<u32> = self.utxos.iter().map(|u| u.id).collect();
        let all = self.view.utxos.iter();
        all.filter(|u| !chosen.contains(&u.id)).collect()
    }

    /// Lovelace in the inputs above what the payment and its fee need, about.
    pub fn over(&self) -> i64 {
        let spent: u64 = self.utxos.iter().map(|u| u.coin).sum();
        let paid: u64 = self.payment.iter().map(|o| o.coin).sum();
        spent as i64 - paid as i64 - FEE_GUESS
    }

    /// The tokens that must come back to the wallet.
    pub fn token_change(&self) -> Assets {
        let left = self.held.iter().map(|(id, n)| {
            let sent = self.needed.get(id).copied().unwrap_or(0);
            (*id, n - sent)
        });
        left.filter(|(_, n)| *n > 0).collect()
    }

    /// The coins of the ADA-only UTxOs that the wallet keeps.
    pub fn ada_only_left(&self) -> Vec<i64> {
        let kept = self.others();
        let kept = kept.iter().map(|u| (u.coin, &u.assets));
        let pending = self.view.pending.iter().map(|c| (c.coin, &c.assets));
        let all = kept.chain(pending);
        all.filter(|(_, assets)| assets.is_empty())
            .map(|(coin, _)| coin as i64)
            .collect()
    }

    /// Rule 2: the place in `rest` of one UTxO that gives the lovelace that is `short`, by itself or
    /// with the account.
    pub fn one_that_is_enough(&self, rest: &[&Utxo], short: i64) -> Option<usize> {
        let places = 0..rest.len();
        let signs = self.utxos.first().map(|u| u.key);
        let enough = |i: &usize| rest[*i].assets.is_empty() && rest[*i].coin as i64 >= short;
        let alone = places.clone().filter(enough).min_by_key(|i| {
            let u = rest[*i];
            let one_more_key = signs.is_some_and(|key| key != u.key);
            (one_more_key, u.coin, u.id)
        });
        if alone.is_some() || !self.utxos.is_empty() || (self.view.account as i64) < short {
            return alone;
        }
        places.min_by_key(|i| (rest[*i].assets.len(), rest[*i].coin, rest[*i].id))
    }
}

/// ADA-only UTxOs by their coin, then those with tokens by their coin per byte.
pub fn largest_first(utxos: &mut [&Utxo]) {
    best_first(utxos, |u| match u.assets.is_empty() {
        true => (true, u.coin as f64),
        false => (
            false,
            u.coin as f64 / ledger::value_size(u.coin, &u.assets) as f64,
        ),
    });
}

/// Those that are `true` first, then the largest number first. Works out what each UTxO is worth
/// once, since that means looking at all its tokens.
fn best_first(utxos: &mut [&Utxo], worth: impl Fn(&Utxo) -> (bool, f64)) {
    let mut all: Vec<_> = utxos.iter().map(|u| (worth(u), *u)).collect();
    all.sort_by(|((a, x), _), ((b, y), _)| b.cmp(a).then(y.total_cmp(x)));
    for (place, (_, utxo)) in utxos.iter_mut().zip(all) {
        *place = utxo;
    }
}

/// Lovelace that a UTxO brings above what its tokens need when they come back, for each byte that
/// it and they add to the transaction.
fn spare_per_byte(u: &Utxo) -> f64 {
    if u.assets.is_empty() {
        return u.coin as f64 / 36.0;
    }
    let spare = u.coin as i64 - ledger::min_coin(&u.assets) as i64;
    spare as f64 / (36 + ledger::value_size(0, &u.assets)) as f64
}

/// Which kinds of token the wallet holds. Kept from payment to payment, because some wallets have
/// thousands of tokens: to look at all of them each time took a third of the budget.
#[derive(Default)]
pub struct KindsHeld {
    /// The kinds in each UTxO that has any, by its id.
    utxos: BTreeMap<u32, Vec<AssetId>>,
    /// How many UTxOs have each kind.
    holders: BTreeMap<AssetId, u32>,
}

impl KindsHeld {
    /// Takes note of the UTxOs that are new or gone.
    pub fn update(&mut self, view: &View) {
        let is_there = |id: &u32| view.utxos.binary_search_by_key(id, |u| u.id).is_ok();
        let holders = &mut self.holders;
        self.utxos.retain(|id, kinds| {
            let stays = is_there(id);
            for kind in kinds.iter().filter(|_| !stays) {
                let count = holders.get_mut(kind).expect("counted when it came");
                *count -= 1;
                if *count == 0 {
                    holders.remove(kind);
                }
            }
            stays
        });
        for u in view.utxos.iter().filter(|u| !u.assets.is_empty()) {
            self.utxos.entry(u.id).or_insert_with(|| {
                let kinds: Vec<AssetId> = u.assets.iter().map(|(id, _)| *id).collect();
                kinds
                    .iter()
                    .for_each(|kind| *holders.entry(*kind).or_default() += 1);
                kinds
            });
        }
    }

    /// `factor` times the square root of how many there are, at least 1.
    pub fn per_output(&self, factor: f64) -> usize {
        ((factor * (self.holders.len() as f64).sqrt()) as usize).max(1)
    }
}

/// Outputs for these tokens, with `kinds` of them in each or as many as the ledger allows, and no
/// more ADA than they must have.
pub fn outputs(tokens: &[(AssetId, u64)], kinds: usize) -> Vec<Change> {
    // Bytes of a policy and of the head of its list of names.
    const POLICY: usize = 30;
    let mut groups: Vec<Assets> = vec![];
    // The last group has at most this many bytes: exact lengths take long, and matter only near
    // the limit.
    let mut most = 0;
    for token in tokens {
        let bytes = ledger::assets_size(&[*token]);
        if let Some(group) = groups.last_mut().filter(|g| g.len() < kinds) {
            let same_policy = group.last().is_some_and(|t| t.0.policy == token.0.policy);
            most += bytes - if same_policy { POLICY } else { 0 };
            group.push(*token);
            if most <= MAX_VALUE_SIZE || ledger::value_size(u64::MAX, group) <= MAX_VALUE_SIZE {
                continue;
            }
            group.pop();
        }
        groups.push(vec![*token]);
        most = ledger::uint_len(u64::MAX) + bytes;
    }
    let change = groups.into_iter().map(|assets| Change {
        key: 0,
        coin: ledger::min_coin(&assets),
        assets,
    });
    change.collect()
}

/// Token change cut up, if the inputs and the account have the ADA for it, and all together.
pub fn affordable(view: &View, over: i64, [cut, together]: [Vec<Change>; 2]) -> Vec<Vec<Change>> {
    if over - coins(&cut) + view.account as i64 >= 0 {
        vec![cut, together]
    } else {
        vec![together]
    }
}

/// The lovelace in these outputs.
pub fn coins(change: &[Change]) -> i64 {
    change.iter().map(|c| c.coin as i64).sum()
}

pub fn ada_only(coin: i64) -> Change {
    Change {
        key: 0,
        coin: coin as u64,
        assets: vec![],
    }
}

/// Where lovelace goes that nothing else claims.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Rest {
    Account,
    /// The last change output; the fee if there is none.
    LastChange,
}

/// Balances a transaction to the lovelace. The account pays what is short, besides `withdraw`.
/// `None` if it does not hold that much, or the transaction is too long.
pub fn settle(
    inputs: &Inputs,
    change: &[Change],
    withdraw: i64,
    deposit: i64,
    rest_to: Rest,
) -> Option<Tx> {
    let over = inputs.over() + FEE_GUESS - coins(change) - deposit;
    let mut without_change = Size::of_payment(inputs.payment);
    inputs
        .utxos
        .iter()
        .for_each(|u| without_change.input(u.index));
    let keys: BTreeSet<u8> = inputs.utxos.iter().map(|u| u.key).collect();
    without_change.keys = keys.len();

    // The fee depends on the length, and the length on the amounts and so on the fee: try again
    // with the fee that the last length asked for.
    let mut fee = FEE_FIXED as i64;
    let mut change = change.to_vec();
    let last_coin = change.last().map_or(0, |last| last.coin);
    for _ in 0..12 {
        let withdraw = withdraw.max(fee - over);
        if withdraw > inputs.view.account as i64 {
            return None;
        }
        let rest = over + withdraw - fee;
        let mut deposit = deposit;
        let mut final_fee = fee;
        match (rest_to, change.last_mut()) {
            (Rest::Account, _) => deposit += rest,
            (Rest::LastChange, Some(last)) => last.coin = last_coin + rest as u64,
            (Rest::LastChange, None) => final_fee += rest,
        }
        let mut size = without_change;
        change.iter().for_each(|c| size.change(c.coin, &c.assets));
        size.withdraw = withdraw as u64;
        size.deposit = deposit as u64;
        let bytes = size.bytes(final_fee as u64);
        if bytes > MAX_TX_SIZE {
            return None;
        }
        let needed = ledger::min_fee(bytes) as i64;
        if needed <= final_fee {
            return Some(Tx {
                inputs: inputs.utxos.iter().map(|u| u.id).collect(),
                change,
                fee: final_fee as u64,
                withdraw: withdraw as u64,
                deposit: deposit as u64,
            });
        }
        fee = needed;
    }
    None
}
