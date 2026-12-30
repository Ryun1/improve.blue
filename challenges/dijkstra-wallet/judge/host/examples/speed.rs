//! How fast this machine runs entries, and what the fixed costs are:
//!
//!   cargo run --release --example speed
//!
//! Times are processor time of one thread, so that other work on the machine
//! matters less. Nothing here decides anything; it is for choosing the limits.

#[path = "../tests/common/mod.rs"]
mod common;
use common::{build, Quiz};
use host::entry::{Entry, Limits, Stop, Used};
use host::run::play_all;
use wallet::Settings;

fn cpu() -> f64 {
    // SAFETY: getrusage fills the struct that it is given.
    let usage = unsafe {
        let mut usage = std::mem::zeroed::<libc::rusage>();
        libc::getrusage(libc::RUSAGE_SELF, &mut usage);
        usage
    };
    let secs = |t: libc::timeval| t.tv_sec as f64 + t.tv_usec as f64 / 1e6;
    secs(usage.ru_utime) + secs(usage.ru_stime)
}

fn timed<T>(f: impl FnOnce() -> T) -> (T, f64) {
    let start = cpu();
    let t = f();
    (t, cpu() - start)
}

fn wallets(entry: &Entry, n: usize, payments: usize, utxos: usize) -> Result<Used, Stop> {
    let all = play_all(n, 1, |_| {
        entry.play("small 1", &Settings::SCORED, Quiz::new(payments, utxos))
    })?;
    Ok(all[0].1)
}

fn strategy(state: &str, new: &str, pay: &str) -> String {
    format!(
        "use wallet::*;
         pub struct Entry {{ {state} }}
         impl Strategy for Entry {{
             fn new(_: &Settings) -> Self {{ {new} }}
             fn pay(&mut self, view: &View, payment: &[Output]) -> Option<Tx> {{
                 let _ = (view, payment); {pay} }}
         }}"
    )
}

fn main() {
    let idle = build(&strategy("", "Entry {}", "None"));
    let (entry, t) = timed(|| Entry::load(&idle, &Limits::SCORED).unwrap());
    println!(
        "a module that does nothing: {} bytes, {t:.2} s to compile",
        idle.len()
    );
    let (_, t) = timed(|| wallets(&entry, 3_000, 0, 0).unwrap());
    println!("a new instance: {:.0} us a wallet", t / 3_000.0 * 1e6);

    println!("\nReading the questions, 150 payments:");
    for utxos in [5, 30, 100, 500] {
        let n = 20;
        let (used, t) = timed(|| wallets(&entry, n, 150, utxos).unwrap());
        println!(
            "{utxos:4} UTxOs, {} kinds of token in all: {:5.1} million instructions, {:5.1} ms a wallet",
            (0..utxos).map(|i| i % 20).sum::<usize>(),
            used.instructions as f64 / 1e6,
            t / n as f64 * 1e3
        );
    }

    println!("\nInstructions a second:");
    let work = [
        (
            "sorting and adding up UTxOs",
            strategy(
                "",
                "Entry {}",
                "let mut best = u64::MAX;
                 for round in 0..2_000u64 {
                     let mut all: Vec<(u64, u32)> = view.utxos.iter()
                         .map(|u| ((u.coin ^ round.wrapping_mul(0x9E37_79B9_7F4A_7C15)) % 10_000_019, u.id)).collect();
                     all.sort_unstable();
                     let mut sum = 0; let mut n = 0;
                     for (c, _) in &all { if sum < 200_000_000 { sum += c; n += 1; } }
                     best = best.min(sum * n);
                 }
                 std::hint::black_box(best); None",
            ),
        ),
        (
            "sets of tokens in maps",
            strategy(
                "",
                "Entry {}",
                "for _ in 0..20 {
                     let mut all = std::collections::BTreeMap::new();
                     for u in &view.utxos { for (id, n) in &u.assets { *all.entry(*id).or_insert(0) += n; } }
                     std::hint::black_box(&all);
                 } None",
            ),
        ),
        (
            "square roots and divisions, floating",
            strategy(
                "",
                "Entry {}",
                "let mut x = 1.0f64;
                 for i in 0..4_000_000u32 { x = (x * 1.000001 + i as f64).sqrt() + 1.0 / (x + 1.0); }
                 std::hint::black_box(x); None",
            ),
        ),
        (
            "divisions",
            strategy(
                "",
                "Entry {}",
                "let mut x = view.utxos[0].coin | 1 << 63;
                 for i in 0..4_000_000u64 { x = (x / (i | 3)) ^ (x % (i | 5)) | 1 << 63; }
                 std::hint::black_box(x); None",
            ),
        ),
        (
            "memory.grow by nothing (hostile)",
            strategy(
                "",
                "Entry {}",
                "for _ in 0..1_000_000 { core::arch::wasm32::memory_grow(0, 0); } None",
            ),
        ),
    ];
    for (name, source) in work {
        let limits = Limits {
            instructions: 1 << 40,
            ..Limits::SCORED
        };
        let wasm = build(&source);
        let entry = Entry::load(&wasm, &limits).unwrap();
        // The difference between many payments and one is the work alone.
        let (few, t1) = timed(|| wallets(&entry, 1, 1, 100).unwrap());
        let (many, t2) = timed(|| wallets(&entry, 1, 21, 100).unwrap());
        let n = (many.instructions - few.instructions) as f64;
        println!(
            "{name:36} {:6.0} million a second, {:6.1} s for a budget of 1,000 million",
            n / (t2 - t1) / 1e6,
            (t2 - t1) / n * 1e9
        );
    }

    println!("\nThe slowest instructions there are: each load needs the one before it, and misses the cache.");
    for mib in [1, 8, 32, 64, 128] {
        let entry = Entry::load(&chase(mib), &Limits::SCORED).unwrap();
        // The first payment makes the ring, the others go round it.
        let (few, t1) = timed(|| wallets(&entry, 1, 1, 1).unwrap());
        let (many, t2) = timed(|| wallets(&entry, 1, 3, 1).unwrap());
        let n = (many.instructions - few.instructions) as f64;
        println!(
            "{mib:4} MiB: {:5.0} s for a budget of 1,000 million",
            (t2 - t1) / n * 1e9
        );
    }
}

/// A module that follows a ring of pointers through its whole memory, one in
/// each cache line, in an order that no processor guesses.
fn chase(mib: u32) -> Vec<u8> {
    let lines = (mib << 20) / 64;
    let steps = "(local.set 0 (i32.load (local.get 0)))".repeat(1_000);
    // Line a points to line (5 a + 1) mod 2^k, which goes round all of them.
    let text = format!(
        r#"(module
            (memory (export "memory") {pages})
            (global $made (mut i32) (i32.const 0))
            (func (export "buffer") (param i32) (result i32) (i32.const {buffer}))
            (func (export "start") (param i32))
            (func (export "pay") (param i32) (result i64) (local i32)
                (if (global.get $made) (then
                    (local.set 0 (i32.const 0))
                    (loop $l
                        {steps}
                        (br_if $l (i32.lt_u (local.tee 1 (i32.add (local.get 1) (i32.const 1))) (i32.const 3000))))
                    (i32.store8 (i32.const 60) (i32.shr_u (local.get 0) (i32.const 31)))
                ) (else
                    (loop $l
                        (i32.store (i32.mul (local.get 1) (i32.const 64))
                            (i32.mul (i32.const 64) (i32.and (i32.const {mask})
                                (i32.add (i32.const 1) (i32.mul (i32.const 5) (local.get 1))))))
                        (br_if $l (i32.lt_u (local.tee 1 (i32.add (local.get 1) (i32.const 1))) (i32.const {lines}))))
                    (global.set $made (i32.const 1))))
                (i64.const {reply})))"#,
        pages = mib * 16 + 1,
        buffer = mib << 20,
        mask = lines - 1,
        // Address 60, one byte, which is 0: "cannot pay".
        reply = (60u64 << 32) | 1,
    );
    wat::parse_str(text).unwrap()
}
