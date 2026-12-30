//! A wallet in the Dijkstra era, as a strategy sees it.
//!
//! The judge plays one wallet at a time. It calls [`Strategy::new`] once, then
//! [`Strategy::pay`] for every payment, and the strategy answers with the
//! transaction that makes it. The rules are in RULES.md; [`ledger`] has the
//! sizes, fees and minimums they are about.

pub mod ledger;
#[doc(hidden)]
pub mod shim;
#[doc(hidden)]
pub mod wire;

use std::fmt;

/// An asset name, 0 to 32 bytes. Ordered as the ledger orders the keys of a
/// map: shorter first, then byte by byte.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct AssetName {
    // The order of the fields is the order of the names.
    len: u8,
    bytes: [u8; 32],
}

impl AssetName {
    /// `None` if the name is longer than 32 bytes.
    pub fn new(name: &[u8]) -> Option<AssetName> {
        let mut bytes = [0; 32];
        bytes.get_mut(..name.len())?.copy_from_slice(name);
        Some(AssetName {
            len: name.len() as u8,
            bytes,
        })
    }

    pub fn as_bytes(&self) -> &[u8] {
        &self.bytes[..self.len as usize]
    }
}

/// A kind of token: its policy and its name.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct AssetId {
    pub policy: [u8; 28],
    pub name: AssetName,
}

impl fmt::Debug for AssetName {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        self.as_bytes()
            .iter()
            .try_for_each(|x| write!(f, "{x:02x}"))
    }
}

impl fmt::Debug for AssetId {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        self.policy.iter().try_for_each(|x| write!(f, "{x:02x}"))?;
        write!(f, ".{:?}", self.name)
    }
}

/// Tokens and their quantities, in ascending order, each kind once and none
/// with quantity 0. Change that breaks this is refused.
pub type Assets = Vec<(AssetId, u64)>;

/// How much of `id` there is.
pub fn quantity(assets: &[(AssetId, u64)], id: &AssetId) -> u64 {
    match assets.binary_search_by_key(id, |a| a.0) {
        Ok(i) => assets[i].1,
        Err(_) => 0,
    }
}

/// The rules that the unranked what-if runs change. Every scored run has
/// [`Settings::SCORED`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Settings {
    /// Own change can be spent by the next transaction. If not, it waits in
    /// [`View::pending`] until the end of the step.
    pub change_at_once: bool,
    /// What the wallet deposits in its own account can be withdrawn by the next
    /// transaction. If not, it is not in [`View::account`] until the next step.
    /// Deposits also wait whenever `change_at_once` is false.
    pub deposits_at_once: bool,
    /// Lovelace charged for a payment that is not made.
    pub failed_payment: u64,
}

impl Settings {
    pub const SCORED: Settings = Settings {
        change_at_once: true,
        deposits_at_once: true,
        failed_payment: 1_000_000,
    };
}

/// A UTxO of the wallet.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Utxo {
    /// Names the UTxO in [`Tx::inputs`]. Never used twice in a game; the later
    /// one came, the higher.
    pub id: u32,
    /// Which of the wallet's payment keys it is locked by.
    pub key: u8,
    /// Its place among the outputs of the transaction that made it. An input
    /// takes 36 bytes, or 37 if this is above 23.
    pub index: u16,
    pub coin: u64,
    pub assets: Assets,
    /// The wallet's own change, not confirmed yet. It can be spent.
    pub fresh: bool,
}

/// The wallet when a payment is asked for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct View {
    /// Counts from 1. UTxOs and deposits from others arrive between steps. A step
    /// has any number of payments.
    pub step: u32,
    /// How many payment keys the wallet has. Change may go to any of them.
    pub keys: u8,
    /// Lovelace in the wallet's account that this transaction may withdraw.
    pub account: u64,
    /// What this transaction may spend, by ascending id.
    pub utxos: Vec<Utxo>,
    /// Own change that cannot be spent yet. Empty in every scored run.
    pub pending: Vec<Change>,
}

/// Where a payment goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Payee {
    /// An address with a stake part, 57 bytes.
    Base,
    /// An address without one, 29 bytes.
    NoStake,
    /// The payee's account: a direct deposit, ADA only. Only in what-if runs.
    Account,
}

/// One output of a payment.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Output {
    pub payee: Payee,
    pub coin: u64,
    pub assets: Assets,
}

/// An output back to the wallet, to its payment key `key`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Change {
    pub key: u8,
    pub coin: u64,
    pub assets: Assets,
}

/// A transaction that makes the payment. Its outputs are the payment's, then
/// `change`. What goes in must equal what goes out, to the lovelace and token:
/// inputs + `withdraw` = payment + `change` + `deposit` + `fee`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Tx {
    /// Ids of the UTxOs to spend, at least one.
    pub inputs: Vec<u32>,
    pub change: Vec<Change>,
    pub fee: u64,
    /// Lovelace out of the wallet's account, at most [`View::account`].
    pub withdraw: u64,
    /// Lovelace into the wallet's account. It cannot be withdrawn by this same
    /// transaction.
    pub deposit: u64,
}

/// A way to choose UTxOs. One value plays one wallet, and may remember what it
/// likes from one payment to the next.
pub trait Strategy {
    fn new(settings: &Settings) -> Self;

    /// The transaction that makes `payment`, or `None` for "cannot pay". An
    /// invalid transaction rejects the entry in verify and forfeits the wallet in
    /// the score.
    fn pay(&mut self, view: &View, payment: &[Output]) -> Option<Tx>;
}
