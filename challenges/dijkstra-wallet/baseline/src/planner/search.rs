//! Lists transactions for one payment, prices them, and builds the cheapest.

use super::future::{add_ada, Start, Sums, WAYS};
use super::inputs::{Set, MOST_INPUTS};
use super::kinds::{Bundle, Token};
use super::wallet_now::{by_yield, Spare, Wallet, TOKEN_UTXO};
use super::{work, ADA, BYTE, LEAST};
use std::collections::{BTreeMap, BTreeSet};
use std::ops::Range;
use std::rc::Rc;
use wallet::ledger::{
    self, min_coin_for, min_fee, uint_len, Size, FEE_FIXED, MAX_TX_SIZE, MAX_VALUE_SIZE,
};
use wallet::{Change, Tx};

/// What it will cost that another payment key has UTxOs: less than a signature, since something else
/// may need that signature too.
const ONE_KEY: f64 = 0.4 * ledger::WITNESS as f64 * BYTE;
/// Bytes of a withdrawal and its signature, but for the amount.
const WITHDRAWAL: usize = 33 + ledger::WITNESS;

/// How much to search. More is better, but instructions are limited.
pub struct Effort {
    /// Transactions whose next payments are played. The others are judged without.
    played: usize,
    /// How many ways all of those are played in. [`WAYS`] is this times a power of 2.
    few_ways: usize,
    /// How many times the neighbours of the best sets of inputs are looked at.
    rounds: usize,
    /// Kinds that may get an output of their own.
    alone: usize,
}

/// To play 30, all of them in every way, would gain 0.1% for three times the instructions. The second
/// round is worth 0.2%, and the second and third kind alone 0.4%.
pub const FULL: Effort = Effort {
    played: 20,
    few_ways: 16,
    rounds: 2,
    alone: 3,
};
/// For wallets that are so large that all payments with [`FULL`] would take too long. Costs 1% more.
pub const QUICK: Effort = Effort {
    played: 8,
    few_ways: 8,
    rounds: 1,
    alone: 1,
};

/// Transactions that are kept while the search goes on.
const KEPT: usize = 40;
/// Sets of inputs whose neighbours are looked at.
const REFINED: usize = 3;
/// Ways to cut the token change that are kept for each set of inputs.
const CUTS: usize = 4;

/// What happens to the ADA that is left over: the parts add up to 1.
struct Plan {
    /// ADA-only change outputs.
    outputs: &'static [f64],
    /// Into the account.
    deposit: f64,
    /// Into the first output with tokens.
    merge: f64,
}

impl Plan {
    /// What this adds to the length of a transaction, if about `left_over` lovelace are left.
    fn bytes(&self, left_over: f64) -> usize {
        let coin = |part: f64| uint_len((left_over * part) as u64);
        let mut bytes = self.outputs.iter().map(|o| 60 + coin(*o)).sum();
        if self.deposit > 0.0 {
            bytes += 34 + coin(self.deposit);
        }
        if self.merge > 0.0 {
            // The minimum of the output had 5 already.
            bytes += coin(self.merge).max(5) - 5;
        }
        bytes
    }
}

const fn plan(outputs: &'static [f64], deposit: f64, merge: f64) -> Plan {
    Plan {
        outputs,
        deposit,
        merge,
    }
}

const PLANS: [Plan; 6] = [
    plan(&[1.0], 0.0, 0.0),
    plan(&[0.5, 0.5], 0.0, 0.0),
    plan(&[0.75, 0.25], 0.0, 0.0),
    plan(&[0.9, 0.1], 0.0, 0.0),
    plan(&[0.3333333, 0.3333333, 0.3333334], 0.0, 0.0),
    plan(&[0.2, 0.2, 0.2, 0.2, 0.2], 0.0, 0.0),
];
/// Only if nothing is withdrawn.
const DEPOSITS: [Plan; 6] = [
    plan(&[], 1.0, 0.0),
    plan(&[0.5], 0.5, 0.0),
    plan(&[0.25], 0.75, 0.0),
    plan(&[0.1], 0.9, 0.0),
    plan(&[0.75], 0.25, 0.0),
    plan(&[0.33, 0.33], 0.34, 0.0),
];
/// Only if there is an output with tokens.
const MERGES: [Plan; 2] = [plan(&[], 0.0, 1.0), plan(&[0.5], 0.0, 0.5)];
/// Only if both.
const DEPOSITS_AND_MERGES: [Plan; 2] = [plan(&[], 0.5, 0.5), plan(&[], 0.9, 0.1)];

/// Where the ADA that is left over goes.
#[derive(Clone, Copy)]
enum Rest {
    To(&'static Plan),
    /// To the fee: worth it if it is less than an output or a deposit costs.
    Burnt,
    /// There is none: the account pays exactly what is short.
    None,
}

/// An output with tokens to be made.
struct Group {
    bundle: Bundle,
    min_coin: i64,
    /// What it is expected to cost to have it.
    to_come: f64,
}

/// A way to cut the tokens that come back into outputs.
struct Cut {
    groups: Vec<Rc<Group>>,
    min_coin: i64,
    bytes: usize,
    to_come: f64,
}

impl Cut {
    fn new(groups: Vec<Rc<Group>>) -> Cut {
        Cut {
            min_coin: groups.iter().map(|g| g.min_coin).sum(),
            // 5 bytes for the coin, which is what every minimum takes.
            bytes: groups.iter().map(|g| 65 + g.bundle.bytes).sum(),
            to_come: groups.iter().map(|g| g.to_come).sum(),
            groups,
        }
    }

    fn price(&self) -> f64 {
        self.bytes as f64 * BYTE + self.to_come
    }
}

/// A set of inputs, and what depends on it alone.
struct Spend {
    inputs: Set,
    /// Those of them that have tokens.
    with_tokens: Set,
    cuts: Rc<[Cut]>,
    /// The key that change goes to: the one that keeps most UTxOs, so that few keys are in use.
    key: u8,
    /// Length of the transaction before any change.
    size: Size,
    /// Lovelace in the inputs above what is sent. Less than nothing if the account must help.
    over: i64,
    /// Of the UTxOs that stay: how many are ADA-only, and how many of those are useful.
    ada_left: usize,
    useful_left: f64,
    /// What the inputs with tokens would have cost if they stayed.
    tokens_saved: f64,
    /// What the keys will cost that change does not go to.
    keys_to_come: f64,
}

/// A transaction that is not built yet.
#[derive(Clone, Copy)]
struct Candidate {
    price: f64,
    /// The same without what the ADA-only UTxOs will cost.
    price_but_ada: f64,
    /// Places in [`Search::spends`] and its [`Spend::cuts`].
    spend: usize,
    cut: usize,
    withdraw: i64,
    rest: Rest,
    /// Lovelace that is left over, about.
    left_over: f64,
}

impl Candidate {
    fn outputs(&self) -> &'static [f64] {
        match self.rest {
            Rest::To(plan) => plan.outputs,
            _ => &[],
        }
    }
}

/// A candidate whose next payments are played instead of read from a table.
struct Played {
    candidate: Candidate,
    start: Start,
    /// Of all the ways so far.
    cost: f64,
}

pub struct Search<'a> {
    wallet: &'a Wallet<'a>,
    effort: &'static Effort,
    /// The sets of inputs looked at so far, and those that hold the tokens to send.
    seen: BTreeSet<Set>,
    spends: Vec<Rc<Spend>>,
    /// Cuts of the token change, by the inputs that have tokens.
    cuts: BTreeMap<Set, Option<Rc<[Cut]>>>,
    /// A place for each kind to add up amounts, all 0 in between. Some wallets hold thousands.
    held: Vec<u64>,
    found: Vec<Candidate>,
    /// Instructions that the search needs, about: counted where most of them go.
    pub work: f64,
    /// Transactions of this price or more are not worth keeping.
    too_dear: f64,
}

impl<'a> Search<'a> {
    pub fn new(wallet: &'a Wallet<'a>, effort: &'static Effort) -> Search<'a> {
        Search {
            effort,
            wallet,
            seen: BTreeSet::new(),
            spends: vec![],
            cuts: BTreeMap::new(),
            held: vec![0; wallet.kinds.count()],
            found: vec![],
            work: 0.0,
            too_dear: f64::INFINITY,
        }
    }

    /// The cheapest transaction that can be built, if any can.
    pub fn cheapest(&mut self) -> Option<Tx> {
        self.look_at(self.wallet.input_sets());
        for _ in 0..self.effort.rounds {
            for spend in self.best_spends() {
                self.look_at(self.wallet.near(&self.spends[spend].inputs));
            }
        }
        self.sort_found();
        self.found.truncate(self.effort.played);

        // Most are clearly worse than the best after a few ways: again and again, play the better half
        // of them in as many ways as before.
        let mut kept: BTreeMap<&Set, Rc<Sums>> = BTreeMap::new();
        let all = self.found.iter().map(|c| {
            let spent = &self.spends[c.spend].with_tokens;
            let kept = kept.entry(spent);
            let kept = kept.or_insert_with(|| Rc::new(self.kept_tokens(spent)));
            Played {
                candidate: *c,
                start: self.left_behind(c, kept.clone()),
                cost: 0.0,
            }
        });
        let mut all: Vec<Played> = all.collect();
        let mut left = all.len();
        let mut ways = self.effort.few_ways;
        self.play(&mut all, 0..ways);
        while ways < WAYS {
            left = left.div_ceil(2);
            self.play(&mut all[..left], ways..2 * ways);
            ways *= 2;
        }
        all.iter().find_map(|p| self.build(&p.candidate))
    }

    /// Plays the next payments in these ways too, and puts the cheapest first. All of them must have
    /// been played in the ways before.
    fn play(&mut self, all: &mut [Played], ways: Range<usize>) {
        for p in &mut *all {
            let future = &self.wallet.future;
            p.cost += future.cost(&p.start, ways.clone(), &mut self.work);
        }
        let price = |p: &Played| p.candidate.price_but_ada + p.cost / ways.end as f64;
        all.sort_by(|a, b| price(a).total_cmp(&price(b)));
    }

    fn sort_found(&mut self) {
        self.found.sort_by(|a, b| a.price.total_cmp(&b.price));
        self.found.truncate(KEPT);
        if self.found.len() == KEPT {
            self.too_dear = self.found[KEPT - 1].price;
        }
    }

    /// Keeps a transaction if it is cheap enough, given the price of everything but the ADA-only
    /// UTxOs.
    fn add(&mut self, mut new: Candidate, spend: &Spend, price: f64) {
        if price >= self.too_dear {
            return;
        }
        let w = self.wallet;
        let outputs = new.outputs();
        let useful = outputs.iter().map(|part| w.useful(new.left_over * part));
        let useful = spend.useful_left + useful.sum::<f64>();
        let count = spend.ada_left + outputs.len();
        new.price_but_ada = price;
        new.price = price + w.future.counts_now.of(count, useful);
        if new.price < self.too_dear {
            self.found.push(new);
        }
        if self.found.len() == 4 * KEPT {
            self.sort_found();
        }
    }

    /// The sets of inputs of the cheapest transactions so far.
    fn best_spends(&mut self) -> Vec<usize> {
        self.sort_found();
        let mut best = vec![];
        for c in &self.found {
            if !best.contains(&c.spend) && best.len() < REFINED {
                best.push(c.spend);
            }
        }
        best
    }

    fn look_at(&mut self, sets: Vec<Set>) {
        for inputs in sets {
            // A few above the usual limit may still fit.
            let fits = !inputs.is_empty() && inputs.len() <= MOST_INPUTS + 20;
            if !fits || !self.seen.insert(inputs.clone()) {
                continue;
            }
            if let Some(spend) = self.spend(inputs) {
                self.spends.push(Rc::new(spend));
                self.price_all(self.spends.len() - 1);
                self.work += work::SET;
            }
        }
    }

    /// `None` if the inputs do not hold the tokens to send.
    fn spend(&mut self, inputs: Set) -> Option<Spend> {
        let w = self.wallet;
        let mut with_tokens = inputs.clone();
        with_tokens.retain(|i| w.utxos[*i].bundle.is_some());
        let ada_spent = inputs.len() - with_tokens.len();
        let cuts = match self.cuts.get(&with_tokens) {
            Some(cuts) => cuts.clone(),
            None => {
                let cuts = self.cut_tokens(&with_tokens).map(Rc::from);
                self.cuts.insert(with_tokens.clone(), cuts.clone());
                cuts
            }
        }?;

        let mut size = w.size;
        let mut on_key = w.on_key.clone();
        let mut signs = vec![false; on_key.len()];
        let (mut coin, mut useful, mut saved) = (0, 0.0, 0.0);
        for i in &inputs {
            let u = &w.utxos[*i];
            size.input(w.view.utxos[*i].index);
            on_key[u.key as usize] -= 1;
            signs[u.key as usize] = true;
            coin += u.coin;
            useful += u.useful;
            saved += w.waiting_cost(*i);
        }
        size.keys = signs.iter().filter(|s| **s).count();
        // The lowest of those that keep the most.
        let key = (0..on_key.len()).rev().max_by_key(|k| on_key[*k])?;
        let others = (0..on_key.len()).filter(|k| *k != key && on_key[*k] > 0);
        Some(Spend {
            cuts,
            key: key as u8,
            size,
            over: coin - w.sends,
            ada_left: w.ada.len() - ada_spent + w.pending_ada.len(),
            useful_left: w.useful_in_all - useful,
            tokens_saved: saved,
            keys_to_come: ONE_KEY * others.count() as f64,
            inputs,
            with_tokens,
        })
    }

    /// Ways to cut the tokens that these inputs give back, the best first. `None` if they do not
    /// hold the tokens to send.
    ///
    /// The kinds sent most are likely to be sent again: up to three of them get an output of their
    /// own. The others are cut, in order of how often they are sent, into parts of the same size.
    fn cut_tokens(&mut self, inputs: &[usize]) -> Option<Vec<Cut>> {
        const PARTS: [usize; 14] = [1, 2, 3, 4, 5, 6, 8, 10, 13, 16, 20, 25, 32, 40];
        const MOST_PARTS: usize = 45;
        const MOST_GROUPS: usize = 60;
        let mut tokens = self.token_change(inputs)?;
        let w = self.wallet;
        if tokens.is_empty() {
            return Some(vec![Cut::new(vec![])]);
        }
        w.kinds.sort_by_rate(&mut tokens);

        let count = tokens.len();
        // Many cuts share a part.
        let mut made: BTreeMap<(usize, usize), Vec<Rc<Group>>> = BTreeMap::new();
        let mut added = 0.0;
        let mut groups = |from: usize, to: usize| -> Vec<Rc<Group>> {
            let part = made.entry((from, to)).or_insert_with(|| {
                added += work::CUT_TOKEN * (to - from) as f64;
                self.groups(&tokens[from..to])
            });
            part.clone()
        };
        let mut cuts = vec![];
        for alone in 0..=self.effort.alone.min(count) {
            let single: Vec<Rc<Group>> = (0..alone).flat_map(|i| groups(i, i + 1)).collect();
            let others = count - alone;
            if others == 0 {
                cuts.push(Cut::new(single));
                continue;
            }
            for parts in PARTS {
                if parts > others || alone + parts > MOST_PARTS {
                    break;
                }
                let mut all = single.clone();
                for i in 0..parts {
                    all.extend(groups(
                        alone + i * others / parts,
                        alone + (i + 1) * others / parts,
                    ));
                }
                if all.len() > MOST_GROUPS {
                    break;
                }
                let new = Cut::new(all);
                let price = new.price();
                // Past the best number of parts, more only make it worse.
                let worse = parts > 1 && cuts.last().is_some_and(|c| c.price() < price);
                let better = cuts.iter().filter(|c| c.price() < price).count();
                if worse && better >= CUTS {
                    break;
                }
                cuts.push(new);
            }
        }

        self.work += added;

        // The first, all in one output, is the shortest: always keep it.
        let mut order: Vec<usize> = (0..cuts.len()).collect();
        order.sort_by(|a, b| cuts[*a].price().total_cmp(&cuts[*b].price()));
        let shortest = order[CUTS.min(order.len())..].contains(&0);
        order.truncate(CUTS);
        if shortest {
            order.push(0);
        }
        let mut cuts: Vec<Option<Cut>> = cuts.into_iter().map(Some).collect();
        Some(order.iter().filter_map(|i| cuts[*i].take()).collect())
    }

    /// The tokens in these inputs but for those to send.
    fn token_change(&mut self, inputs: &[usize]) -> Option<Vec<Token>> {
        let w = self.wallet;
        let held = &mut self.held;
        let mut kinds = vec![];
        for bundle in inputs.iter().filter_map(|i| w.utxos[*i].bundle) {
            for token in &bundle.tokens {
                if held[token.kind] == 0 {
                    kinds.push(token.kind);
                }
                held[token.kind] += token.quantity;
            }
        }
        let enough = w.needed.iter().all(|t| held[t.kind] >= t.quantity);
        if enough {
            w.needed.iter().for_each(|t| held[t.kind] -= t.quantity);
        }
        let left = kinds.iter().map(|k| (*k, std::mem::take(&mut held[*k])));
        let left = left.filter(|(_, n)| *n > 0);
        let tokens = left.map(|(kind, n)| w.kinds.token(kind, n)).collect();
        enough.then_some(tokens)
    }

    /// One output for these tokens, or several if the ledger does not allow so many in one.
    fn groups(&self, tokens: &[Token]) -> Vec<Rc<Group>> {
        let w = self.wallet;
        let bundles = w.kinds.bundles(tokens, MAX_VALUE_SIZE - 9);
        let groups = bundles.into_iter().map(|bundle| {
            let waiting = w.kinds.waiting_cost(&bundle, true, w.split_lasts);
            Rc::new(Group {
                min_coin: min_coin_for(bundle.bytes) as i64,
                to_come: waiting + TOKEN_UTXO,
                bundle,
            })
        });
        groups.collect()
    }

    /// Adds every transaction with these inputs to `found`.
    fn price_all(&mut self, spend: usize) {
        let w = self.wallet;
        let s = &*self.spends[spend].clone();
        let account = w.account();
        let withdrawals = [0, account, account / 2];
        let withdrawals = &withdrawals[..if account > 0 { 3 } else { 1 }];
        for (cut, c) in s.cuts.iter().enumerate() {
            // The list of outputs has a longer head from 24 on.
            let many = s.size.outputs + c.groups.len() > 23;
            let bytes = s.size.bytes(FEE_FIXED) + c.bytes + usize::from(many);
            let over = s.over - c.min_coin;
            let to_come = c.to_come + s.keys_to_come - s.tokens_saved;
            let new = Candidate {
                price: 0.0,
                price_but_ada: 0.0,
                spend,
                cut,
                withdraw: 0,
                rest: Rest::None,
                left_over: 0.0,
            };

            for withdraw in withdrawals {
                let new = Candidate {
                    withdraw: *withdraw,
                    ..new
                };
                let over = over + withdraw;
                let mut bytes = bytes;
                if *withdraw > 0 {
                    bytes += WITHDRAWAL + uint_len(*withdraw as u64);
                }
                let least = min_fee(bytes) as i64;
                if over < least || least as f64 + to_come >= self.too_dear {
                    continue;
                }
                let no_withdrawal = *withdraw == 0;
                let tokens = !c.groups.is_empty();
                // Without tokens to give back, a little may be burnt. More is better put somewhere.
                if no_withdrawal && !tokens && over - least <= 6000 {
                    let new = Candidate {
                        rest: Rest::Burnt,
                        ..new
                    };
                    self.add(new, s, over as f64 + to_come);
                }

                let all: [(bool, &[Plan]); 4] = [
                    (true, &PLANS),
                    (no_withdrawal, &DEPOSITS),
                    (tokens, &MERGES),
                    (no_withdrawal && tokens, &DEPOSITS_AND_MERGES),
                ];
                for plan in all.iter().filter(|(may, _)| *may).flat_map(|(_, p)| *p) {
                    let fee = min_fee(bytes + plan.bytes(over as f64));
                    let left_over = over as f64 - fee as f64;
                    let last = plan.outputs.last().copied().unwrap_or(1.0);
                    let least = if plan.outputs.is_empty() { 0.0 } else { LEAST };
                    if left_over * last < least || fee > min_fee(ROOM) {
                        continue;
                    }
                    let new = Candidate {
                        rest: Rest::To(plan),
                        left_over,
                        ..new
                    };
                    self.add(new, s, fee as f64 + to_come);
                }
            }

            let bytes = bytes + WITHDRAWAL + 5;
            let fee = min_fee(bytes) as i64;
            let short = fee - over;
            if 0 < short && short <= account && bytes <= ROOM {
                let new = Candidate {
                    withdraw: short,
                    ..new
                };
                self.add(new, s, fee as f64 + to_come);
            }
        }
    }

    /// The UTxOs with tokens that stay when these are spent.
    fn kept_tokens(&self, spent: &Set) -> Sums {
        let w = self.wallet;
        let kept = w.tokens.iter().filter(|i| spent.binary_search(i).is_err());
        Sums::new(kept.map(|i| w.utxos[*i].spare).collect())
    }

    /// The wallet after this transaction, which keeps these UTxOs with tokens.
    fn left_behind(&self, c: &Candidate, tokens: Rc<Sums>) -> Start {
        let w = self.wallet;
        let spend = &self.spends[c.spend];
        let (deposit, merge) = match c.rest {
            Rest::To(plan) => (plan.deposit, plan.merge),
            _ => (0.0, 0.0),
        };

        let kept = w
            .ada
            .iter()
            .filter(|i| spend.inputs.binary_search(i).is_err());
        let mut ada: Vec<f64> = kept.map(|i| w.utxos[*i].coin as f64).collect();
        let new = c.outputs().iter().map(|part| part * c.left_over);
        new.chain(w.pending_ada.iter().copied())
            .for_each(|coin| add_ada(&mut ada, coin));

        let groups = spend.cuts[c.cut].groups.iter().enumerate();
        let new_tokens = groups.map(|(i, g)| {
            let coin = if i == 0 { c.left_over * merge } else { 0.0 };
            Spare::new(coin, BYTE * g.bundle.bytes as f64)
        });
        let mut new_tokens: Vec<Spare> =
            new_tokens.chain(w.pending_tokens.iter().copied()).collect();
        new_tokens.sort_by(by_yield);

        let account = (w.account() + w.hidden_deposits - c.withdraw) as f64;
        Start {
            ada,
            tokens,
            new_tokens,
            account: account + c.left_over * deposit,
        }
    }

    /// The exact transaction. `None` if it does not work out: the prices use lengths that may be a
    /// few bytes off.
    fn build(&self, c: &Candidate) -> Option<Tx> {
        let w = self.wallet;
        let spend = &self.spends[c.spend];
        let cut = &spend.cuts[c.cut];
        let over = spend.over - cut.min_coin;
        let token_change = cut.groups.iter().map(|g| Change {
            key: spend.key,
            coin: g.min_coin as u64,
            assets: w.kinds.assets(&g.bundle),
        });
        let token_change: Vec<Change> = token_change.collect();

        // The fee depends on the length, and the length on the amounts and so on the fee.
        let burnt = matches!(c.rest, Rest::Burnt);
        let mut fee = if burnt { over } else { 170_000 };
        for _ in 0..14 {
            let withdraw = match c.rest {
                Rest::None => fee - over,
                _ => c.withdraw,
            };
            let left_over = over + withdraw - fee;
            if left_over < 0 || withdraw < 0 || withdraw > w.account() {
                return None;
            }
            let mut change = token_change.clone();
            let mut deposit = 0;
            if let Rest::To(plan) = c.rest {
                deposit = share_out(left_over, plan, spend.key, &mut change)?;
            }
            let mut size = spend.size;
            change.iter().for_each(|c| size.change(c.coin, &c.assets));
            size.withdraw = withdraw as u64;
            size.deposit = deposit as u64;
            let bytes = size.bytes(fee as u64);
            if bytes > MAX_TX_SIZE {
                return None;
            }
            let least = min_fee(bytes) as i64;
            // Going round again for less than a few bytes may go on for ever.
            const CLOSE: i64 = 400;
            if least <= fee && (burnt || fee - least < CLOSE) {
                let valid = |c: &Change| {
                    let output = ledger::output_size(ledger::ADDRESS, c.coin, &c.assets);
                    let value = ledger::value_size(c.coin, &c.assets);
                    c.coin >= ledger::min_ada(output) && value <= MAX_VALUE_SIZE
                };
                return change.iter().all(valid).then(|| Tx {
                    inputs: spend.inputs.iter().map(|i| w.view.utxos[*i].id).collect(),
                    change,
                    fee: fee as u64,
                    withdraw: withdraw as u64,
                    deposit: deposit as u64,
                });
            }
            if burnt {
                return None;
            }
            fee = least;
        }
        None
    }
}

/// Bytes that a priced transaction may have. A little less than the ledger allows.
const ROOM: usize = MAX_TX_SIZE - 14;

/// Adds ADA to the change as the plan says, to the lovelace, and gives what is to be deposited.
/// `None` if an output would be too small.
fn share_out(left_over: i64, plan: &Plan, key: u8, change: &mut Vec<Change>) -> Option<i64> {
    let mut left = left_over;
    let mut ada = vec![];
    for (i, part) in plan.outputs.iter().enumerate().rev() {
        let last = i == 0 && plan.deposit == 0.0 && plan.merge == 0.0;
        let coin = if last {
            left
        } else {
            (left_over as f64 * part) as i64
        };
        if coin < ADA {
            return None;
        }
        left -= coin;
        ada.push(Change {
            key,
            coin: coin as u64,
            assets: vec![],
        });
    }
    if plan.merge > 0.0 {
        let coin = if plan.deposit > 0.0 {
            (left_over as f64 * plan.merge) as i64
        } else {
            left
        };
        left -= coin;
        change[0].coin += coin as u64;
    }
    change.append(&mut ada);
    Some(left)
}
