//! Which tokens a wallet gets and sends. It is the generator that remembers all
//! this; the wallet sees only what it holds and what it is asked to send.

use super::books::{add_up, Held};
use super::stream::{steer, sum, Stream};
use super::traffic::Traffic;
use crate::game::Class;
use crate::model::{bytes_len, MAX_VALUE_SIZE};
use std::collections::BTreeMap;
use wallet::{AssetId, AssetName};

/// The first kinds a wallet gets always move, so that wallets with few tokens
/// send some.
const SURE: u64 = 3;

/// What the wallet has had to do with a kind of token.
#[derive(Clone, Debug, Default)]
struct Kind {
    /// About how much of it comes at once; 0 if it is one of a kind.
    typical: f64,
    /// Whether the wallet ever sends it.
    moves: bool,
    /// Whether the wallet ever got any.
    known: bool,
    /// How much it holds, by the books.
    held: u64,
    /// In how many payments it was sent, as a part of each if others were too.
    used: f64,
    /// Whether it is in `Tokens::place`.
    placed: bool,
}

/// The kinds a wallet has had, by number.
pub struct Tokens<'a> {
    traffic: &'a Traffic,
    moving: f64,
    names: Stream,
    pub ids: Vec<AssetId>,
    by_id: BTreeMap<AssetId, usize>,
    kinds: Vec<Kind>,
    /// Kinds that were sent, in order of rank: `kind_repeat` says how often a
    /// payment uses the first, the second, and so on.
    place: Vec<usize>,
    /// Payments with tokens.
    payments: u64,
    /// Kinds sent of which there was more than one, and how often all went.
    sent: u64,
    whole: u64,
    /// How many kinds it started with.
    start: u64,
}

impl<'a> Tokens<'a> {
    pub fn new(traffic: &'a Traffic, class: Class, names: Stream) -> Tokens<'a> {
        Tokens {
            traffic,
            moving: traffic.of(class).kinds_moving,
            names,
            ids: vec![],
            by_id: BTreeMap::new(),
            kinds: vec![],
            place: vec![],
            payments: 0,
            sent: 0,
            whole: 0,
            start: 0,
        }
    }

    /// To be called once the starting wallet is made.
    pub fn started(&mut self) {
        let known = self.kinds.iter().filter(|k| k.known).count() as u64;
        self.start = known.max(SURE);
    }

    /// How many kinds there have been.
    pub fn count(&self) -> u64 {
        self.kinds.len() as u64
    }

    pub fn held(&self) -> Vec<u64> {
        self.kinds.iter().map(|k| k.held).collect()
    }

    fn new_kind(&mut self, r: &mut Stream, policy: Option<[u8; 28]>) -> usize {
        let single = r.unit() < 0.5;
        let policy = policy.unwrap_or_else(|| {
            let bytes = self.names.bytes(28);
            bytes.try_into().expect("28 bytes")
        });
        let (least, most) = if single { (4, 24) } else { (3, 12) };
        let len = self.names.between(least, most) as usize;
        let name = AssetName::new(&self.names.bytes(len)).expect("a short name");
        let id = AssetId { policy, name };
        let moves = r.unit() < self.moving || self.count() < SURE;
        let typical = if single {
            0.0
        } else {
            libm::pow(10.0, r.uniform(2.0, 11.0))
        };
        // The same name may be drawn twice, if hardly ever.
        let next = self.kinds.len();
        let at = *self.by_id.entry(id).or_insert(next);
        if at == next {
            self.ids.push(id);
            self.kinds.push(Kind::default());
        }
        self.kinds[at].typical = typical;
        self.kinds[at].moves |= moves;
        at
    }

    /// How likely each place is to be used by the next payment with tokens.
    fn weights(&self, places: impl Iterator<Item = usize>) -> Vec<f64> {
        let repeat = &self.traffic.kind_repeat;
        let last = repeat.len() - 1;
        // The last number is shared by all later places.
        let later = repeat[last] / self.place.len().saturating_sub(last).max(1) as f64;
        let weight = |i: usize| {
            let target = if i < last { repeat[i] } else { later };
            let used = self.place.get(i).map_or(0.0, |k| self.kinds[*k].used);
            steer(target, self.payments, used)
        };
        places.map(weight).collect()
    }

    /// A kind that the wallet has had, to arrive again. One that is one of a
    /// kind cannot while it is here.
    fn known_kind(&self, r: &mut Stream) -> Option<usize> {
        let can_come = |k: &usize| self.kinds[*k].typical > 0.0 || self.kinds[*k].held == 0;
        if !self.place.is_empty() && r.unit() < 0.9 {
            let all = 0..self.place.len();
            let gone = |i: &usize| self.kinds[self.place[*i]].held == 0;
            let mut places: Vec<usize> = all.clone().filter(gone).collect();
            if places.is_empty() {
                places = all.collect();
            }
            let repeat = &self.traffic.kind_repeat;
            let weight = |i: &usize| repeat[(*i).min(repeat.len() - 1)];
            let i = if sum(places.iter().map(weight)) != 0.0 {
                r.weighted(places.iter().map(weight))
            } else {
                0
            };
            let k = self.place[places[i]];
            if can_come(&k) {
                return Some(k);
            }
        }
        let again: Vec<usize> = (0..self.kinds.len()).filter(can_come).collect();
        (!again.is_empty()).then(|| *r.choice(&again))
    }

    /// The assets of one UTxO from outside. `fresh` is the chance that a policy
    /// is new.
    pub fn bundle(&mut self, r: &mut Stream, kinds: u64, policies: u64, fresh: f64) -> Held {
        let policies = policies.max(1).min(kinds);
        let mut assets: Held = vec![];
        let mut used: Vec<[u8; 28]> = vec![];
        let mut size = 40;
        for i in 0..kinds {
            let more = i >= policies;
            let known = if r.unit() < if more { fresh / 0.3 } else { fresh } {
                None
            } else {
                self.known_kind(r)
            };
            let k = match known {
                Some(k) if assets.iter().all(|a| a.0 != k) => k,
                _ => {
                    let policy = more.then(|| *r.choice(&used));
                    self.new_kind(r, policy)
                }
            };
            let quantity = (self.kinds[k].typical * r.lognormal()) as u64;
            let quantity = quantity.max(1);
            let AssetId { policy, name } = self.ids[k];
            size += if used.contains(&policy) { 0 } else { 32 };
            size += bytes_len(name.as_bytes().len()) + 9;
            if !assets.is_empty() && size > MAX_VALUE_SIZE {
                if !self.kinds[k].known {
                    // Made just now, and never to be seen.
                    assert_eq!(k, self.kinds.len() - 1);
                    self.kinds.pop();
                    self.by_id
                        .remove(&self.ids.pop().expect("as many as kinds"));
                }
                break;
            }
            used.push(policy);
            match assets.iter_mut().find(|a| a.0 == k) {
                Some(a) => a.1 += quantity,
                None => assets.push((k, quantity)),
            }
            self.kinds[k].known = true;
            self.kinds[k].held += quantity;
        }
        assets
    }

    /// The chance that an arriving policy is new. It falls with the square of
    /// the kinds held once there are more than at the start, or the wallet's
    /// tokens would pile up without end.
    pub fn fresh(&self) -> f64 {
        let held = self.kinds.iter().filter(|k| k.held > 0).count();
        let part = (self.start as f64 / held.max(1) as f64).min(1.0);
        0.3 * (part * part)
    }

    /// Up to `n` kinds for one output of a payment, and how much of each, out
    /// of `held`. Changes nothing: [`Tokens::send`] does.
    pub fn draw(&self, r: &mut Stream, n: u64, held: &[u64]) -> Held {
        let repeat = self.traffic.kind_repeat.len();
        let mut out = vec![];
        let mut taken: Vec<bool> = held.iter().map(|n| *n == 0).collect();
        for _ in 0..n {
            let weights = self.weights(0..repeat);
            let any = sum(weights.iter().copied());
            let i = if any > 0.0 && r.unit() < any {
                r.weighted(weights.into_iter())
            } else {
                repeat
            };
            let k = match self.place.get(i) {
                Some(k) if !taken[*k] => *k,
                _ => {
                    let new = self.unplaced(&taken);
                    let old = 0..self.place.len();
                    let old: Vec<usize> = old.filter(|j| !taken[self.place[*j]]).collect();
                    if !new.is_empty() && (i >= self.place.len() || old.is_empty()) {
                        *r.choice(&new)
                    } else if !old.is_empty() {
                        let weights = self.weights(old.iter().copied());
                        let j = if sum(weights.iter().copied()) > 0.0 {
                            old[r.weighted(weights.into_iter())]
                        } else {
                            *r.choice(&old)
                        };
                        self.place[j]
                    } else {
                        break;
                    }
                }
            };
            taken[k] = true;
            let all = held[k];
            // The kind in first place is sent again and again, so less at once.
            let half = if self.place.first() == Some(&k) {
                0.5
            } else {
                1.0
            };
            let quantity = if all == 1
                || r.unit()
                    < steer(self.traffic.token_all_many, self.sent, self.whole as f64) * half
            {
                all
            } else {
                r.between(1, all - 1)
            };
            out.push((k, quantity));
        }
        out
    }

    /// Kinds that move and were never sent, those that can be divided if there
    /// are any, in the order that Python gives them: names byte by byte.
    fn unplaced(&self, taken: &[bool]) -> Vec<usize> {
        let new = |k: &usize| self.kinds[*k].moves && !taken[*k] && !self.kinds[*k].placed;
        let mut new: Vec<usize> = (0..self.kinds.len()).filter(new).collect();
        if new.iter().any(|k| self.kinds[*k].typical > 0.0) {
            new.retain(|k| self.kinds[*k].typical > 0.0);
        }
        new.sort_by(|a, b| {
            let order = |k: usize| (&self.ids[k].policy, self.ids[k].name.as_bytes());
            order(*a).cmp(&order(*b))
        });
        new
    }

    /// Enters a payment: its outputs' assets.
    pub fn send<'b>(&mut self, payment: impl Iterator<Item = &'b Held>) {
        let total = add_up(payment);
        for (k, n) in &total {
            if !self.kinds[*k].placed {
                self.kinds[*k].placed = true;
                // Those that can be divided come before those that cannot.
                let single = |k: &usize| self.kinds[*k].typical == 0.0;
                let first = self.place.iter().position(single);
                let at = first.filter(|_| !single(k)).unwrap_or(self.place.len());
                self.place.insert(at, *k);
            }
            let kind = &mut self.kinds[*k];
            kind.used += 1.0 / total.len() as f64;
            self.sent += u64::from(kind.held > 1);
            self.whole += u64::from(kind.held > 1 && *n == kind.held);
            kind.held -= n;
        }
        self.payments += u64::from(!total.is_empty());
    }
}
