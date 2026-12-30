//! The scenarios, a port of `lab/gen.py`, whose first comment says how the keys
//! of `traffic.json` combine and which choices the data does not settle.
//!
//! The same name always gives the same scenario, on every machine. Its parts
//! come from separate streams, so that nothing a strategy sees tells of what is
//! to come: the number of arrivals does not depend on how many payments a step
//! has, and the arrivals of a step are drawn before its payments. The streams
//! are SHA-256 in counter mode, because a strategy sees many drawn numbers: an
//! ordinary generator would give away its state, and with it the future.
//! **The name must hold a secret too long to guess**, or an entry can make the
//! scenario itself.

mod books;
mod income;
mod stream;
mod tokens;
mod traffic;

use crate::game::{Arrival, Class, Scenario, Step};
use books::{Coin, Held, Out};
use income::{Income, FREE};
use std::fmt::Write;
use stream::{quantile, sum, Stream};
use tokens::Tokens;
use traffic::{Shape, Table, Traffic, Wallet};
use wallet::{AssetId, Assets, Output, Payee};

const MOST_KEYS: u64 = 8;
/// How many kinds [`Kinds::Many`] is.
const MANY: u64 = 40;

/// Which wallets play.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Kinds {
    /// As on mainnet.
    #[default]
    Mainnet,
    /// Without any tokens.
    None,
    /// With 40 kinds of token or more at the start.
    Many,
}

/// How much ADA the wallets start with.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Ada {
    /// As on mainnet.
    #[default]
    Mainnet,
    /// Only the quarter of each class's wallets that has the least.
    Low,
}

/// What the unranked what-if runs change. Scored runs have the default.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GenSettings {
    /// The share of arrivals that go to the account.
    pub account_share: f64,
    /// ADA for addresses with a stake part goes to the payee's account.
    pub payee_accounts: bool,
    pub kinds: Kinds,
    pub ada: Ada,
    /// The fewest and the most payments.
    pub length: (u32, u32),
}

impl Default for GenSettings {
    fn default() -> GenSettings {
        GenSettings {
            account_share: 0.15,
            payee_accounts: false,
            kinds: Kinds::Mainnet,
            ada: Ada::Mainnet,
            length: (60, 240),
        }
    }
}

/// The scenario of this name.
///
/// Panics on settings that make no sense, and if the books find no possible
/// payment in 5,000 steps, which has not been seen.
pub fn scenario(class: Class, name: &str, settings: &GenSettings) -> Scenario {
    make(Traffic::mainnet(), class, name, settings)
}

fn make(traffic: &Traffic, class: Class, name: &str, settings: &GenSettings) -> Scenario {
    let (least, most) = settings.length;
    assert!(0 < least && least <= most && (0.0..=1.0).contains(&settings.account_share));
    let name = format!("dijkstra-wallet:{}:{name}:", class.name());
    let stream = |part: &str| Stream::new(&format!("{name}{part}"));
    let habits = traffic.of(class);

    let mut tokens = Tokens::new(traffic, class, stream("names"));
    let (keys, mut utxos, mut account) = opening(
        &mut stream("wallet"),
        &habits.wallets,
        &mut tokens,
        settings,
    );
    // Of its own, so that it changes nothing else. The lab has no indexes.
    let mut indexes = stream("indexes");
    let mut arrivals = |ids: &[AssetId], coins: &[Coin]| -> Vec<Arrival> {
        let coins = coins.iter().map(|u| Arrival {
            key: u.key,
            index: indexes.below(2) as u16,
            coin: u.coin,
            assets: canonical(ids, &u.assets),
        });
        coins.collect()
    };
    let mut steps = vec![Step {
        arrive: arrivals(&tokens.ids, &utxos),
        credit: account,
        payments: vec![],
    }];

    let length = stream("length").between(least.into(), most.into());
    let (mut arrive, mut pay) = (stream("arrivals"), stream("payments"));
    let with_tokens = utxos.iter().filter(|u| !u.assets.is_empty());
    let locked = with_tokens.map(|u| u.least).sum();
    let start = utxos.iter().map(|u| u.coin).sum::<u64>() + account;
    let income = Income::new(habits, start, locked, settings.account_share);
    let payments_per_step = {
        let weighted = traffic.burst.iter().map(|(k, p)| *k as f64 * p);
        sum(weighted) / sum(traffic.burst.iter().map(|e| e.1))
    };
    let (mut paid, mut came, mut idle) = (0, 0, 0);
    while paid < length {
        let each = habits.arrivals_per_payment;
        let behind = each * paid as f64 - came as f64;
        // A little less or more if more or fewer than that have come so far.
        let lean = (1.0 + behind / 5.0).clamp(0.2, 2.0);
        let many = arrive.poisson(each * payments_per_step * lean);
        came += many;

        // Staking rewards now and then.
        let mut credit = if steps.len() % 20 == 0 {
            income.level / 5000
        } else {
            0
        };
        let have = utxos.iter().map(|u| u.coin).sum::<u64>() + account;
        let first = utxos.len();
        for _ in 0..many {
            let shape = arrive.choice(&habits.arrival_pool);
            let direct = arrive.unit() < settings.account_share;
            let amount = income.amount(&mut arrive, have);
            if direct {
                credit += amount;
                continue;
            }
            let assets = if shape.kinds > 0 && settings.kinds != Kinds::None {
                let fresh = tokens.fresh();
                tokens.bundle(&mut arrive, shape.kinds, shape.policies, fresh)
            } else {
                vec![]
            };
            let key = arrive.below(keys) as u8;
            let coin = if income.is_income(shape) {
                amount
            } else {
                shape.coin
            };
            utxos.push(Coin::new(&tokens.ids, key, coin, assets));
        }
        account += credit;
        let mut step = Step {
            arrive: arrivals(&tokens.ids, &utxos[first..]),
            credit,
            payments: vec![],
        };

        for _ in 0..pick(&mut pay, &traffic.burst).min(length - paid) {
            let Some((mut outs, done)) =
                payment(&mut pay, traffic, class, settings, &tokens, &utxos, account)
            else {
                break;
            };
            tokens.send(outs.iter().map(|o| &o.assets));
            let mut spent = vec![false; utxos.len()];
            done.inputs.iter().for_each(|i| spent[*i] = true);
            let mut spent = spent.into_iter();
            utxos.retain(|_| !spent.next().expect("one each"));
            utxos.extend(done.change);
            account = 0;
            paid += 1;
            if settings.payee_accounts {
                let bare = |o: &&mut Out| o.payee == Payee::Base && o.assets.is_empty();
                let bare = outs.iter_mut().filter(bare);
                bare.for_each(|o| o.payee = Payee::Account);
            }
            let outs = outs.iter().map(|o| Output {
                payee: o.payee,
                coin: o.coin,
                assets: canonical(&tokens.ids, &o.assets),
            });
            step.payments.push(outs.collect());
        }
        idle = if step.payments.is_empty() {
            idle + 1
        } else {
            0
        };
        assert!(idle <= 5000, "no payment is possible in {name}");
        steps.push(step);
    }
    Scenario {
        class,
        keys: keys as u8,
        steps,
    }
}

fn pick(r: &mut Stream, table: &Table) -> u64 {
    table[r.weighted(table.iter().map(|e| e.1))].0
}

fn canonical(ids: &[AssetId], assets: &Held) -> Assets {
    let mut assets: Assets = assets.iter().map(|(k, n)| (ids[*k], *n)).collect();
    assets.sort_unstable_by_key(|a| a.0);
    assets
}

/// How many keys the wallet has, its first UTxOs, and what is in its account.
fn opening(
    r: &mut Stream,
    wallets: &[Wallet],
    tokens: &mut Tokens,
    settings: &GenSettings,
) -> (u64, Vec<Coin>, u64) {
    let kinds = settings.kinds;
    // Others have probably just sent nearly everything.
    let able = |w: &&Wallet| {
        let spare = |u: &Shape| u.coin as i64 - u.rough_min_ada() as i64;
        w.account as i64 + w.utxos.iter().map(spare).sum::<i64>() >= FREE as i64
    };
    let mut choices: Vec<&Wallet> = wallets.iter().filter(able).collect();
    if choices.is_empty() {
        choices = wallets.iter().collect();
    }
    if settings.ada == Ada::Low {
        choices.sort_by_key(|w| w.account + w.utxos.iter().map(|u| u.coin).sum::<u64>());
        choices.truncate(choices.len().div_ceil(4));
    }
    if kinds == Kinds::Many {
        let many = |w: &&&Wallet| w.utxos.iter().map(|u| u.kinds).sum::<u64>() >= MANY;
        let some: Vec<&Wallet> = choices.iter().filter(many).copied().collect();
        if !some.is_empty() {
            choices = some;
        }
    }
    let wallet = r.choice(&choices);
    let keys = wallet.addresses.clamp(1, MOST_KEYS);
    // Amounts are rounded to 2 digits in the file.
    let unround = |r: &mut Stream, n: u64| (n as f64 * r.uniform(0.95, 1.05)) as u64;
    let mut utxos = vec![];
    for shape in &wallet.utxos {
        let assets = if shape.kinds > 0 && kinds != Kinds::None {
            tokens.bundle(r, shape.kinds, shape.policies, 0.8)
        } else {
            vec![]
        };
        let key = r.below(keys) as u8;
        let coin = unround(r, shape.coin);
        utxos.push(Coin::new(&tokens.ids, key, coin, assets));
    }
    // There may be no such wallet in the class, or kinds that came twice.
    while kinds == Kinds::Many && tokens.count() < MANY {
        let i = r.below(utxos.len() as u64) as usize;
        let more = tokens.bundle(r, 5.min(MANY - tokens.count()), 5, 1.0);
        let Coin { key, coin, .. } = utxos[i];
        let mut all = utxos[i].assets.clone();
        all.extend_from_slice(&more);
        let joined = Coin::new(&tokens.ids, key, coin, all);
        // With the longest coin there is.
        if 9 + joined.size <= crate::model::MAX_VALUE_SIZE {
            utxos[i] = joined;
        } else {
            utxos.push(Coin::new(&tokens.ids, key, 0, more));
        }
    }
    let account = match wallet.account {
        0 => 0,
        funds => unround(r, funds),
    };
    tokens.started();
    (keys, utxos, account)
}

/// One payment and the books' transaction that makes it, or `None` if the books
/// could not make even a small one.
fn payment(
    r: &mut Stream,
    traffic: &Traffic,
    class: Class,
    settings: &GenSettings,
    tokens: &Tokens,
    utxos: &[Coin],
    account: u64,
) -> Option<(Vec<Out>, books::Paid)> {
    let count = pick(r, &traffic.payees);
    let have = utxos.iter().map(|u| u.coin).sum::<u64>() + account;
    let total = quantile(&traffic.of(class).payment_share, r.unit()) * have as f64;
    let mut weights: Vec<f64> = (0..count).map(|_| r.unit() + 0.1).collect();
    let all = sum(weights.iter().copied());
    weights.iter_mut().for_each(|w| *w /= all);

    let mut held = tokens.held();
    let mut outs = vec![];
    for _ in 0..count {
        let payee = if r.unit() < traffic.no_stake_part {
            Payee::NoStake
        } else {
            Payee::Base
        };
        let mut assets = vec![];
        if settings.kinds != Kinds::None && r.unit() < traffic.token_output {
            let n = pick(r, &traffic.token_output_kinds);
            assets = tokens.draw(r, n, &held);
            assets.iter().for_each(|(k, n)| held[*k] -= n);
        }
        outs.push(Out {
            payee,
            coin: 0,
            assets,
        });
    }
    for mut outs in attempts(outs, utxos) {
        let ask = (total, &weights[..outs.len()]);
        if let Some(done) = books::pay(&tokens.ids, utxos, account, &mut outs, Some(ask)) {
            return Some((outs, done));
        }
    }
    None
}

/// The payment as it was drawn, then easier ones: its tokens may be spread over
/// too many UTxOs for one transaction. So what a single UTxO has of each kind,
/// if that is enough for all outputs; no tokens; and only the first payee.
fn attempts(outs: Vec<Out>, utxos: &[Coin]) -> Vec<Vec<Out>> {
    let bare = |outs: &[Out]| -> Vec<Out> {
        let outs = outs.iter().map(|o| Out {
            assets: vec![],
            ..*o
        });
        outs.collect()
    };
    let mut all = vec![outs.clone()];
    if outs.iter().any(|o| !o.assets.is_empty()) {
        let wanted = books::add_up(outs.iter().map(|o| &o.assets));
        let most = |k| utxos.iter().map(|u| u.holds(k)).max().unwrap_or(0);
        let most: Held = wanted.iter().map(|(k, _)| (*k, most(*k))).collect();
        let cap = |k| most.iter().find(|m| m.0 == k).map_or(0, |m| m.1);
        let mut one = outs.clone();
        for (k, n) in one.iter_mut().flat_map(|o| &mut o.assets) {
            *n = cap(*k).min(*n);
        }
        let sums = books::add_up(one.iter().map(|o| &o.assets));
        if sums.iter().all(|(k, n)| *n <= cap(*k)) {
            all.push(one);
        }
        all.push(bare(&outs));
    }
    all.push(bare(&outs[..1]));
    all
}

/// A scenario as text, without the indexes, which the lab's do not have:
/// `tests/scenarios.py` writes the same, to compare the two.
#[doc(hidden)]
pub fn text(s: &Scenario) -> String {
    let assets = |assets: &Assets| -> String {
        let each = assets.iter().map(|(id, n)| format!(" {id:?}={n}"));
        each.collect()
    };
    let mut o = format!("keys {}\n", s.keys);
    let mut line = |line: String| writeln!(o, "{line}").expect("a string takes all");
    for step in &s.steps {
        line(format!("step {}", step.credit));
        for a in &step.arrive {
            line(format!("arrive {} {}{}", a.key, a.coin, assets(&a.assets)));
        }
        for p in &step.payments {
            line("pay".into());
            for out in p {
                let bytes = match out.payee {
                    Payee::Base => 57,
                    Payee::NoStake => 29,
                    Payee::Account => 0,
                };
                line(format!("to {bytes} {}{}", out.coin, assets(&out.assets)));
            }
        }
    }
    o
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game::Game;
    use crate::model;
    use wallet::{Change, Settings, Tx, View};

    /// The books' wallet as a strategy. The books take a payment's kinds in the order
    /// in which they were drawn, which a payment does not show; this one takes them
    /// in ascending order, or `backwards`.
    fn witness(view: &View, payment: &[Output], backwards: bool) -> Option<Tx> {
        let assets = view.utxos.iter().map(|u| &u.assets);
        let assets = assets.chain(payment.iter().map(|o| &o.assets));
        let mut ids: Vec<AssetId> = assets.flatten().map(|a| a.0).collect();
        ids.sort();
        ids.dedup();
        let held = |assets: &Assets| -> Held {
            let each = assets.iter();
            let each = each.map(|(id, n)| (ids.binary_search(id).unwrap(), *n));
            if backwards {
                each.rev().collect()
            } else {
                each.collect()
            }
        };
        let utxos = view.utxos.iter();
        let coins = utxos.map(|u| Coin::new(&ids, u.key, u.coin, held(&u.assets)));
        let coins: Vec<Coin> = coins.collect();
        let outs = payment.iter().map(|o| Out {
            payee: o.payee,
            coin: o.coin,
            assets: held(&o.assets),
        });
        let mut outs: Vec<Out> = outs.collect();
        let paid = books::pay(&ids, &coins, view.account, &mut outs, None)?;
        let into = paid.inputs.iter().map(|i| coins[*i].coin).sum::<u64>() + view.account;
        let change = paid.change.iter().map(|c| Change {
            key: c.key,
            coin: c.coin,
            assets: canonical(&ids, &c.assets),
        });
        let change: Vec<Change> = change.collect();
        let out = change
            .iter()
            .map(|c| c.coin)
            .chain(outs.iter().map(|o| o.coin));
        Some(Tx {
            inputs: paid.inputs.iter().map(|i| view.utxos[*i].id).collect(),
            fee: into - out.sum::<u64>(),
            change,
            withdraw: view.account,
            deposit: 0,
        })
    }

    /// Makes scenarios and checks that they are what the rules expect, and that
    /// the books' wallet makes every payment under the rules.
    fn playable(traffic: &Traffic, class: Class, settings: &GenSettings, names: u32) {
        for i in 0..names {
            let s = make(traffic, class, &format!("test/{i}"), settings);
            assert!((1..=8).contains(&s.keys));
            for step in &s.steps {
                for a in &step.arrive {
                    let value = model::value_size(a.coin, &a.assets);
                    assert!(a.key < s.keys && a.index < 2 && value <= model::MAX_VALUE_SIZE);
                    assert!(a.coin >= model::min_ada(model::output_size(57, value)));
                }
                for o in step.payments.iter().flatten() {
                    let address = if o.payee == Payee::NoStake { 29 } else { 57 };
                    let value = model::value_size(o.coin, &o.assets);
                    assert!(o.coin >= model::min_ada(model::output_size(address, value)));
                    assert!(value <= model::MAX_VALUE_SIZE);
                    let account = o.payee == Payee::Account;
                    let bare = o.payee == Payee::Base && o.assets.is_empty();
                    assert!(if settings.payee_accounts {
                        !bare
                    } else {
                        !account
                    });
                }
            }
            // The order decides which UTxOs are spent, and with little ADA to spare the
            // wrong ones can leave it stuck later. One play that makes every payment is
            // enough to show that they can be made.
            let play = |backwards| {
                let mut game = Game::new(&s, Settings::SCORED);
                while let Some((view, payment)) = game.next() {
                    game.reply(witness(&view, &payment, backwards)).unwrap();
                }
                game.finish()
            };
            let mut costs = play(false);
            if costs.failed > 0 {
                costs = play(true);
            }
            assert_eq!(costs.failed, 0, "{class:?} {i}");
            let (least, most) = settings.length;
            assert!((least.into()..=most.into()).contains(&costs.asked));
        }
    }

    #[test]
    fn every_payment_can_be_made() {
        for class in Class::ALL {
            playable(Traffic::mainnet(), class, &GenSettings::default(), 30);
            let low = GenSettings {
                ada: Ada::Low,
                ..GenSettings::default()
            };
            playable(Traffic::mainnet(), class, &low, 30);
            for kinds in [Kinds::None, Kinds::Many] {
                for account_share in [0.0, 1.0] {
                    let settings = GenSettings {
                        account_share,
                        payee_accounts: account_share > 0.0,
                        kinds,
                        length: (1, 40),
                        ..GenSettings::default()
                    };
                    playable(Traffic::mainnet(), class, &settings, 10);
                }
            }
        }
    }

    /// Wallets that mainnet did not show us, as in `lab/test_payable.py`.
    #[test]
    fn odd_wallets_can_pay() {
        let play = |class: Class, account: u64, shapes: &[(u64, u64, u64)], n: usize| {
            let mut traffic = Traffic::mainnet().clone();
            let shape = |&(coin, kinds, policies): &(u64, u64, u64)| Shape {
                coin,
                kinds,
                policies,
            };
            traffic.of_mut(class).wallets = vec![Wallet {
                addresses: 20,
                account,
                utxos: shapes.iter().map(shape).cycle().take(n).collect(),
            }];
            playable(&traffic, class, &GenSettings::default(), 5);
        };
        // ADA mostly locked, tokens everywhere, a single UTxO, a rich one.
        play(Class::Medium, 0, &[(1_400_000, 3, 3)], 21);
        play(Class::Medium, 0, &[(300_000_000, 60, 20)], 6);
        for one in [
            (970_000, 0, 0),
            (90_000_000, 120, 40),
            (10u64.pow(15), 0, 0),
        ] {
            play(Class::Small, 0, &[one], 1);
        }
        // Nearly everything in the account.
        play(Class::Small, 90_000_000, &[(970_000, 0, 0)], 1);
        // Too full of tokens to be moved at once.
        play(Class::Large, 0, &[(40_000_000, 100, 100)], 60);
    }

    /// Whole balances of every kind, and the whole wallet's ADA often.
    #[test]
    fn everything_can_be_sent_every_time() {
        let mut traffic = Traffic::mainnet().clone();
        traffic.token_all_many = 1.0;
        traffic.token_output = 0.9;
        for class in Class::ALL {
            let habits = traffic.of_mut(class);
            habits.kinds_moving = 1.0;
            let some = (0..10).map(|i| 0.05 * i as f64);
            habits.payment_share = some.chain([1.0; 11]).collect();
            playable(&traffic, class, &GenSettings::default(), 5);
        }
    }

    /// The same wallet with another length: nothing differs before the shorter
    /// one ends, so nothing tells how long a game will be.
    #[test]
    fn the_length_does_not_show() {
        for class in Class::ALL {
            let [short, long] = [30, 60].map(|n| {
                let settings = GenSettings {
                    length: (n, n),
                    ..GenSettings::default()
                };
                scenario(class, "long", &settings).steps
            });
            let last = short.len() - 1;
            assert_eq!(short[..last], long[..last]);
            assert_eq!(short[last].arrive, long[last].arrive);
            let payments = &short[last].payments;
            assert!(long[last].payments.starts_with(payments));
        }
    }
}
