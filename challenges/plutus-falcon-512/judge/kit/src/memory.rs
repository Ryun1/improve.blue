//! The judge's memory cap: a counting global allocator.
//!
//! The evaluation budget does not bound memory: the `uplc` crate copies a
//! constructor value (`Value::Constr`) at every variable lookup where the
//! node shares it, so a program of a few hundred bytes that doubles a
//! constructor 30 times asks for tens of gigabytes while its budget stays
//! tiny. Every judge binary that evaluates (`verify`, `bench`, `uplc-judge`)
//! installs [`CappedAlloc`] as its global allocator with the cap
//! [`MEMORY_CAP`]: it counts the bytes of live heap, and an allocation that
//! would take the count past the cap ends the process at once. It writes the
//! line the binary prepared at start-up ([`prepare`]: the binary's own
//! candidate-failure object, code [`MEMORY_LIMIT`]) to stdout with a raw
//! `write(2)` and leaves with `_exit(1)`: nothing on that path allocates.
//!
//! The process prints exactly one JSON object: the cap's line and
//! [`crate::watchdog::emit_and_exit`] share one guard,
//! [`crate::watchdog::claim_verdict`]. When the guard is already taken (the
//! watchdog or `main` is printing and about to exit), a thread that goes past
//! the cap sleeps in a loop of raw `usleep(3)` calls until the printer ends
//! the process, so it never gets the memory; only the printer's own thread
//! is let through (it must finish printing, and exits right after).
//!
//! What is counted: every allocation through the global allocator, on every
//! thread. Thread stacks (each guarded evaluation thread has 1 GiB) are
//! mapped by the system, not allocated here, and are not counted. The cap is
//! on live heap bytes, not on resident memory; the allocator's own overhead
//! comes on top. It works the same on macOS and Linux (the kernel's address
//! space limit is not used: macOS does not enforce it).
//!
//! When it is counted: at once, in one counter all threads share, with one
//! exception. `eval::evaluate_cases_parallel`, which `bench` uses for its
//! reference only, evaluates on several threads, and updating the shared
//! counter at every allocation would cost them all they gain. Each of those
//! threads holds a `count_in_batches` guard while it evaluates: it adds up
//! its own allocations and frees, and applies the sum to the shared counter,
//! checking the cap, once it reaches `BATCH` (1 MiB) either way. So while
//! they run, the count may be off by up to 1 MiB a thread: 4 MiB of the
//! 4 GiB with `bench`'s four. That is fine because the program they run is
//! trusted and far from the cap, and because the guard applies what is left
//! when it drops: before `bench` starts the candidate, the count is exact.
//! Everything a candidate runs in is counted at once, to the byte.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::ffi::{c_int, c_void};
use std::marker::PhantomData;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::OnceLock;

/// The most live heap a judge process may hold: 4 GiB.
pub const MEMORY_CAP: usize = 4 << 30;

/// The code of a run that went past [`MEMORY_CAP`]: the candidate's failure.
pub const MEMORY_LIMIT: &str = "memory-limit";

/// What a capped run says, after its code: the text every binary's prepared
/// line uses.
pub const MEMORY_LIMIT_TEXT: &str =
    "the judge went over its memory cap (4 GiB of live heap) running the program";

const _: () = assert!(MEMORY_CAP == 4 << 30, "MEMORY_LIMIT_TEXT names 4 GiB");

/// The line printed when no binary prepared one (a library user's process).
const FALLBACK_LINE: &[u8] =
    b"{\"error\":\"memory-limit: the judge went over its memory cap (4 GiB of live heap) running the program\"}\n";

static LINE: OnceLock<Box<[u8]>> = OnceLock::new();

/// Prepares the line the cap prints: `object` on one line. Call it first in
/// `main`, before anything evaluates; a second call changes nothing.
pub fn prepare(object: &serde_json::Value) {
    let mut line = object.to_string().into_bytes();
    line.push(b'\n');
    let _ = LINE.set(line.into_boxed_slice());
}

/// The line the cap prints now.
pub fn prepared_line() -> &'static [u8] {
    LINE.get().map_or(FALLBACK_LINE, |l| l)
}

extern "C" {
    fn write(fd: c_int, buf: *const c_void, count: usize) -> isize;
    fn _exit(status: c_int) -> !;
    fn usleep(usec: u32) -> c_int;
}

/// Writes `bytes` to file descriptor `fd` with `write(2)`, retrying a short
/// or interrupted write a bounded number of times. Allocates nothing.
fn write_raw(fd: c_int, mut bytes: &[u8]) {
    let mut tries = 0;
    while !bytes.is_empty() && tries < 64 {
        tries += 1;
        // SAFETY: the pointer and length come from a live slice.
        let n = unsafe { write(fd, bytes.as_ptr().cast(), bytes.len()) };
        if n > 0 {
            bytes = &bytes[(n as usize).min(bytes.len())..];
        }
    }
}

/// What the global allocator does past the cap: unless another path is
/// already printing the process's one object, print the prepared line and
/// `_exit(1)`. When another thread is printing it, wait for that thread to
/// end the process ([`park_unless_claimant`]).
fn print_and_exit() {
    if !crate::watchdog::claim_verdict() {
        park_unless_claimant();
        return;
    }
    write_raw(
        2,
        b"uplc judge: the memory cap was reached; the process stops\n",
    );
    write_raw(1, prepared_line());
    // SAFETY: `_exit` ends the process; nothing runs after it.
    unsafe { _exit(1) }
}

/// The guard is taken. On the thread that took it (the printer allocating
/// while it prints), returns: the allocation goes ahead and the process
/// exits right after. On any other thread, never returns: it sleeps until
/// the printer ends the process. Allocates nothing and takes no lock.
fn park_unless_claimant() {
    if crate::watchdog::verdict_claimed_by_this_thread() {
        return;
    }
    loop {
        // SAFETY: `usleep` has no preconditions; an early wake just loops.
        unsafe { usleep(10_000) };
    }
}

/// The most a thread that counts in batches keeps to itself, in bytes.
const BATCH: usize = 1 << 20;

/// A thread's own count, while it holds a [`Batching`] guard.
struct Pending {
    on: Cell<bool>,
    /// The allocator the bytes belong to: null until the first is counted.
    of: Cell<*const CappedAlloc>,
    /// Bytes allocated less bytes freed, not in the shared count yet. Its
    /// magnitude is below [`BATCH`].
    bytes: Cell<isize>,
}

thread_local! {
    // The allocator itself uses this, so using it must not allocate: it is
    // built at compile time and has nothing to drop, hence no lazy
    // initialisation and no destructor to register.
    static PENDING: Pending = const {
        Pending {
            on: Cell::new(false),
            of: Cell::new(std::ptr::null()),
            bytes: Cell::new(0),
        }
    };
}
const _: () = assert!(!std::mem::needs_drop::<Pending>());

/// While it lives, the thread that made it counts in batches (see the module
/// doc). Dropping it, by a panic too, applies the rest: the count is exact.
pub(crate) struct Batching {
    /// It is this thread's: not `Send`.
    _this_thread: PhantomData<*const ()>,
}

/// Makes this thread count in batches until the guard drops. For threads
/// that evaluate a trusted program only, and one guard at a time. The
/// thread's allocator must outlive the guard, as a global allocator does.
pub(crate) fn count_in_batches() -> Batching {
    PENDING.with(|p| {
        debug_assert!(!p.on.get(), "this thread already counts in batches");
        p.on.set(true);
    });
    Batching {
        _this_thread: PhantomData,
    }
}

impl Drop for Batching {
    fn drop(&mut self) {
        PENDING.with(|p| {
            p.on.set(false);
            let of = p.of.replace(std::ptr::null());
            let bytes = p.bytes.replace(0);
            if !of.is_null() {
                // SAFETY: `of` was set from a `&CappedAlloc` since the guard
                // was made, and the allocator outlives the guard.
                unsafe { &*of }.apply(bytes);
            }
        });
    }
}

/// The system allocator, counting live bytes against a cap. Past the cap it
/// calls its handler (in the binaries, [`print_and_exit`]); if the handler
/// returns, the allocation goes ahead.
pub struct CappedAlloc {
    live: AtomicUsize,
    cap: usize,
    over_cap: fn(),
}

impl CappedAlloc {
    /// The binaries' allocator: past `cap` live bytes, the prepared line and
    /// `_exit(1)`.
    pub const fn new(cap: usize) -> CappedAlloc {
        CappedAlloc::with_handler(cap, print_and_exit)
    }

    /// An allocator that calls `over_cap` past `cap` (tests: a small cap and
    /// a handler that records the call).
    pub const fn with_handler(cap: usize, over_cap: fn()) -> CappedAlloc {
        CappedAlloc {
            live: AtomicUsize::new(0),
            cap,
            over_cap,
        }
    }

    /// The live bytes counted now: exact, unless a thread is counting in
    /// batches (then 0 if they take the count below zero).
    pub fn live(&self) -> usize {
        in_use(self.live.load(Ordering::Relaxed))
    }

    /// Counts `n` more live bytes; past the cap, calls the handler. On a
    /// thread that counts in batches, both may wait for the batch.
    fn charge(&self, n: usize) {
        // A layout's size fits an `isize`.
        if !self.batched(n as isize) {
            self.add(n);
        }
    }

    /// Counts `n` fewer live bytes, as `charge` counts more.
    fn release(&self, n: usize) {
        if !self.batched(-(n as isize)) {
            self.live.fetch_sub(n, Ordering::Relaxed);
        }
    }

    /// Adds `n` to the shared count; past the cap, calls the handler.
    fn add(&self, n: usize) {
        let before = self.live.fetch_add(n, Ordering::Relaxed);
        if in_use(before).saturating_add(n) > self.cap {
            (self.over_cap)();
        }
    }

    /// Applies a thread's own count to the shared one.
    fn apply(&self, bytes: isize) {
        if bytes > 0 {
            self.add(bytes.unsigned_abs());
        } else {
            self.live.fetch_sub(bytes.unsigned_abs(), Ordering::Relaxed);
        }
    }

    /// Whether this thread counts in batches: then `change` is counted here,
    /// and applied with what was pending once either reaches [`BATCH`].
    fn batched(&self, change: isize) -> bool {
        PENDING.with(|p| {
            if !p.on.get() {
                return false;
            }
            if p.of.get().is_null() {
                p.of.set(self);
            } else if !std::ptr::eq(p.of.get(), self) {
                // Another allocator's batch: this one counts at once.
                return false;
            }
            if change.unsigned_abs() >= BATCH {
                self.apply(p.bytes.replace(0));
                self.apply(change);
                return true;
            }
            let bytes = p.bytes.get() + change;
            if bytes.unsigned_abs() >= BATCH {
                p.bytes.set(0);
                self.apply(bytes);
            } else {
                p.bytes.set(bytes);
            }
            true
        })
    }
}

/// The shared count as bytes in use. It is below zero (it wrapped) when one
/// thread has freed what another still holds in its batch: then 0.
fn in_use(count: usize) -> usize {
    usize::try_from(count as isize).unwrap_or(0)
}

// SAFETY: every call is passed to `System` unchanged; the counter only
// observes sizes.
unsafe impl GlobalAlloc for CappedAlloc {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        self.charge(layout.size());
        let p = System.alloc(layout);
        if p.is_null() {
            self.release(layout.size());
        }
        p
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        self.charge(layout.size());
        let p = System.alloc_zeroed(layout);
        if p.is_null() {
            self.release(layout.size());
        }
        p
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        System.dealloc(ptr, layout);
        self.release(layout.size());
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        let old = layout.size();
        if new_size > old {
            self.charge(new_size - old);
        }
        let p = System.realloc(ptr, layout, new_size);
        match (p.is_null(), new_size > old) {
            // Failed: the old block is still live, at its old size.
            (true, true) => self.release(new_size - old),
            (true, false) => {}
            (false, true) => {}
            (false, false) => self.release(old - new_size),
        }
        p
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

    static OVER: AtomicBool = AtomicBool::new(false);

    fn record() {
        OVER.store(true, Ordering::SeqCst);
    }

    #[test]
    fn the_allocator_counts_live_bytes_and_calls_its_handler_past_the_cap() {
        let a = CappedAlloc::with_handler(1_000, record);
        let l = |n| Layout::from_size_align(n, 8).unwrap();
        unsafe {
            let p = a.alloc(l(600));
            assert!(!p.is_null());
            assert_eq!(a.live(), 600);
            let z = a.alloc_zeroed(l(400));
            assert_eq!(a.live(), 1_000);
            assert_eq!(*z, 0);
            // At the cap exactly: not past it.
            assert!(!OVER.load(Ordering::SeqCst));
            // Shrinking and freeing give bytes back.
            let p = a.realloc(p, l(600), 100);
            assert_eq!(a.live(), 500);
            a.dealloc(z, l(400));
            assert_eq!(a.live(), 100);
            // Growing counts the difference; past the cap the handler runs
            // (and, as it returns, the allocation still goes ahead).
            let p = a.realloc(p, l(100), 1_001);
            assert!(!p.is_null());
            assert_eq!(a.live(), 1_001);
            assert!(OVER.swap(false, Ordering::SeqCst));
            a.dealloc(p, l(1_001));
            assert_eq!(a.live(), 0);
            // One allocation larger than the cap.
            let big = a.alloc(l(5_000));
            assert!(OVER.swap(false, Ordering::SeqCst));
            a.dealloc(big, l(5_000));
            assert_eq!(a.live(), 0);
        }
    }

    /// How long a test waits for its other thread.
    const SOON: std::time::Duration = std::time::Duration::from_secs(10);

    /// A block another thread frees.
    struct Block(*mut u8, Layout);
    // SAFETY: the block is only handed over, never used by two threads.
    unsafe impl Send for Block {}

    fn take(a: &CappedAlloc, n: usize) -> Block {
        let l = Layout::from_size_align(n, 8).unwrap();
        // SAFETY: no test asks for 0 bytes.
        let p = unsafe { a.alloc(l) };
        assert!(!p.is_null());
        Block(p, l)
    }

    fn give_back(a: &CappedAlloc, b: Block) {
        // SAFETY: `b` came from `take` with the same allocator, and is gone after.
        unsafe { a.dealloc(b.0, b.1) }
    }

    fn within_the_cap() {
        panic!("the cap is not reached in this test");
    }

    #[test]
    fn batched_counting_is_exact_once_the_guard_drops() {
        let a = CappedAlloc::with_handler(1 << 30, within_the_cap);
        let kept = std::thread::scope(|s| {
            let worker = s.spawn(|| {
                let guard = count_in_batches();
                let (x, y) = (take(&a, 300_000), take(&a, 400_000));
                give_back(&a, x);
                // Less than a batch: not in the shared count yet.
                assert_eq!(a.live(), 0);
                // Past a batch in all, then a batch's worth given back.
                let z = take(&a, BATCH - 400_000);
                assert_eq!(a.live(), BATCH);
                give_back(&a, z);
                let w = take(&a, 5);
                assert_eq!(a.live(), BATCH);
                drop(guard);
                assert_eq!(a.live(), 400_005);
                // The guard is gone: every byte counts at once again.
                give_back(&a, w);
                assert_eq!(a.live(), 400_000);
                y
            });
            worker.join().unwrap()
        });
        // Freed on another thread, which never opted in.
        give_back(&a, kept);
        assert_eq!(a.live(), 0);
    }

    #[test]
    fn bytes_freed_before_their_batch_is_applied_do_not_trip_the_cap() {
        let a = CappedAlloc::with_handler(1 << 30, within_the_cap);
        let (tx, rx) = std::sync::mpsc::channel();
        let (done, wait) = std::sync::mpsc::channel::<()>();
        std::thread::scope(|s| {
            // Moved in: a failed assertion drops it, and the thread ends.
            let done = done;
            let a = &a;
            s.spawn(move || {
                let _guard = count_in_batches();
                tx.send(take(a, 600_000)).unwrap();
                let _ = wait.recv();
            });
            // Its 600,000 bytes are pending there and given back here: the
            // shared count is below zero, which is not past the cap.
            give_back(a, rx.recv_timeout(SOON).unwrap());
            assert_eq!(a.live(), 0);
            let b = take(a, 1_000);
            assert_eq!(a.live(), 0);
            give_back(a, b);
            done.send(()).unwrap();
        });
        assert_eq!(a.live(), 0);
    }

    #[test]
    fn a_panic_under_the_guard_leaves_the_count_exact() {
        let a = CappedAlloc::with_handler(1 << 30, within_the_cap);
        let mut kept = None;
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = count_in_batches();
            kept = Some(take(&a, 300_000));
            assert_eq!(a.live(), 0);
            panic!("under the guard");
        }));
        assert!(r.is_err());
        assert_eq!(a.live(), 300_000);
        // Off again on this thread, which goes on.
        give_back(&a, kept.unwrap());
        assert_eq!(a.live(), 0);
    }

    #[test]
    fn the_cap_still_trips_while_counting_in_batches() {
        static TRIPS: AtomicUsize = AtomicUsize::new(0);
        fn trip() {
            TRIPS.fetch_add(1, Ordering::SeqCst);
        }
        const CAP: usize = 8 * BATCH;
        let a = CappedAlloc::with_handler(CAP, trip);
        let guard = count_in_batches();
        // One large allocation: at once, whatever is pending.
        let freed = take(&a, 300_000);
        give_back(&a, freed);
        let big = take(&a, CAP + 1);
        assert_eq!(TRIPS.swap(0, Ordering::SeqCst), 1);
        give_back(&a, big);
        assert_eq!(a.live(), 0);
        // The largest request there is, on top of pending bytes: past the
        // cap, not a sum that wrapped below zero.
        let pending = take(&a, 300_000);
        a.charge(isize::MAX as usize);
        assert_eq!(TRIPS.swap(0, Ordering::SeqCst), 1);
        a.release(isize::MAX as usize);
        give_back(&a, pending);
        // A batch-sized change is applied at once, with what was pending.
        let half = take(&a, BATCH);
        let small = take(&a, 10);
        assert_eq!(a.live(), BATCH);
        give_back(&a, half);
        assert_eq!(a.live(), 10);
        give_back(&a, small);
        assert_eq!(a.live(), 10);
        // Many small ones: past the cap, and by less than a batch.
        let mut blocks = Vec::new();
        while TRIPS.load(Ordering::SeqCst) == 0 {
            blocks.push(take(&a, 1_000));
            assert!(blocks.len() * 1_000 < CAP + BATCH, "the cap never tripped");
        }
        assert!(blocks.len() * 1_000 > CAP);
        for b in blocks {
            give_back(&a, b);
        }
        drop(guard);
        assert_eq!(a.live(), 0);
    }

    #[test]
    fn a_thread_that_never_opted_in_counts_every_byte_at_once() {
        static TRIPPED: AtomicBool = AtomicBool::new(false);
        fn trip() {
            TRIPPED.store(true, Ordering::SeqCst);
        }
        let a = CappedAlloc::with_handler(1_000, trip);
        let (tx, rx) = std::sync::mpsc::channel();
        let (done, wait) = std::sync::mpsc::channel::<()>();
        std::thread::scope(|s| {
            // Moved in: a failed assertion drops it, and the thread ends.
            let done = done;
            let a = &a;
            s.spawn(move || {
                let _guard = count_in_batches();
                let b = take(a, 500);
                give_back(a, b);
                tx.send(()).unwrap();
                let _ = wait.recv();
            });
            rx.recv_timeout(SOON).unwrap();
            // The other thread's guard is on; this thread is as before.
            let x = take(a, 7);
            assert_eq!(a.live(), 7);
            let y = take(a, 993);
            assert_eq!(a.live(), 1_000);
            assert!(!TRIPPED.load(Ordering::SeqCst));
            let z = take(a, 1);
            assert!(TRIPPED.load(Ordering::SeqCst));
            for b in [x, y, z] {
                give_back(a, b);
            }
            // The largest request there is, on top of live bytes: past the
            // cap, not a count that wrapped below zero.
            let x = take(a, 7);
            TRIPPED.store(false, Ordering::SeqCst);
            a.charge(isize::MAX as usize);
            assert!(TRIPPED.load(Ordering::SeqCst));
            a.release(isize::MAX as usize);
            give_back(a, x);
            assert_eq!(a.live(), 0);
            done.send(()).unwrap();
        });
        assert_eq!(a.live(), 0);
    }

    #[test]
    fn past_the_cap_only_the_printers_own_thread_goes_on() {
        // Nothing else in this test binary takes the guard. The claimant
        // runs on its own thread so that a wrong park fails the test (the
        // channel times out) instead of hanging it.
        let (tx, rx) = std::sync::mpsc::channel();
        let (release, hold) = std::sync::mpsc::channel::<()>();
        let printer = std::thread::spawn(move || {
            assert!(crate::watchdog::claim_verdict());
            print_and_exit();
            tx.send(()).unwrap();
            // Kept alive as in the binaries (the printer exits the process,
            // it never ends first): a thread that ended may hand its
            // pthread_t to the next one, which would then pass as the printer.
            let _ = hold.recv();
        });
        rx.recv_timeout(std::time::Duration::from_secs(10))
            .expect("the printer's own thread must be let through");
        // Any other thread waits for the printer to end the process: it
        // never comes back to the allocation.
        let other = std::thread::spawn(print_and_exit);
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert!(!other.is_finished());
        release.send(()).unwrap();
        printer.join().unwrap();
    }

    #[test]
    fn the_prepared_line_is_one_line_of_json() {
        let v: serde_json::Value = serde_json::from_slice(FALLBACK_LINE).unwrap();
        assert_eq!(
            v["error"],
            format!("{MEMORY_LIMIT}: {MEMORY_LIMIT_TEXT}").as_str()
        );
        assert_eq!(FALLBACK_LINE.iter().filter(|b| **b == b'\n').count(), 1);
        // The test binary never prepares one: the fallback is what it prints.
        assert_eq!(prepared_line(), FALLBACK_LINE);
    }
}
