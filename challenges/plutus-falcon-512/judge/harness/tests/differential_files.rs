//! The Haskell differential's programs and cases are plutus-falcon-512's own
//! (the kit README, "What to replace"). The kit's file names stay, because
//! run-ci.sh and the kit's tests read them:
//! - `differential/programs/`: `baseline.flat.hex` (= baseline/program.flat.hex)
//!   and one program per `preflight/broken/<name>.patch`, that patch's
//!   program.flat.hex (nine: constant, eof-error, header-ignored,
//!   lax-neg-zero, lax-padding, no-key-range, no-magnitude-cap, off-by-one,
//!   partial).
//! - `differential/toy-cases.json`: nine cases of `cases --seed 1 --set
//!   verify`, byte for byte: salted.0 (a valid signature), shape.1 (a
//!   signature one byte longer, 667 B), and the case where each broken
//!   program is refused (tests/falcon_broken.rs): header.0
//!   (`header.sig=0x29`, header-ignored), norm.0 (`norm.exact_plus1`,
//!   off-by-one), encoding.0 (`encoding.neg_zero`, lax-neg-zero),
//!   encoding.1 (`encoding.pad_first_bit`, lax-padding), encoding.4
//!   (`encoding.mag_pos2048`, no-magnitude-cap), encoding.6
//!   (`encoding.terminator_past_end`, where eof-error fails with an
//!   evaluation error) and key.0 (`key.plus_q`, no-key-range); constant
//!   returns True on all of them, and partial (refused at official.2, not
//!   among them) differs from the baseline on norm.0, where it returns
//!   True. The refused cases stop early or run the whole verification once,
//!   so the nine cost about what plutus-ml-dsa-44's five counterparts would
//!   (three full verifications per program).
//! - `differential/sample/base-case-{a,e}.uplc` stay the kit's toy BASE on its
//!   toy cases a and e: the kit's own test (kit/tests/run_ci_dry_run.rs) pins
//!   them, and run-ci.sh section 2 runs them only as a raw check of the
//!   executable. They carry no `KIT-TOY` marker.

use serde_json::Value;
use std::process::Command;
use uplc_kit::costs::mainnet;
use uplc_kit::program::read_program;

const DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../differential");
const BASELINE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../baseline/program.flat.hex"
);
const BROKEN: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../preflight/broken");
const CASES_BIN: &str = env!("CARGO_BIN_EXE_cases");
const CASE_IDS: [&str; 9] = [
    "salted.0",
    "shape.1",
    "header.0",
    "norm.0",
    "encoding.0",
    "encoding.1",
    "encoding.4",
    "encoding.6",
    "key.0",
];

fn read(path: &str) -> String {
    std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{path}: {e}"))
}

/// The committed fixed cases.
fn fixed_cases() -> Value {
    serde_json::from_str(&read(&format!("{DIR}/toy-cases.json"))).unwrap()
}

#[test]
fn the_programs_are_the_baseline_and_the_broken_patches() {
    let mut want: Vec<String> = std::fs::read_dir(BROKEN)
        .unwrap()
        .filter_map(|e| {
            let name = e.ok()?.file_name().into_string().ok()?;
            Some(format!("{}.flat.hex", name.strip_suffix(".patch")?))
        })
        .collect();
    want.push("baseline.flat.hex".into());
    want.sort();
    let mut got: Vec<String> = std::fs::read_dir(format!("{DIR}/programs"))
        .unwrap()
        .filter_map(|e| e.ok()?.file_name().into_string().ok())
        .collect();
    got.sort();
    assert_eq!(got, want);
    assert_eq!(
        read(&format!("{DIR}/programs/baseline.flat.hex")),
        read(BASELINE)
    );
    // Each broken program is its patch's new program.flat.hex: the patch's
    // added lines in that file, read after its `+++ b/program.flat.hex`.
    for name in want.iter().filter(|n| *n != "baseline.flat.hex") {
        let stem = name.strip_suffix(".flat.hex").unwrap();
        let patch = read(&format!("{BROKEN}/{stem}.patch"));
        let program = read(&format!("{DIR}/programs/{name}"));
        let section = patch
            .split("diff --git ")
            .find(|s| s.starts_with("a/program.flat.hex "))
            .unwrap_or_else(|| panic!("{stem}.patch does not change program.flat.hex"));
        for line in section
            .lines()
            .filter(|l| l.starts_with('+') && !l.starts_with("+++"))
        {
            assert!(
                program.contains(&line[1..]),
                "{stem}: {line} is not in programs/{name}"
            );
        }
        let c = mainnet().unwrap();
        read_program(program.as_bytes(), &c).unwrap_or_else(|_| panic!("{name} is refused"));
    }
}

#[test]
fn the_cases_are_verify_cases_of_seed_1() {
    let out = Command::new(CASES_BIN)
        .args(["--seed", "1", "--set", "verify"])
        .output()
        .unwrap();
    assert!(out.status.success());
    let all: Value = serde_json::from_slice(&out.stdout).unwrap();
    let want: Vec<&Value> = CASE_IDS
        .iter()
        .map(|id| {
            all["cases"]
                .as_array()
                .unwrap()
                .iter()
                .find(|c| c["id"] == *id)
                .unwrap_or_else(|| panic!("cases --seed 1 has no {id}"))
        })
        .collect();
    let fixed = fixed_cases();
    let got: Vec<&Value> = fixed["cases"].as_array().unwrap().iter().collect();
    assert_eq!(got, want);
    assert_eq!(fixed.as_object().unwrap().len(), 1, "only \"cases\"");
}

#[test]
fn the_samples_carry_no_toy_marker() {
    // The kit's run_ci_dry_run test pins their programs (the toy BASE on toy
    // cases a and e); here only the marker is checked.
    for file in ["a", "e"] {
        let text = read(&format!("{DIR}/sample/base-case-{file}.uplc"));
        assert!(
            !text.contains("KIT-TOY"),
            "sample/base-case-{file}.uplc still carries KIT-TOY"
        );
    }
}

#[test]
fn run_ci_names_this_challenges_programs() {
    let script = read(&format!("{DIR}/run-ci.sh"));
    assert!(
        !script.contains("KIT-TOY"),
        "run-ci.sh still carries KIT-TOY"
    );
    for line in [
        "echo \"== 2. raw sample: the kit's toy BASE (not in programs/) on toy cases a (I 2, I 3) and e (B #00, I 1) ==\"",
        "echo \"== 4. agreement: the baseline and the broken programs on toy-cases.json, then the probes ==\"",
    ] {
        assert!(
            script.lines().any(|l| l == line),
            "run-ci.sh lacks the line {line}"
        );
    }
}
