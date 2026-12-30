//! The rules, with hand-made steps: the cases of `lab/test_sim.py`, hostile
//! replies, and whole games of the lab's strategies.
mod common;

use common::*;
use wallet::{AssetId, Output, Payee, Settings, Tx};
use wallet_core::{relative_cost, score, transcript, Class, Costs, Game, Reason, Scenario};

const SCORED: Settings = Settings::SCORED;
const LOCKED: Settings = Settings {
    change_at_once: false,
    ..SCORED
};
const LATE_DEPOSITS: Settings = Settings {
    deposits_at_once: false,
    ..SCORED
};
const SWEEP_ONE: u64 = 44 * (37 + 101);

fn gold() -> AssetId {
    kind(b'p', b"gold")
}

fn reason(played: Played) -> Reason {
    played.result.unwrap_err().reason
}

// ---- what can be spent when

#[test]
fn change_pays_the_next_payment() {
    let two = vec![pay(5 * ADA), pay(5 * ADA)];
    let s = scenario(1, coins(&[100 * ADA]), &[(0, two), (0, vec![pay(5 * ADA)])]);
    let r = spend(&s, SCORED, &vec![Spend::default(); 3]);
    let costs = r.result.unwrap();
    assert_eq!((costs.asked, costs.failed), (3, 0));
    let seen = r.views.iter().map(|v| {
        assert!(v.pending.is_empty());
        let u = &v.utxos[0];
        (v.step, v.utxos.len(), u.id, u.index, u.fresh)
    });
    // Its change is the second output, and confirmed by the next step.
    let want = [(1, 1, 0, 0, false), (1, 1, 1, 1, true), (2, 1, 2, 1, false)];
    assert_eq!(seen.collect::<Vec<_>>(), want);

    let s = scenario(
        1,
        coins(&[50 * ADA, 60 * ADA]),
        &[(0, vec![pay(ADA), pay(ADA), pay(ADA)])],
    );
    let spends = [&[0][..], &[2], &[1, 3]].map(Spend::these);
    let r = spend(&s, SCORED, &spends);
    let seen = r.views.iter().map(|v| {
        let ids = v.utxos.iter().map(|u| (u.id, u.fresh));
        ids.collect::<Vec<_>>()
    });
    let want = [
        [(0, false), (1, false)],
        [(1, false), (2, true)],
        [(1, false), (3, true)],
    ];
    assert_eq!(seen.collect::<Vec<_>>(), want);
    assert!(r.result.is_ok());
}

#[test]
fn change_waits_if_the_setting_says_so() {
    let two = vec![pay(5 * ADA), pay(5 * ADA)];
    let s = scenario(1, coins(&[100 * ADA]), &[(0, two), (0, vec![pay(5 * ADA)])]);
    let one = |v: &_, p: &_| Some(Spend::default().tx(v, p));
    let r = play(&s, LOCKED, &[&one, &|_, _| None, &one]);
    let costs = r.result.unwrap();
    assert_eq!(costs.failed, 1);
    let utxos = |i: usize| r.views[i].utxos.len();
    let pending = |i: usize| r.views[i].pending.len();
    assert_eq!([utxos(0), utxos(1), utxos(2)], [1, 0, 1]);
    assert_eq!([pending(0), pending(1), pending(2)], [0, 1, 0]);
    assert!(r.views.iter().flat_map(|v| &v.utxos).all(|u| !u.fresh));
    // Not by its future id either.
    let early = Spend {
        extra: 100 * ADA,
        ..Spend::these(&[1])
    };
    let r = spend(&s, LOCKED, &[Spend::default(), early]);
    assert_eq!(r.result.unwrap_err().payment, 1);
    assert_eq!(reason(r), Reason::Inputs);
}

/// Change that waits gets its ids in the order made, before the next arrivals.
#[test]
fn waiting_change_is_numbered_in_order() {
    let steps = [(0, vec![pay(ADA), pay(2 * ADA)]), (0, vec![pay(ADA)])];
    let mut s = scenario(2, coins(&[50 * ADA, 60 * ADA]), &steps);
    s.steps[2].arrive = coins(&[7 * ADA]);
    let both = |id| {
        move |_: &_, p: &[Output]| {
            let rest = (50 + 10 * id as u64) * ADA - p[0].coin - 300_000 - 5 * ADA;
            Some(Tx {
                inputs: vec![id],
                change: vec![change(1, rest, vec![]), change(0, 5 * ADA, vec![])],
                fee: 300_000,
                ..Tx::default()
            })
        }
    };
    let r = play(&s, LOCKED, &[&both(0), &both(1), &|_, _| None]);
    let seen = r.views[2].utxos.iter();
    let seen: Vec<_> = seen.map(|u| (u.id, u.key, u.index, u.coin)).collect();
    let want = [
        (2, 1, 1, 43_700_000),
        (3, 0, 2, 5 * ADA),
        (4, 1, 1, 52_700_000),
        (5, 0, 2, 5 * ADA),
        (6, 0, 0, 7 * ADA),
    ];
    assert_eq!(seen, want);
}

#[test]
fn a_spent_utxo_is_gone() {
    let s = scenario(
        1,
        coins(&[50 * ADA, 60 * ADA]),
        &[(0, vec![pay(ADA), pay(ADA)])],
    );
    let again = Spend {
        extra: 50 * ADA,
        ..Spend::these(&[0])
    };
    let r = spend(&s, SCORED, &[Spend::these(&[0]), again]);
    assert_eq!(reason(r), Reason::Inputs);
}

fn withdraw(withdraw: u64) -> Spend {
    Spend {
        withdraw,
        ..Spend::default()
    }
}

fn deposit(deposit: u64) -> Spend {
    Spend {
        deposit,
        ..Spend::default()
    }
}

fn accounts(played: &Played) -> Vec<u64> {
    played.views.iter().map(|v| v.account).collect()
}

#[test]
fn a_deposit_can_be_withdrawn_by_the_next_transaction() {
    let two = vec![pay(ADA), pay(ADA)];
    let s = scenario(
        1,
        coins(&[100 * ADA]),
        &[(3 * ADA, two), (0, vec![pay(ADA)])],
    );
    let r = spend(
        &s,
        SCORED,
        &[deposit(20 * ADA), withdraw(23 * ADA), Spend::default()],
    );
    assert_eq!(accounts(&r), [3 * ADA, 23 * ADA, 0]);
    assert_eq!(r.result.unwrap().sweep, SWEEP_ONE);
    let r = spend(&s, SCORED, &[deposit(20 * ADA), withdraw(23 * ADA + 1)]);
    assert_eq!(reason(r), Reason::Withdrawal);
    // The node's case: take all, deposit, take all again.
    let s = scenario(1, coins(&[100 * ADA]), &[(3 * ADA, vec![pay(ADA); 3])]);
    let r = spend(
        &s,
        SCORED,
        &[withdraw(3 * ADA), deposit(70 * ADA), withdraw(70 * ADA)],
    );
    assert!(r.result.is_ok());
}

#[test]
fn a_deposit_waits_if_a_setting_says_so() {
    let two = vec![pay(ADA), pay(ADA)];
    let s = scenario(
        1,
        coins(&[100 * ADA, 90 * ADA]),
        &[(0, two), (0, vec![pay(ADA)])],
    );
    let both_wait = Settings {
        deposits_at_once: false,
        ..LOCKED
    };
    for settings in [LATE_DEPOSITS, LOCKED, both_wait] {
        let first = Spend {
            deposit: 20 * ADA,
            ..Spend::these(&[0])
        };
        let r = spend(
            &s,
            settings,
            &[first.clone(), Spend::these(&[1]), withdraw(20 * ADA)],
        );
        assert_eq!(accounts(&r), [0, 0, 20 * ADA]);
        assert!(r.result.is_ok());
        let early = Spend {
            withdraw: 1,
            ..Spend::these(&[1])
        };
        assert_eq!(
            reason(spend(&s, settings, &[first, early])),
            Reason::Withdrawal
        );
    }
}

#[test]
fn a_deposit_never_helps_a_withdrawal_in_its_own_transaction() {
    let s = scenario(1, coins(&[100 * ADA]), &[(7 * ADA, vec![pay(ADA)])]);
    for settings in [SCORED, LATE_DEPOSITS, LOCKED] {
        let both = |withdraw| Spend {
            withdraw,
            ..deposit(5 * ADA)
        };
        assert!(spend(&s, settings, &[both(7 * ADA)]).result.is_ok());
        let r = spend(&s, settings, &[both(7 * ADA + 1)]);
        assert_eq!(reason(r), Reason::Withdrawal);
    }
}

#[test]
fn withdrawals_of_a_step_share_the_account() {
    let s = scenario(
        1,
        coins(&[100 * ADA]),
        &[(7 * ADA, vec![pay(ADA), pay(ADA)])],
    );
    let r = spend(&s, SCORED, &[withdraw(4 * ADA), withdraw(3 * ADA)]);
    assert_eq!(accounts(&r), [7 * ADA, 3 * ADA]);
    assert_eq!(r.result.unwrap().sweep, SWEEP_ONE, "the account is empty");
    let r = spend(&s, SCORED, &[withdraw(4 * ADA), withdraw(3 * ADA + 1)]);
    assert_eq!(reason(r), Reason::Withdrawal);
}

#[test]
fn a_failed_payment_leaves_the_wallet_as_it_was() {
    let mut s = scenario(1, coins(&[100 * ADA]), &[(0, vec![pay(ADA), pay(ADA)])]);
    s.steps[0].credit = 3 * ADA;
    let none: Move = &|_, _| None;
    let r = play(&s, SCORED, &[none, none]);
    assert_eq!(r.views[0], r.views[1]);
    let sweep = SWEEP_ONE + 44 * 139;
    assert_eq!(r.result.unwrap().total(), (2 * ADA + sweep).into());
    let dear = Settings {
        failed_payment: 5 * ADA,
        ..SCORED
    };
    let r = play(&s, dear, &[none, none]);
    assert_eq!(r.result.unwrap().total(), (10 * ADA + sweep).into());
}

// ---- hostile replies

/// A wallet of two keys: 100 ADA with 1000 gold, 50 ADA, 5 ADA in the account.
fn target() -> Scenario {
    let start = vec![
        arrival(0, 100 * ADA, vec![(gold(), 1000)]),
        arrival(1, 50 * ADA, vec![]),
    ];
    let mut s = scenario(2, start, &[(0, vec![pay(ADA)])]);
    s.steps[0].credit = 5 * ADA;
    s
}

const REST: u64 = 99 * ADA - 300_000;

/// Spends the first UTxO of `target` and is valid.
fn good() -> Tx {
    Tx {
        inputs: vec![0],
        change: vec![change(0, REST, vec![(gold(), 1000)])],
        fee: 300_000,
        ..Tx::default()
    }
}

fn verdict(s: &Scenario, tx: Tx) -> Result<Costs, Reason> {
    let moves: Move = &|_, _| Some(tx.clone());
    play(s, SCORED, &[moves]).result.map_err(|e| {
        assert_eq!(e.payment, 0);
        e.reason
    })
}

#[test]
fn bad_transactions() {
    let s = target();
    assert!(verdict(&s, good()).is_ok());
    let refused = |why: Reason, edit: &dyn Fn(&mut Tx)| {
        let mut tx = good();
        edit(&mut tx);
        assert_eq!(verdict(&s, tx.clone()), Err(why), "{tx:?}");
    };
    let assets = |a: &[(AssetId, u64)]| {
        let a = a.to_vec();
        move |tx: &mut Tx| tx.change[0].assets = a.clone()
    };
    let junk = kind(b'q', b"junk");

    refused(Reason::Inputs, &|tx| tx.inputs = vec![]);
    refused(Reason::Inputs, &|tx| tx.inputs = vec![0, 0]);
    refused(Reason::Inputs, &|tx| tx.inputs = vec![7]);
    refused(Reason::Inputs, &|tx| tx.inputs = vec![0, u32::MAX]);
    refused(Reason::Inputs, &|tx| tx.inputs = vec![0; 1_000_000]);
    refused(Reason::Inputs, &|tx| tx.inputs = (0..1_000_000).collect());

    refused(Reason::Withdrawal, &|tx| tx.withdraw = 5 * ADA + 1);
    refused(Reason::Withdrawal, &|tx| tx.withdraw = u64::MAX);

    refused(Reason::ChangeKey, &|tx| tx.change[0].key = 2);
    refused(Reason::ChangeKey, &|tx| tx.change[0].key = 255);

    refused(Reason::ChangeAssets, &assets(&[(gold(), 1000), (junk, 0)]));
    refused(Reason::ChangeAssets, &assets(&[(gold(), 0)]));
    refused(
        Reason::ChangeAssets,
        &assets(&[(gold(), 500), (gold(), 500)]),
    );
    refused(Reason::ChangeAssets, &assets(&[(junk, 1), (gold(), 1000)]));
    refused(Reason::ChangeAssets, &assets(&vec![(gold(), 1); 1_000_000]));

    refused(Reason::Balance, &assets(&[]));
    refused(Reason::Balance, &assets(&[(gold(), 999)]));
    refused(Reason::Balance, &assets(&[(gold(), 1001)]));
    refused(Reason::Balance, &assets(&[(gold(), u64::MAX)]));
    refused(Reason::Balance, &assets(&[(gold(), 1000), (junk, 1)]));
    refused(Reason::Balance, &|tx| tx.change[0].coin -= 1);
    refused(Reason::Balance, &|tx| tx.change[0].coin += 1);
    refused(Reason::Balance, &|tx| tx.change[0].coin = u64::MAX);
    refused(Reason::Balance, &|tx| tx.fee = u64::MAX);
    refused(Reason::Balance, &|tx| tx.deposit = u64::MAX);
    refused(Reason::Balance, &|tx| tx.withdraw = 1);
    // Numbers that are right modulo 2^64.
    refused(Reason::Balance, &|tx| {
        tx.change[0].coin = u64::MAX - ADA;
        tx.deposit = REST + ADA + 1;
    });
    refused(Reason::Balance, &|tx| {
        let half = 1 << 63;
        tx.change[0].assets[0].1 = half;
        let more = change(0, ADA * 2, vec![(gold(), half + 1000)]);
        tx.change[0].coin -= ADA * 2;
        tx.change.push(more);
    });

    refused(Reason::MinAda, &|tx| {
        tx.change[0].coin -= 900_000;
        tx.change.push(change(0, 900_000, vec![]));
    });
    refused(Reason::MinAda, &|tx| tx.change[0].coin = 0);

    refused(Reason::Fee, &|tx| {
        tx.change[0].coin += 140_000;
        tx.fee = 160_000;
    });
    refused(Reason::Fee, &|tx| tx.fee = 0);
}

#[test]
fn min_ada_is_exact() {
    let least = 969_750;
    for (coin, ok) in [(least, true), (least - 1, false)] {
        let mut tx = good();
        tx.change[0].coin -= coin;
        tx.change.push(change(1, coin, vec![]));
        let want = if ok { None } else { Some(Reason::MinAda) };
        assert_eq!(verdict(&target(), tx).err(), want);
    }
}

#[test]
fn limits() {
    // One value with 120 policies is above 5000 bytes.
    let many: Vec<_> = (0..120).map(|i| (kind(i, &[b'x'; 20]), 1 << 30)).collect();
    let s = scenario(
        1,
        vec![arrival(0, 500 * ADA, many.clone())],
        &[(0, vec![pay(ADA)])],
    );
    let split = |parts: usize| Tx {
        inputs: vec![0],
        change: many
            .chunks(120 / parts)
            .enumerate()
            .map(|(i, a)| {
                let coin = if i == 0 {
                    498 - 20 * (parts as u64 - 1)
                } else {
                    20
                };
                change(0, coin * ADA, a.to_vec())
            })
            .collect(),
        fee: ADA,
        ..Tx::default()
    };
    assert_eq!(verdict(&s, split(1)), Err(Reason::ValueSize));
    assert!(verdict(&s, split(2)).is_ok());

    // 16384 bytes hold 440 inputs, not 460.
    let s = scenario(1, coins(&[2 * ADA; 460]), &[(0, vec![pay(ADA)])]);
    let spend = |n: u32| Tx {
        inputs: (0..n).rev().collect(),
        change: vec![change(0, (2 * n as u64 - 2) * ADA, vec![])],
        fee: ADA,
        ..Tx::default()
    };
    assert_eq!(verdict(&s, spend(460)), Err(Reason::TxSize));
    assert!(verdict(&s, spend(440)).is_ok());

    // Nor thousands of change outputs.
    for n in [260, 1000, 1_000_000] {
        let mut tx = good();
        tx.change = vec![change(0, ADA, vec![]); n];
        assert_eq!(verdict(&target(), tx), Err(Reason::TxSize), "{n}");
    }
}

/// The most lovelace and tokens that there can be.
#[test]
fn amounts_near_the_end_of_the_range() {
    let start = vec![
        arrival(0, u64::MAX - 9 * ADA, vec![(gold(), u64::MAX)]),
        arrival(0, 2 * ADA, vec![(gold(), u64::MAX)]),
    ];
    let s = scenario(1, start, &[(7 * ADA, vec![pay(ADA)])]);
    let tx = |deposit, first, second| Tx {
        inputs: vec![0, 1],
        change: vec![
            change(0, u64::MAX - deposit - 5 * ADA, vec![(gold(), first)]),
            change(0, 3 * ADA, vec![(gold(), second)]),
        ],
        fee: ADA,
        withdraw: 7 * ADA,
        deposit,
    };
    assert!(verdict(&s, tx(0, u64::MAX, u64::MAX)).is_ok());
    let all = u64::MAX - 7 * ADA;
    let r = verdict(&s, tx(all, u64::MAX, u64::MAX)).unwrap();
    assert_eq!(r.sweep, 44 * (2 * 37 + 101 + 139));
    assert_eq!(
        verdict(&s, tx(0, u64::MAX, u64::MAX - 1)),
        Err(Reason::Balance)
    );
    assert_eq!(
        verdict(&s, tx(u64::MAX - 5 * ADA, 1, 1)),
        Err(Reason::MinAda)
    );
    // A fee of everything: the score takes it as it is.
    let mut burn = tx(0, u64::MAX, u64::MAX);
    burn.fee = u64::MAX - 7 * ADA;
    burn.change[0].coin = 3 * ADA;
    let r = verdict(&s, burn).unwrap();
    assert!(r.over > u64::MAX - 8 * ADA);
    assert!(score(&Class::ALL.map(|c| (c, r))).is_finite());
}

/// Replies made by damaging valid ones, and some of pure noise: no panic, and
/// lovelace and tokens are never made or lost by one that passes.
#[test]
fn damaged_replies() {
    let mut d = Dice(3);
    let mut refused = [0; Reason::ALL.len()];
    let mut passed = 0;
    for _ in 0..4000 {
        let assets: Vec<_> = (1..=3).map(|i| (kind(i, b"t"), 10 * i as u64)).collect();
        let start = (0..4)
            .map(|i| arrival(i % 3, 40 * ADA, assets[..i as usize % 4].to_vec()))
            .collect();
        let steps = [(9 * ADA, vec![pay(ADA); 4]), (ADA, vec![pay(2 * ADA); 4])];
        let s = scenario(3, start, &steps);
        let settings = d.pick(&[SCORED, LOCKED, LATE_DEPOSITS]);
        let mut game = Game::new(&s, settings);
        while let Some((view, payment)) = game.next() {
            let mut tx = honest(&mut d, &view, &payment);
            for _ in 0..d.pick(&[0, 0, 0, 0, 0, 0, 1, 2]) {
                damage(&mut d, &mut tx);
            }
            match game.reply(Some(tx)) {
                Ok(()) => passed += 1,
                Err(e) => {
                    let at = Reason::ALL.iter().position(|r| *r == e.reason);
                    refused[at.unwrap()] += 1;
                    break;
                }
            }
            // What is in the wallet after it: compared with what should be.
            let before = held(&view);
            if let Some((after, _)) = game.clone().next() {
                if after.step == view.step && settings == SCORED {
                    let spent = held(&after).0 + payment[0].coin as u128;
                    assert!(spent < before.0 && before.0 - spent < ADA as u128);
                    assert_eq!(held(&after).1, before.1);
                }
            }
        }
    }
    assert!(passed > 5000, "{passed}");
    assert!(refused.iter().all(|n| *n > 0), "{refused:?}");
}

fn held(view: &wallet::View) -> (u128, Vec<u64>) {
    let coins = view.utxos.iter().map(|u| u.coin as u128).sum::<u128>();
    let tokens = (1..=3).map(|i| {
        let id = kind(i, b"t");
        let each = view.utxos.iter().map(|u| wallet::quantity(&u.assets, &id));
        each.sum()
    });
    (coins + view.account as u128, tokens.collect())
}

/// Spends everything or, now and then, less, with one output for the tokens.
fn honest(d: &mut Dice, view: &wallet::View, payment: &[Output]) -> Tx {
    let from = if d.below(4) == 0 && view.utxos.len() > 1 {
        1
    } else {
        0
    };
    let spent = &view.utxos[from..];
    let withdraw = d.pick(&[0, view.account]);
    let deposit = d.pick(&[0, 0, 3 * ADA]);
    let fee = 400_000;
    let coin = spent.iter().map(|u| u.coin).sum::<u64>() + withdraw;
    let out = payment[0].coin + deposit + fee + 5 * ADA;
    let tokens = (1..=3).map(|i| {
        let id = kind(i, b"t");
        let each = spent.iter().map(|u| wallet::quantity(&u.assets, &id));
        (id, each.sum::<u64>())
    });
    Tx {
        inputs: spent.iter().map(|u| u.id).collect(),
        change: vec![
            change(0, coin.saturating_sub(out), vec![]),
            change(2, 5 * ADA, tokens.filter(|t| t.1 > 0).collect()),
        ],
        fee,
        withdraw,
        deposit,
    }
}

#[test]
fn a_judge_that_calls_out_of_order_stops() {
    let s = target();
    let stops = |f: &(dyn Fn(Game) + std::panic::RefUnwindSafe)| {
        let game = Game::new(&s, SCORED);
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| f(game)));
        assert!(r.is_err());
    };
    stops(&|mut g| g.reply(None).unwrap());
    stops(&|mut g| drop((g.next(), g.next())));
    stops(&|g| {
        g.finish();
    });
    stops(&|mut g| {
        g.next();
        assert!(g.reply(Some(Tx::default())).is_err());
        g.finish();
    });
}

// ---- the score

/// One input of 100 ADA, 5 ADA paid, change back, one key. Bytes: the
/// transaction's array 1; the body's map 1; inputs: key, array, 36; outputs:
/// key, array, and two of 1 + 2 + 57 + 5; fee: key and 5; witnesses: map, key,
/// array, 101; no auxiliary data 1.
#[test]
fn one_payment_by_hand() {
    let size = 1 + 1 + (2 + 36) + (2 + 2 * 65) + 6 + (3 + 101) + 1;
    let fee = 44 * size + 155_381;
    let s = scenario(1, coins(&[100 * ADA]), &[(0, vec![pay(5 * ADA)])]);
    let one = |fee| Spend {
        fee,
        ..Spend::default()
    };
    let r = spend(&s, SCORED, &[one(fee)]).result.unwrap();
    let want = Costs {
        over: 44 * 65,
        sweep: SWEEP_ONE,
        failed: 0,
        failed_payment: ADA,
        asked: 1,
    };
    assert_eq!(r, want);
    assert_eq!(r.total(), 44 * (65 + 37 + 101));
    assert_eq!(reason(spend(&s, SCORED, &[one(fee - 1)])), Reason::Fee);
}

#[test]
fn nothing_is_cheaper_than_the_floor() {
    let floor = wallet_core::game::floor_fee(&pay(5 * ADA));
    for over in [0, 1, 5000] {
        let start = coins(&[5 * ADA + floor + over]);
        let s = scenario(1, start, &[(0, vec![pay(5 * ADA)])]);
        let burn = Tx {
            inputs: vec![0],
            fee: floor + over,
            ..Tx::default()
        };
        assert_eq!(verdict(&s, burn).unwrap().total(), over.into());
    }
}

/// An input's index above 23 takes one more byte, and a direct deposit is not
/// among the outputs.
#[test]
fn an_index_is_a_place_among_the_outputs() {
    let output = |payee| Output {
        payee,
        coin: 2 * ADA,
        assets: vec![],
    };
    let payment = vec![
        output(Payee::Account),
        output(Payee::Base),
        output(Payee::Account),
        output(Payee::NoStake),
    ];
    let steps = [(0, vec![payment, pay(ADA)])];
    let s = scenario(1, coins(&[200 * ADA]), &steps);
    let split = |_: &_, _: &_| {
        let mut change = vec![change(0, 4 * ADA, vec![]); 24];
        change[0].coin = 200 * ADA - 8 * ADA - 23 * 4 * ADA - ADA;
        Some(Tx {
            inputs: vec![0],
            change,
            fee: ADA,
            ..Tx::default()
        })
    };
    // The same bytes as in `one_payment_by_hand`.
    let size = 1 + 1 + (2 + 36) + (2 + 2 * 65) + 6 + (3 + 101) + 1;
    for (id, index, size) in [(2, 3, size), (22, 23, size), (23, 24, size + 1)] {
        let fee = 44 * size + 155_381;
        let play = |fee| {
            let second = Spend {
                fee,
                ..Spend::these(&[id])
            };
            play(&s, SCORED, &[&split, &|v, p| Some(second.tx(v, p))])
        };
        let r = play(fee);
        assert_eq!(r.views[1].utxos[id as usize - 1].index, index);
        assert!(r.result.is_ok());
        assert_eq!(reason(play(fee - 1)), Reason::Fee);
    }
}

#[test]
fn wallets_pool_by_payment_and_classes_count_the_same() {
    let costs = |over, asked| Costs {
        over,
        asked,
        ..Costs::default()
    };
    let games = [
        (Class::Small, costs(600_000, 60)),
        (Class::Small, costs(9_600_000, 240)),
        (Class::Medium, costs(100, 1)),
        (Class::Large, costs(100, 2)),
    ];
    assert_eq!(score(&games), (34_000.0 + 100.0 + 50.0) / 3.0);

    // Half the cost in one class is worth as much as in another, whatever its payments cost.
    let halved =
        |class| games.map(|(c, x)| (c, costs(x.over / (1 + u64::from(c == class)), x.asked)));
    assert_eq!(relative_cost(&games, &games), 1.0);
    for class in Class::ALL {
        assert_eq!(relative_cost(&halved(class), &games), 2.5 / 3.0);
    }
}

// ---- whole games

/// Games of the lab's strategies under every setting, with the costs that
/// `lab/sim.py` gave them (made by make_games.py).
#[test]
fn games_of_the_lab_cost_the_same() {
    let mut games = 0;
    for line in include_str!("games.jsonl").lines() {
        let t = transcript::read(line).expect("a transcript");
        assert_eq!(transcript::replay(&t), t.result, "game {games}");
        let again = transcript::write(&t.scenario, &t.settings, &t.replies, &t.result);
        assert_eq!(again, line);
        games += 1;
    }
    assert!(games >= 10);
}

/// The groups by ADA in the score's file go by this.
#[test]
fn a_wallet_starts_with_its_account_too() {
    let mut s = scenario(1, coins(&[5 * ADA, 2 * ADA]), &[(4 * ADA, vec![pay(ADA)])]);
    assert_eq!(s.starts_with(), 7 * ADA);
    s.steps[0].credit = 3 * ADA;
    assert_eq!(s.starts_with(), 10 * ADA);
}
