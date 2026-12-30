//! `build.sh`: the only step that compiles what a contestant sent.
//!
//!   cbuild                 candidate/ -> .bin/entry.wasm
//!   cbuild SRC OUT.wasm    another crate
//!   cbuild --check FILE    (from cbuild itself) loads a module, under limits
//!
//! Run from the challenge's directory. Prints {"ok": true, "wasm_bytes": n} or
//! {"ok": false, "detail": ..}; exits 0 built, 1 refused, 2 the judge's failure.

use host::compile::{self, Error, Kit, Scratch};
use host::report::{finish, on_panic, Shape, MODULE};
use host::source;
use std::path::Path;

fn fail(infra: bool, detail: &str) -> ! {
    Shape::Verdict.fail(infra, detail)
}

fn main() {
    on_panic(Shape::Verdict);
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let (src, out) = match args[..] {
        ["--check", file] => match compile::check_module_here(Path::new(file)) {
            Ok(()) => std::process::exit(0),
            Err(why) => {
                eprintln!("{why}");
                std::process::exit(1)
            }
        },
        [] => ("candidate", MODULE),
        [src, out] => (src, out),
        _ => fail(true, "usage: cbuild [SRC OUT.wasm]"),
    };
    // So that no module of an earlier build is left if this one is refused.
    if Path::new(out).exists() {
        let _ = std::fs::write(out, "");
    }
    let files = source::read(Path::new(src), Path::new("baseline"))
        .unwrap_or_else(|problems| fail(false, &problems.join("\n")));

    let result = (|| {
        let scratch = Scratch::new().map_err(|e| Error::Judge(format!("temporary files: {e}")))?;
        let kit = Kit {
            wallet: Path::new("judge/wallet/src"),
            shim: Path::new("judge/shim/src"),
            budget: compile::COMPILE,
        };
        let wasm = compile::compile(&files, &kit, scratch.path())?;
        let me = std::env::current_exe().map_err(|e| Error::Judge(format!("cbuild: {e}")))?;
        compile::check_module(&me, &scratch.path().join("shim.wasm"), compile::CHECK)?;
        Ok(wasm)
    })();
    let wasm = match result {
        Ok(wasm) => wasm,
        Err(Error::Entry(why)) => fail(false, &why),
        Err(Error::Judge(why)) => fail(true, &why),
    };
    // Written in place: in the build sandbox this file exists and is the only one
    // that may be written.
    if let Some(dir) = Path::new(out).parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Err(e) = std::fs::write(out, &wasm) {
        fail(true, &format!("{out}: {e}"));
    }
    let done = serde_json::json!({"ok": true, "wasm_bytes": wasm.len()});
    finish(&done.to_string(), 0);
}
