//! `bench` runs up to `REFERENCE_WORKERS` of the reference's workload cases
//! at once, and they share the judge's memory cap: each must fit in its
//! share. Past the cap `bench` fails the candidate, which would then pay for
//! the reference. In its own test binary, for its own global allocator.

use harness::{check_expect, iface, REFERENCE_WORKERS};
use pallas_primitives::conway::PlutusData;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use uplc_kit::costs::mainnet;
use uplc_kit::eval::evaluate;
use uplc_kit::memory::{CappedAlloc, MEMORY_CAP};
use uplc_kit::program::read_program;

static OVER: AtomicBool = AtomicBool::new(false);

fn record() {
    OVER.store(true, Ordering::SeqCst);
}

/// Counts every byte at once: nothing here opts in to batches.
#[global_allocator]
static HEAP: CappedAlloc = CappedAlloc::with_handler(MEMORY_CAP / REFERENCE_WORKERS, record);

/// The workload case with the longest message: the most hashing.
#[test]
fn a_reference_case_fits_in_its_share_of_the_memory_cap() {
    let c = mainnet().unwrap();
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../reference/program.flat.hex");
    let reference = read_program(&std::fs::read(path).unwrap(), &c).unwrap();
    let message = |args: &[PlutusData]| match &args[1] {
        PlutusData::BoundedBytes(m) => m.len(),
        other => panic!("the message is not bytes: {other:?}"),
    };
    let case = iface::workload(1000)
        .into_iter()
        .max_by_key(|case| message(&case.args))
        .unwrap();
    // Messages have 32 bytes, or up to 1,024.
    assert!(message(&case.args) > 900, "{}", message(&case.args));
    let e = evaluate(&reference, &case.args, &c, c.eval_cap()).unwrap();
    assert_eq!(check_expect(&case.expect, &e.outcome), Ok(()));
    assert!(
        !OVER.load(Ordering::SeqCst),
        "a reference case needs more than {} bytes of live heap",
        MEMORY_CAP / REFERENCE_WORKERS
    );
}
