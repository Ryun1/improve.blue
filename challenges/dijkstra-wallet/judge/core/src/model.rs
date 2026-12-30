//! The byte model: values, outputs and whole transactions, their sizes and the
//! minimums the ledger puts on them.
//!
//! Sizes are arithmetic, not encodings, because the judge asks for them often;
//! [`TxParts::encode`] writes the real bytes and the tests hold the two equal.
//!
//! Source: cardano-ledger `ee2f709`, `eras/dijkstra/impl`.

use crate::cbor;
use wallet::AssetId;

/// `maxTxSize`, `maxValueSize`, `txFeePerByte`, `txFeeFixed` and
/// `utxoCostPerByte` on mainnet, epoch 676.
pub const MAX_TX_SIZE: usize = 16384;
pub const MAX_VALUE_SIZE: usize = 5000;
pub const FEE_PER_BYTE: u64 = 44;
pub const FEE_FIXED: u64 = 155_381;
pub const COINS_PER_UTXO_BYTE: u64 = 4310;
/// What the ledger adds to an output's size for its entry in the UTxO set.
pub const UTXO_OVERHEAD: usize = 160;

/// Bytes of a base address, which all of the wallet's own are, and of an
/// address without a stake part.
pub const BASE_ADDRESS: usize = 57;
pub const SHORT_ADDRESS: usize = 29;
/// Bytes of an account's address.
const ACCOUNT: usize = 29;

/// One vkey witness: `[vkey(32), signature(64)]`.
pub const WITNESS_SIZE: usize = 1 + cbor::bytes_len(32) + cbor::bytes_len(64);

/// The shortest change output there can be: ADA only, with a coin of one byte.
pub const LEAST_CHANGE: usize = 1 + cbor::bytes_len(BASE_ADDRESS) + 1;

pub use cbor::{bytes_len, uint_len};

/// Whether assets are as the ledger's encoding has them: strictly ascending,
/// every quantity above 0. The sizes below are right for no others.
pub fn is_canonical(assets: &[(AssetId, u64)]) -> bool {
    assets.iter().all(|a| a.1 > 0) && assets.windows(2).all(|w| w[0].0 < w[1].0)
}

fn policies(assets: &[(AssetId, u64)]) -> impl Iterator<Item = &[(AssetId, u64)]> {
    assets.chunk_by(|a, b| a.0.policy == b.0.policy)
}

/// What the assets add to the length of a bare coin; 0 without any.
pub fn assets_size(assets: &[(AssetId, u64)]) -> usize {
    assets_size_of(
        policies(assets).map(<[_]>::len),
        assets.iter().map(|(id, n)| (id.name.as_bytes().len(), *n)),
    )
}

/// The same from the number of names under each policy, and the length of the
/// name and the quantity of each asset.
pub fn assets_size_of(
    policies: impl Iterator<Item = usize>,
    assets: impl Iterator<Item = (usize, u64)>,
) -> usize {
    let (mut count, mut size) = (0, 0);
    for names in policies {
        count += 1;
        size += cbor::bytes_len(28) + cbor::uint_len(names as u64);
    }
    if count == 0 {
        return 0;
    }
    for (name, n) in assets {
        size += cbor::bytes_len(name) + cbor::uint_len(n);
    }
    1 + cbor::uint_len(count) + size
}

/// Length of the encoded value: what `maxValueSize` limits.
pub fn value_size(coin: u64, assets: &[(AssetId, u64)]) -> usize {
    cbor::uint_len(coin) + assets_size(assets)
}

/// Length of the output `[address, value]`.
pub fn output_size(address: usize, value_size: usize) -> usize {
    1 + cbor::bytes_len(address) + value_size
}

/// The least lovelace an output of `size` bytes may hold.
pub fn min_ada(size: usize) -> u64 {
    (UTXO_OVERHEAD + size) as u64 * COINS_PER_UTXO_BYTE
}

/// The least coin that makes an output with assets of this size valid. The
/// coin's own length counts, so this looks for the fixed point.
pub fn min_coin(address: usize, assets_size: usize) -> u64 {
    let mut coin = 0;
    loop {
        let need = min_ada(output_size(address, cbor::uint_len(coin) + assets_size));
        if coin >= need {
            return coin;
        }
        coin = need;
    }
}

/// The least fee of a transaction of `size` bytes. There are no scripts here,
/// so nothing else counts.
pub fn min_fee(size: usize) -> u64 {
    FEE_PER_BYTE * size as u64 + FEE_FIXED
}

/// What the length of a transaction depends on.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Shape {
    pub inputs: usize,
    pub input_bytes: usize,
    pub outputs: usize,
    pub output_bytes: usize,
    pub fee: u64,
    pub withdraw: u64,
    /// Direct deposits, and the length of their amounts.
    pub deposits: usize,
    pub deposit_bytes: usize,
    /// Payment keys that sign.
    pub keys: usize,
}

impl Shape {
    /// Adds an input that spends the output at `index` of its transaction.
    pub fn input(&mut self, index: u16) {
        self.inputs += 1;
        self.input_bytes += 1 + cbor::bytes_len(32) + cbor::uint_len(index.into());
    }

    pub fn output(&mut self, size: usize) {
        self.outputs += 1;
        self.output_bytes += size;
    }

    pub fn deposit(&mut self, amount: u64) {
        self.deposits += 1;
        self.deposit_bytes += cbor::uint_len(amount);
    }

    /// The size that the fee and `maxTxSize` are about. The ledger's
    /// `sizeTxForFeeCalculation` is body + witnesses + 1 for the null auxiliary
    /// data + 1 for the array head: the length of `[body, witnesses, null]`.
    pub fn size(&self) -> usize {
        let count = |n: usize| cbor::uint_len(n as u64);
        // The body: a map with less than 24 entries.
        let mut size = 1;
        size += 1 + count(self.inputs) + self.input_bytes;
        size += 1 + count(self.outputs) + self.output_bytes;
        size += 1 + cbor::uint_len(self.fee);
        if self.withdraw > 0 {
            size += 1 + 1 + cbor::bytes_len(ACCOUNT) + cbor::uint_len(self.withdraw);
        }
        if self.deposits > 0 {
            // Key 25 takes two bytes.
            size += 2 + count(self.deposits);
            size += self.deposits * cbor::bytes_len(ACCOUNT) + self.deposit_bytes;
        }
        // The account's key signs for a withdrawal.
        let witnesses = self.keys + usize::from(self.withdraw > 0);
        size += 2 + count(witnesses) + witnesses * WITNESS_SIZE;
        1 + size + 1
    }
}

/// An output: the length of its address, its coin and its assets.
pub type Out<'a> = (usize, u64, &'a [(AssetId, u64)]);

/// A transaction with everything it refers to looked up, to be measured or
/// encoded.
#[derive(Clone, Debug, Default)]
pub struct TxParts<'a> {
    /// The index of each input.
    pub inputs: Vec<u16>,
    /// The payment's outputs to addresses, then the change.
    pub outputs: Vec<Out<'a>>,
    pub fee: u64,
    /// Out of the wallet's account, 0 for none.
    pub withdraw: u64,
    /// Direct deposits, each into an account of its own.
    pub deposits: Vec<u64>,
    pub keys: usize,
}

impl TxParts<'_> {
    pub fn shape(&self) -> Shape {
        let mut s = Shape {
            fee: self.fee,
            withdraw: self.withdraw,
            keys: self.keys,
            ..Shape::default()
        };
        self.inputs.iter().for_each(|i| s.input(*i));
        for (address, coin, assets) in &self.outputs {
            s.output(output_size(*address, value_size(*coin, assets)));
        }
        self.deposits.iter().for_each(|n| s.deposit(*n));
        s
    }

    pub fn size(&self) -> usize {
        self.shape().size()
    }

    /// The whole transaction, `[body, witnesses, null]`. The game has no real
    /// addresses, transaction ids or keys: stand-ins of the right length.
    pub fn encode(&self) -> Vec<u8> {
        let mut o = vec![];
        cbor::array(&mut o, 3);
        let optional = usize::from(self.withdraw > 0) + usize::from(!self.deposits.is_empty());
        cbor::map(&mut o, 3 + optional);
        cbor::uint(&mut o, 0);
        cbor::array(&mut o, self.inputs.len());
        for index in &self.inputs {
            cbor::array(&mut o, 2);
            cbor::bytes(&mut o, &[0; 32]);
            cbor::uint(&mut o, (*index).into());
        }
        cbor::uint(&mut o, 1);
        cbor::array(&mut o, self.outputs.len());
        for (address, coin, assets) in &self.outputs {
            cbor::array(&mut o, 2);
            cbor::bytes(&mut o, &vec![0; *address]);
            encode_value(&mut o, *coin, assets);
        }
        cbor::uint(&mut o, 2);
        cbor::uint(&mut o, self.fee);
        if self.withdraw > 0 {
            cbor::uint(&mut o, 5);
            cbor::map(&mut o, 1);
            cbor::bytes(&mut o, &[0; ACCOUNT]);
            cbor::uint(&mut o, self.withdraw);
        }
        if !self.deposits.is_empty() {
            cbor::uint(&mut o, 25);
            cbor::map(&mut o, self.deposits.len());
            for n in &self.deposits {
                cbor::bytes(&mut o, &[0; ACCOUNT]);
                cbor::uint(&mut o, *n);
            }
        }
        let witnesses = self.keys + usize::from(self.withdraw > 0);
        cbor::map(&mut o, 1);
        cbor::uint(&mut o, 0);
        cbor::array(&mut o, witnesses);
        for _ in 0..witnesses {
            cbor::array(&mut o, 2);
            cbor::bytes(&mut o, &[0; 32]);
            cbor::bytes(&mut o, &[0; 64]);
        }
        cbor::null(&mut o);
        o
    }
}

pub fn encode_value(out: &mut Vec<u8>, coin: u64, assets: &[(AssetId, u64)]) {
    if assets.is_empty() {
        return cbor::uint(out, coin);
    }
    cbor::array(out, 2);
    cbor::uint(out, coin);
    cbor::map(out, policies(assets).count());
    for group in policies(assets) {
        cbor::bytes(out, &group[0].0.policy);
        cbor::map(out, group.len());
        for (id, n) in group {
            cbor::bytes(out, id.name.as_bytes());
            cbor::uint(out, *n);
        }
    }
}
