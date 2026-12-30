//! What mainnet's wallets look like and do: `traffic.json`, a copy of the
//! lab's. `lab/data/README.md` says what its keys mean and how they came about.

use crate::game::Class;
use crate::json::Json;
use std::sync::OnceLock;

/// A UTxO without names: how many kinds of token it holds, of how many
/// policies.
#[derive(Clone, Copy, Debug)]
pub struct Shape {
    pub coin: u64,
    pub kinds: u64,
    pub policies: u64,
}

impl Shape {
    /// About its minimum of lovelace.
    pub fn rough_min_ada(&self) -> u64 {
        let map = if self.kinds > 0 { 3 } else { 0 };
        (160 + 65 + map + 32 * self.policies + 18 * self.kinds) * 4310
    }
}

#[derive(Clone, Debug)]
pub struct Wallet {
    pub addresses: u64,
    /// Lovelace in its staking account.
    pub account: u64,
    pub utxos: Vec<Shape>,
}

/// Numbers, ascending, and how often each comes.
pub type Table = Vec<(u64, f64)>;

/// What depends on the class.
#[derive(Clone, Debug)]
pub struct Habits {
    pub wallets: Vec<Wallet>,
    pub arrivals_per_payment: f64,
    pub arrival_pool: Vec<Shape>,
    pub kinds_moving: f64,
    /// Quantiles, evenly spaced.
    pub payment_share: Vec<f64>,
}

#[derive(Clone, Debug)]
pub struct Traffic {
    classes: [Habits; 3],
    pub burst: Table,
    pub payees: Table,
    pub no_stake_part: f64,
    pub token_output: f64,
    pub token_output_kinds: Table,
    pub token_all_many: f64,
    pub kind_repeat: Vec<f64>,
}

impl Traffic {
    pub fn mainnet() -> &'static Traffic {
        static TRAFFIC: OnceLock<Traffic> = OnceLock::new();
        TRAFFIC.get_or_init(|| {
            Traffic::parse(include_str!("../../traffic.json")).expect("a good traffic.json")
        })
    }

    pub fn of(&self, class: Class) -> &Habits {
        &self.classes[class as usize]
    }

    #[cfg(test)]
    pub fn of_mut(&mut self, class: Class) -> &mut Habits {
        &mut self.classes[class as usize]
    }

    fn parse(text: &str) -> Option<Traffic> {
        let json = Json::parse(text)?;
        let number = |key: &str| json.get(key)?.number::<f64>();
        let habits = |class: Class| {
            let of = |key: &str| json.get(key)?.get(class.name());
            Some(Habits {
                wallets: list(of("wallets")?, |w| {
                    Some(Wallet {
                        addresses: w.get("addresses")?.number()?,
                        account: w.get("account")?.number()?,
                        utxos: list(w.get("utxos")?, shape)?,
                    })
                })?,
                arrivals_per_payment: of("arrivals_per_payment")?.number()?,
                arrival_pool: list(of("arrival_pool")?, shape)?,
                kinds_moving: of("kinds_moving")?.number()?,
                payment_share: list(of("payment_share")?, Json::number)?,
            })
        };
        Some(Traffic {
            classes: [
                habits(Class::Small)?,
                habits(Class::Medium)?,
                habits(Class::Large)?,
            ],
            burst: table(json.get("burst")?)?,
            payees: table(json.get("payees")?)?,
            no_stake_part: number("no_stake_part")?,
            token_output: number("token_output")?,
            token_output_kinds: table(json.get("token_output_kinds")?)?,
            token_all_many: number("token_all_many")?,
            kind_repeat: list(json.get("kind_repeat")?, Json::number)?,
        })
    }
}

fn list<'a, T>(json: &Json<'a>, read: impl Fn(&Json<'a>) -> Option<T>) -> Option<Vec<T>> {
    json.list()?.iter().map(read).collect()
}

fn shape(json: &Json) -> Option<Shape> {
    let [coin, kinds, policies] = json.list()? else {
        return None;
    };
    Some(Shape {
        coin: coin.number()?,
        kinds: kinds.number()?,
        policies: policies.number()?,
    })
}

fn table(json: &Json) -> Option<Table> {
    let entries = json.map()?.iter();
    let entries = entries.map(|(k, p)| Some((k.parse().ok()?, p.number()?)));
    let mut table: Table = entries.collect::<Option<_>>()?;
    table.sort_by_key(|e| e.0);
    Some(table)
}
