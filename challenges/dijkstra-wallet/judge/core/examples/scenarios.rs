//! The generator beside the lab's, with tests/scenarios.py.
//!
//! ```text
//! scenarios.py 0 50 more | cargo run --release --example scenarios    compares hashes
//! cargo run --release --example scenarios CLASS NAME [SETTING..]      a scenario as text, as `scenarios.py dump` has it
//! ```

#[path = "../tests/common/mod.rs"]
mod common;

use wallet_core::{gen, scenario, Class};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let [class, name, settings @ ..] = &args[..] {
        let class = Class::from_name(class).expect("small, medium or large");
        let settings = common::gen_settings(settings.iter().map(|s| &**s));
        print!("{}", gen::text(&scenario(class, name, &settings)));
        return;
    }
    let file = std::io::read_to_string(std::io::stdin()).expect("text");
    let start = std::time::Instant::now();
    let (all, differ) = common::compare(&file);
    let took = start.elapsed();
    differ.iter().for_each(|d| println!("differs: {d}"));
    println!("{all} scenarios in {took:.1?}, {} differ", differ.len());
}
