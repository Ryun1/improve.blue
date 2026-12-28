//! `evaluate_cases_parallel` counts its workers' memory in batches
//! (`uplc_kit::memory`): once it returns, the process's live count is exact
//! again. In its own test binary, for its own global allocator, and with one
//! test, so that nothing else allocates meanwhile.

use uplc_kit::costs::mainnet;
use uplc_kit::data;
use uplc_kit::eval::{evaluate_cases, evaluate_cases_parallel, Outcome};
use uplc_kit::memory::{CappedAlloc, MEMORY_CAP};
use uplc_kit::program::read_program;

#[global_allocator]
static HEAP: CappedAlloc = CappedAlloc::new(MEMORY_CAP);

/// `(lam a (lam b (a + b)))`, unIData on both.
const SUM: &str = "01010022337006eb4008cdc01bad00148001";

#[test]
fn the_live_count_is_exact_after_a_parallel_run() {
    let c = mainnet().unwrap();
    let p = read_program(SUM.as_bytes(), &c).unwrap();
    let cases: Vec<_> = (0..40i64)
        .map(|n| vec![data::int(&n.into()), data::int(&1.into())])
        .collect();
    // What a first run sets up once and keeps is not the workers' doing.
    let warm = evaluate_cases_parallel(&p, &cases, &c, c.eval_cap(), None, 4).unwrap();
    drop(warm);
    // A sequential run counts every byte at once: this is what a run keeps.
    let before = HEAP.live();
    let exact = evaluate_cases(&p, None, &cases, &c, c.eval_cap()).unwrap();
    let kept_exactly = HEAP.live() - before;
    drop(exact);
    assert_eq!(HEAP.live(), before);
    for _ in 0..10 {
        let all = evaluate_cases_parallel(&p, &cases, &c, c.eval_cap(), None, 4).unwrap();
        assert_eq!(HEAP.live() - before, kept_exactly);
        assert_eq!(all[39].outcome, Outcome::Int(40.into()));
        drop(all);
        assert_eq!(HEAP.live(), before);
    }
}
