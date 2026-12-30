//! Writes games for the independent checker (`judge/oracle/oracle.py replay`),
//! one transcript a line, under every setting in turn:
//!
//! ```text
//! cargo run --release --example transcripts COUNT PREFIX [ONE_IN]
//! ```
//!
//! The transactions are valid ones made by chance; with `ONE_IN`, one reply in
//! so many is damaged.

#[path = "../tests/common/mod.rs"]
mod common;

use common::wandering;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let count: u64 = args[0].parse().expect("how many games");
    let one_in: Option<u64> = args.get(2).map(|n| n.parse().expect("a number"));
    for i in 0..count {
        println!("{}", wandering(i, &args[1], one_in));
    }
}
