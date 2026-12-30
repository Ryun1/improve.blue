//! A strategy that searches. It lists many transactions for each payment, prices each one as
//!
//! > its fee + what the wallet that it leaves behind is expected to cost
//!
//! and takes the cheapest. What a wallet will cost is estimated in parts:
//!
//! 1. **Tokens** ([`kinds`]). Kinds that share a UTxO are written out again when one of them is sent.
//!    How often each kind will be sent is learned from this wallet and from what is usual. A bundle
//!    lives only until a payment of nearly everything forces the wallet to join its UTxOs, so what a
//!    split saves is counted over that time, not to the end.
//! 2. **The next three payments** ([`future`]), played by a simple rule in up to 64 ways, which are
//!    spread evenly over the sizes that payments have and over what may arrive.
//! 3. **The ADA-only UTxOs left after that** ([`future::CountTable`]): a table by the payments still
//!    to come and the number of useful UTxOs. A UTxO is as useful as the share of payments that it
//!    could pay alone.
//! 4. **Keys**: each one in use will cost signatures, or be swept in the end.
//!
//! The planner never acts as if the game were about to end ([`payments_to_come`]).
//!
//! The search itself is in [`search`]: which UTxOs may be spent ([`inputs`]), how to cut the tokens
//! that come back, and what to do with the ADA that is left over.
//!
//! It costs about 6% less than [`crate::one_big`], on wallets that it was not tuned on. The numbers in
//! capitals were tuned by trying others, on other wallets than those.
//!
//! The planner keeps count of its instructions, about ([`work`]), and searches less for the few
//! wallets that would need more than an entry is allowed ([`Planner::effort`]). That costs it 0.1%.

mod future;
mod inputs;
mod kinds;
mod search;
mod wallet_now;

use crate::one_big::OneBig;
use crate::traffic::Habits;
use future::CountTable;
use kinds::{Bundle, Kinds};
use search::{Effort, Search, FULL, QUICK};
use std::collections::BTreeMap;
use wallet::{ledger, Assets, Output, Settings, Strategy, Tx, View};
use wallet_now::Wallet;

/// A byte of a transaction in lovelace. Costs are lovelace throughout.
const BYTE: f64 = ledger::FEE_PER_BYTE as f64;
/// One more input; its signature is not counted, as it often signs already.
const INPUT: f64 = 36.0 * BYTE;
const ADA: i64 = 1_000_000;
/// The smallest ADA-only change made.
const LEAST: f64 = ADA as f64;

/// Instructions that the planner may use for a wallet, by its own estimate. The judge allows 1,000
/// million, and a wallet that needs more is lost, or the entry rejected. The mean is 280 million, but about
/// one wallet in 1,000 would need more than allowed, with hundreds of UTxOs or thousands of tokens.
/// With this limit, the most that any of 30,000 wallets needed was 801 million.
const MOST_WORK: f64 = 770e6;
/// The most payments that a scored wallet makes.
const MOST_PAYMENTS: u32 = 240;

/// How many instructions the parts of the planner take, about, and rather too many than too few:
/// fitted to what 1,200 wallets needed. Each of them needed 0.73 to 1.25 times the sum, and none of
/// those above 600 million more than 1.12 times. Fit them again if you change what the planner does.
mod work {
    /// Reading a UTxO, or a token in one, and all that is worked out about it once a payment.
    pub const UTXO: f64 = 4_200.0;
    pub const TOKEN: f64 = 460.0;
    /// The same if the simple rule makes the payment, with the payment itself.
    pub const SIMPLE_UTXO: f64 = 2_000.0;
    pub const SIMPLE_TOKEN: f64 = 650.0;
    /// Pricing the transactions with one set of inputs.
    pub const SET: f64 = 64_000.0;
    /// A token in a part of the token change, for each way to cut it.
    pub const CUT_TOKEN: f64 = 640.0;
    /// Playing the next payments in one way; and in it, choosing a UTxO with tokens to join, for
    /// each choice and for each UTxO passed over.
    pub const WAY: f64 = 1_550.0;
    pub const JOIN: f64 = 600.0;
    pub const PASSED_OVER: f64 = 25.0;
    /// A search with [`QUICK`](super::QUICK) on average, and the most that nearly any search takes.
    pub const QUICK: f64 = 1e6;
    pub const DEAR_SEARCH: f64 = 10e6;
}

/// What the planner remembers from one payment to the next.
pub struct Planner {
    settings: Settings,
    /// Payments asked for so far, this one included.
    asked: u32,
    /// What is usual for wallets of this size, and the table made from it. Known from the first
    /// payment on.
    habits: &'static Habits,
    table: CountTable,
    /// The mean of what the wallet held before each payment.
    usual_wealth: f64,
    kinds: Kinds,
    /// The UTxOs that the last [`View`] had: their ids, ascending, and their tokens if any.
    bundles: Vec<(u32, Option<Bundle>)>,
    /// Lovelace deposited in this step that [`View::account`] does not show yet. Only in what-if
    /// runs.
    hidden_deposits: i64,
    step: u32,
    /// Instructions used so far, about.
    work: f64,
    simple: OneBig,
}

impl Strategy for Planner {
    fn new(settings: &Settings) -> Planner {
        Planner {
            settings: *settings,
            asked: 0,
            habits: Habits::of(0),
            table: CountTable::default(),
            usual_wealth: 0.0,
            kinds: Kinds::default(),
            bundles: vec![],
            hidden_deposits: 0,
            step: 0,
            work: 0.0,
            simple: OneBig::new(settings),
        }
    }

    fn pay(&mut self, view: &View, payment: &[Output]) -> Option<Tx> {
        self.asked += 1;
        if self.asked == 1 {
            self.habits = Habits::of(view.utxos.len());
            self.table = CountTable::new(self.habits.arrivals_per_payment);
        }
        let Some(effort) = self.effort(view) else {
            return self.simple.pay(view, payment);
        };
        let wallet = self.look(view, payment);
        let mut search = Search::new(&wallet, effort);
        let tx = search.cheapest();
        self.work += search.work;
        let tx = tx?;
        // Deposits wait whenever change does.
        if !(self.settings.deposits_at_once && self.settings.change_at_once) {
            self.hidden_deposits += tx.deposit as i64;
        }
        Some(tx)
    }
}

impl Planner {
    /// How much to search for this payment, so that there are instructions left for all that may
    /// follow. `None` if there are none to spare: then the simple rule must do. Counts what it takes
    /// to look at the wallet.
    fn effort(&mut self, view: &View) -> Option<&'static Effort> {
        let utxos = view.utxos.len() as f64;
        let tokens = view.utxos.iter().map(|u| u.assets.len()).sum::<usize>() as f64;
        let look = work::UTXO * utxos + work::TOKEN * tokens;
        let simple = work::SIMPLE_UTXO * utxos + work::SIMPLE_TOKEN * tokens;
        let left = MOST_WORK - self.work;
        let to_come = MOST_PAYMENTS.saturating_sub(self.asked) as f64;

        let left = left - look - work::DEAR_SEARCH;
        let effort = if left < simple * to_come {
            // The simple rule must be able to make every later payment, however many there are.
            None
        } else if left < (look + work::QUICK) * to_come / 2.0 {
            // A quick search should be: it is far better than the simple rule. Half of the payments
            // that may come is what to expect, and a full search until then is worth the risk.
            Some(&QUICK)
        } else {
            Some(&FULL)
        };
        self.work += if effort.is_some() { look } else { simple };
        effort
    }

    /// Learns from the wallet and the payment, and works out all that does not depend on the
    /// transaction.
    fn look<'a>(&'a mut self, view: &'a View, payment: &'a [Output]) -> Wallet<'a> {
        if self.step != view.step {
            self.step = view.step;
            self.hidden_deposits = 0;
        }

        let mut bundle = |assets: &Assets| {
            let tokens = self.kinds.numbered(assets);
            (!tokens.is_empty()).then(|| self.kinds.bundle(tokens))
        };
        // Most UTxOs were there before. Both lists are in the order of the ids.
        let mut known = std::mem::take(&mut self.bundles).into_iter().peekable();
        let bundles = view.utxos.iter().map(|u| {
            while known.next_if(|(id, _)| *id < u.id).is_some() {}
            let same = known.next_if(|(id, _)| *id == u.id);
            same.unwrap_or_else(|| (u.id, bundle(&u.assets)))
        });
        self.bundles = bundles.collect();
        let pending = view.pending.iter().map(|c| bundle(&c.assets));
        let pending: Vec<Option<Bundle>> = pending.collect();
        let needed = needed(&mut self.kinds, payment);

        let mut holders = vec![0; self.kinds.count()];
        let bundles = self.bundles.iter().map(|(_, bundle)| bundle);
        let bundles = bundles.chain(&pending).flatten();
        for token in bundles.flat_map(|b| &b.tokens) {
            holders[token.kind] += 1;
        }
        let to_come = payments_to_come(self.asked);
        self.kinds.learn(self.asked, &needed, holders, to_come);

        let coins = view.utxos.iter().map(|u| u.coin);
        let coins: u64 = coins.chain(view.pending.iter().map(|c| c.coin)).sum();
        let held = (coins + view.account) as i64 + self.hidden_deposits;
        self.usual_wealth += (held as f64 - self.usual_wealth) / self.asked as f64;
        Wallet::new(self, view, payment, needed, &pending, to_come, held)
    }
}

/// How many payments to expect after payment number `asked`. A scored wallet makes 60 to 240, each
/// number as likely as the others, so half of what is left to 240 is the honest guess.
///
/// But never fewer than 60. With the honest guess the planner lets the wallet go near payment 240:
/// it stops cutting tokens and making UTxOs that pay off later. That costs 0.3% under the scored
/// rules, and if wallets go on for 240 to 480 payments it is 40% worse than one big UTxO.
fn payments_to_come(asked: u32) -> usize {
    let left = if asked < 60 {
        150 - asked
    } else {
        240u32.saturating_sub(asked) / 2
    };
    left.max(60) as usize
}

/// The tokens that a payment sends, in the ledger's order.
fn needed(kinds: &mut Kinds, payment: &[Output]) -> Vec<kinds::Token> {
    let mut sum: BTreeMap<wallet::AssetId, u64> = BTreeMap::new();
    for (id, n) in payment.iter().flat_map(|o| &o.assets) {
        *sum.entry(*id).or_default() += n;
    }
    kinds.numbered(&sum.into_iter().collect())
}
