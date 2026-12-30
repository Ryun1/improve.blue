//! What the wallet that a transaction leaves behind will cost, but for its tokens.

use super::wallet_now::{by_yield, Spare, FREED};
use super::{work, Planner, ADA, BYTE, INPUT, LEAST};
use crate::math::exp;
use crate::traffic::Habits;
use std::ops::Range;
use std::rc::Rc;

/// Payments that are played after this one, and the number of ways in which they may go.
const AHEAD: usize = 3;
pub const WAYS: usize = 64;

/// What parts of a transaction cost.
const WITHDRAWAL: f64 = 139.0 * BYTE;
const DEPOSIT: f64 = 39.0 * BYTE;
const ADA_OUTPUT: f64 = 65.0 * BYTE;

/// Of what arrives, the share that goes to the account, and the share that does not. Both guesses,
/// and a little apart because each was tuned where it is used.
const TO_ACCOUNT: f64 = 0.12;
const TO_UTXOS: f64 = 0.85;
/// What it costs to write out the tokens of a UTxO that arrives: a guess.
const ARRIVING_TOKENS: f64 = 2400.0;

/// What the ADA-only UTxOs of a wallet will cost, in bytes, by how many of them are useful and how
/// many payments are to come. Each payment spends one and makes the best of three choices:
///
/// - all that is left over goes into the account: one UTxO fewer;
/// - it becomes a UTxO again: as many as before;
/// - it is cut in two: one more.
///
/// A payment without a useful UTxO must withdraw from the account. UTxOs that arrive help.
#[derive(Default)]
pub struct CountTable {
    /// By payments to come, then by UTxOs.
    rows: Vec<Vec<f64>>,
}

impl CountTable {
    /// The most payments to come and the most UTxOs that it knows.
    const PAYMENTS: usize = 150;
    const UTXOS: usize = 260;
    /// Of what arrives, the share that is a useful ADA-only UTxO.
    const USEFUL: f64 = 0.6;
    /// Bytes of a withdrawal; of a deposit, a change output, and two outputs with one more input.
    const WITHDRAW: f64 = 139.0;
    const NONE: f64 = 39.0;
    const ONE: f64 = 66.0;
    const TWO: f64 = 132.0;
    /// Bytes to sweep up a UTxO at the end.
    const SWEEP: f64 = 37.0;

    pub fn new(arrivals_per_payment: f64) -> CountTable {
        let arrives = arrivals_per_payment * CountTable::USEFUL;
        let last = CountTable::UTXOS + 1;
        let end = (0..=last).map(|n| CountTable::SWEEP * n as f64);
        let mut rows: Vec<Vec<f64>> = vec![end.collect()];
        for payments in 1..CountTable::PAYMENTS {
            let before = &rows[payments - 1];
            // The cost from the next payment on with n UTxOs, one of which may have just arrived.
            let next: Vec<f64> = (0..=last)
                .map(|n| (1.0 - arrives) * before[n] + arrives * before[(n + 1).min(last)])
                .collect();
            let row = (0..=last).map(|n| {
                let one = CountTable::ONE + next[n];
                let two = CountTable::TWO + next[(n + 1).min(last)];
                match n {
                    0 => (CountTable::WITHDRAW + next[0])
                        .min(CountTable::WITHDRAW + CountTable::ONE + next[1]),
                    _ => (CountTable::NONE + next[n - 1]).min(one).min(two),
                }
            });
            rows.push(row.collect());
        }
        CountTable { rows }
    }
}

/// A row of the [`CountTable`].
#[derive(Clone, Copy)]
pub struct CountCosts<'a>(&'a [f64]);

impl CountCosts<'_> {
    /// Lovelace that `count` ADA-only UTxOs will cost, of which `useful` are useful. The number of
    /// useful ones need not be whole; the others are only swept up.
    pub fn of(&self, count: usize, useful: f64) -> f64 {
        let i = (useful as usize).min(CountTable::UTXOS);
        let table = self.0[i] + (useful - i as f64) * (self.0[i + 1] - self.0[i]);
        BYTE * (table + CountTable::SWEEP * (count as f64 - useful))
    }
}

/// What may happen before a payment, and how large the payment is.
struct Event {
    /// Of all that the wallet holds.
    share: f64,
    coins: Vec<f64>,
    deposit: f64,
    token_utxos: usize,
}

/// The next payments, in [`WAYS`] ways, and what counts after them.
pub struct Future<'a> {
    ways: Vec<Vec<Event>>,
    /// The table's rows for now, and for the time after those payments.
    pub counts_now: CountCosts<'a>,
    counts_then: CountCosts<'a>,
    /// What the wallet holds after this payment.
    wealth: f64,
    /// A few sizes of payment, smallest first, that tell how useful a UTxO is.
    marks: Vec<f64>,
    failed_payment: f64,
}

impl<'a> Future<'a> {
    /// `amounts`: what payments of all sizes ask for, smallest first.
    pub fn new(planner: &'a Planner, wealth: f64, amounts: &[f64], to_come: usize) -> Future<'a> {
        let ways = 0..WAYS;
        let way = |way| {
            let events = 0..AHEAD;
            events
                .map(|i| event(planner.habits, planner.usual_wealth, way, i))
                .collect()
        };
        Future {
            ways: ways.map(way).collect(),
            counts_now: CountCosts(&planner.table.rows[to_come]),
            counts_then: CountCosts(&planner.table.rows[to_come - AHEAD]),
            wealth,
            marks: amounts.iter().skip(8).step_by(16).copied().collect(),
            failed_payment: planner.settings.failed_payment as f64,
        }
    }

    /// What the next payments cost, and the ADA-only UTxOs that are there after them: the sum over
    /// these of the [`WAYS`]. Adds the instructions that it takes to `work`.
    pub fn cost(&self, start: &Start, ways: Range<usize>, work: &mut f64) -> f64 {
        let in_ada = start.account + start.ada.iter().sum::<f64>();
        let new = start.new_tokens.iter().map(|t| t.coin).sum::<f64>();
        let in_tokens = start.tokens.all_coin() + new;
        let mut play = Play {
            ada: Vec::with_capacity(start.ada.len() + 3 * AHEAD),
            tokens: Tokens {
                at_first: &start.tokens,
                left: 0,
                gone: vec![],
                later: vec![],
                work: 0.0,
            },
            account: 0.0,
            in_ada,
            in_tokens,
            locked: (self.wealth - in_ada - in_tokens).max(0.0),
            failed_payment: self.failed_payment,
            cost: 0.0,
        };
        for way in &self.ways[ways.clone()] {
            play.go_to(start);
            play.in_ada = in_ada;
            play.in_tokens = in_tokens;
            for event in way {
                play.arrive(event);
                if !play.pay(event.share) {
                    break;
                }
            }
            // A wallet that has grown or shrunk since makes payments that did so too.
            let scale = play.all() / self.wealth;
            let enough = |mark: &f64| {
                let too_small = play.ada.partition_point(|coin| *coin < mark * scale);
                play.ada.len() - too_small
            };
            let useful = self.marks.iter().map(enough).sum::<usize>() as f64;
            let useful = useful / self.marks.len() as f64;
            play.cost += self.counts_then.of(play.ada.len(), useful);
        }
        *work += play.tokens.work + work::WAY * ways.len() as f64;
        play.cost
    }
}

/// The wallet that a transaction leaves behind, as far as the next payments care.
pub struct Start {
    /// The ADA-only UTxOs, smallest first.
    pub ada: Vec<f64>,
    /// Those with tokens that were there before. Transactions share this if they can: some wallets
    /// have hundreds.
    pub tokens: Rc<Sums>,
    /// New ones with tokens, least yield first.
    pub new_tokens: Vec<Spare>,
    pub account: f64,
}

/// Adds a coin in its place: smallest first.
pub fn add_ada(ada: &mut Vec<f64>, coin: f64) {
    ada.insert(ada.partition_point(|c| *c <= coin), coin);
}

/// A list of token UTxOs, least yield first, with sums that tell at once what many of them have.
pub struct Sums {
    list: Vec<Spare>,
    /// At place i: of the first i.
    of: Vec<Sum>,
}

#[derive(Clone, Copy, Default)]
struct Sum {
    /// Spare lovelace, and what rewriting costs.
    coin: f64,
    rewriting: f64,
    /// The most spare lovelace that one has.
    most: f64,
}

impl Sums {
    /// Of a list that is in order.
    pub fn new(list: Vec<Spare>) -> Sums {
        let mut of = Vec::with_capacity(list.len() + 1);
        let mut sum = Sum::default();
        of.push(sum);
        of.extend(list.iter().map(|next| {
            sum.coin += next.coin;
            sum.rewriting += next.rewriting;
            sum.most = next.coin.max(sum.most);
            sum
        }));
        Sums { list, of }
    }

    fn all_coin(&self) -> f64 {
        self.of[self.list.len()].coin
    }
}

/// The token UTxOs of a [`Play`]. Some wallets have hundreds and join most of them for a payment.
/// Taking them one by one, in every way of every transaction, would need more than the budget; so
/// those that are there at first are taken many at a time.
struct Tokens<'a> {
    at_first: &'a Sums,
    /// How many of those are left: the first ones, which yield least, but for the few in `gone`. The
    /// last of them is not gone.
    left: usize,
    gone: Vec<usize>,
    /// Those that came later, least yield first. Few.
    later: Vec<Spare>,
    /// Instructions that the choices took, about.
    work: f64,
}

impl Tokens<'_> {
    fn is_empty(&self) -> bool {
        self.left == 0 && self.later.is_empty()
    }

    fn add(&mut self, new: Spare) {
        let place = self.later.partition_point(|t| by_yield(t, &new).is_le());
        self.later.insert(place, new);
    }

    /// Takes the one that yields most of those that have at least `short` lovelace to spare.
    fn take_enough(&mut self, short: f64) -> Option<Spare> {
        self.work += work::JOIN;
        let enough = |t: &Spare| t.coin >= short;
        let later = self.later.iter().rposition(enough);
        if self.at_first.of[self.left].most >= short {
            let list = &self.at_first.list;
            let mut places = (0..self.left).rev();
            let found = places.find(|i| enough(&list[*i]) && !self.gone.contains(i));
            self.work += work::PASSED_OVER * (self.left - found.unwrap_or(0)) as f64;
            if let Some(i) = found {
                if later.is_none_or(|j| by_yield(&list[i], &self.later[j]).is_gt()) {
                    self.gone.push(i);
                    self.leave(self.left);
                    return Some(list[i]);
                }
            }
        }
        later.map(|j| self.later.remove(j))
    }

    /// Takes all but the first `left` of those that were there at first.
    fn leave(&mut self, left: usize) {
        self.left = left;
        while self.left > 0 && self.gone.contains(&(self.left - 1)) {
            self.left -= 1;
        }
        self.gone.retain(|i| *i < self.left);
    }

    /// Takes those that yield most, until one of the others is enough. Every one that is taken makes
    /// the lovelace that are `short` less by what it has to spare and by [`FREED`]. Gives how many
    /// it took, their lovelace and their rewriting; it may stop early, but takes at least one.
    fn take_best(&mut self, short: f64) -> (usize, f64, f64) {
        let list = &self.at_first.list[..self.left];
        let last = self.later.last();
        // Those that yield more than any that came later.
        let first = last.map_or(0, |l| list.partition_point(|t| by_yield(t, l).is_le()));
        if first == self.left {
            let t = self.later.pop().expect("there is one");
            return (1, t.coin, t.rewriting);
        }
        let most_later = self.later.iter().map(|t| t.coin).fold(0.0, f64::max);
        let sums = self.at_first;
        let coin = |left: usize| sums.of[self.left].coin - sums.of[left].coin;
        let one_is_enough = |left: usize| {
            let taken = self.left - left;
            most_later.max(sums.of[left].most) >= short - coin(left) - taken as f64 * FREED
        };
        // The most that may be left. Once one is enough, one is however many more are taken.
        let (mut least, mut left) = (first, self.left - 1);
        while least < left {
            let middle = (least + left).div_ceil(2);
            if one_is_enough(middle) {
                least = middle;
            } else {
                left = middle - 1;
            }
        }
        let mut taken = self.left - left;
        let mut coin = coin(left);
        let mut rewriting = sums.of[self.left].rewriting - sums.of[left].rewriting;
        for i in self.gone.iter().filter(|i| **i >= left) {
            taken -= 1;
            coin -= sums.list[*i].coin;
            rewriting -= sums.list[*i].rewriting;
        }
        self.leave(left);
        (taken, coin, rewriting)
    }
}

/// One way in which the next payments go. The wallet makes them by a simple rule: the smallest
/// ADA-only UTxO that is enough; else the account, carried by the smallest one; else the largest
/// ones; else tokens too, those first that yield most. Change becomes a UTxO if it is the largest,
/// else it goes into the account. The wallet always keeps a UTxO.
struct Play<'a> {
    /// ADA-only UTxOs, smallest first.
    ada: Vec<f64>,
    tokens: Tokens<'a>,
    account: f64,
    /// Lovelace in the account and the ADA-only UTxOs, and spare lovelace in those with tokens.
    in_ada: f64,
    in_tokens: f64,
    /// Lovelace that must stay with tokens.
    locked: f64,
    failed_payment: f64,
    /// Of all ways so far.
    cost: f64,
}

impl Play<'_> {
    /// Before the first of the payments, whatever was played before.
    fn go_to(&mut self, start: &Start) {
        self.ada.clear();
        self.ada.extend_from_slice(&start.ada);
        self.tokens.left = start.tokens.list.len();
        self.tokens.gone.clear();
        self.tokens.later.clear();
        self.tokens.later.extend_from_slice(&start.new_tokens);
        self.account = start.account;
    }

    fn all(&self) -> f64 {
        self.in_ada + self.in_tokens + self.locked
    }

    /// All that the account holds becomes a UTxO, with `more` lovelace.
    fn empty_account(&mut self, more: f64) {
        self.cost += ADA_OUTPUT;
        self.ada.push(self.account + more);
        self.account = 0.0;
    }

    fn arrive(&mut self, event: &Event) {
        self.account += event.deposit;
        self.in_ada += event.deposit;
        for coin in &event.coins {
            add_ada(&mut self.ada, *coin);
            self.in_ada += coin;
        }
        for _ in 0..event.token_utxos {
            self.tokens.add(Spare::new(0.0, ARRIVING_TOKENS));
        }
    }

    /// Makes a payment of this share of all that the wallet holds. False if it runs dry: then the
    /// payments after it are not played.
    fn pay(&mut self, share: f64) -> bool {
        if self.ada.is_empty() && self.tokens.is_empty() {
            // Without a UTxO the account alone cannot pay.
            self.cost += self.failed_payment;
            return true;
        }
        // Nobody asks for more than there is.
        let most = self.in_ada + self.in_tokens - 1_300_000.0;
        let asks = (share * self.all() + 200_000.0).max(1_200_000.0).min(most);
        if asks < 1_000_000.0 {
            return true;
        }

        let enough = self.ada.partition_point(|coin| *coin < asks);
        let change = if enough < self.ada.len() {
            self.ada.remove(enough) - asks
        } else if !self.ada.is_empty() && self.account >= asks - self.ada[0] {
            self.account += self.ada.remove(0) - asks;
            self.in_ada -= asks;
            self.cost += WITHDRAWAL;
            if self.ada.is_empty() && self.account > LEAST {
                self.empty_account(0.0);
            }
            return true;
        } else {
            let (mut gathered, mut inputs) = (0.0, 0);
            if self.in_ada - self.account < asks && self.account > 0.0 {
                gathered = self.account;
                self.account = 0.0;
                self.cost += WITHDRAWAL;
            }
            while gathered < asks {
                let Some(coin) = self.ada.pop() else { break };
                gathered += coin;
                inputs += 1;
            }
            if !self.tokens.is_empty() && (gathered < asks || inputs == 0) {
                self.join_tokens(asks, gathered, inputs);
                return true;
            }
            if inputs > 1 {
                self.cost += INPUT * (inputs - 1) as f64;
            }
            if gathered < asks {
                self.cost += self.failed_payment;
                return false;
            }
            gathered - asks
        };
        self.in_ada -= asks;
        self.keep(change);
        true
    }

    /// Finds the best place for ADA that is left over.
    fn keep(&mut self, change: f64) {
        if change >= LEAST {
            if self.ada.last().is_none_or(|largest| change > *largest) {
                self.cost += ADA_OUTPUT;
                self.ada.push(change);
            } else {
                self.cost += DEPOSIT;
                self.account += change;
            }
        } else if self.ada.is_empty() && self.tokens.is_empty() && self.account + change > LEAST {
            self.cost += WITHDRAWAL;
            self.empty_account(change);
        } else if change > DEPOSIT {
            self.cost += DEPOSIT;
            self.account += change;
        } else {
            // Too little to be worth an output or a deposit: it becomes fee.
            self.cost += change;
            self.in_ada -= change;
        }
    }

    /// A payment for which UTxOs with tokens must be joined: `gathered` lovelace from `inputs` other
    /// UTxOs are not enough.
    fn join_tokens(&mut self, asks: f64, mut gathered: f64, mut inputs: usize) {
        let mut rewriting = 0.0;
        // From the second on, the minimum of ADA that each of them needed alone comes free.
        let mut freed = 0.0;
        while !self.tokens.is_empty() && (gathered < asks || inputs == 0) {
            let short = asks - gathered - freed;
            let (count, coin, bytes) = match self.tokens.take_enough(short) {
                Some(t) => (1, t.coin, t.rewriting),
                None => self.tokens.take_best(short),
            };
            gathered += coin + freed + (count - 1) as f64 * FREED;
            self.in_tokens -= coin;
            rewriting += bytes;
            inputs += count;
            freed = FREED;
        }
        let mut change = gathered - asks;
        // The output that all these tokens go to.
        self.cost += INPUT * (inputs - 1) as f64 + rewriting + CountTable::ONE * BYTE;
        if change < 0.0 {
            self.cost += self.failed_payment;
            change = 0.0;
        }
        if change >= LEAST {
            self.cost += ADA_OUTPUT;
            add_ada(&mut self.ada, change);
            change = 0.0;
        }
        self.tokens.add(Spare::new(change, rewriting));
        self.in_tokens += change;
        self.in_ada = self.account + self.ada.iter().sum::<f64>();
    }
}

/// Payment number `i` (from 0) of a way. The numbers that decide it are spread evenly, not random:
/// multiples of an irrational number, without their whole part.
fn event(habits: &Habits, usual_wealth: f64, way: usize, i: usize) -> Event {
    const SHARE: [f64; AHEAD] = [0.7548776662466927, 0.5698402909980532, 0.8191725133961645];
    const COUNT: [f64; AHEAD] = [0.6457513110645906, 0.3166247903553998, 0.6055512754639891];
    const COIN: [f64; AHEAD] = [0.0827625302982193, 0.4031242374328485, 0.5574385243020004];
    let spread = |step: [f64; AHEAD]| fraction((way as f64 + 0.5) * step[i] + 0.37 * i as f64);

    // How many arrive: a Poisson number, at most 3.
    let rate = habits.arrivals_per_payment;
    let none = exp(-rate);
    let mut count = 0;
    let mut odds = none;
    let mut u = spread(COUNT);
    while u >= odds && count < 3 {
        u -= odds;
        count += 1;
        odds = none * [1.0, rate, rate * rate / 2.0, 1.0][count];
    }
    // What is left of the number decides what they are.
    let first = (u / odds).min(0.999);

    let with_tokens = habits.with_tokens * TO_UTXOS;
    // What a wallet receives, in ADA alone, balances what it pays.
    let income = usual_wealth / (rate * (1.0 - with_tokens));
    let mut event = Event {
        share: habits.payment_share_at(spread(SHARE)),
        coins: vec![],
        deposit: 0.0,
        token_utxos: 0,
    };
    for j in 0..count {
        let kind = fraction(first + j as f64 / count as f64);
        if kind < with_tokens {
            event.token_utxos += 1;
            continue;
        }
        let share = habits.payment_share_at(fraction(spread(COIN) + j as f64 * 0.381966));
        let coin = (share * income).max(ADA as f64);
        if kind > 1.0 - TO_ACCOUNT {
            event.deposit += coin;
        } else {
            event.coins.push(coin);
        }
    }
    event
}

fn fraction(x: f64) -> f64 {
    x - x.floor()
}
