//! Sizes and fees against `lab/ledger.py` (made by make_ledger_cases.py).
use wallet::ledger::{floor_fee, min_coin, min_fee, output_size, value_size, Size};
use wallet::{AssetId, AssetName, Assets, Output, Payee};

fn output(text: &str) -> (u64, u64, Assets) {
    let mut f = text.splitn(3, ':');
    let mut number = || f.next().unwrap().parse().unwrap();
    let (address, coin) = (number(), number());
    let assets = f.next().unwrap();
    let assets = assets.split('+').filter(|a| !a.is_empty()).map(|a| {
        let n: Vec<u64> = a.split('.').map(|x| x.parse().unwrap()).collect();
        let name = AssetName::new(&vec![n[2] as u8; n[1] as usize]).unwrap();
        let policy = [n[0] as u8; 28];
        (AssetId { policy, name }, n[3])
    });
    (address, coin, assets.collect())
}

#[test]
fn agrees_with_the_lab() {
    let mut n = 0;
    for line in include_str!("ledger.txt").lines() {
        let f: Vec<&str> = line.split(' ').collect();
        let number = |i: usize| f[i].parse::<u64>().unwrap();
        let payment: Vec<Output> = f[6]
            .split(',')
            .map(|t| {
                let (address, coin, assets) = output(t);
                let payee = match address {
                    57 => Payee::Base,
                    29 => Payee::NoStake,
                    _ => Payee::Account,
                };
                Output {
                    payee,
                    coin,
                    assets,
                }
            })
            .collect();
        let mut s = Size::of_payment(&payment);
        (0..number(0)).for_each(|i| s.input((i % 24) as u16));
        (0..number(1)).for_each(|i| s.input(24 + i as u16));
        (s.keys, s.withdraw, s.deposit) = (number(2) as usize, number(4), number(5));
        for (t, want) in f[7].split(',').zip(f[10].split(',')) {
            if t == "-" {
                continue;
            }
            let (_, coin, assets) = output(t);
            assert!(assets.is_sorted());
            s.change(coin, &assets);
            let got = format!("{}.{}", value_size(coin, &assets), min_coin(&assets));
            assert_eq!(got, want, "{line}");
        }
        assert_eq!(s.bytes(number(3)), number(8) as usize, "{line}");
        assert_eq!(floor_fee(&payment), number(9), "{line}");
        n += 1;
    }
    assert_eq!(n, 150);
}

/// The well-known minimum of an ADA-only output to a base address, and that it
/// is the least coin that is enough for itself.
#[test]
fn min_coin_is_the_least() {
    assert_eq!(min_coin(&[]), 969_750);
    for n in 0..200u8 {
        let name = AssetName::new(&[n; 5]).unwrap();
        let assets: Assets = (0..=n)
            .map(|p| ([p; 28], name))
            .map(|(policy, name)| (AssetId { policy, name }, 1 << 40))
            .collect();
        let c = min_coin(&assets);
        assert!(c >= wallet::ledger::min_ada(output_size(57, c, &assets)));
        assert!(c - 1 < wallet::ledger::min_ada(output_size(57, c - 1, &assets)));
    }
}

/// The numbers worked out by hand in `lab/test_sim.py`.
#[test]
fn one_payment_by_hand() {
    let payment = [Output {
        payee: Payee::Base,
        coin: 5_000_000,
        assets: vec![],
    }];
    let mut s = Size::of_payment(&payment);
    s.input(0);
    s.keys = 1;
    let bare = 1 + 1 + (2 + 36) + (2 + 65) + 6 + (3 + 101) + 1;
    assert_eq!(s.bytes(170_000), bare);
    assert_eq!(floor_fee(&payment), min_fee(bare));
    s.change(94_000_000, &[]);
    assert_eq!(s.min_fee(), min_fee(bare + 65));
}
