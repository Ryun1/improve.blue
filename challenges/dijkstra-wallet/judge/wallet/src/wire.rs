//! The messages between the judge and an entry: little-endian numbers, lists
//! with their length first. Decoding takes any bytes: it returns `None` for
//! what is cut short, too long or out of range, and never panics.

use crate::{AssetId, AssetName, Assets, Change, Output, Payee, Settings, Tx, Utxo, View};

pub fn encode_settings(s: &Settings) -> Vec<u8> {
    let mut o = vec![u8::from(s.change_at_once), u8::from(s.deposits_at_once)];
    o.extend(s.failed_payment.to_le_bytes());
    o
}

pub fn decode_settings(bytes: &[u8]) -> Option<Settings> {
    let mut r = Reader(bytes);
    let s = Settings {
        change_at_once: r.flag()?,
        deposits_at_once: r.flag()?,
        failed_payment: r.u64()?,
    };
    r.end(s)
}

pub fn encode_question(view: &View, payment: &[Output]) -> Vec<u8> {
    let mut o = Vec::with_capacity(64 * view.utxos.len() + 256);
    o.extend(view.step.to_le_bytes());
    o.push(view.keys);
    o.extend(view.account.to_le_bytes());
    count(&mut o, view.utxos.len());
    for u in &view.utxos {
        o.extend(u.id.to_le_bytes());
        o.push(u.key);
        o.extend(u.index.to_le_bytes());
        o.push(u8::from(u.fresh));
        value(&mut o, u.coin, &u.assets);
    }
    changes(&mut o, &view.pending);
    count(&mut o, payment.len());
    for p in payment {
        o.push(p.payee as u8);
        value(&mut o, p.coin, &p.assets);
    }
    o
}

pub fn decode_question(bytes: &[u8]) -> Option<(View, Vec<Output>)> {
    let mut r = Reader(bytes);
    let view = View {
        step: r.u32()?,
        keys: r.u8()?,
        account: r.u64()?,
        utxos: r.list(20, |r| {
            let (id, key, index, fresh) = (r.u32()?, r.u8()?, r.u16()?, r.flag()?);
            let (coin, assets) = r.value()?;
            Some(Utxo {
                id,
                key,
                index,
                coin,
                assets,
                fresh,
            })
        })?,
        pending: r.changes()?,
    };
    let payment = r.list(13, |r| {
        let payee = match r.u8()? {
            0 => Payee::Base,
            1 => Payee::NoStake,
            2 => Payee::Account,
            _ => return None,
        };
        let (coin, assets) = r.value()?;
        Some(Output {
            payee,
            coin,
            assets,
        })
    })?;
    r.end((view, payment))
}

pub fn encode_reply(tx: &Option<Tx>) -> Vec<u8> {
    let Some(tx) = tx else { return vec![0] };
    let mut o = vec![1];
    count(&mut o, tx.inputs.len());
    for i in &tx.inputs {
        o.extend(i.to_le_bytes());
    }
    changes(&mut o, &tx.change);
    for n in [tx.fee, tx.withdraw, tx.deposit] {
        o.extend(n.to_le_bytes());
    }
    o
}

/// The outer `None` is a malformed reply, the inner one "cannot pay".
pub fn decode_reply(bytes: &[u8]) -> Option<Option<Tx>> {
    let mut r = Reader(bytes);
    if !r.flag()? {
        return r.end(None);
    }
    let tx = Tx {
        inputs: r.list(4, |r| r.u32())?,
        change: r.changes()?,
        fee: r.u64()?,
        withdraw: r.u64()?,
        deposit: r.u64()?,
    };
    r.end(Some(tx))
}

fn count(o: &mut Vec<u8>, n: usize) {
    o.extend((n as u32).to_le_bytes());
}

fn value(o: &mut Vec<u8>, coin: u64, assets: &Assets) {
    o.extend(coin.to_le_bytes());
    count(o, assets.len());
    for (id, n) in assets {
        o.extend(id.policy);
        let name = id.name.as_bytes();
        o.push(name.len() as u8);
        o.extend(name);
        o.extend(n.to_le_bytes());
    }
}

fn changes(o: &mut Vec<u8>, list: &[Change]) {
    count(o, list.len());
    for c in list {
        o.push(c.key);
        value(o, c.coin, &c.assets);
    }
}

struct Reader<'a>(&'a [u8]);

impl Reader<'_> {
    fn take<const N: usize>(&mut self) -> Option<[u8; N]> {
        let (head, rest) = self.0.split_first_chunk::<N>()?;
        self.0 = rest;
        Some(*head)
    }
    fn u8(&mut self) -> Option<u8> {
        self.take::<1>().map(|b| b[0])
    }
    fn u16(&mut self) -> Option<u16> {
        self.take().map(u16::from_le_bytes)
    }
    fn u32(&mut self) -> Option<u32> {
        self.take().map(u32::from_le_bytes)
    }
    fn u64(&mut self) -> Option<u64> {
        self.take().map(u64::from_le_bytes)
    }
    fn flag(&mut self) -> Option<bool> {
        match self.u8()? {
            0 => Some(false),
            1 => Some(true),
            _ => None,
        }
    }
    /// A list of items that are at least `least` bytes long each, so that a
    /// false length cannot ask for more memory than the message is worth.
    fn list<T>(
        &mut self,
        least: usize,
        mut item: impl FnMut(&mut Self) -> Option<T>,
    ) -> Option<Vec<T>> {
        let n = self.u32()? as usize;
        if n > self.0.len() / least {
            return None;
        }
        let mut out = Vec::with_capacity(n);
        for _ in 0..n {
            out.push(item(self)?);
        }
        Some(out)
    }
    fn value(&mut self) -> Option<(u64, Assets)> {
        let coin = self.u64()?;
        let assets = self.list(37, |r| {
            let policy = r.take::<28>()?;
            let len = r.u8()? as usize;
            let name = AssetName::new(r.0.get(..len)?)?;
            r.0 = &r.0[len..];
            Some((AssetId { policy, name }, r.u64()?))
        })?;
        Some((coin, assets))
    }
    fn changes(&mut self) -> Option<Vec<Change>> {
        self.list(13, |r| {
            let key = r.u8()?;
            let (coin, assets) = r.value()?;
            Some(Change { key, coin, assets })
        })
    }
    fn end<T>(self, value: T) -> Option<T> {
        self.0.is_empty().then_some(value)
    }
}
