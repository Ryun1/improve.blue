//! `baseline/` compiled as the judge compiles an entry.

use host::compile::{compile, Kit, Scratch, COMPILE};
use host::source;
use std::path::Path;

/// The WebAssembly module, with `line` as the last line of `lib.rs`, which says what the entry is.
pub fn compiled(line: &str) -> Vec<u8> {
    let here = Path::new(env!("CARGO_MANIFEST_DIR"));
    let (baseline, judge) = (here.join("../../baseline"), here.join(".."));
    let mut files = source::read(&baseline, &baseline).expect("source that keeps to the rules");
    for (path, text) in &mut files {
        if path == Path::new("lib.rs") {
            *text = text.replace("pub use planner::Planner as Entry;", line);
        }
    }
    let kit = Kit {
        wallet: &judge.join("wallet/src"),
        shim: &judge.join("shim/src"),
        budget: COMPILE,
    };
    let scratch = Scratch::new().expect("a directory");
    compile(&files, &kit, scratch.path()).unwrap_or_else(|e| panic!("{e:?}"))
}
