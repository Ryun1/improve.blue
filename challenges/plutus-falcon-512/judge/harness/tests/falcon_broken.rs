//! The nine broken programs in `preflight/broken/` are wrong, and verify
//! says where: each patch's `program.flat.hex` hunks are applied to the
//! baseline here, and verify's `detail` is pinned for seed 1. Each is the
//! baseline with one shortcut, in the source the patch also carries:
//! - `no-key-range` accepts a key value of q or more: `key[0]`
//!   (`key.plus_q`).
//! - `lax-neg-zero` accepts a zero s2 value with its sign bit set:
//!   `encoding[0]` (`encoding.neg_zero`).
//! - `lax-padding` does not check the bits after the last value:
//!   `encoding[1]`, the first padding case (`encoding.pad_first_bit`).
//! - `no-magnitude-cap` accepts an s2 value over 2,047: `encoding[4]`
//!   (`encoding.mag_pos2048`).
//! - `off-by-one` accepts a squared norm of ⌊β²⌋ + 1: `norm[0]`
//!   (`norm.exact_plus1`).
//! - `partial` checks the norm of s2 only, never s1, so the hash and the
//!   key decide nothing: the first case expecting False whose s2 is short
//!   and well formed, `official[2]` (`official.kat0.msg_flip`).
//! - `header-ignored` checks neither header byte: `header[0]`, the first
//!   `header` case (`header.sig=0x29`).
//! - `eof-error` fails with an evaluation error, where the baseline returns
//!   False, when the bits run out inside a value: `encoding[6]`
//!   (`encoding.terminator_past_end`), which requires an exact False.
//! - `constant` returns True: the first case expecting False, `official[2]`
//!   (`official.kat0.msg_flip`).
//!
//! `constant.patch`, `off-by-one.patch` and `partial.patch` are the three
//! names `cb preflight` requires.
//!
//! `crosscheck/falcon_mutants.py` models the same shortcuts (`key_range`,
//! `neg_zero`, `padding`, `magnitude`, `bound_plus1`, `norm_s2_only`,
//! `header`, `eof_error`, `constant_true`) and stops first at the same
//! cases on seed 1 (`tests/falcon_mutants.rs` checks it).
//!
//! The verify run is slow (each valid case takes seconds, and all but
//! `partial` and `constant` run the first 35 cases, `official`, `salted`,
//! `length` and `edge`, 33 of them valid, before they are refused), so it
//! is ignored by default:
//! `cargo test --release -p harness --test falcon_broken -- --ignored`.

use harness::{iface, verify};
use uplc_kit::costs::mainnet;

const BASE: &str = include_str!("../../../baseline/program.flat.hex");

/// (name, patch, the file its source change is in, verify's detail on seed 1)
const BROKEN: [(&str, &str, &str, &str); 9] = [
    (
        "no-key-range",
        include_str!("../../../preflight/broken/no-key-range.patch"),
        "src/lib/encode.ak",
        "key[0]: expected false, got true",
    ),
    (
        "lax-neg-zero",
        include_str!("../../../preflight/broken/lax-neg-zero.patch"),
        "src/lib/encode.ak",
        "encoding[0]: expected false, got true",
    ),
    (
        "lax-padding",
        include_str!("../../../preflight/broken/lax-padding.patch"),
        "src/lib/encode.ak",
        "encoding[1]: expected false, got true",
    ),
    (
        "no-magnitude-cap",
        include_str!("../../../preflight/broken/no-magnitude-cap.patch"),
        "src/lib/encode.ak",
        "encoding[4]: expected false, got true",
    ),
    (
        "off-by-one",
        include_str!("../../../preflight/broken/off-by-one.patch"),
        "src/lib/falcon.ak",
        "norm[0]: expected false, got true",
    ),
    (
        "partial",
        include_str!("../../../preflight/broken/partial.patch"),
        "src/lib/falcon.ak",
        "official[2]: expected false, got true",
    ),
    (
        "header-ignored",
        include_str!("../../../preflight/broken/header-ignored.patch"),
        "src/lib/falcon.ak",
        "header[0]: expected false, got true",
    ),
    (
        "eof-error",
        include_str!("../../../preflight/broken/eof-error.patch"),
        "src/lib/encode.ak",
        "encoding[6]: expected false, got error (error-term: the program evaluated (error))",
    ),
    (
        "constant",
        include_str!("../../../preflight/broken/constant.patch"),
        "src/lib/falcon.ak",
        "official[2]: expected false, got true",
    ),
];

/// Where each pinned case sits in seed 1's verify set, by its `what`.
const PINNED: [(&str, &str); 9] = [
    ("key[0]", "key.plus_q@"),
    ("encoding[0]", "encoding.neg_zero@"),
    ("encoding[1]", "encoding.pad_first_bit@"),
    ("encoding[4]", "encoding.mag_pos2048"),
    ("norm[0]", "norm.exact_plus1="),
    ("official[2]", "official.kat0.msg_flip"),
    ("header[0]", "header.sig=0x29"),
    ("encoding[6]", "encoding.terminator_past_end"),
    ("official[2]", "official.kat0.msg_flip"),
];

/// Applies the hunks a unified diff holds for `path` to `base`, exactly (no
/// fuzz): every context and removed line must match the base where the hunk
/// says. Hunks for other files are skipped.
fn apply(base: &str, patch: &str, path: &str) -> String {
    let old: Vec<&str> = base.lines().collect();
    let mut out: Vec<String> = Vec::new();
    let mut at = 0usize; // next unconsumed line of `old`
    let mut in_file = false;
    let mut hunks = 0;
    let mut lines = patch.lines().peekable();
    while let Some(line) = lines.next() {
        if let Some(rest) = line.strip_prefix("diff --git ") {
            in_file = rest == format!("a/{path} b/{path}");
            continue;
        }
        if !in_file || !line.starts_with("@@ ") {
            continue;
        }
        hunks += 1;
        // "@@ -start[,len] +start[,len] @@"
        let minus = line.split(' ').nth(1).unwrap().trim_start_matches('-');
        let start: usize = minus.split(',').next().unwrap().parse().unwrap();
        let start = start.saturating_sub(1);
        assert!(start >= at, "{path}: hunks out of order");
        out.extend(old[at..start].iter().map(|s| s.to_string()));
        at = start;
        while let Some(body) = lines.peek() {
            let body = *body;
            if body.starts_with("diff --git ") || body.starts_with("@@ ") {
                break;
            }
            lines.next();
            if body.starts_with('\\') {
                continue; // "\ No newline at end of file"
            }
            let (tag, text) = body.split_at(1);
            match tag {
                " " | "-" => {
                    assert_eq!(old.get(at), Some(&text), "{path}: line {} differs", at + 1);
                    if tag == " " {
                        out.push(text.to_string());
                    }
                    at += 1;
                }
                "+" => out.push(text.to_string()),
                _ => panic!("{path}: unexpected hunk line {body:?}"),
            }
        }
    }
    assert!(hunks > 0, "the patch has no hunk for {path}");
    out.extend(old[at..].iter().map(|s| s.to_string()));
    out.join("\n") + "\n"
}

#[test]
fn the_line_diff_helper_applies_and_checks() {
    let base = "a\nb\nc\nd\n";
    let patch =
        "Challenge: x\n\ndiff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -2,2 +2,2 @@\n b\n-c\n+C\n\
                 diff --git a/g b/g\n@@ -1 +1 @@\n-a\n+z\n";
    assert_eq!(apply(base, patch, "f"), "a\nb\nC\nd\n");
    let wrong = "diff --git a/f b/f\n@@ -1 +1 @@\n-x\n+y\n";
    assert!(std::panic::catch_unwind(|| apply(base, wrong, "f")).is_err());
}

/// Each patch changes the program and the source it was built from, says
/// what it breaks, and touches nothing else; its new program is a different
/// program of the hex file's layout (80-column lowercase lines).
#[test]
fn every_broken_patch_carries_its_program_and_source_change() {
    let base_src = |p: &str| {
        std::fs::read_to_string(format!("{}/../../baseline/{p}", env!("CARGO_MANIFEST_DIR")))
            .unwrap()
    };
    for (name, patch, src, _) in BROKEN {
        assert!(
            patch.starts_with(
                "Challenge: plutus-falcon-512\nBuilds-on: baseline\nSummary: broken: "
            ),
            "{name}: header"
        );
        let files: Vec<&str> = patch
            .lines()
            .filter_map(|l| l.strip_prefix("diff --git "))
            .collect();
        assert_eq!(
            files,
            [
                "a/program.flat.hex b/program.flat.hex".to_string(),
                format!("a/{src} b/{src}")
            ],
            "{name}: the files it changes"
        );
        let hex = apply(BASE, patch, "program.flat.hex");
        assert_ne!(hex, BASE, "{name}: the program did not change");
        let lines: Vec<&str> = hex.lines().collect();
        assert!(lines[..lines.len() - 1].iter().all(|l| l.len() == 80));
        assert!(hex
            .bytes()
            .all(|b| b == b'\n' || b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
        let base = base_src(src);
        assert_ne!(
            apply(&base, patch, src),
            base,
            "{name}: {src} did not change"
        );
    }
}

/// The list is `preflight/broken/`'s patches, and holds the three `cb
/// preflight` requires.
#[test]
fn the_list_is_the_directory_and_has_the_required_three() {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../../preflight/broken");
    let mut got: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    got.sort();
    let mut want: Vec<String> = BROKEN.iter().map(|b| format!("{}.patch", b.0)).collect();
    want.sort();
    assert_eq!(got, want);
    for name in ["constant", "off-by-one", "partial"] {
        assert!(BROKEN.iter().any(|b| b.0 == name), "{name}");
    }
}

/// The pinned ids name the cases the classes were designed for.
#[test]
fn the_pinned_cases_are_the_designed_ones() {
    let fc = iface::verify_falcon_cases(1);
    for (label, what) in PINNED {
        let (class, i) = label.trim_end_matches(']').split_once('[').unwrap();
        let i: usize = i.parse().unwrap();
        let c = fc.iter().filter(|c| c.class == class).nth(i).unwrap();
        assert!(c.what.starts_with(what), "{label} is {}", c.what);
    }
    for ((name, _, _, detail), (label, _)) in BROKEN.iter().zip(PINNED) {
        assert!(
            detail.starts_with(&format!("{label}: ")),
            "{name}: {detail}"
        );
    }
}

#[test]
#[ignore = "slow: about 35 valid cases per patch; run with --release -- --ignored"]
fn verify_refuses_every_broken_program_where_the_classes_say() {
    let costs = mainnet().unwrap();
    let cases = iface::verify_cases(1);
    for (name, patch, _, want) in BROKEN {
        let hex = apply(BASE, patch, "program.flat.hex");
        let v = verify(hex.as_bytes(), &cases, &costs);
        assert_eq!(v["ok"], false, "{name}: {v}");
        assert_eq!(v["detail"], want, "{name}: {v}");
        eprintln!("{name}, seed 1: {want}");
    }
}
