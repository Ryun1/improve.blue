//! How the binaries answer `cb`: one JSON object on stdout, and an exit code: 0
//! passed, 1 the entry failed, 2 the judge or its machine failed.

use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

/// Where `cbuild` puts the module, and `verify` and `bench` find it.
pub const MODULE: &str = ".bin/entry.wasm";

/// The longest that `verify` or `bench` may take. A `bench` is meant to take 10
/// minutes at most on four processors; Accept has 75 for four of them.
pub const RUN_LIMIT: Duration = Duration::from_secs(15 * 60);

/// The object that a binary prints when it fails.
#[derive(Clone, Copy)]
pub enum Shape {
    /// `cbuild` and `verify`: `{"ok": false, "detail": ..}`.
    Verdict,
    /// `bench`: `{"error": ..}`.
    Bench,
}

impl Shape {
    fn failure(self, infra: bool, detail: &str) -> String {
        let mut o = match self {
            Shape::Verdict => serde_json::json!({"ok": false, "detail": detail}),
            Shape::Bench => serde_json::json!({"error": detail}),
        };
        if infra {
            o["infra"] = true.into();
        }
        o.to_string()
    }

    /// Prints a failure and exits, with 1 or, for `infra`, 2. `cb` shows the end
    /// of stderr, so the detail goes there too.
    pub fn fail(self, infra: bool, detail: &str) -> ! {
        let detail = plain(detail);
        eprintln!("{detail}");
        finish(&self.failure(infra, &detail), if infra { 2 } else { 1 })
    }
}

/// Text that may quote an entry (rustc does, and files have names), so that no
/// terminal and no CI takes a part of it for a command, such as `::add-mask::`.
fn plain(text: &str) -> String {
    let line = |l: &str| {
        let l = l
            .replace(|c: char| c.is_control(), "")
            .replace("##[", "## [");
        match l.trim_start().starts_with("::") {
            true => format!("| {l}"),
            false => l,
        }
    };
    text.trim().lines().map(line).collect::<Vec<_>>().join("\n")
}

/// Prints the one object and exits. The first caller wins: a thread that comes
/// second must not add an object or change the exit code.
pub fn finish(object: &str, code: i32) -> ! {
    static DONE: AtomicBool = AtomicBool::new(false);
    if DONE.swap(true, Ordering::SeqCst) {
        loop {
            std::thread::park();
        }
    }
    let mut out = std::io::stdout();
    let written = writeln!(out, "{object}").and_then(|()| out.flush());
    // A verdict that nobody can read is none.
    std::process::exit(if written.is_ok() { code } else { 2 });
}

/// A panic in any thread is a bug of the judge, never the entry's failure: it
/// ends the process with the `infra` object.
pub fn on_panic(shape: Shape) {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        default(info);
        let at = info.location().map(|l| format!(" at {l}"));
        let at = at.unwrap_or_default();
        shape.fail(
            true,
            &format!("the judge panicked, which is a bug in it{at}"),
        );
    }));
}

/// Ends the process as an infrastructure failure after `limit`, so that a run
/// on a slow machine ends. It decides nothing about the entry: the clock is
/// looked at nowhere else.
///
/// An entry can bring this about: loads that miss the cache take a hundred times
/// as long as other instructions, and count the same. So it could try to
/// lose only the runs that go badly. `more` helps to tell: with an honest entry
/// a thread does thousands of millions of instructions a second, and one that
/// waits for memory does a few tens.
pub fn deadline(shape: Shape, limit: Duration, more: impl Fn() -> String + Send + 'static) {
    std::thread::spawn(move || {
        std::thread::sleep(limit);
        let secs = limit.as_secs();
        let more = more();
        shape.fail(
            true,
            &format!(
                "not finished after {secs} s{more}. Either this machine is slow, or the entry \
                 is slow on purpose: look before running it again"
            ),
        );
    });
}

/// `CB_SEED`, which `cb` sets. 1 if it is not set (a run by hand). A value that
/// is no seed is an error, never replaced.
pub fn seed(shape: Shape) -> u64 {
    match std::env::var_os("CB_SEED") {
        None => {
            eprintln!("CB_SEED is not set: using seed 1");
            1
        }
        Some(s) => match s.to_str().and_then(|s| s.parse().ok()) {
            Some(seed) => seed,
            None => shape.fail(true, "CB_SEED is not an unsigned 64-bit number"),
        },
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn plain_text_gives_no_commands() {
        let text = "std::fmt\n ::add-mask::x\r\n\u{1b}[31m##[group]x\n";
        let plain = "std::fmt\n|  ::add-mask::x\n[31m## [group]x";
        assert_eq!(super::plain(text), plain);
    }
}
