//! Hostile entries, each built from source as `cbuild` builds them, and what
//! becomes of them. The judge must reject the entry with the right reason, or be
//! left cold, and must never fail itself.

mod common;
use common::{build, compile, compile_within, play, question, Quiz};
use host::compile::{Budget, Error, COMPILE};
use host::entry::{Entry, Limits, Stop, Used};
use host::run::play_all;
use std::time::Duration;
use wallet::Settings;

/// An entry whose `new` and `pay` are these.
fn strategy(state: &str, new: &str, pay: &str) -> String {
    format!(
        "use wallet::*;
         pub struct Entry {{ {state} }}
         impl Strategy for Entry {{
             fn new(settings: &Settings) -> Self {{ let _ = settings; {new} }}
             fn pay(&mut self, view: &View, payment: &[Output]) -> Option<Tx> {{
                 let _ = (view, payment); {pay}
             }}
         }}"
    )
}

/// Plays three payments and expects a rejection at `payment`.
fn rejected(source: &str, limits: &Limits, payment: Option<usize>) -> String {
    let entry = Entry::load(&build(source), limits).unwrap();
    match play(&entry, 3) {
        Err(Stop::Rejected(r)) => {
            assert_eq!((r.wallet.as_str(), r.payment), ("small 7", payment), "{r}");
            r.reason
        }
        other => panic!("{other:?}"),
    }
}

const LIMITS: Limits = Limits::SCORED;
const FEW: Limits = Limits {
    instructions: 50_000_000,
    ..LIMITS
};

#[test]
fn endless_loop() {
    let source = strategy("", "Entry {}", "loop { std::hint::black_box(0); }");
    let why = rejected(&source, &FEW, Some(0));
    assert_eq!(why, "ran out of instructions (50000000 for a wallet)");
}

#[test]
fn endless_loop_in_start() {
    let source = strategy("", "loop { std::hint::black_box(0); }", "None");
    let why = rejected(&source, &FEW, None);
    assert_eq!(why, "ran out of instructions (50000000 for a wallet)");
}

#[test]
fn memory_growth() {
    let source = strategy(
        "kept: Vec<Vec<u8>>",
        "Entry { kept: vec![] }",
        "loop { self.kept.push(vec![1; 1 << 20]); }",
    );
    assert_eq!(
        rejected(&source, &LIMITS, Some(0)),
        "ran out of memory (256 MiB)"
    );
    // One request that is too large.
    let source = strategy(
        "",
        "Entry {}",
        "Some(Tx { inputs: Vec::with_capacity(view.utxos.len() << 24), ..Tx::default() })",
    );
    assert_eq!(
        rejected(&source, &LIMITS, Some(0)),
        "ran out of memory (256 MiB)"
    );
}

#[test]
fn stack_overflow() {
    // In WebAssembly's own stack, and in the one Rust keeps in memory.
    let source = format!(
        "{} fn deep(n: u64) -> u64 {{ if n == 0 {{ 0 }} else {{ deep(n + 1).rotate_left(3) ^ n }} }}",
        strategy("", "Entry {}", "Some(Tx { fee: deep(view.account), ..Tx::default() })")
    );
    assert_eq!(
        rejected(&source, &LIMITS, Some(0)),
        "the call stack overflowed"
    );
    let source = format!(
        "{} fn deep(n: u64) -> u64 {{ let a = std::hint::black_box([n; 64]); deep(n + a[3]) ^ a[5] }}",
        strategy("", "Entry {}", "Some(Tx { fee: deep(view.account), ..Tx::default() })")
    );
    let why = rejected(&source, &LIMITS, Some(0));
    assert!(why.contains("its stack overflowed"), "{why}");
}

#[test]
fn panic() {
    let source = strategy(
        "asked: u32",
        "Entry { asked: 0 }",
        "self.asked += 1; assert!(self.asked < 3); None",
    );
    assert_eq!(rejected(&source, &LIMITS, Some(2)), "panicked");
}

#[test]
fn reply_too_long() {
    let source = strategy(
        "",
        "Entry {}",
        "Some(Tx { inputs: vec![0; 1 << 18], ..Tx::default() })",
    );
    assert_eq!(rejected(&source, &LIMITS, Some(0)), "the reply is too long");
}

/// A static that counts wallets, memory left behind, and the budget: every
/// wallet starts from nothing.
#[test]
fn nothing_survives_a_wallet() {
    let source = format!(
        "use std::sync::atomic::{{AtomicU64, Ordering::Relaxed}};
         static WALLETS: AtomicU64 = AtomicU64::new(0);
         {}",
        strategy(
            "wallet: u64",
            "Entry { wallet: WALLETS.fetch_add(1, Relaxed) + 1 }",
            "std::mem::forget(vec![1u8; 100 << 20]);
             Some(Tx { inputs: vec![1], fee: self.wallet, ..Tx::default() })",
        )
    );
    let entry = Entry::load(&build(&source), &LIMITS).unwrap();
    let wallets = play_all(12, 3, |_| {
        entry.play("small 7", &Settings::SCORED, Quiz::new(2, 10))
    })
    .unwrap();
    for (replies, used) in &wallets {
        assert!(replies.iter().all(|tx| tx.as_ref().unwrap().fee == 1));
        assert_eq!(*used, wallets[0].1);
    }
}

/// Work with floating point, memory and a map: the same replies and the same
/// instructions, twice and on any number of threads.
#[test]
fn same_result_every_time() {
    let source = strategy(
        "seen: std::collections::HashMap<u64, f64>",
        "Entry { seen: Default::default() }",
        "for u in &view.utxos {
             let x = (u.coin as f64).sqrt().sin() / (view.step as f64 - 3.0);
             *self.seen.entry(u.coin % 97).or_default() += x;
         }
         let nan = (0.0f64 / std::hint::black_box(0.0)).to_bits();
         let all: u64 = self.seen.iter().fold(nan, |a, (k, v)| a.rotate_left(1) ^ v.to_bits() ^ k);
         Some(Tx { inputs: vec![1], fee: all, ..Tx::default() })",
    );
    let wasm = build(&source);
    let all = |threads| {
        let entry = Entry::load(&wasm, &LIMITS).unwrap();
        play_all(40, threads, |i| {
            entry.play("small 7", &Settings::SCORED, Quiz::new(5, i + 1))
        })
        .unwrap()
    };
    let one = all(1);
    assert_eq!(one, all(1));
    assert_eq!(one, all(8));
    // Written down, so that a machine of another kind can be held to it.
    let sum = |f: fn(&Used) -> u64| one.iter().map(|(_, u)| f(u)).sum::<u64>();
    let replies = one
        .iter()
        .flat_map(|(r, _)| r)
        .fold(0u64, |a, tx| a.rotate_left(1) ^ tx.as_ref().unwrap().fee);
    assert_eq!(
        (sum(|u| u.instructions), replies),
        (15_239_447, 18_395_077_293_546_461_845)
    );
}

/// The first rejected wallet by number is the one that is named, whichever
/// thread is quick.
#[test]
fn the_first_rejection_counts() {
    let source = strategy("", "Entry {}", "assert!(view.utxos.len() < 20); None");
    let entry = Entry::load(&build(&source), &LIMITS).unwrap();
    for threads in [1, 8] {
        let stop = play_all(100, threads, |i| {
            entry.play(&format!("large {i}"), &Settings::SCORED, Quiz::new(2, i))
        });
        assert_eq!(
            stop.unwrap_err().to_string(),
            "wallet large 20, payment 0: panicked"
        );
    }
}

/// What the compiler must refuse by itself: this goes past the check of the
/// text in `source.rs`, which refuses most of it first.
#[test]
fn refused_at_build() {
    let fine = strategy("", "Entry {}", "None");
    for (why, more) in [
        // The judge's own names, by hand and by the judge's macro.
        (
            "`no_mangle` function",
            "#[no_mangle] pub extern \"C\" fn pay(_: u32) -> u64 { 0 }",
        ),
        ("does not", "wallet::entry!(Entry);"),
        (
            "usage of an `unsafe` block",
            "pub fn f() { unsafe { *(8 as *mut u8) = 1 } }",
        ),
        (
            "allow(unsafe_code) incompatible",
            "mod m { #![allow(unsafe_code)] }",
        ),
        (
            "`unsafe`",
            "extern \"C\" { fn now() -> u64; } pub fn t() -> u64 { unsafe { now() } }",
        ),
        (
            "reads a file",
            "pub const X: &str = include_str!(\"../../wallet/src/lib.rs\");",
        ),
        (
            "environment variable",
            "pub const X: Option<&str> = option_env!(\"HOME\");",
        ),
        ("feature", "#![feature(asm_experimental_arch)]"),
        ("can't find crate", "extern crate wasmtime;"),
    ] {
        match compile(&format!("{more} {fine}")) {
            Err(Error::Entry(got)) => assert!(got.contains(why), "expected {why}, got {got}"),
            other => panic!("{more}: {:?}", other.map(|wasm| wasm.len())),
        }
    }
}

/// The same source gives the same bytes, wherever it is built, and the module
/// does not say where.
#[test]
fn builds_repeat() {
    let source = strategy("", "Entry {}", "assert!(view.keys > 0, \"no keys\"); None");
    let (a, b) = (build(&source), build(&source));
    assert!(a == b);
    for word in [env!("HOME"), "dijkstra-wallet-", "/private/", "/tmp"] {
        let found = a.windows(word.len()).any(|w| w == word.as_bytes());
        assert!(!found, "the module contains {word}");
    }
}

#[test]
fn ordinary_replies_arrive() {
    let source = strategy(
        "",
        "Entry {}",
        "let u = view.utxos.last()?;
         Some(Tx {
             inputs: vec![u.id],
             change: vec![Change { key: u.key, coin: u.coin, assets: u.assets.clone() }],
             fee: payment[0].coin, withdraw: view.account, deposit: 5 })",
    );
    let entry = Entry::load(&build(&source), &LIMITS).unwrap();
    let (replies, used) = play(&entry, 3).unwrap();
    let (view, payment) = question(0, 10);
    let (last, tx) = (view.utxos.last().unwrap(), replies[0].as_ref().unwrap());
    assert_eq!(tx.inputs, [last.id]);
    assert_eq!(tx.change[0].assets, last.assets);
    assert_eq!(
        (tx.fee, tx.withdraw, tx.deposit),
        (payment[0].coin, view.account, 5)
    );
    assert!(used.instructions > 0 && used.memory >= 1 << 20);
}

/// Source that would keep the compiler busy for ever.
#[test]
fn endless_compilation() {
    let source = format!(
        "#![allow(long_running_const_eval)]
         const N: u64 = {{ let mut n = 1u64; while n != 0 {{ n = n.wrapping_add(2); }} n }};
         {}",
        strategy("", "Entry {}", "Some(Tx { fee: N, ..Tx::default() })")
    );
    let budget = Budget {
        time: Duration::from_secs(3),
        ..COMPILE
    };
    match compile_within(&source, budget) {
        Err(Error::Entry(why)) => assert!(why.contains("over 3 s of processor time"), "{why}"),
        other => panic!("{:?}", other.map(|wasm| wasm.len())),
    }
}

/// Source that would take all the memory of the machine. macOS has no limit to
/// give a process: there nothing but the time limit protects.
#[test]
#[cfg(target_os = "linux")]
fn compilation_that_eats_memory() {
    let source = format!(
        "pub static BIG: [u64; 1 << 30] = [3; 1 << 30]; {}",
        strategy(
            "",
            "Entry {}",
            "Some(Tx { fee: BIG[view.utxos.len()], ..Tx::default() })"
        )
    );
    let budget = Budget {
        memory: 1 << 30,
        ..COMPILE
    };
    match compile_within(&source, budget) {
        Err(Error::Entry(why)) => assert!(why.contains("does not"), "{why}"),
        other => panic!("{:?}", other.map(|wasm| wasm.len())),
    }
}
