//! `verifier/run`: does the entry play by the rules? The odd wallets and 60
//! fresh ones of each class; the first rejection is the verdict. Prints {"ok":
//! .., "detail": ..}; exits 0 passed, 1 rejected, 2 the judge's failure.

use host::entry::{Entry, Limits, Stop};
use host::report::{deadline, finish, on_panic, seed, Shape, MODULE, RUN_LIMIT};
use host::run::{play_all, threads};
use host::wallets::{drawn, odd, with_entry};

const FRESH: usize = 3 * 60;

fn main() {
    let shape = Shape::Verdict;
    on_panic(shape);
    deadline(shape, RUN_LIMIT, String::new);
    let seed = seed(shape);
    let wasm =
        std::fs::read(MODULE).unwrap_or_else(|e| shape.fail(true, &format!("{MODULE}: {e}")));
    let entry = Entry::load(&wasm, &Limits::SCORED).unwrap_or_else(|e| shape.fail(false, &e.0));

    let odd = odd();
    let played = play_all(odd.len() + FRESH, threads(), |i| match odd.get(i) {
        Some(wallet) => with_entry(&entry, wallet),
        None => with_entry(&entry, &drawn("verify", seed, i - odd.len())),
    });
    match played {
        Ok(all) => {
            let payments: u64 = all.iter().map(|(costs, ..)| costs.asked).sum();
            let failed: u64 = all.iter().map(|(costs, ..)| costs.failed).sum();
            let detail = format!(
                "{} wallets, {payments} payments, {failed} of them not made",
                all.len()
            );
            finish(
                &serde_json::json!({"ok": true, "detail": detail}).to_string(),
                0,
            )
        }
        Err(stop) => shape.fail(matches!(stop, Stop::Judge(_)), &stop.to_string()),
    }
}
