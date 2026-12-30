//! Plays many wallets at once. The result does not depend on how many threads
//! there are, nor on which of them is quick.

use crate::entry::{Stop, THREAD_STACK};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

/// `one(i)` for each `i` below `n`, in order. If wallets are rejected, the
/// answer is the first of them by number, whichever ended first; a rejection
/// counts before a failure of the judge, so that nobody can hide one behind the
/// other.
pub fn play_all<T: Send>(
    n: usize,
    threads: usize,
    one: impl Fn(usize) -> Result<T, Stop> + Sync,
) -> Result<Vec<T>, Stop> {
    let next = AtomicUsize::new(0);
    // Wallets from this number on need not be played any more.
    let end = AtomicUsize::new(n);
    let stops = Mutex::new(Vec::new());
    let mut done: Vec<(usize, T)> = std::thread::scope(|scope| {
        let work = || {
            let mut mine = Vec::new();
            loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                if i >= end.load(Ordering::Relaxed) {
                    return mine;
                }
                match one(i) {
                    Ok(t) => mine.push((i, t)),
                    Err(stop) => {
                        // Numbers are handed out in order, so all below `i` are
                        // being played or done.
                        end.fetch_min(i, Ordering::Relaxed);
                        stops.lock().unwrap().push((i, stop));
                    }
                }
            }
        };
        let threads: Vec<_> = (0..threads.max(1))
            .map(|_| {
                std::thread::Builder::new()
                    .stack_size(THREAD_STACK)
                    .spawn_scoped(scope, work)
                    .expect("a thread")
            })
            .collect();
        threads
            .into_iter()
            .flat_map(|t| t.join().unwrap_or_else(|e| std::panic::resume_unwind(e)))
            .collect()
    });
    let stops = stops.into_inner().unwrap();
    if let Some((_, stop)) = stops
        .into_iter()
        .min_by_key(|(i, stop)| (matches!(stop, Stop::Judge(_)), *i))
    {
        return Err(stop);
    }
    done.sort_by_key(|(i, _)| *i);
    Ok(done.into_iter().map(|(_, t)| t).collect())
}

/// As many threads as there are processors, or `CB_WALLET_THREADS`. At most 16:
/// each may need 256 MiB.
pub fn threads() -> usize {
    let asked = std::env::var("CB_WALLET_THREADS").ok();
    asked
        .and_then(|n| n.parse().ok())
        .or_else(|| std::thread::available_parallelism().ok().map(usize::from))
        .unwrap_or(1)
        .clamp(1, 16)
}
