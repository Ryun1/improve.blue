//! Which kinds of token will be sent, how often, and what it costs to keep several in one UTxO.

use super::BYTE;
use crate::math::exp;
use crate::traffic::KIND_REPEAT;
use std::collections::BTreeMap;
use wallet::ledger::uint_len;
use wallet::{AssetId, Assets};

/// How many payments' worth of evidence the first guess at the token rate counts for, and that
/// guess: kinds asked for per payment. Most wallets send tokens about this often.
const PRIOR_PAYMENTS: f64 = 10.0;
const PRIOR_RATE: f64 = 0.33;
/// How many sent kinds' worth of evidence the shares of [`KIND_REPEAT`] count for, against the
/// wallet's own counts.
const PRIOR_KINDS: f64 = 10.0;
/// How often a payment takes a kind from every UTxO that has it, not from one of them.
const TAKES_ALL: f64 = 0.35;
/// Bytes that one more token output costs over its life.
const ONE_MORE_OUTPUT: f64 = 70.0;
/// Bytes of a policy and of the head of its list of names.
const POLICY: usize = 30 + 1;
/// Entries of [`KIND_REPEAT`] that stand for one kind each.
const PLACES: usize = KIND_REPEAT.len() - 1;

/// A kind of token by its number in [`Kinds`], which is quicker to compare than its name.
pub type Kind = usize;

struct KindInfo {
    id: AssetId,
    policy: usize,
    /// Its place in the ledger's order, among the kinds seen so far.
    place: usize,
    /// How many payments asked for it, and which was the first.
    times_sent: u32,
    first_sent: u32,
}

/// Every kind that the wallet has held or was asked for.
#[derive(Default)]
pub struct Kinds {
    all: Vec<KindInfo>,
    /// Those that a payment asked for, in no order, and how many times payments did.
    known: Vec<Kind>,
    asked: u32,
    /// The number of each kind and of each policy.
    numbers: BTreeMap<AssetId, Kind>,
    policies: BTreeMap<[u8; 28], usize>,
    /// How often a payment asks for each kind.
    rate: Vec<f64>,
    /// How many UTxOs have each kind.
    holders: Vec<u32>,
}

/// An amount of a kind.
#[derive(Clone, Copy)]
pub struct Token {
    pub kind: Kind,
    pub quantity: u64,
    /// Length of its name and the quantity.
    pub bytes: usize,
}

/// Tokens that share a UTxO, or will. Their order does not matter here.
pub struct Bundle {
    pub tokens: Vec<Token>,
    policies: usize,
    /// What the tokens add to the length of an output.
    pub bytes: usize,
}

impl Kinds {
    /// The same tokens by the numbers of their kinds.
    pub fn numbered(&mut self, assets: &Assets) -> Vec<Token> {
        let number = |(id, quantity): &(AssetId, u64)| {
            let next = self.all.len();
            let kind = *self.numbers.entry(*id).or_insert(next);
            if kind == next {
                let next = self.policies.len();
                self.all.push(KindInfo {
                    id: *id,
                    policy: *self.policies.entry(id.policy).or_insert(next),
                    place: 0,
                    times_sent: 0,
                    first_sent: 0,
                });
            }
            self.token(kind, *quantity)
        };
        assets.iter().map(number).collect()
    }

    pub fn token(&self, kind: Kind, quantity: u64) -> Token {
        let name = self.all[kind].id.name.as_bytes().len();
        Token {
            kind,
            quantity,
            bytes: uint_len(name as u64) + name + uint_len(quantity),
        }
    }

    pub fn count(&self) -> usize {
        self.all.len()
    }

    /// The kinds that are sent most first; the ledger's order decides between equals.
    pub fn sort_by_rate(&self, tokens: &mut [Token]) {
        tokens.sort_unstable_by(|a, b| {
            let by_rate = self.rate[b.kind].total_cmp(&self.rate[a.kind]);
            by_rate.then_with(|| self.all[a.kind].place.cmp(&self.all[b.kind].place))
        });
    }

    /// As an output of a transaction has them.
    pub fn assets(&self, bundle: &Bundle) -> Assets {
        let tokens = bundle.tokens.iter();
        let mut assets: Assets = tokens.map(|t| (self.all[t.kind].id, t.quantity)).collect();
        assets.sort_unstable_by_key(|a| a.0);
        assets
    }

    pub fn bundle(&self, tokens: Vec<Token>) -> Bundle {
        // The head of a policy's list of names is a byte longer from this many on.
        const MANY: u8 = 24;
        // Of each policy. No need to count beyond that: there may be thousands, and small is quick.
        let mut names = vec![0u8; self.policies.len()];
        let (mut policies, mut bytes) = (0, 0);
        for token in &tokens {
            let names = &mut names[self.all[token.kind].policy];
            *names = names.saturating_add(1);
            bytes += token.bytes;
            if *names == 1 {
                policies += 1;
                bytes += POLICY;
            } else if *names == MANY {
                bytes += 1;
            }
        }
        Bundle {
            tokens,
            policies,
            bytes: 1 + uint_len(policies as u64) + bytes,
        }
    }

    /// The same in as many bundles as it takes for none to have more than `most` bytes. Kinds of the
    /// same policy stay together where they can.
    pub fn bundles(&self, tokens: &[Token], most: usize) -> Vec<Bundle> {
        let mut all = self.bundle(tokens.to_vec());
        if all.bytes <= most {
            return vec![all];
        }
        all.tokens.sort_unstable_by_key(|t| self.all[t.kind].place);
        // Heads are taken to be as long as they can be.
        const LIST: usize = 1 + 3;
        let mut parts: Vec<Vec<Token>> = vec![];
        let mut bytes = most;
        for token in all.tokens {
            let policy = |t: &Token| self.all[t.kind].policy;
            let last = parts.last().and_then(|part| part.last());
            let known = last.is_some_and(|last| policy(last) == policy(&token));
            bytes += token.bytes + if known { 0 } else { POLICY + 1 };
            if bytes > most {
                parts.push(vec![]);
                bytes = LIST + POLICY + 1 + token.bytes;
            }
            parts.last_mut().expect("one was just made").push(token);
        }
        parts.into_iter().map(|part| self.bundle(part)).collect()
    }

    /// Learns from payment number `now`, which asks for the kinds `sent`, and works out all rates.
    /// `holders`: how many UTxOs have each kind. `to_come`: payments still expected.
    ///
    /// The kinds sent before, in order of how often, get the shares of [`KIND_REPEAT`], mixed with
    /// this wallet's own counts. The rest is shared evenly by the kinds never sent. Fewer of those
    /// appear as time goes on, and only so many that the shares of the kinds before them leave room.
    pub fn learn(&mut self, now: u32, sent: &[Token], holders: Vec<u32>, to_come: usize) {
        // Only a new kind changes places.
        if self.rate.len() < self.all.len() {
            for (place, kind) in self.numbers.values().enumerate() {
                self.all[*kind].place = place;
            }
        }
        for token in sent {
            let info = &mut self.all[token.kind];
            if info.times_sent == 0 {
                info.first_sent = now;
                self.known.push(token.kind);
            }
            info.times_sent += 1;
            self.asked += 1;
        }
        let all = &self.all;
        self.known.sort_by_key(|k| {
            let info = &all[*k];
            (
                std::cmp::Reverse(info.times_sent),
                info.first_sent,
                info.place,
            )
        });
        let known = &self.known;
        let asked = self.asked as f64;
        let per_payment = (asked + PRIOR_RATE * PRIOR_PAYMENTS) / (now as f64 + PRIOR_PAYMENTS);

        let new_kinds = new_kinds(known.len(), per_payment, to_come);
        let held = holders.iter().filter(|n| **n > 0).count();
        let known_held = known.iter().filter(|k| holders[**k] > 0).count();
        let each = new_kinds / (held - known_held).max(1) as f64;
        self.rate.clear();
        self.rate.resize(all.len(), each);
        for (i, kind) in known.iter().enumerate() {
            let share = match KIND_REPEAT.get(i) {
                Some(share) if i < PLACES => *share,
                _ => KIND_REPEAT[PLACES] / 10.0,
            };
            let count = all[*kind].times_sent as f64 + PRIOR_KINDS * share;
            self.rate[*kind] = per_payment * count / (asked + PRIOR_KINDS);
        }
        self.holders = holders;
    }

    /// Lovelace that it is expected to cost to have these tokens in one UTxO, over `payments`.
    /// `is_new`: this UTxO will be made, besides those that have the kinds now.
    ///
    /// When the first of them is sent, all the others are written out again. After that they either
    /// stay together and are written out each time, or are cut into groups of the best size, at the
    /// price of [`ONE_MORE_OUTPUT`] for each.
    pub fn waiting_cost(&self, bundle: &Bundle, is_new: bool, payments: f64) -> f64 {
        let count = bundle.tokens.len();
        if count < 2 {
            return 0.0;
        }
        // How often a payment opens this UTxO because of each kind.
        let opens = |token: &Token| {
            let holders = self.holders[token.kind] as f64 + if is_new { 1.0 } else { 0.0 };
            self.rate[token.kind] * (TAKES_ALL + (1.0 - TAKES_ALL) / holders)
        };
        let policies = (POLICY * bundle.policies) as f64;
        // Sums over the tokens: how often they are sent, squared, and the bytes sent with them.
        let (mut rate, mut squares, mut bytes, mut bytes_sent) = (0.0, 0.0, 0.0, 0.0);
        for token in &bundle.tokens {
            let r = opens(token);
            let b = token.bytes as f64;
            rate += r;
            squares += r * r;
            bytes += b;
            bytes_sent += r * b;
        }
        if rate <= 0.0 {
            return 0.0;
        }
        bytes += policies;
        let first = bytes_sent / rate + policies / count as f64;
        let opened = 1.0 - exp(-rate * payments);
        // Payments left once it has been opened.
        let left = payments - opened / rate;
        // How many of the others are sent in those.
        let mut again = 0.0;
        let mut the_first_again = 0.0;
        // Neighbours are often as likely to be sent as each other.
        let (mut last, mut sent) = (0.0, 0.0);
        for token in &bundle.tokens {
            let r = opens(token);
            if r != last {
                last = r;
                sent = 1.0 - exp(-r * left);
            }
            again += sent;
            the_first_again += sent * r;
        }
        again -= the_first_again / rate;

        let rest = bytes - first;
        let others = (count - 1) as f64;
        let mut after = ONE_MORE_OUTPUT.min(squares / rate * left * rest);
        if others > 1.0 && again > 0.0 {
            let each = rest / others;
            let best = (others * ONE_MORE_OUTPUT / (again * each)).sqrt();
            let group = best.max(1.0).min(others);
            after += (others / group - 1.0) * ONE_MORE_OUTPUT + again * (group - 1.0) * each;
        }
        opened * BYTE * (rest + after)
    }
}

/// How many kinds that were never sent before a payment asks for, on average, if `known` were.
fn new_kinds(known: usize, per_payment: f64, to_come: usize) -> f64 {
    // The share of token payments that go to none of the first i kinds.
    let mut others = [1.0; PLACES + 1];
    for i in 0..PLACES {
        others[i + 1] = others[i] - KIND_REPEAT[i];
    }
    let asks = (per_payment * to_come as f64 + 0.5) as usize;
    if asks == 0 {
        let taken: f64 = KIND_REPEAT[..PLACES].iter().take(known).sum();
        return per_payment * (1.0 - taken).max(0.02);
    }
    let last = PLACES - 1;
    let mut kinds = known as f64;
    for _ in 0..asks {
        kinds += if kinds < last as f64 {
            let i = kinds as usize;
            others[i] + (kinds - i as f64) * (others[i + 1] - others[i])
        } else {
            others[last]
        };
    }
    (kinds - known as f64) / to_come as f64
}
