//! Sizes: against the bytes of a real encoder, and against what entries use.
mod common;

use common::Dice;
use wallet::{ledger, Assets, Output, Payee};
use wallet_core::model::{self, TxParts};

/// What `judge/wallet` says must be what the judge checks, or an entry that
/// trusts it is rejected.
#[test]
fn encoder_model_and_interface_agree() {
    let mut d = Dice(1);
    for round in 0..3000 {
        let payment: Vec<Output> = (0..1 + d.below(30))
            .map(|_| {
                let payee = d.pick(&[Payee::Base, Payee::Base, Payee::NoStake, Payee::Account]);
                Output {
                    payee,
                    coin: d.amount(),
                    assets: match payee {
                        Payee::Account => vec![],
                        _ => d.assets(5),
                    },
                }
            })
            .collect();
        let change: Vec<(u64, Assets)> = (0..d.pick(&[0, 1, 3, 30, 270]))
            .map(|_| (d.amount(), d.assets(8)))
            .collect();
        let inputs: Vec<u16> = (0..1 + d.amount() % 500)
            .map(|_| d.pick(&[0, 1, 23, 24, 255, 256, 65535]))
            .collect();
        let (withdraw, deposit) = (d.amount() * d.below(2), d.amount() * d.below(2));
        let (keys, fee) = (1 + d.below(30) as usize, d.amount());

        let mut theirs = ledger::Size::of_payment(&payment);
        inputs.iter().for_each(|i| theirs.input(*i));
        change.iter().for_each(|(c, a)| theirs.change(*c, a));
        (theirs.keys, theirs.withdraw, theirs.deposit) = (keys, withdraw, deposit);

        let to_addresses = payment.iter().filter(|o| o.payee != Payee::Account);
        let to_accounts = payment.iter().filter(|o| o.payee == Payee::Account);
        let ours = TxParts {
            inputs,
            outputs: to_addresses
                .map(|o| {
                    (
                        if o.payee == Payee::Base { 57 } else { 29 },
                        o.coin,
                        &o.assets[..],
                    )
                })
                .chain(change.iter().map(|(c, a)| (57, *c, &a[..])))
                .collect(),
            fee,
            withdraw,
            deposits: to_accounts
                .map(|o| o.coin)
                .chain((deposit > 0).then_some(deposit))
                .collect(),
            keys,
        };
        assert_eq!(ours.size(), ours.encode().len(), "round {round}");
        assert_eq!(ours.size(), theirs.bytes(fee), "round {round}");
        assert_eq!(
            wallet_core::game::floor_fee(&payment),
            ledger::floor_fee(&payment)
        );
    }
}

#[test]
fn values_agree() {
    let mut d = Dice(2);
    for _ in 0..3000 {
        let (coin, assets) = (d.amount(), d.assets(200));
        let mut bytes = vec![];
        model::encode_value(&mut bytes, coin, &assets);
        assert_eq!(model::value_size(coin, &assets), bytes.len());
        assert_eq!(ledger::value_size(coin, &assets), bytes.len());
        let least = model::min_coin(57, model::assets_size(&assets));
        assert_eq!(ledger::min_coin(&assets), least);
        let need = |coin| model::min_ada(model::output_size(57, model::value_size(coin, &assets)));
        assert!(least >= need(least) && least - 1 < need(least - 1));
    }
    assert_eq!(model::min_coin(57, 0), 969_750, "well known from mainnet");
}

#[test]
fn constants_agree() {
    assert_eq!(model::MAX_TX_SIZE, ledger::MAX_TX_SIZE);
    assert_eq!(model::MAX_VALUE_SIZE, ledger::MAX_VALUE_SIZE);
    assert_eq!(model::WITNESS_SIZE, ledger::WITNESS);
    for size in [0, 1, 200, 16384] {
        assert_eq!(model::min_fee(size), ledger::min_fee(size));
        assert_eq!(model::min_ada(size), ledger::min_ada(size));
    }
}
