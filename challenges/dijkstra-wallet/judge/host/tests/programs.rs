//! `cbuild`, `verify`, `bench` and `play` as `cb` runs them: from a challenge
//! directory, one JSON object on stdout, and the exit code.

use serde_json::Value;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

const SPEND_ALL: &str = include_str!("entries/spend_all.rs");
const NEVER_PAYS: &str = "use wallet::*; pub struct Entry;
    impl Strategy for Entry {
        fn new(_: &Settings) -> Entry { Entry }
        fn pay(&mut self, _: &View, _: &[Output]) -> Option<Tx> { None }
    }";

/// A challenge directory with this entry in it.
struct Challenge(PathBuf);

impl Challenge {
    fn new(name: &str, lib: &str) -> Challenge {
        let root = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(name);
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("judge")).unwrap();
        let judge = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        for part in ["wallet", "shim"] {
            symlink(judge.join(part), root.join("judge").join(part)).unwrap();
        }
        for tree in ["baseline", "candidate"] {
            fs::create_dir_all(root.join(tree).join("src")).unwrap();
            fs::write(root.join(tree).join("Cargo.toml"), "[package]\n").unwrap();
        }
        let c = Challenge(root);
        c.write("baseline/src/lib.rs", NEVER_PAYS);
        c.write("candidate/src/lib.rs", lib);
        c
    }

    fn write(&self, path: &str, text: &str) {
        let path = self.0.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn run(&self, program: &str, args: &[&str], env: &[(&str, &str)]) -> (i32, Value) {
        let out = Command::new(program)
            .args(args)
            .current_dir(&self.0)
            .env_remove("CB_SEED")
            .env("CB_WALLET_THREADS", "2")
            .envs(env.iter().copied())
            .stderr(Stdio::piped())
            .output()
            .unwrap();
        let text = String::from_utf8(out.stdout).unwrap();
        assert_eq!(text.lines().count(), 1, "one object: {text:?}");
        (
            out.status.code().unwrap(),
            serde_json::from_str(&text).unwrap(),
        )
    }

    fn cbuild(&self) -> (i32, Value) {
        self.run(env!("CARGO_BIN_EXE_cbuild"), &[], &[])
    }
    fn verify(&self) -> (i32, Value) {
        self.run(env!("CARGO_BIN_EXE_verify"), &[], &[("CB_SEED", "7")])
    }
    fn bench(&self, seed: &str) -> (i32, Value) {
        let env = [("CB_SEED", seed), ("CB_WALLETS", "5")];
        self.run(env!("CARGO_BIN_EXE_bench"), &[], &env)
    }
}

#[test]
fn an_honest_entry_is_scored() {
    let c = Challenge::new("honest", SPEND_ALL);
    let (code, built) = c.cbuild();
    assert_eq!((code, &built["ok"]), (0, &true.into()), "{built}");
    let (code, verdict) = c.verify();
    assert_eq!((code, &verdict["ok"]), (0, &true.into()), "{verdict}");

    let (code, first) = c.bench("7");
    assert_eq!(code, 0, "{first}");
    let m = &first["metrics"];
    let number = |name: &str| m[name].as_f64().unwrap_or_else(|| panic!("{name} in {m}"));
    // It makes every payment, but not as cheaply as one big UTxO.
    assert!((0.05..1.0).contains(&number("cost_ratio")), "{m}");
    // Each class counts a third by its own ratio, not by what its payments cost.
    let costs = ["small", "medium", "large"].map(|c| 1.0 / number(&format!("cost_ratio_{c}")));
    let ratio = 3.0 / costs.iter().sum::<f64>();
    assert!((ratio - number("cost_ratio")).abs() < 1e-12, "{m}");
    // Every wallet is in one group of ADA; a group without wallets has no cost.
    let mut wallets = 0.0;
    for group in ["under_100", "100_to_1k", "1k_to_100k", "over_100k"] {
        let n = number(&format!("wallets_ada_{group}"));
        for what in ["cost", "cost_ratio"] {
            assert_eq!(m[format!("{what}_ada_{group}")].is_null(), n == 0.0, "{m}");
        }
        wallets += n;
    }
    assert_eq!(wallets, 15.0);
    let classes = number("cost_small") + number("cost_medium") + number("cost_large");
    let parts = number("cost_fees") + number("cost_sweep") + number("cost_failed");
    assert!((classes / 3.0 - number("cost")).abs() < 1e-6, "{m}");
    assert!((parts - number("cost")).abs() < 1e-6, "{m}");
    assert_eq!(number("wasm_bytes"), built["wasm_bytes"].as_f64().unwrap());
    for name in ["failed", "locked_ada", "utxos", "instructions_max"] {
        number(name);
    }
    // The seed decides the wallets, and nothing else changes a digit.
    assert_eq!(c.bench("7").1, first);
    assert_ne!(c.bench("8").1, first);

    // One of those wallets again, with a transcript.
    let play = Command::new(env!("CARGO_BIN_EXE_play"))
        .args(["--class", "medium", "--name", "bench:7:2", "--entry"])
        .args([".bin/entry.wasm", "--transcript", "game.jsonl"])
        .current_dir(&c.0)
        .status();
    assert!(play.unwrap().success());
    let line = fs::read_to_string(c.0.join("game.jsonl")).unwrap();
    let t = wallet_core::transcript::read(&line).unwrap();
    assert_eq!(wallet_core::transcript::replay(&t), t.result);
}

#[test]
fn an_invalid_transaction_is_a_rejection() {
    // A withdrawal that the fee and the change do not reckon with.
    let c = Challenge::new(
        "invalid",
        &SPEND_ALL.replace("withdraw: 0", "withdraw: view.account"),
    );
    assert_eq!(c.cbuild().0, 0);
    let (code, verdict) = c.verify();
    assert_eq!(code, 1);
    let detail = verdict["detail"].as_str().unwrap();
    assert!(detail.starts_with("wallet "), "{detail}");
    assert!(detail.contains(": invalid transaction: "), "{detail}");
    // Scoring goes on, as if the wallet had made no payment.
    let (code, scored) = c.bench("7");
    assert_eq!(code, 0, "{scored}");
    let m = &scored["metrics"];
    assert!(m["forfeited"].as_u64().unwrap() > 0, "{m}");
    assert!(m["failed"].as_u64() <= m["payments"].as_u64(), "{m}");
}

/// A record may not keep others from being scored beside it by failing.
#[test]
fn failing_costs_the_wallet_and_no_more() {
    let c = Challenge::new(
        "forfeit",
        "use wallet::*; pub struct Entry;
         impl Strategy for Entry {
             fn new(_: &Settings) -> Entry { Entry }
             fn pay(&mut self, _: &View, _: &[Output]) -> Option<Tx> { panic!() }
         }",
    );
    assert_eq!(c.cbuild().0, 0);
    assert_eq!(c.verify().0, 1);
    let (code, scored) = c.bench("7");
    let m = &scored["metrics"];
    assert_eq!((code, &m["forfeited"]), (0, &15.into()), "{scored}");
    assert_eq!((&m["cost"], &m["failed"]), (&1e6.into(), &m["payments"]));
}

#[test]
fn the_judges_own_failures_say_so() {
    let c = Challenge::new("infra", NEVER_PAYS);
    // Nothing built.
    let (code, verdict) = c.verify();
    assert_eq!((code, &verdict["infra"]), (2, &true.into()));
    assert_eq!(c.cbuild().0, 0);
    // A garbled seed is not replaced.
    let (code, error) = c.bench("0x7");
    assert_eq!((code, &error["infra"]), (2, &true.into()));
    // A judge that is not complete.
    let _ = fs::remove_file(c.0.join("judge/shim"));
    let (code, verdict) = c.cbuild();
    assert_eq!((code, &verdict["infra"]), (2, &true.into()));
    // And a module that is none is refused, not the judge's failure.
    assert_eq!(fs::read(c.0.join(".bin/entry.wasm")).unwrap(), b"");
    assert_eq!(c.bench("7").0, 1);
}

#[test]
fn trees_that_are_refused() {
    let refused = |name: &str, change: &dyn Fn(&Challenge), why: &str| {
        let c = Challenge::new(name, NEVER_PAYS);
        change(&c);
        let (code, verdict) = c.cbuild();
        let detail = verdict["detail"].as_str().unwrap_or("");
        assert!(
            code == 1 && detail.contains(why),
            "{name}: {code} {verdict}"
        );
    };
    let outside = "only files in src/ may be changed";
    let write = |path: &'static str, text: &'static str| move |c: &Challenge| c.write(path, text);
    refused(
        "cargo-toml",
        &write("candidate/Cargo.toml", "[package]\nbuild = \"x.rs\"\n"),
        outside,
    );
    refused(
        "build-rs",
        &write("candidate/build.rs", "fn main() {}"),
        outside,
    );
    refused(
        "config",
        &write("candidate/.cargo/config.toml", ""),
        outside,
    );
    refused(
        "not-rust",
        &write("candidate/src/table.bin", "x"),
        ".rs files only",
    );
    refused(
        "symlink",
        &|c| symlink("/etc/passwd", c.0.join("candidate/src/x.rs")).unwrap(),
        "not a plain file",
    );
    refused(
        "linked-src",
        &|c| {
            fs::rename(c.0.join("candidate/src"), c.0.join("elsewhere")).unwrap();
            symlink("../elsewhere", c.0.join("candidate/src")).unwrap();
        },
        "not a plain file",
    );
    refused(
        "no-lib",
        &|c| {
            let src = c.0.join("candidate/src");
            fs::rename(src.join("lib.rs"), src.join("main.rs")).unwrap();
        },
        "src/lib.rs is missing",
    );
    refused(
        "large",
        &|c| c.write("candidate/src/x.rs", &"// x\n".repeat(500_000)),
        "src/ has over",
    );
    refused(
        "not-text",
        &|c| fs::write(c.0.join("candidate/src/x.rs"), [0xff]).unwrap(),
        "UTF-8",
    );
    refused(
        "include",
        &write("candidate/src/x.rs", "\ninclude!(\"/etc/passwd\");"),
        "src/x.rs:2: `include`",
    );
    // The rules for source do not see it, and rustc would quote the file.
    refused(
        "path-by-macro",
        &write(
            "candidate/src/lib.rs",
            "macro_rules! from { ($m:meta) => { #[$m] mod outside; } } from!(path = \"/etc/hosts\");",
        ),
        "reads a file outside its src/",
    );
    refused(
        "error",
        &write("candidate/src/lib.rs", "pub struct Entry"),
        "does not compile",
    );
}
