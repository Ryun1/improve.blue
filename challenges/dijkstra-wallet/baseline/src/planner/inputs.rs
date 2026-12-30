//! Which UTxOs a transaction may spend. Far fewer sets than there are, chosen so that the best one,
//! or one close to it, is among them.
//!
//! A set is a list of places in [`Wallet::utxos`], in ascending order.

use super::kinds::{Kind, Token};
use super::wallet_now::{Wallet, FREED};
use super::{ADA, BYTE};
use std::collections::BTreeSet;

pub type Set = Vec<usize>;

/// Sets that hold the tokens to send, at most.
const COVERS: usize = 5;
/// Of the UTxOs that have enough of a kind alone, how many are tried.
const ENOUGH_ALONE: usize = 2;
/// Inputs of a set. A transaction has room for a few more.
pub const MOST_INPUTS: usize = 400;

fn with(set: &[usize], more: impl IntoIterator<Item = usize>) -> Set {
    let mut all = set.to_vec();
    all.extend(more);
    all.sort_unstable();
    all
}

/// A UTxO, and how much it has of a kind.
type Holder = (usize, u64);

impl Wallet<'_> {
    /// Every set worth looking at first: those that hold the tokens to send, each with ADA from
    /// different places.
    pub fn input_sets(&self) -> Vec<Set> {
        let covers = self.covers();
        covers.iter().flat_map(|c| self.with_ada(c)).collect()
    }

    /// Sets of UTxOs that hold the tokens to send. One empty set if there are none to send.
    fn covers(&self) -> Vec<Set> {
        let mut covers = vec![vec![]];
        for Token { kind, quantity, .. } in &self.needed {
            let holders = self.holders(*kind);
            let mut next = vec![];
            for cover in covers {
                let (chosen, others): (Vec<_>, Vec<_>) =
                    holders.iter().partition(|(i, _)| cover.contains(i));
                let has: u64 = chosen.iter().map(|(_, n)| n).sum();
                if has >= *quantity {
                    next.push(cover);
                    continue;
                }
                let short = quantity - has;
                for more in self.enough_of(others, short) {
                    next.push(with(&cover, more));
                }
            }
            // Each once, at its last place in the list.
            let mut seen = BTreeSet::new();
            next.reverse();
            next.retain(|set| seen.insert(set.clone()));
            next.reverse();
            next.truncate(COVERS);
            covers = next;
        }
        covers
    }

    /// The UTxOs that have this kind, and how much of it.
    fn holders(&self, kind: Kind) -> Vec<Holder> {
        let mut holders = vec![];
        for i in 0..self.utxos.len() {
            let tokens = self.utxos[i].bundle.map_or(&[][..], |b| &b.tokens);
            if let Some(token) = tokens.iter().find(|t| t.kind == kind) {
                holders.push((i, token.quantity));
            }
        }
        holders
    }

    /// Ways to gather `short` of a kind from these UTxOs, each given with how much it has.
    fn enough_of(&self, holders: Vec<Holder>, short: u64) -> Vec<Set> {
        if holders.iter().map(|(_, n)| n).sum::<u64>() < short {
            return vec![];
        }
        let rewriting = |i: usize| self.utxos[i].spare.rewriting;
        // One that is enough: best if it is short, and if it would cost much to keep.
        let mut alone: Vec<usize> = vec![];
        alone.extend(holders.iter().filter(|h| h.1 >= short).map(|h| h.0));
        let price = |i: usize| rewriting(i) - self.waiting_cost(i);
        alone.sort_by(|a, b| price(*a).total_cmp(&price(*b)));
        let mut ways: Vec<Set> = alone.iter().take(ENOUGH_ALONE).map(|i| vec![*i]).collect();

        // Several: those with most of it, the shortest, and those with most for their length.
        let orders: [&dyn Fn(&Holder) -> f64; 3] = [
            &|(_, n)| -(*n as f64),
            &|(i, _)| rewriting(*i),
            &|(i, n)| rewriting(*i) / *n as f64,
        ];
        for order in orders {
            let mut sorted = holders.clone();
            sorted.sort_by(|a, b| order(a).total_cmp(&order(b)));
            let mut has = 0;
            sorted.retain(|(_, n)| {
                let take = has < short;
                has += if take { *n } else { 0 };
                take
            });
            // The last ones may have made earlier ones needless.
            sorted.retain(|(_, n)| {
                let needless = has - n >= short;
                has -= if needless { *n } else { 0 };
                !needless
            });
            ways.push(sorted.iter().map(|(i, _)| *i).collect());
        }
        ways.push(holders.iter().map(|(i, _)| *i).collect());
        ways
    }

    /// `cover` with ADA for the payment from different places.
    fn with_ada(&self, cover: &Set) -> Vec<Set> {
        let coin = |i: &usize| self.utxos[*i].coin;
        let spare = |i: &usize| self.utxos[*i].spare.coin;
        let in_cover: BTreeSet<u8> = cover.iter().map(|i| self.utxos[*i].key).collect();
        let signs = |i: &&usize| in_cover.contains(&self.utxos[**i].key);
        // The payment, its fee and the minimum of a change output.
        let short = (self.sends + ADA + 300_000) as f64 - cover.iter().map(spare).sum::<f64>();
        let held: i64 = self.ada.iter().map(coin).sum();
        let account = self.account();

        let mut sets = vec![];
        if !cover.is_empty() {
            sets.push(cover.clone());
        }

        // One ADA-only UTxO: the smallest that are enough, the largest, the middle one, the smallest
        // of all (the account may pay the rest), and two on keys that sign anyway.
        let ada = &self.ada;
        let enough = ada.partition_point(|i| (coin(i) as f64) < short);
        let (small, large) = ada.split_at(enough);
        let one = large.iter().take(3);
        let one = one.chain(ada.last()).chain(large.get(large.len() / 2));
        let one = one.chain(ada.iter().take(2)).chain(small.last());
        let one = one.chain(large.iter().filter(signs).take(2));
        let one = one.chain(small.iter().filter(signs).take(2));
        sets.extend(one.map(|i| with(cover, [*i])));

        // Several: the largest first, small ones from either end, and those of one key.
        if large.is_empty() || ada.len() > 8 {
            let mut several = |order: &mut dyn Iterator<Item = &usize>| {
                let mut chosen = vec![];
                let mut has = 0.0;
                for i in order.take(MOST_INPUTS.saturating_sub(cover.len())) {
                    if has >= short {
                        break;
                    }
                    has += coin(i) as f64;
                    chosen.push(*i);
                }
                if !chosen.is_empty() && (has >= short || account > 0) {
                    sets.push(with(cover, chosen));
                }
            };
            several(&mut ada.iter().rev());
            several(&mut small.iter());
            several(&mut small.iter().rev());
            if self.on_key.len() > 1 {
                for key in 0..self.on_key.len() {
                    several(
                        &mut ada
                            .iter()
                            .rev()
                            .filter(|i| self.utxos[**i].key as usize == key),
                    );
                }
            }
        }

        // One UTxO with tokens, for its ADA: the shortest that are enough, or with the account.
        let has_tokens = |i: &usize| self.utxos[*i].bundle.is_some() && !cover.contains(i);
        let others = || (0..self.utxos.len()).filter(has_tokens);
        let enough = self.two_shortest(others().filter(|i| spare(i) >= short));
        sets.extend(enough.iter().map(|i| with(cover, [*i])));
        if account > 0 {
            let shortest = self.two_shortest(others());
            sets.extend(shortest.iter().map(|i| with(cover, [*i])));
        }

        // Nearly everything: all ADA-only ones, then tokens until there is enough. First those with
        // most spare ADA; then those that free most for each byte, as far as there is room.
        if ((held + account) as f64) < short {
            let mut has = (held + account) as f64;
            let mut others: Vec<usize> = others().collect();
            others.sort_by(|a, b| spare(b).total_cmp(&spare(a)));
            let mut set = with(cover, ada.iter().copied());
            for i in &others {
                if has >= short {
                    break;
                }
                has += spare(i);
                set.push(*i);
            }
            set.sort_unstable();
            sets.push(set);

            let bytes = |i: &usize| 36.0 + self.utxos[*i].spare.rewriting / BYTE;
            let yields = |i: &usize| (spare(i) + FREED) / bytes(i);
            others.sort_unstable();
            others.sort_by(|a, b| yields(b).total_cmp(&yields(a)));
            let mut has = (held + account) as f64;
            let mut set = with(cover, ada.iter().copied());
            let mut size = 36.0 * set.len() as f64;
            let mut joins = !cover.is_empty();
            for i in &others {
                if has >= short || size + bytes(i) > 15_000.0 {
                    break;
                }
                size += bytes(i);
                has += spare(i) + if joins { FREED } else { 0.0 };
                joins = true;
                set.push(*i);
            }
            set.sort_unstable();
            sets.push(set);
        }
        sets
    }

    /// Of these UTxOs with tokens, the two whose tokens take the fewest bytes.
    fn two_shortest(&self, of: impl Iterator<Item = usize>) -> Vec<usize> {
        let bytes = |i: usize| self.utxos[i].spare.rewriting;
        let mut two: Vec<usize> = vec![];
        for i in of {
            let place = two.partition_point(|other| bytes(*other) <= bytes(i));
            if place < 2 {
                two.insert(place, i);
                two.truncate(2);
            }
        }
        two
    }

    /// Sets close to a good one: with small ADA-only UTxOs of the same keys, which cost no signature
    /// now and would cost one later, or without one of its UTxOs.
    pub fn near(&self, set: &Set) -> Vec<Set> {
        let keys: BTreeSet<u8> = set.iter().map(|i| self.utxos[*i].key).collect();
        let mut small = self.ada.clone();
        small.retain(|i| keys.contains(&self.utxos[*i].key) && set.binary_search(i).is_err());
        let mut sets = vec![];
        for count in [1, 3, 10, 30, 100] {
            if count / 3 < small.len() && set.len() + count <= MOST_INPUTS {
                sets.push(with(set, small.iter().take(count).copied()));
            }
        }
        if (2..8).contains(&set.len()) {
            for i in 0..set.len() {
                let mut fewer = set.clone();
                fewer.remove(i);
                sets.push(fewer);
            }
        }
        sets
    }
}
