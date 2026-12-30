//! Compiles an entry and plays wallets with it.
//!
//! - [`source`] and [`compile`]: from `candidate/` to a WebAssembly module;
//! - [`entry`]: the sandbox that runs the module;
//! - [`run`]: many wallets on many threads;
//! - [`wallets`]: which wallets are played, and [`score`]: what comes of it;
//! - [`report`]: exit codes, JSON and the seed, as `cb` wants them.

pub mod compile;
pub mod entry;
pub mod report;
pub mod run;
pub mod score;
pub mod source;
pub mod wallets;
