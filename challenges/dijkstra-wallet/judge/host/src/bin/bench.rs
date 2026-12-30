//! `bench/run`: 1,000 fresh wallets of each class, played by the entry and by the
//! reference. Prints {"metrics": {..}} or {"error": ..}; exits 0 scored, 1 the
//! module is none, 2 the judge's failure. A wallet that the entry fails in is
//! forfeited, not a rejection: that is `verify`'s part.

use host::entry::{Entry, Limits, Stop};
use host::report::{deadline, finish, on_panic, seed, Shape, MODULE, RUN_LIMIT};
use host::run::threads;
use host::score::{bench, Progress, WALLETS};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use strategies::OneBig;

fn main() {
    let shape = Shape::Bench;
    on_panic(shape);
    let progress = Arc::new(Progress::default());
    let shared = progress.clone();
    deadline(shape, RUN_LIMIT, move || {
        let million = shared.instructions.load(Ordering::Relaxed) / 1_000_000;
        let rate = million / RUN_LIMIT.as_secs() / threads() as u64;
        format!(
            "; {} wallets played, {rate} million instructions a second on each thread",
            shared.wallets.load(Ordering::Relaxed)
        )
    });
    let seed = seed(shape);
    // For trying things out by hand. cb sets nothing.
    let wallets = match std::env::var("CB_WALLETS") {
        Err(_) => WALLETS,
        Ok(n) => match n.parse() {
            Ok(n) if n > 0 => n,
            _ => shape.fail(true, "CB_WALLETS is not a number of wallets"),
        },
    };
    let wasm =
        std::fs::read(MODULE).unwrap_or_else(|e| shape.fail(true, &format!("{MODULE}: {e}")));
    let entry = Entry::load(&wasm, &Limits::SCORED).unwrap_or_else(|e| shape.fail(false, &e.0));
    match bench::<OneBig>(&entry, seed, wallets, threads(), &progress) {
        Ok(mut metrics) => {
            metrics["wasm_bytes"] = wasm.len().into();
            finish(&serde_json::json!({ "metrics": metrics }).to_string(), 0)
        }
        Err(stop) => shape.fail(matches!(stop, Stop::Judge(_)), &stop.to_string()),
    }
}
