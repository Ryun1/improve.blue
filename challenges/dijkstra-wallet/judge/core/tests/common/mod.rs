//! Hand-made scenarios and transactions, and numbers for the random tests.
#![allow(dead_code)]

use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use wallet::ledger::{min_coin, Size, MAX_TX_SIZE};
use wallet::{AssetId, AssetName, Assets, Change, Output, Payee, Settings, Tx, Utxo, View};
use wallet_core::game::{Arrival, Shown, Step};
use wallet_core::{Ada, Class, Costs, Game, GenSettings, Invalid, Kinds, Scenario};

pub const ADA: u64 = 1_000_000;

pub fn kind(policy: u8, name: &[u8]) -> AssetId {
    AssetId {
        policy: [policy; 28],
        name: AssetName::new(name).unwrap(),
    }
}

pub fn arrival(key: u8, coin: u64, assets: Assets) -> Arrival {
    Arrival {
        key,
        index: 0,
        coin,
        assets,
    }
}

pub fn change(key: u8, coin: u64, assets: Assets) -> Change {
    Change { key, coin, assets }
}

/// ADA-only UTxOs on key 0.
pub fn coins(coins: &[u64]) -> Vec<Arrival> {
    coins.iter().map(|c| arrival(0, *c, vec![])).collect()
}

pub fn pay(coin: u64) -> Vec<Output> {
    vec![Output {
        payee: Payee::Base,
        coin,
        assets: vec![],
    }]
}

/// The starting wallet, then steps of (credit, payments).
pub fn scenario(keys: u8, start: Vec<Arrival>, steps: &[(u64, Vec<Vec<Output>>)]) -> Scenario {
    let first = Step {
        arrive: start,
        ..Step::default()
    };
    let rest = steps.iter().map(|(credit, payments)| Step {
        arrive: vec![],
        credit: *credit,
        payments: payments.clone(),
    });
    Scenario {
        class: Class::Small,
        keys,
        steps: [first].into_iter().chain(rest).collect(),
    }
}

/// A transaction with one ADA change output that takes the rest.
#[derive(Clone)]
pub struct Spend {
    /// `None` spends everything.
    pub inputs: Option<Vec<u32>>,
    pub withdraw: u64,
    pub deposit: u64,
    pub fee: u64,
    /// Added to the change without coming from anywhere.
    pub extra: u64,
}

impl Default for Spend {
    fn default() -> Spend {
        Spend {
            inputs: None,
            withdraw: 0,
            deposit: 0,
            fee: 300_000,
            extra: 0,
        }
    }
}

impl Spend {
    pub fn these(inputs: &[u32]) -> Spend {
        Spend {
            inputs: Some(inputs.to_vec()),
            ..Spend::default()
        }
    }

    pub fn tx(&self, view: &View, payment: &[Output]) -> Tx {
        let all = || view.utxos.iter().map(|u| u.id).collect();
        let inputs = self.inputs.clone().unwrap_or_else(all);
        let spent = view.utxos.iter().filter(|u| inputs.contains(&u.id));
        let coin = spent.map(|u| u.coin).sum::<u64>() + self.withdraw + self.extra
            - payment.iter().map(|o| o.coin).sum::<u64>()
            - self.deposit
            - self.fee;
        Tx {
            inputs,
            change: vec![change(0, coin, vec![])],
            fee: self.fee,
            withdraw: self.withdraw,
            deposit: self.deposit,
        }
    }
}

type Moves<'a> = Vec<Box<dyn Fn(&View, &[Output]) -> Option<Tx> + 'a>>;
pub type Move<'a> = &'a dyn Fn(&View, &[Output]) -> Option<Tx>;

pub struct Played {
    /// What the strategy saw at each payment.
    pub views: Vec<View>,
    pub result: Result<Costs, Invalid>,
    pub shown: Shown,
}

/// Plays one move per payment.
pub fn play(scenario: &Scenario, settings: Settings, moves: &[Move]) -> Played {
    let mut game = Game::new(scenario, settings);
    let mut views = vec![];
    while let Some((view, payment)) = game.next() {
        let tx = moves[views.len()](&view, &payment);
        views.push(view);
        if let Err(e) = game.reply(tx) {
            assert!(game.next().is_none(), "nothing comes after an invalid one");
            return Played {
                views,
                result: Err(e),
                shown: game.shown(),
            };
        }
    }
    assert_eq!(views.len(), moves.len());
    let shown = game.shown();
    Played {
        views,
        result: Ok(game.finish()),
        shown,
    }
}

/// The same with a [`Spend`] for each payment.
pub fn spend(scenario: &Scenario, settings: Settings, spends: &[Spend]) -> Played {
    let moves: Moves = spends
        .iter()
        .map(|s| Box::new(|v: &View, p: &[Output]| Some(s.tx(v, p))) as _)
        .collect();
    let moves: Vec<Move> = moves.iter().map(|m| &**m).collect();
    play(scenario, settings, &moves)
}

/// SplitMix64: numbers for tests.
pub struct Dice(pub u64);

impl Dice {
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    pub fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }

    pub fn pick<T: Copy>(&mut self, from: &[T]) -> T {
        from[self.below(from.len() as u64) as usize]
    }

    /// Any size of number is as likely as any other.
    pub fn amount(&mut self) -> u64 {
        self.next() >> self.below(64)
    }

    /// Canonical assets, up to `most` of them, in few or many policies.
    pub fn assets(&mut self, most: u64) -> Assets {
        let policies = self.pick(&[1, 3, 256]);
        let mut all: Assets = (0..self.below(most + 1))
            .map(|_| {
                let policy = self.below(policies) as u8;
                let name = self.next().to_le_bytes().repeat(4);
                let id = kind(policy, &name[..self.below(33) as usize]);
                (id, self.amount().max(1))
            })
            .collect();
        all.sort_by_key(|a| a.0);
        all.dedup_by_key(|a| a.0);
        all
    }
}

/// Breaks a transaction in one of many ways, some of which leave it valid.
pub fn damage(d: &mut Dice, tx: &mut Tx) {
    let at = d.below(tx.change.len().max(1) as u64) as usize;
    let mut nothing = change(0, 0, vec![]);
    let c = tx.change.get_mut(at).unwrap_or(&mut nothing);
    match d.below(24) {
        0 => tx.inputs.push(d.amount() as u32),
        1 => tx.inputs.extend_from_within(..),
        2 => tx.inputs.truncate(d.below(3) as usize),
        3 => tx.inputs.extend(0..d.below(500) as u32),
        4 => tx.inputs.reverse(),
        5 => tx.withdraw = d.amount(),
        6 => tx.withdraw += 1,
        7 => tx.deposit = d.amount(),
        8 => tx.fee = d.amount(),
        9 => {
            // As much less as the change gets more.
            let less = d.pick(&[1, 44, 176, 10_000]).min(tx.fee);
            tx.fee -= less;
            c.coin += less;
        }
        10 => c.coin = d.amount(),
        11 => c.coin = c.coin.wrapping_add(d.pick(&[1, u64::MAX])),
        12 => c.key = d.amount() as u8,
        13 => c.key = c.key.wrapping_add(1),
        14 => {
            let most = d.pick(&[4, 4, 300]);
            c.assets = d.assets(most);
        }
        15 => c.assets.reverse(),
        16 => c.assets.extend_from_within(..),
        17 => c.assets.iter_mut().for_each(|a| a.1 = d.amount()),
        18 => drop(c.assets.pop()),
        19 => tx.change.truncate(at),
        20 => tx.change.extend_from_within(..),
        21 => tx.change = vec![change(1, ADA, d.assets(2)); d.below(600) as usize],
        22 => {
            // The least coin of an ADA-only output, or 1 below.
            let coin = 969_750 - d.below(2);
            c.coin = c.coin.saturating_sub(coin);
            tx.change.push(change(0, coin, vec![]));
        }
        _ => {
            let all = std::mem::take(&mut tx.change).into_iter();
            let assets = all.flat_map(|c| {
                tx.deposit += c.coin;
                c.assets
            });
            let mut assets: Assets = assets.collect();
            assets.sort_by_key(|a| a.0);
            let coin = tx.deposit.min(30 * ADA);
            tx.deposit -= coin;
            tx.change.push(change(0, coin, assets));
        }
    }
}

/// A valid transaction that makes the payment, found by chance: any inputs,
/// keys, split of the change, withdrawal and deposit. `None` if chance finds
/// none.
pub fn wander(d: &mut Dice, view: &View, payment: &[Output]) -> Option<Tx> {
    let mut need: BTreeMap<AssetId, u64> = BTreeMap::new();
    for (id, n) in payment.iter().flat_map(|o| &o.assets) {
        *need.entry(*id).or_default() += n;
    }
    let mut order: Vec<_> = view.utxos.iter().map(|u| (d.next(), u)).collect();
    order.sort_by_key(|o| o.0);
    let useful = |u: &&Utxo| u.assets.iter().any(|a| need.contains_key(&a.0));
    let (first, others): (Vec<&Utxo>, _) = order.into_iter().map(|o| o.1).partition(useful);
    let mut inputs = first;
    let mut others: Vec<&Utxo> = others;
    for _ in 0..d.pick(&[1, 1, 2, 5, 40]) {
        inputs.extend(others.pop());
    }
    let part = d.below(view.account + 1);
    let withdraw = d.pick(&[0, 0, view.account, part]);
    let (kinds, pieces) = (d.pick(&[1, 5, 40]), d.pick(&[0, 0, 1, 5, 30]));
    loop {
        let tx = assemble(d, view, payment, &inputs, withdraw, kinds, pieces);
        let tx = tx.or_else(|| assemble(d, view, payment, &inputs, withdraw, 40, 0));
        if tx.is_some() {
            return tx;
        }
        inputs.push(others.pop()?);
    }
}

/// Spends exactly `inputs`. Token change goes in outputs of `kinds` kinds, ADA
/// in `pieces` small outputs and one large one, if there is as much.
fn assemble(
    d: &mut Dice,
    view: &View,
    payment: &[Output],
    inputs: &[&Utxo],
    withdraw: u64,
    kinds: usize,
    pieces: u64,
) -> Option<Tx> {
    let mut left: BTreeMap<AssetId, u64> = BTreeMap::new();
    for (id, n) in inputs.iter().flat_map(|u| &u.assets) {
        *left.entry(*id).or_default() += n;
    }
    for (id, n) in payment.iter().flat_map(|o| &o.assets) {
        let has = left.get_mut(id)?;
        *has = has.checked_sub(*n)?;
    }
    let left: Assets = left.into_iter().filter(|a| a.1 > 0).collect();
    let mut key = || d.below(view.keys.into()) as u8;
    let mut out: Vec<Change> = left
        .chunks(kinds)
        .map(|a| change(key(), min_coin(a), a.to_vec()))
        .collect();
    out.extend((0..pieces).map(|i| change(key(), 2 * ADA + i, vec![])));
    let last = key();

    let coins = inputs.iter().map(|u| u.coin).sum::<u64>() + withdraw;
    let paid = payment.iter().map(|o| o.coin).sum::<u64>();
    let rest = coins.checked_sub(paid + out.iter().map(|c| c.coin).sum::<u64>())?;
    let mut deposit = if d.below(4) == 0 {
        d.below(rest / 2 + 1)
    } else {
        0
    };
    if inputs.is_empty() {
        return None;
    }
    let mut size = Size::of_payment(payment);
    inputs.iter().for_each(|u| size.input(u.index));
    out.iter().for_each(|c| size.change(c.coin, &c.assets));
    let mut keys: Vec<u8> = inputs.iter().map(|u| u.key).collect();
    keys.sort_unstable();
    keys.dedup();
    (size.keys, size.withdraw, size.deposit) = (keys.len(), withdraw, deposit);
    let bare = size;
    size.change(rest, &[]);
    let mut fee = size.min_fee();
    match rest.checked_sub(deposit + fee) {
        Some(coin) if coin >= min_coin(&[]) => out.push(change(last, coin, vec![])),
        _ => {
            // Too little for an output: all of it is the fee.
            deposit = 0;
            fee = rest;
            if fee < bare.min_fee() + 4 * 44 {
                return None;
            }
        }
    }
    (size.bytes(fee) <= MAX_TX_SIZE).then(|| Tx {
        inputs: inputs.iter().map(|u| u.id).collect(),
        change: out,
        fee,
        withdraw,
        deposit,
    })
}

/// Reads the generator's settings as `lab/gen.py` writes them.
pub fn gen_settings<'a>(texts: impl Iterator<Item = &'a str>) -> GenSettings {
    let mut s = GenSettings::default();
    for text in texts {
        let (name, value) = text.split_once('=').expect("name=value");
        match name {
            "account_share" => s.account_share = value.parse().unwrap(),
            "payee_accounts" => s.payee_accounts = value == "yes",
            "kinds" => {
                s.kinds = match value {
                    "none" => Kinds::None,
                    "many" => Kinds::Many,
                    _ => panic!("{text}"),
                }
            }
            "ada" => {
                s.ada = match value {
                    "low" => Ada::Low,
                    _ => panic!("{text}"),
                }
            }
            "length" => {
                let (least, most) = value.split_once(',').unwrap();
                s.length = (least.parse().unwrap(), most.parse().unwrap());
            }
            _ => panic!("no such setting: {text}"),
        }
    }
    s
}

/// Makes the scenarios of a file by `scenarios.py`: how many, and the class,
/// name and settings of those that are not the lab's.
pub fn compare(file: &str) -> (usize, Vec<String>) {
    let (mut all, mut differ) = (0, vec![]);
    for line in file.lines() {
        let mut words = line.split(' ');
        let settings = words.next().unwrap();
        let gen = gen_settings(settings.split('+').filter(|s| *s != "-"));
        let class = Class::from_name(words.next().unwrap()).unwrap();
        let prefix = words.next().unwrap();
        let first: usize = words.next().unwrap().parse().unwrap();
        for (i, want) in (first..).zip(words) {
            let name = format!("{prefix}/{i}");
            let text = wallet_core::gen::text(&wallet_core::scenario(class, &name, &gen));
            let hash = Sha256::digest(text);
            let hash = u32::from_be_bytes(*hash.first_chunk().unwrap());
            if format!("{hash:08x}") != want {
                differ.push(format!("{} {name} {settings}", class.name()));
            }
            all += 1;
        }
    }
    (all, differ)
}

/// Game `i` of a set: valid transactions made by chance, under every setting in turn, and with
/// `one_in` one reply in so many damaged. As a transcript, for the independent checker.
pub fn wandering(i: u64, prefix: &str, one_in: Option<u64>) -> String {
    let class = Class::ALL[i as usize % 3];
    let rules = i / 3 % 4;
    let gen = GenSettings {
        payee_accounts: i / 12 % 3 == 1,
        kinds: if i / 12 % 5 == 2 {
            Kinds::Many
        } else {
            Kinds::Mainnet
        },
        ..GenSettings::default()
    };
    let settings = Settings {
        change_at_once: rules != 1,
        deposits_at_once: rules != 2,
        failed_payment: 1_000_000 * (i % 7),
    };
    let scenario = wallet_core::scenario(class, &format!("{}/{i}", prefix), &gen);
    let mut dice = Dice(i);
    let mut game = Game::new(&scenario, settings);
    let mut replies = vec![];
    let mut result = None;
    while let Some((view, payment)) = game.next() {
        let mut tx = wander(&mut dice, &view, &payment);
        if one_in.is_some_and(|n| dice.below(n) == 0) {
            tx.iter_mut().for_each(|tx| damage(&mut dice, tx));
        }
        replies.push(tx.clone());
        result = game.reply(tx).err();
    }
    let result = result.map_or_else(|| Ok(game.finish()), Err);
    wallet_core::transcript::write(&scenario, &settings, &replies, &result)
}
