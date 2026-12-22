//! A map over a few independent jobs on a few threads: the build's cross
//! targets, preprocessed passes and variants ([`crate::toolchain`]). Nothing
//! that is timed or scored runs through it.
//!
//! On Linux a command is killed when the *thread* that started it ends
//! (`PR_SET_PDEATHSIG`, [`crate::proc`]), so a job must wait for every
//! command it starts: [`crate::proc::run`] returns only once its own has
//! ended.
//!
//! In the judge's binaries a panic in a job ends the process at once (their
//! panic hook), while the other threads' commands may be running: each is
//! then killed by that same signal, but not what it started itself (gcc's
//! cc1, as or ld), which may run on until it is done.

use std::sync::atomic::{AtomicUsize, Ordering};

/// The most threads [`par_map`] uses.
const MAX_THREADS: usize = 4;

/// `f` of every item, in the items' order, on up to [`MAX_THREADS`] threads
/// (no more than the CPUs or the items), each taking the next item when it
/// is done with its last. Every item is run, whatever another's result: the
/// caller examines the results in order. A panic in `f` (after the panic
/// hook, on the thread it happened on) resumes on the caller once the other
/// threads are done.
pub fn par_map<T: Sync, R: Send>(items: &[T], f: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let threads = std::thread::available_parallelism()
        .map_or(1, |n| n.get())
        .min(MAX_THREADS)
        .min(items.len());
    let next = AtomicUsize::new(0);
    let work = || {
        let mut done = Vec::new();
        loop {
            let k = next.fetch_add(1, Ordering::Relaxed);
            let Some(item) = items.get(k) else {
                return done;
            };
            done.push((k, f(item)));
        }
    };
    let ended: Vec<_> = std::thread::scope(|s| {
        let workers: Vec<_> = (0..threads).map(|_| s.spawn(work)).collect();
        workers.into_iter().map(|w| w.join()).collect()
    });
    let mut done = Vec::with_capacity(items.len());
    for r in ended {
        done.extend(r.unwrap_or_else(|panic| std::panic::resume_unwind(panic)));
    }
    done.sort_unstable_by_key(|(k, _)| *k);
    done.into_iter().map(|(_, r)| r).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;
    use std::sync::Barrier;
    use std::time::Duration;

    fn one_cpu() -> bool {
        std::thread::available_parallelism().map_or(1, |n| n.get()) == 1
    }

    #[test]
    fn par_map_keeps_order() {
        let items: Vec<u64> = (0..100).collect();
        let finished = AtomicUsize::new(0);
        // Within any group of four, the later items finish first.
        let out = par_map(&items, |i| {
            std::thread::sleep(Duration::from_millis(3 * (3 - i % 4)));
            (i * i, finished.fetch_add(1, Ordering::SeqCst))
        });
        let squares: Vec<u64> = out.iter().map(|(x, _)| *x).collect();
        assert_eq!(squares, items.iter().map(|i| i * i).collect::<Vec<_>>());
        let ends: Vec<usize> = out.iter().map(|(_, k)| *k).collect();
        assert!(one_cpu() || !ends.is_sorted(), "{ends:?}");
    }

    #[test]
    fn par_map_of_nothing_is_empty() {
        let out: Vec<u8> = par_map(&[] as &[u8], |_| unreachable!());
        assert!(out.is_empty());
    }

    #[test]
    fn par_map_propagates_a_panic() {
        let other = AtomicBool::new(false);
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            par_map(&[0, 1], |i| {
                if *i == 0 {
                    panic!("job {i}");
                }
                std::thread::sleep(Duration::from_millis(50));
                other.store(true, Ordering::SeqCst);
            })
        }));
        let e = r.expect_err("the panic was lost");
        assert_eq!(e.downcast_ref::<String>().unwrap(), "job 0");
        // Resumed only once the other thread was done.
        assert!(one_cpu() || other.load(Ordering::SeqCst));
    }

    #[test]
    fn par_map_runs_side_by_side() {
        if one_cpu() {
            eprintln!("skipped: one CPU");
            return;
        }
        // Each waits for the other: one after another, this never ends.
        let both = Barrier::new(2);
        let out = par_map(&[1, 2], |i| {
            both.wait();
            *i
        });
        assert_eq!(out, [1, 2]);
    }
}
