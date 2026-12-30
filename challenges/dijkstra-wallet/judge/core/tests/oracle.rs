//! The independent checker, `judge/oracle/`, agrees with the judge on fresh games and with the
//! node on its fixtures. It needs `python3`, and nothing installed for it.

mod common;

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

/// Runs a script of `judge/oracle/`, and gives what it printed.
fn python(script: &str, args: &[&Path]) -> String {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../oracle");
    let out = Command::new("python3")
        .args(["-B", script])
        .args(args)
        .current_dir(dir)
        .output()
        .expect("python3");
    let text = [out.stdout, out.stderr].map(|t| String::from_utf8_lossy(&t).into_owned());
    assert!(out.status.success(), "{script}: {}", text.concat());
    text.concat()
}

#[test]
fn it_agrees_on_every_game() {
    // All honest, and with one reply in 40 damaged, which ends most games early.
    for (count, one_in) in [(60, None), (300, Some(40))] {
        let games: String = (0..count)
            .map(|i| common::wandering(i, "oracle", one_in) + "\n")
            .collect();
        let name = format!("oracle-{count}.jsonl");
        let file = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(name);
        fs::write(&file, games).unwrap();
        let said = python("oracle.py", &[Path::new("replay"), &file]);
        assert!(said.contains(&format!("{count} games")), "{said}");
        assert!(said.contains("0 disagreements"), "{said}");
    }
}

#[test]
fn it_agrees_with_the_node() {
    for (file, count) in [("devnet", 51), ("chain", 44)] {
        let file = format!("fixtures/{file}.jsonl");
        let said = python("oracle.py", &[Path::new("node"), Path::new(&file)]);
        assert!(said.contains(&format!("{count} transactions")), "{said}");
        assert!(said.contains("0 disagreements"), "{said}");
    }
}

#[test]
fn its_own_tests_pass() {
    python("test_oracle.py", &[]);
}
