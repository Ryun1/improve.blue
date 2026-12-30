//! Sizes, fees and minimums of the Dijkstra ledger (protocol version 12), as
//! far as these transactions need them. Sizes are the lengths of the CBOR, in
//! bytes; amounts are lovelace.

use crate::{AssetId, Output, Payee};

/// The longest transaction.
pub const MAX_TX_SIZE: usize = 16384;
/// The longest value (coin and tokens) of one output.
pub const MAX_VALUE_SIZE: usize = 5000;
pub const FEE_PER_BYTE: u64 = 44;
pub const FEE_FIXED: u64 = 155_381;
pub const COINS_PER_UTXO_BYTE: u64 = 4310;
/// Counted on top of an output's own size for its minimum of lovelace.
pub const UTXO_OVERHEAD: usize = 160;
/// Length of the wallet's own addresses.
pub const ADDRESS: usize = 57;
/// One more signature: a payment key's, or the account's for a withdrawal.
pub const WITNESS: usize = 101;

/// Length of an unsigned integer, and of the head of a list, map or byte string
/// with `n` items.
pub const fn uint_len(n: u64) -> usize {
    match n {
        0..=23 => 1,
        24..=0xff => 2,
        0x100..=0xffff => 3,
        0x1_0000..=0xffff_ffff => 5,
        _ => 9,
    }
}

/// What `assets` add to the length of a bare coin: 0 without any.
pub fn assets_size(assets: &[(AssetId, u64)]) -> usize {
    if assets.is_empty() {
        return 0;
    }
    let (mut policies, mut size) = (0, 0);
    for group in assets.chunk_by(|a, b| a.0.policy == b.0.policy) {
        policies += 1;
        size += 30 + uint_len(group.len() as u64);
        for (id, n) in group {
            let name = id.name.as_bytes().len();
            size += uint_len(name as u64) + name + uint_len(*n);
        }
    }
    1 + uint_len(policies) + size
}

/// Length of a value, which [`MAX_VALUE_SIZE`] limits.
pub fn value_size(coin: u64, assets: &[(AssetId, u64)]) -> usize {
    uint_len(coin) + assets_size(assets)
}

/// Length of an output to an address of `address` bytes.
pub fn output_size(address: usize, coin: u64, assets: &[(AssetId, u64)]) -> usize {
    1 + uint_len(address as u64) + address + value_size(coin, assets)
}

/// The least lovelace that an output of `size` bytes may hold.
pub fn min_ada(size: usize) -> u64 {
    (UTXO_OVERHEAD + size) as u64 * COINS_PER_UTXO_BYTE
}

/// The least coin that makes an output of the wallet with these tokens valid.
pub fn min_coin(assets: &[(AssetId, u64)]) -> u64 {
    min_coin_for(assets_size(assets))
}

/// The same from [`assets_size`].
pub fn min_coin_for(assets_size: usize) -> u64 {
    // The coin's own length counts: 5 bytes from 65,536 to 2^32 - 1.
    let coin = min_ada(1 + 2 + ADDRESS + 5 + assets_size);
    if coin <= u32::MAX as u64 {
        coin
    } else {
        min_ada(1 + 2 + ADDRESS + 9 + assets_size)
    }
}

/// The least fee of a transaction of `size` bytes.
pub fn min_fee(size: usize) -> u64 {
    FEE_PER_BYTE * size as u64 + FEE_FIXED
}

/// What the length of a transaction depends on. Start from the payment, add
/// what the transaction spends and makes, and ask for [`Size::bytes`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Size {
    pub inputs: usize,
    pub input_bytes: usize,
    /// Outputs to addresses: the payment's and the change.
    pub outputs: usize,
    pub output_bytes: usize,
    /// Payments into accounts, and the length of their amounts.
    pub payee_deposits: usize,
    pub payee_deposit_bytes: usize,
    /// Different payment keys among the inputs.
    pub keys: usize,
    pub withdraw: u64,
    pub deposit: u64,
}

impl Size {
    pub fn of_payment(payment: &[Output]) -> Size {
        let mut s = Size::default();
        for o in payment {
            let address = match o.payee {
                Payee::Base => 57,
                Payee::NoStake => 29,
                Payee::Account => {
                    s.payee_deposits += 1;
                    s.payee_deposit_bytes += uint_len(o.coin);
                    continue;
                }
            };
            s.outputs += 1;
            s.output_bytes += output_size(address, o.coin, &o.assets);
        }
        s
    }

    /// Adds an input with this [`crate::Utxo::index`].
    pub fn input(&mut self, index: u16) {
        self.inputs += 1;
        self.input_bytes += 35 + uint_len(index as u64);
    }

    /// Adds a change output.
    pub fn change(&mut self, coin: u64, assets: &[(AssetId, u64)]) {
        self.outputs += 1;
        self.output_bytes += output_size(ADDRESS, coin, assets);
    }

    /// Length of the transaction with this fee.
    pub fn bytes(&self, fee: u64) -> usize {
        // The array around it, the body's map and the missing auxiliary data.
        let mut size = 3;
        size += 1 + uint_len(self.inputs as u64) + self.input_bytes;
        size += 1 + uint_len(self.outputs as u64) + self.output_bytes;
        size += 1 + uint_len(fee);
        if self.withdraw > 0 {
            size += 33 + uint_len(self.withdraw);
        }
        let deposits = self.payee_deposits + usize::from(self.deposit > 0);
        if deposits > 0 {
            size += 2 + uint_len(deposits as u64) + 31 * deposits + self.payee_deposit_bytes;
            if self.deposit > 0 {
                size += uint_len(self.deposit);
            }
        }
        let witnesses = self.keys + usize::from(self.withdraw > 0);
        size + 2 + uint_len(witnesses as u64) + WITNESS * witnesses
    }

    /// The least fee that the transaction may have, its own length counted.
    pub fn min_fee(&self) -> u64 {
        // Every fee from 155,381 to 2^32 - 1 is 5 bytes long.
        min_fee(self.bytes(FEE_FIXED))
    }
}

/// The least fee of any transaction that makes this payment: one input, one
/// key, no change, no withdrawal, no deposit. Only what a fee is above this
/// counts in the score.
pub fn floor_fee(payment: &[Output]) -> u64 {
    let mut s = Size::of_payment(payment);
    s.input(0);
    s.keys = 1;
    s.min_fee()
}
