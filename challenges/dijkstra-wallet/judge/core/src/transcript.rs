//! Games written down, one JSON line each, for the independent checker, and
//! read back. UTxO ids count from 0 in the order in which the UTxOs are made.
//!
//! ```text
//! {"class":"small","settings":{"change_at_once":true,"deposits_at_once":true,"failed_payment":1000000},"keys":2,
//!  "steps":[{"arrive":[[key,index,coin,[[policy,name,quantity],..]],..],"credit":0,"payments":[[[57|29|0,coin,assets],..],..]},..],
//!  "replies":[null | {"inputs":[..],"change":[[key,coin,assets],..],"fee":0,"withdraw":0,"deposit":0},..],
//!  "result":{"ok":true,"over":0,"sweep":0,"failed":0,"asked":0} | {"ok":false,"payment":0,"reason":"balance"}}
//! ```

use crate::game::{Arrival, Class, Costs, Game, Invalid, Reason, Scenario, Step};
use crate::json::Json;
use wallet::{AssetId, AssetName, Assets, Change, Output, Payee, Settings, Tx};

/// A game: what was asked, what was replied, and what the judge made of it.
/// After an invalid reply there are no more.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Transcript {
    pub scenario: Scenario,
    pub settings: Settings,
    pub replies: Vec<Option<Tx>>,
    pub result: Result<Costs, Invalid>,
}

/// What the judge makes of these replies now. Panics if there are fewer than it
/// asks for.
pub fn replay(t: &Transcript) -> Result<Costs, Invalid> {
    let mut game = Game::new(&t.scenario, t.settings);
    let mut replies = t.replies.iter();
    while game.next().is_some() {
        let reply = replies.next().expect("a reply to every payment");
        game.reply(reply.clone())?;
    }
    Ok(game.finish())
}

/// The line, without a line break.
pub fn write(
    scenario: &Scenario,
    settings: &Settings,
    replies: &[Option<Tx>],
    result: &Result<Costs, Invalid>,
) -> String {
    let steps = list(&scenario.steps, |s| {
        let arrive = list(&s.arrive, |a| {
            let assets = assets(&a.assets);
            format!("[{},{},{},{assets}]", a.key, a.index, a.coin)
        });
        let payments = list(&s.payments, |p| {
            list(p, |o| {
                let address = address(o.payee);
                format!("[{address},{},{}]", o.coin, assets(&o.assets))
            })
        });
        let credit = s.credit;
        format!("{{\"arrive\":{arrive},\"credit\":{credit},\"payments\":{payments}}}")
    });
    let replies = list(replies, |tx| {
        let Some(tx) = tx else {
            return "null".into();
        };
        format!(
            "{{\"inputs\":{},\"change\":{},\"fee\":{},\"withdraw\":{},\"deposit\":{}}}",
            list(&tx.inputs, u32::to_string),
            list(&tx.change, |c| format!(
                "[{},{},{}]",
                c.key,
                c.coin,
                assets(&c.assets)
            )),
            tx.fee,
            tx.withdraw,
            tx.deposit
        )
    });
    let result = match result {
        Ok(c) => format!(
            "{{\"ok\":true,\"over\":{},\"sweep\":{},\"failed\":{},\"asked\":{}}}",
            c.over, c.sweep, c.failed, c.asked
        ),
        Err(e) => format!(
            "{{\"ok\":false,\"payment\":{},\"reason\":\"{}\"}}",
            e.payment,
            e.reason.name()
        ),
    };
    format!(
        "{{\"class\":\"{}\",\"settings\":{{\"change_at_once\":{},\"deposits_at_once\":{},\"failed_payment\":{}}},\
         \"keys\":{},\"steps\":{steps},\"replies\":{replies},\"result\":{result}}}",
        scenario.class.name(),
        settings.change_at_once,
        settings.deposits_at_once,
        settings.failed_payment,
        scenario.keys,
    )
}

fn list<T>(items: &[T], write: impl Fn(&T) -> String) -> String {
    let items: Vec<String> = items.iter().map(write).collect();
    format!("[{}]", items.join(","))
}

fn assets(assets: &Assets) -> String {
    list(assets, |(id, n)| {
        format!("[\"{}\",\"{:?}\",{n}]", hex(&id.policy), id.name)
    })
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn address(payee: Payee) -> usize {
    match payee {
        Payee::Base => 57,
        Payee::NoStake => 29,
        Payee::Account => 0,
    }
}

/// `None` if the line is not a transcript.
pub fn read(line: &str) -> Option<Transcript> {
    let t = Json::parse(line)?;
    let settings = t.get("settings")?;
    let settings = Settings {
        change_at_once: settings.get("change_at_once")?.bool()?,
        deposits_at_once: settings.get("deposits_at_once")?.bool()?,
        failed_payment: settings.get("failed_payment")?.number()?,
    };
    let scenario = Scenario {
        class: Class::from_name(t.get("class")?.text()?)?,
        keys: t.get("keys")?.number()?,
        steps: read_list(t.get("steps")?, |s| {
            Some(Step {
                arrive: read_list(s.get("arrive")?, |a| {
                    let [key, index, coin, assets] = a.list()? else {
                        return None;
                    };
                    Some(Arrival {
                        key: key.number()?,
                        index: index.number()?,
                        coin: coin.number()?,
                        assets: read_assets(assets)?,
                    })
                })?,
                credit: s.get("credit")?.number()?,
                payments: read_list(s.get("payments")?, |p| read_list(p, read_output))?,
            })
        })?,
    };
    let replies = read_list(t.get("replies")?, |r| {
        if *r == Json::Null {
            return Some(None);
        }
        Some(Some(Tx {
            inputs: read_list(r.get("inputs")?, Json::number)?,
            change: read_list(r.get("change")?, |c| {
                let [key, coin, assets] = c.list()? else {
                    return None;
                };
                Some(Change {
                    key: key.number()?,
                    coin: coin.number()?,
                    assets: read_assets(assets)?,
                })
            })?,
            fee: r.get("fee")?.number()?,
            withdraw: r.get("withdraw")?.number()?,
            deposit: r.get("deposit")?.number()?,
        }))
    })?;
    let result = t.get("result")?;
    let number = |key| result.get(key)?.number::<u64>();
    let result = if result.get("ok")?.bool()? {
        Ok(Costs {
            over: number("over")?,
            sweep: number("sweep")?,
            failed: number("failed")?,
            failed_payment: settings.failed_payment,
            asked: number("asked")?,
        })
    } else {
        let reason = result.get("reason")?.text()?;
        Err(Invalid {
            payment: result.get("payment")?.number()?,
            reason: Reason::ALL.into_iter().find(|r| r.name() == reason)?,
        })
    };
    Some(Transcript {
        scenario,
        settings,
        replies,
        result,
    })
}

fn read_list<'a, T>(json: &Json<'a>, read: impl Fn(&Json<'a>) -> Option<T>) -> Option<Vec<T>> {
    json.list()?.iter().map(read).collect()
}

fn read_output(json: &Json) -> Option<Output> {
    let [address, coin, assets] = json.list()? else {
        return None;
    };
    Some(Output {
        payee: match address.number()? {
            57 => Payee::Base,
            29 => Payee::NoStake,
            0 => Payee::Account,
            _ => return None,
        },
        coin: coin.number()?,
        assets: read_assets(assets)?,
    })
}

fn read_assets(json: &Json) -> Option<Assets> {
    read_list(json, |a| {
        let [policy, name, n] = a.list()? else {
            return None;
        };
        let id = AssetId {
            policy: unhex(policy.text()?)?.try_into().ok()?,
            name: AssetName::new(&unhex(name.text()?)?)?,
        };
        Some((id, n.number()?))
    })
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    let digits: Option<Vec<u8>> = text
        .chars()
        .map(|c| c.to_digit(16).map(|d| d as u8))
        .collect();
    let (pairs, rest) = digits.as_deref()?.as_chunks::<2>();
    rest.is_empty()
        .then(|| pairs.iter().map(|[a, b]| a << 4 | b).collect())
}
