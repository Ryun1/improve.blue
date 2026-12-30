//! What wallets on Cardano mainnet do, in December 2026: the numbers of `lab/traffic.json` that the
//! planner uses. The judge draws its wallets from the same file, so a strategy may count on them.

/// The habits of wallets of one size.
pub struct Habits {
    /// UTxOs and deposits that a wallet receives from others, for each payment that it makes.
    pub arrivals_per_payment: f64,
    /// Of the UTxOs that it receives, the share that hold tokens.
    pub with_tokens: f64,
    /// A payment's lovelace / all lovelace that the wallet holds, as 21 quantiles: the first is the
    /// smallest share seen, the 11th the median, the last the largest.
    pub payment_share: [f64; 21],
}

/// Wallets of 1 to 5 UTxOs.
const SMALL: Habits = Habits {
    arrivals_per_payment: 0.73,
    with_tokens: 0.256,
    payment_share: [
        2.27e-08, 0.000292, 0.00079, 0.0023, 0.00434, 0.00686, 0.0104, 0.0157, 0.0259, 0.0417,
        0.0667, 0.1, 0.155, 0.24, 0.363, 0.492, 0.707, 0.912, 0.981, 0.998, 1.0,
    ],
};
/// Wallets of 6 to 30 UTxOs.
const MEDIUM: Habits = Habits {
    arrivals_per_payment: 1.02,
    with_tokens: 0.486,
    payment_share: [
        9.38e-08, 0.000262, 0.000641, 0.00157, 0.00326, 0.00691, 0.0109, 0.0153, 0.0212, 0.0309,
        0.0423, 0.0585, 0.0841, 0.125, 0.201, 0.3, 0.443, 0.604, 0.806, 0.939, 1.0,
    ],
};
/// Wallets of 31 UTxOs or more.
const LARGE: Habits = Habits {
    arrivals_per_payment: 1.52,
    with_tokens: 0.469,
    payment_share: [
        5.96e-08, 3.29e-05, 8.53e-05, 0.000247, 0.000499, 0.000954, 0.00174, 0.00219, 0.00317,
        0.00428, 0.00624, 0.0094, 0.016, 0.0222, 0.0295, 0.0427, 0.0723, 0.125, 0.222, 0.493,
        0.991,
    ],
};

/// Which kinds of token a wallet sends: the share of its token payments that go to the kind it sends
/// most, the second, and so on. The last number is for all later kinds together.
pub const KIND_REPEAT: [f64; 20] = [
    0.552, 0.1231, 0.0676, 0.0498, 0.0398, 0.0336, 0.0263, 0.021, 0.0171, 0.0137, 0.0097, 0.0077,
    0.0059, 0.0044, 0.0029, 0.0016, 0.0015, 0.0015, 0.0015, 0.0193,
];

impl Habits {
    /// Those of a wallet that starts with this many UTxOs.
    pub fn of(utxos: usize) -> &'static Habits {
        match utxos {
            0..=5 => &SMALL,
            6..=30 => &MEDIUM,
            _ => &LARGE,
        }
    }

    /// The share that a part `u` (0 to 1) of all payments stay below: straight lines between the
    /// quantiles.
    pub fn payment_share_at(&self, u: f64) -> f64 {
        let q = &self.payment_share;
        let x = u * (q.len() - 1) as f64;
        let i = (x as usize).min(q.len() - 2);
        q[i] + (q[i + 1] - q[i]) * (x - i as f64)
    }
}
