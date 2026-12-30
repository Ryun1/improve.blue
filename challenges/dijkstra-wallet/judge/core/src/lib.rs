//! The trusted part of the judge of dijkstra-wallet.
//!
//! [`gen`] makes a wallet's story from a name, [`game`] plays it against whatever
//! a strategy replies and adds up what that cost, [`transcript`] writes a game down for the independent
//! checker. [`model`] has the ledger's sizes and limits; it shares no code with
//! `wallet::ledger`, which entries use, and a test holds the two equal.

#![forbid(unsafe_code)]

mod cbor;
pub mod game;
pub mod gen;
pub mod json;
pub mod model;
pub mod transcript;

pub use game::{relative_cost, score, Class, Costs, Game, Invalid, Reason, Scenario};
pub use gen::{scenario, Ada, GenSettings, Kinds};
