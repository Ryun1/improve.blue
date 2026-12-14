//! The mutant suite: every wrong verifier modelled by
//! `crosscheck/falcon_mutants.py` (a second Falcon-512 verifier, stdlib only,
//! sharing no code with `falcon_ref.py`, with switches that each take one
//! shortcut a cheaper verifier might take) fails at least one verify case on
//! every seed of [`SEEDS`] (1 to 8, and 23, whose workload[0] has an s2 that
//! ends on a byte boundary), and the unmutated model passes every case.
//!
//! The nine switches of the from-spec module's `Lax` are caught exactly
//! where the classes were designed to catch them, and nowhere else
//! ([`LAX_CAUGHT_BY`]): each wrongly answers its own case(s) and, for
//! `padding` and `header`, the `mutation` twins of the matching region,
//! every one of them, on every seed.
//!
//! Four more switches ([`TRAPPED_BY`]) are each a wrong verifier that the
//! verify set once missed, and each is caught exactly by the one case added
//! for it, on every seed: the unused bits of the last, partly used s2 byte
//! left unread; a value cut inside its sign or low bits read as zeros; only
//! the key header's low nibble checked; the last key value not range-checked.
//!
//! The `skip_if_*` mutants answer True without verifying when some test of
//! the key, the message or the signature passes. They are caught by the
//! `mutation` twin of the first workload case they skip, so on a seed whose
//! workload has no such case they may survive: each, on every seed, is
//! either caught or skips no workload case of that seed.
//!
//! Each patch of `preflight/broken/` has its counterpart here
//! ([`BROKEN_COUNTERPARTS`]), which on seed 1 is first wrong at the case
//! where verify refuses the patch (`tests/falcon_broken.rs`).
//!
//! [`NOT_CAUGHT`] lists the wrong verifiers no class catches, and why. It is
//! checked: each must survive every seed, so a class that starts catching
//! one fails this test until the list is updated.

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Command;

const CASES: &str = env!("CARGO_BIN_EXE_cases");

/// Every mutant `falcon_mutants.py` runs (its `MUTANTS`), compared exactly,
/// sorted.
const MUTANTS: [&str; 26] = [
    "bound_lt",
    "bound_plus1",
    "constant_true",
    "eof",
    "eof_error",
    "eof_low_zero",
    "h2p_lt_61444",
    "h2p_lt_61446",
    "h2p_msg_first_32",
    "h2p_no_nonce",
    "header",
    "header_low_nibble",
    "key_range",
    "key_range_but_last",
    "magnitude",
    "neg_zero",
    "norm32",
    "norm_s2_only",
    "padding",
    "padding_whole_bytes",
    "skip_if_msg0_lt_64",
    "skip_if_msglen_odd",
    "skip_if_nonce0_lt_64",
    "skip_if_pk1_lt_64",
    "squeeze_8_blocks",
    "squeeze_9_blocks",
];

/// Wrong verifiers that no verify class catches, with the reason. Each
/// survives every seed (checked).
const NOT_CAUGHT: [(&str, &str); 1] = [(
    "squeeze_9_blocks",
    "nine SHAKE256 blocks give 612 16-bit draws, so running short needs over \
     100 rejections where each draw is rejected with P = 4091/65536 (38 \
     expected, standard deviation 6), P = 2^-60.2: never at random, and a \
     case that needs it costs about 2^60 nonces to grind (eight blocks run \
     short for 59% of nonces, which every valid class catches)",
)];

/// The case ids each `Lax` switch of the from-spec module wrongly answers on
/// every seed, exactly: its own class's case(s) (as in the case-coverage
/// matrix measured when the classes were designed), and for
/// `padding` and `header` the `mutation` twins of that region (twin i flips
/// region i mod 4: header, nonce, body, padding).
fn lax_caught_by(name: &str) -> Vec<String> {
    let ids = |s: &[&str]| s.iter().map(|x| x.to_string()).collect::<Vec<_>>();
    let twins = |r: usize| {
        (0..32)
            .filter(move |i| i % 4 == r)
            .map(|i| format!("mutation.{i}"))
    };
    match name {
        "key_range" => ids(&["key.0", "key.4"]),
        "neg_zero" => ids(&["encoding.0"]),
        "padding" => ids(&["encoding.1", "encoding.2", "encoding.3"])
            .into_iter()
            .chain(twins(3))
            .collect(),
        "magnitude" => ids(&["encoding.4", "encoding.5"]),
        "norm32" => ids(&["norm.1"]),
        "bound_plus1" => ids(&["norm.0"]),
        "bound_lt" => ids(&["edge.0"]),
        "header" => (0..6)
            .map(|i| format!("header.{i}"))
            .chain(twins(0))
            .collect(),
        "eof" => ids(&["encoding.6"]),
        _ => panic!("{name} is not a Lax switch"),
    }
}

/// The nine `Lax` switches, and the cases designed to catch them (the
/// case-coverage matrix measured when the classes were designed).
const LAX_CAUGHT_BY: [(&str, &str); 9] = [
    ("key_range", "key.plus_q, plus_q_last"),
    ("neg_zero", "encoding.neg_zero"),
    (
        "padding",
        "encoding.pad_first_bit, pad_first_byte, sig_last_bit; padding twins",
    ),
    ("magnitude", "encoding.mag_pos2048, mag_neg2048"),
    ("norm32", "norm.wrap32"),
    ("bound_plus1", "norm.exact_plus1"),
    ("bound_lt", "edge.norm_exact"),
    ("header", "the header class; header twins"),
    ("eof", "encoding.terminator_past_end"),
];

/// The four switches that each take a shortcut the verify set once missed,
/// and the one case that catches each, exactly, on every seed of [`SEEDS`].
const TRAPPED_BY: [(&str, &str); 4] = [
    // workload[0]'s s2 ends on a byte boundary on seed 23, so the case uses
    // the first workload signature whose s2 does not.
    ("padding_whole_bytes", "encoding.1"), // encoding.pad_first_bit
    ("eof_low_zero", "encoding.7"),        // encoding.value_past_end
    ("header_low_nibble", "header.5"),     // header.pk=0x19
    ("key_range_but_last", "key.4"),       // key.plus_q_last@511
];

/// The seeds the suite runs: 1 to 8, and 23 (a seed whose workload[0] has an
/// s2 ending on a byte boundary).
const SEEDS: [u64; 9] = [1, 2, 3, 4, 5, 6, 7, 8, 23];

/// (patch in `preflight/broken/`, its mutant, the first case the mutant
/// gets wrong on seed 1: where `tests/falcon_broken.rs` pins the patch's
/// refusal).
const BROKEN_COUNTERPARTS: [(&str, &str, &str); 9] = [
    ("no-key-range", "key_range", "key.0"),
    ("lax-neg-zero", "neg_zero", "encoding.0"),
    ("lax-padding", "padding", "encoding.1"),
    ("no-magnitude-cap", "magnitude", "encoding.4"),
    ("off-by-one", "bound_plus1", "norm.0"),
    ("partial", "norm_s2_only", "official.2"),
    ("header-ignored", "header", "header.0"),
    ("eof-error", "eof_error", "encoding.6"),
    ("constant", "constant_true", "official.2"),
];

fn crosscheck(file: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../crosscheck")
        .join(file)
}

/// `cases --seed s --set <set> --raw` for each s of [`SEEDS`], written in
/// parallel.
fn write_sets(dir: &Path, set: &str, stem: &str) -> Vec<PathBuf> {
    let files: Vec<PathBuf> = SEEDS
        .iter()
        .map(|s| dir.join(format!("{stem}{s}.json")))
        .collect();
    let children: Vec<_> = files
        .iter()
        .zip(SEEDS)
        .map(|(f, s)| {
            let seed = s.to_string();
            Command::new(CASES)
                .args(["--seed", &seed, "--set", set, "--raw"])
                .stdout(std::fs::File::create(f).unwrap())
                .spawn()
                .unwrap()
        })
        .collect();
    for mut c in children {
        assert!(c.wait().unwrap().success());
    }
    files
}

/// Every wrong verifier in `falcon_mutants.py` fails at least one case on
/// every seed of [`SEEDS`] (the `skip_if_*` ones: or skip no workload case of
/// that seed), apart from the listed survivors, which survive every seed;
/// each `Lax` switch fails exactly its own cases, and each of [`TRAPPED_BY`]
/// exactly its one case; and the unmutated model passes them all. Prints, per mutant, the case that caught it first on each seed.
#[test]
fn every_shortcut_fails_a_case_on_every_seed() {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join("falcon-mutants");
    std::fs::create_dir_all(&dir).unwrap();
    let files = write_sets(&dir, "verify", "seed");
    let wfiles = write_sets(&dir, "workload", "workload");
    let mut py = Command::new("python3");
    py.args(["-I", "-B"])
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .arg(crosscheck("falcon_mutants.py"));
    for w in &wfiles {
        py.arg("--workload").arg(w);
    }
    let out = py.args(&files).output().expect("python3 runs");
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let r: Value = serde_json::from_slice(&out.stdout).unwrap();
    for f in &files {
        let key = f.to_str().unwrap();
        assert_eq!(r["model"][key], json!([]), "the model fails {key}");
    }
    let mutants = r["mutants"].as_object().unwrap();
    let names: Vec<&str> = mutants.keys().map(|k| k.as_str()).collect();
    let mut want = MUTANTS.to_vec();
    want.sort_unstable();
    assert_eq!(names, want, "the mutant list changed");
    let seed1 = files[0].to_str().unwrap();
    for (patch, name, first) in BROKEN_COUNTERPARTS {
        assert_eq!(
            mutants[name][seed1][0],
            json!(first),
            "{name}, the counterpart of preflight/broken/{patch}.patch, on seed 1"
        );
    }
    let mut untrapped = Vec::new();
    for (name, id) in TRAPPED_BY {
        for (f, s) in files.iter().zip(SEEDS) {
            let got = &mutants[name][f.to_str().unwrap()];
            if got != &json!([id]) {
                untrapped.push(format!(
                    "{name} on seed {s}: wrong on {got}, not only on {id}"
                ));
            }
        }
    }
    assert!(untrapped.is_empty(), "{untrapped:#?}");
    let survivors: Vec<&str> = NOT_CAUGHT.iter().map(|(n, _)| *n).collect();
    for (name, per) in mutants {
        let wrong: Vec<Vec<&str>> = files
            .iter()
            .map(|f| {
                per[f.to_str().unwrap()]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|id| id.as_str().unwrap())
                    .collect()
            })
            .collect();
        let ids: Vec<&str> = wrong
            .iter()
            .map(|w| w.first().copied().unwrap_or("-"))
            .collect();
        println!("mutant {name:<20} first caught by {}", ids.join(" "));
        if let Some((_, class)) = LAX_CAUGHT_BY.iter().find(|(n, _)| n == name) {
            let want = lax_caught_by(name);
            for (i, w) in wrong.iter().enumerate() {
                assert_eq!(
                    *w, want,
                    "{name} (caught by {class}) on seed {}: the cases it answers wrongly",
                    SEEDS[i]
                );
            }
            continue;
        }
        if survivors.contains(&name.as_str()) {
            assert!(
                wrong.iter().all(Vec::is_empty),
                "{name} is listed as surviving but is caught: {ids:?}; update the list"
            );
            continue;
        }
        let missed: Vec<usize> = (0..wrong.len()).filter(|&i| wrong[i].is_empty()).collect();
        if name.starts_with("skip_if_") {
            for &i in &missed {
                let skipped = &r["skipped"][name][wfiles[i].to_str().unwrap()];
                assert_eq!(
                    skipped,
                    &json!([]),
                    "{name} survives seed {} but skips workload cases",
                    SEEDS[i]
                );
            }
        } else {
            assert!(
                missed.is_empty(),
                "{name} survives seeds {:?}",
                missed.iter().map(|&i| SEEDS[i]).collect::<Vec<_>>()
            );
        }
    }
}
