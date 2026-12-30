//! Half and half: about half of the free ADA stays in the account, and the rest in a few ADA-only
//! UTxOs, so that most payments can be made by either alone.
//!
//! Tokens to send, and the ADA that a payment needs, are chosen as in [`one_big`](crate::one_big).

use crate::one_big::{
    ada_only, affordable, coins, largest_first, outputs, settle, Inputs, KindsHeld, Rest, ADA,
};
use wallet::{Change, Output, Settings, Strategy, Tx, View};

/// ADA-only UTxOs to keep, and the smallest worth making.
const KEEP: i64 = 5;
const LEAST: i64 = 3 * ADA;
/// Tokens go in outputs of this many times the square root of the kinds held.
const CUT: f64 = 0.5;

pub struct HalfAndHalf {
    kinds: KindsHeld,
}

impl Strategy for HalfAndHalf {
    fn new(_: &Settings) -> HalfAndHalf {
        HalfAndHalf {
            kinds: KindsHeld::default(),
        }
    }

    fn pay(&mut self, view: &View, payment: &[Output]) -> Option<Tx> {
        self.kinds.update(view);
        let mut inputs = Inputs::with_tokens(view, payment)?;
        let mut rest = inputs.others();
        largest_first(&mut rest);
        let few = self.kinds.per_output(CUT);
        let mut look_for_one = true;
        loop {
            let tokens = inputs.token_change();
            let cuts = [few, usize::MAX].map(|kinds| outputs(&tokens, kinds));
            let plans = affordable(view, inputs.over(), cuts);

            let short = coins(&plans[0]) - inputs.over();
            if look_for_one && short > 0 {
                look_for_one = false;
                if let Some(i) = inputs.one_that_is_enough(&rest, short) {
                    inputs.add(rest.remove(i));
                    continue;
                }
            }
            for change in plans {
                if let Some(tx) = place_ada(&inputs, change) {
                    return Some(tx);
                }
            }
            if rest.is_empty() || inputs.utxos.len() > 150 {
                return None;
            }
            inputs.add(rest.remove(0));
        }
    }
}

/// The transaction with these outputs for the tokens, and the spare ADA cut into halves.
fn place_ada(inputs: &Inputs, tokens: Vec<Change>) -> Option<Tx> {
    let account = inputs.view.account as i64;
    let over = inputs.over() - coins(&tokens);
    if inputs.utxos.is_empty() || over + account < 0 {
        return None;
    }
    let ada = inputs.ada_only_left();
    let missing = KEEP - ada.len() as i64;
    let half = (over + account) / 2;
    let (mut new, mut withdraw, mut deposit) = (over, 0, 0);
    if over < 0 && missing > 0 {
        (new, withdraw) = (half, half - over);
    } else if over > half {
        (new, deposit) = (half, over - half);
    }
    // If there are enough, one more only if it would be the largest.
    let wanted = match ada.iter().max() {
        Some(largest) if missing <= 0 => i64::from(new > *largest),
        _ => missing,
    };
    let count = wanted.min(new.div_euclid(LEAST));
    if count > 0 {
        let mut change = tokens.clone();
        change.extend((1..count).map(|_| ada_only(new / count)));
        change.push(ada_only(ADA));
        if let Some(tx) = settle(inputs, &change, withdraw, deposit, Rest::LastChange) {
            return Some(tx);
        }
    }
    if !tokens.is_empty() && over < LEAST {
        return settle(inputs, &tokens, 0, 0, Rest::LastChange);
    }
    settle(inputs, &tokens, 0, 0, Rest::Account)
        .or_else(|| settle(inputs, &tokens, 0, 0, Rest::LastChange))
}
