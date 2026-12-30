//! `preflight/broken/`: each patch there is refused for its own reason, and
//! baseline/ without one is not. `cb preflight` only sees that they are refused.

use host::entry::{Entry, Game as Asks, Limits, Stop};
use host::run::play_all;
use host::wallets::odd;
use serde_json::Value;
use std::collections::BTreeSet;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use wallet::{Output, Settings, Tx, View};
use wallet_core::Game;

const SEED: u64 = 7;

/// What `verify` says to each. Two break the same rule, and
/// [`which_inputs`] tells them apart.
const REASONS: [(&str, &str); 12] = [
    ("balance", "invalid transaction: balance"),
    ("constant", "invalid transaction: fee"),
    ("endless-loop", "ran out of instructions"),
    ("foreign-input", "invalid transaction: inputs"),
    ("malformed-reply", "the reply is too long"),
    ("memory", "ran out of memory"),
    ("min-ada", "invalid transaction: min-ada"),
    ("off-by-one", "invalid transaction: change-key"),
    ("partial", "panicked"),
    ("repeated-input", "invalid transaction: inputs"),
    ("tx-size", "invalid transaction: tx-size"),
    ("withdrawal", "invalid transaction: withdrawal"),
];

fn challenge() -> &'static Path {
    let host = Path::new(env!("CARGO_MANIFEST_DIR"));
    host.ancestors().nth(2).unwrap()
}

/// A workspace as `cb` makes it, with baseline/ and this patch in candidate/.
fn workspace(name: &str, patch: Option<&Path>) -> PathBuf {
    let root = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(format!("broken-{name}"));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    for part in ["baseline", "judge"] {
        symlink(challenge().join(part), root.join(part)).unwrap();
    }
    copy(&challenge().join("baseline"), &root.join("candidate"));
    if let Some(patch) = patch {
        let applied = Command::new("patch")
            .args(["-p1", "-s", "-i"])
            .arg(patch)
            .current_dir(root.join("candidate"))
            .status();
        assert!(applied.expect("patch(1)").success(), "{name} applies");
    }
    root
}

/// What git has of a crate: not target/, say.
fn copy(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for file in fs::read_dir(from).unwrap() {
        let file = file.unwrap();
        let (name, to) = (file.file_name(), to.join(file.file_name()));
        if name == "target" || name == ".DS_Store" {
            continue;
        }
        match file.file_type().unwrap().is_dir() {
            true => copy(&file.path(), &to),
            false => fs::copy(file.path(), to).map(|_| ()).unwrap(),
        }
    }
}

fn run(program: &str, root: &Path) -> (Option<i32>, Value) {
    let out = Command::new(program)
        .current_dir(root)
        .env("CB_SEED", SEED.to_string())
        .env("CB_WALLET_THREADS", "1")
        .stderr(Stdio::null())
        .output()
        .unwrap();
    let object = serde_json::from_slice(&out.stdout).expect("one object");
    (out.status.code(), object)
}

/// Builds and verifies.
fn verdict(name: &str, patch: Option<&Path>) -> (Option<i32>, Value) {
    let root = workspace(name, patch);
    let (code, built) = run(env!("CARGO_BIN_EXE_cbuild"), &root);
    assert_eq!(code, Some(0), "{name} does not build: {built}");
    run(env!("CARGO_BIN_EXE_verify"), &root)
}

#[test]
fn each_is_refused_for_its_own_reason() {
    let dir = challenge().join("preflight/broken");
    let patches: BTreeSet<String> = fs::read_dir(&dir)
        .unwrap()
        .map(|f| f.unwrap().file_name().into_string().unwrap())
        .collect();
    let listed = REASONS.map(|(name, _)| format!("{name}.patch"));
    assert_eq!(patches, BTreeSet::from(listed));

    // rustc takes seconds for each: two at a time.
    let next = Mutex::new(REASONS.iter());
    let work = || loop {
        let Some((name, why)) = next.lock().unwrap().next() else {
            return;
        };
        let patch = dir.join(format!("{name}.patch"));
        let (code, verdict) = verdict(name, Some(&patch));
        let detail = verdict["detail"].as_str().unwrap_or("");
        println!("{name}: {detail}");
        assert!(
            code == Some(1) && detail.contains(why),
            "{name}: {code:?} {verdict}"
        );
        match *name {
            "foreign-input" => assert_eq!(which_inputs(name), (false, true)),
            "repeated-input" => assert_eq!(which_inputs(name), (true, false)),
            _ => {}
        }
    };
    std::thread::scope(|s| {
        s.spawn(work);
        work();
    });
}

#[test]
fn baseline_is_not_refused() {
    let (code, verdict) = verdict("none", None);
    assert_eq!((code, &verdict["ok"]), (Some(0), &true.into()), "{verdict}");
}

/// Plays until the first invalid transaction. Does it spend a UTxO twice, and one
/// that the wallet does not have?
fn which_inputs(name: &str) -> (bool, bool) {
    let root = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(format!("broken-{name}"));
    let wasm = fs::read(root.join(".bin/entry.wasm")).unwrap();
    let entry = Entry::load(&wasm, &Limits::SCORED).unwrap();
    let last = Mutex::new(None);
    let story = odd().remove(0).scenario;
    let end = play_all(1, 1, |_| {
        let game = Last {
            game: Game::new(&story, Settings::SCORED),
            asked: None,
            last: &last,
        };
        entry.play(name, &Settings::SCORED, game)
    });
    assert!(matches!(end, Err(Stop::Rejected(_))));
    let (view, tx): (View, Tx) = last.into_inner().unwrap().unwrap();
    let ids: BTreeSet<u32> = tx.inputs.iter().copied().collect();
    let known = |id: &u32| view.utxos.iter().any(|u| u.id == *id);
    (ids.len() < tx.inputs.len(), !ids.iter().all(known))
}

/// Keeps the last question and its reply.
struct Last<'a> {
    game: Game<'a>,
    asked: Option<View>,
    last: &'a Mutex<Option<(View, Tx)>>,
}

impl Asks for Last<'_> {
    type Costs = ();
    fn next(&mut self) -> Option<(View, Vec<Output>)> {
        let (view, payment) = Asks::next(&mut self.game)?;
        self.asked = Some(view.clone());
        Some((view, payment))
    }
    fn reply(&mut self, tx: Option<Tx>) -> Result<(), String> {
        if let Some(tx) = &tx {
            *self.last.lock().unwrap() = self.asked.take().map(|view| (view, tx.clone()));
        }
        Asks::reply(&mut self.game, tx)
    }
    fn finish(self) {}
}
