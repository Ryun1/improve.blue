//! Your entry. It chooses which UTxOs a wallet spends for each payment, and what change it makes.
//!
//! The judge plays `Entry` (the last line of this file) on thousands of wallets and adds up what it
//! costs them. `wallet::Strategy` is all that it must implement; `wallet::ledger` has sizes and
//! fees; RULES.md says what a valid transaction is. Two strategies are here to start from:
//!
//! - [`one_big::OneBig`], a simple rule. Scores are measured against it: it scores 1.00. To enter
//!   it, or your changes to it, make the last line `pub use one_big::OneBig as Entry;`.
//! - [`planner::Planner`], which searches and looks ahead, and was the first record at about 1.06.
//!
//! A wallet may take 1,000 million instructions. Going over is as bad as an invalid transaction: see
//! RULES.md. A few wallets have thousands of tokens, and to read them for each payment takes a third
//! of that already.
//!
//! An entry has no files, clock or randomness, only its arguments and what it remembers from the
//! payments before. Everything else in `src/` is yours to change, add to or delete.

#![forbid(unsafe_code)]

mod math;
pub mod one_big;
pub mod planner;
mod traffic;

pub use planner::Planner as Entry;
