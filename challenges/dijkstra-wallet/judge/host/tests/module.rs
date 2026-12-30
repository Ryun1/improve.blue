//! Modules written by hand: what no Rust source would give, but an attacker
//! who got past the build could.

mod common;
use common::play;
use host::compile::{check_module, Budget, Error, CHECK};
use host::entry::{Entry, Limits, Stop};
use std::time::Duration;

const LIMITS: Limits = Limits::SCORED;

/// A module that answers every payment with `pay`, a body of type i64.
fn module(extra: &str, buffer: &str, pay: &str) -> Vec<u8> {
    let text = format!(
        r#"(module
            {extra}
            (func (export "buffer") (param i32) (result i32) {buffer})
            (func (export "start") (param i32))
            (func (export "pay") (param i32) (result i64) {pay}))"#
    );
    wat::parse_str(text).unwrap()
}

const MEMORY: &str = r#"(memory (export "memory") 1)"#;
const AT_0: &str = "i32.const 0";

fn refused(wasm: &[u8]) -> String {
    Entry::load(wasm, &LIMITS).err().expect("refused").0
}

fn rejected(wasm: &[u8]) -> String {
    match play(&Entry::load(wasm, &LIMITS).unwrap(), 2) {
        Err(Stop::Rejected(r)) => r.reason,
        other => panic!("{other:?}"),
    }
}

/// A reply of these bytes, at address 60,000.
fn reply(bytes: &str, len: usize) -> Vec<u8> {
    let extra = format!(r#"{MEMORY} (data (i32.const 60000) "{bytes}")"#);
    module(
        &extra,
        AT_0,
        &format!("i64.const {}", (60000u64 << 32) + len as u64),
    )
}

#[test]
fn replies_that_are_none() {
    // "Cannot pay", to show that the frame works.
    let ok = Entry::load(&reply("\\00", 1), &LIMITS).unwrap();
    assert_eq!(play(&ok, 2).unwrap().0, [None, None]);

    for (bytes, len) in [
        ("", 0),                                     // nothing
        ("\\00\\00", 2),                             // a byte too many
        ("\\02", 1),                                 // neither yes nor no
        ("\\01\\ff\\ff\\ff\\ff", 5),                 // 4 billion inputs
        ("\\01\\00\\00\\00\\00\\01", 6),             // cut short
        ("\\01\\00\\00\\00\\00\\ff\\ff\\ff\\7f", 9), // 2 billion change outputs
    ] {
        assert_eq!(rejected(&reply(bytes, len)), "malformed reply", "{bytes}");
    }
}

#[test]
fn addresses_outside_the_memory() {
    let outside = "the reply is outside the module's memory";
    for (at, len) in [
        (0xffff_ffffu64, 1u64),
        (0xffff_ffff, 1 << 20),
        (65_536, 1),
        (65_535, 2),
        (0, 65_537),
    ] {
        let pay = format!("i64.const {}", (at << 32 | len) as i64);
        assert_eq!(rejected(&module(MEMORY, AT_0, &pay)), outside);
    }
    let pay = format!("i64.const {}", (1u64 << 20) + 1);
    assert_eq!(
        rejected(&module(MEMORY, AT_0, &pay)),
        "the reply is too long"
    );
    for at in [-1, 65_530] {
        let why = rejected(&module(MEMORY, &format!("i32.const {at}"), "i64.const 0"));
        assert!(why.starts_with("`buffer` answered"), "{why}");
    }
}

/// Asking for memory that it cannot have must stay the entry's own failure,
/// however it asks.
#[test]
fn memory_that_cannot_be_had() {
    let grow = |pages: i64| format!("(drop (memory.grow (i32.const {pages}))) unreachable");
    // Over the limit; over what 32 bits can address; over the module's own maximum.
    for (memory, pages) in [
        (MEMORY, 4_096),
        (MEMORY, 65_535),
        (MEMORY, -1),
        (r#"(memory (export "memory") 1 2)"#, 2),
    ] {
        let why = rejected(&module(memory, AT_0, &grow(pages)));
        assert!(why.contains("memory (256 MiB)"), "{why}");
    }
    // The last page that it may have.
    let pay =
        "(drop (memory.grow (i32.const 4095))) (i32.store8 (i32.const 0x0fffffff) (i32.const 0))
               (i64.const 0x0fffffff00000001)";
    let entry = Entry::load(&module(MEMORY, AT_0, pay), &LIMITS).unwrap();
    assert_eq!(play(&entry, 1).unwrap().1.memory, 256 << 20);
}

#[test]
fn modules_that_are_refused() {
    let pay = "i64.const 0";
    for (why, wasm) in [
        ("not a WebAssembly module", b"\0asm".to_vec()),
        ("not a WebAssembly module", b"#!/bin/sh".to_vec()),
        ("bytes, the most is", vec![0; LIMITS.module + 1]),
        (
            "has imports",
            module(
                r#"(import "a" "b" (func)) (memory (export "memory") 1)"#,
                AT_0,
                pay,
            ),
        ),
        (
            "has imports",
            module(
                r#"(import "a" "b" (memory 1)) (export "memory" (memory 0))"#,
                AT_0,
                pay,
            ),
        ),
        (
            "a start function",
            module(&format!("{MEMORY} (func $f) (start $f)"), AT_0, pay),
        ),
        ("does not export `memory`", module("(memory 1)", AT_0, pay)),
        (
            "does not export `buffer`",
            wat::parse_str("(module)").unwrap(),
        ),
        (
            "`pay` has the wrong type",
            wat::parse_str(format!(
                r#"(module {MEMORY} (func (export "buffer") (param i32) (result i32) {AT_0})
                (func (export "start") (param i32)) (func (export "pay") (param i32)))"#
            ))
            .unwrap(),
        ),
        (
            "over the limits",
            module(r#"(memory (export "memory") 4097)"#, AT_0, pay),
        ),
        (
            "over the limits",
            module(&format!("{MEMORY} (table 10001 funcref)"), AT_0, pay),
        ),
        (
            "does not start",
            module(
                &format!("{MEMORY} (data (i32.const 65536) \"x\")"),
                AT_0,
                pay,
            ),
        ),
        // Features that are off.
        (
            "not a valid module",
            module(&format!("{MEMORY} (memory 1)"), AT_0, pay),
        ),
        (
            "not a valid module",
            module(r#"(memory (export "memory") i64 1)"#, AT_0, pay),
        ),
        (
            "not a valid module",
            module(r#"(memory (export "memory") 1 1 shared)"#, AT_0, pay),
        ),
        (
            "not a valid module",
            module(
                &format!("{MEMORY} (func (drop (v128.const i64x2 0 0)))"),
                AT_0,
                pay,
            ),
        ),
        (
            "not a valid module",
            module(
                &format!("{MEMORY} (func (return_call 0 (i32.const 0)) )"),
                AT_0,
                pay,
            ),
        ),
        (
            "not a valid module",
            module(&format!("{MEMORY} (tag) (func (throw 0))"), AT_0, pay),
        ),
    ] {
        let got = refused(&wasm);
        assert!(got.contains(why), "expected {why}, got {got}");
    }
}

/// One instruction must not stand for much work.
#[test]
fn bulk_instructions_count_their_bytes() {
    let mib = 1 << 20;
    let cost = |body: &str| {
        let memory = r#"(memory (export "memory") 32)"#;
        let entry = Entry::load(
            &module(
                memory,
                AT_0,
                &format!("{body} (i64.const 0x100000_00000001)"),
            ),
            &LIMITS,
        );
        play(&entry.unwrap(), 1).unwrap().1.instructions
    };
    let nothing = cost("");
    for body in [
        format!("(memory.fill (i32.const 0) (i32.const 0) (i32.const {mib}))"),
        format!("(memory.copy (i32.const 0) (i32.const {mib}) (i32.const {mib}))"),
    ] {
        assert!(cost(&body) - nothing >= mib);
    }
    assert!(cost("(drop (memory.grow (i32.const 0)))") - nothing > 200);
}

/// Small modules that ask much of a compiler.
#[test]
fn modules_made_to_compile_slowly() {
    let load = |body: String| {
        let extra = format!("{MEMORY} (func (param i32) (result i32) {body} (i32.const 0))");
        module(&extra, AT_0, "i64.const 0")
    };
    let locals = load(format!("(local {})", "i32 ".repeat(1_001)));
    assert!(refused(&locals).contains("local variables"));
    let long = load("(drop (i32.const 7))".repeat(50_000));
    assert!(refused(&long).contains("bytes of code"));

    // Within those limits, but many times the worst function that was found:
    // loops that all change some of many variables. `cbuild` gives it up.
    let mut one = format!("(func (param i32) (local {})", "i64 ".repeat(999));
    for i in 0..7_700 {
        let (a, b) = (i * 7_919 % 999 + 1, i * 31 % 999 + 1);
        one += &format!(
            "(loop (local.set {a} (i64.add (local.get {a}) (local.get {b}))) (br_if 0 (local.get 0)))"
        );
    }
    let wasm = module(
        &format!("{MEMORY} {}", (one + ")").repeat(30)),
        AT_0,
        "i64.const 0",
    );
    assert!(wasm.len() < LIMITS.module);
    let file = std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join("bomb.wasm");
    std::fs::write(&file, wasm).unwrap();
    let budget = Budget {
        time: Duration::from_secs(3),
        ..CHECK
    };
    match check_module(env!("CARGO_BIN_EXE_cbuild").as_ref(), &file, budget) {
        Err(Error::Entry(why)) => assert!(why.contains("over 3 s of processor time"), "{why}"),
        other => panic!("{other:?}"),
    }
}
