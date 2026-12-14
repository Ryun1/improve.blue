//! How long the slowest legitimate case takes: loops that run until the
//! evaluation cap stops them, each doing a different kind of cheap work. The
//! harness's wall-clock limits (`uplc_kit::watchdog`) are chosen from these
//! and from the baseline's own cases (`measure_the_baseline`). Both report
//! CPU time (user + sys of this process) as well as wall time: the machine
//! they were measured on is shared, and its wall time follows its load.
//! Run in release, by hand, one test at a time:
//! `cargo test --release --manifest-path challenges/plutus-falcon-512/judge/Cargo.toml -p harness --test time_limits -- --ignored --nocapture --test-threads=1`

use std::time::Instant;
use uplc_kit::costs::mainnet;
use uplc_kit::eval::{evaluate, evaluate_cases};
use uplc_kit::program::read_program;

/// User + sys CPU seconds of this process so far (`getrusage(RUSAGE_SELF)`).
fn cpu_secs() -> f64 {
    #[repr(C)]
    struct Rusage {
        utime: [i64; 2],
        stime: [i64; 2],
        rest: [i64; 14],
    }
    extern "C" {
        fn getrusage(who: i32, usage: *mut Rusage) -> i32;
    }
    let mut r = Rusage {
        utime: [0; 2],
        stime: [0; 2],
        rest: [0; 14],
    };
    // SAFETY: `r` is a writable struct of the C layout on 64-bit Unix.
    assert_eq!(unsafe { getrusage(0, &mut r) }, 0);
    // A timeval's microseconds are 32 bits on macOS (then padding), 64 on Linux.
    let tv = |t: [i64; 2]| t[0] as f64 + (t[1] & 0xffff_ffff) as f64 / 1e6;
    tv(r.utime) + tv(r.stime)
}

/// A loop that never stops by itself: `acc := step(acc)` forever.
fn forever(step: &str, init: &str) -> String {
    format!(
        "(program 1.1.0 [[(lam f [(lam x [f (lam v [[x x] v])]) (lam x [f (lam v [[x x] v])])]) \
         (lam rec (lam acc [rec {step}]))] {init}])"
    )
}

/// Loops whose cost grows faster than their charge: uplc copies the whole list on every `mkCons`, so
/// n conses take n² time while the model charges n. These are measured at 1/100 and 1/10 of the cap
/// only (a run to the cap takes hours); the per-case limit stops them.
const QUADRATIC: [&str; 2] = ["cons onto a list", "cons Data onto a Data list"];

#[test]
#[ignore]
fn measure_loops_that_run_to_the_cap() {
    let c = mainnet().unwrap();
    let programs = [
        ("omega", "(program 1.1.0 [(lam x [x x]) (lam x [x x])])".to_string()),
        (
            "count up (addInteger)",
            forever("[[(builtin addInteger) acc] (con integer 1)]", "(con integer 0)"),
        ),
        (
            "sha2_256 of 32 bytes",
            forever("[(builtin sha2_256) acc]", "(con bytestring #00)"),
        ),
        (
            "cons onto a list",
            forever(
                "[[(force (builtin mkCons)) (con integer 1)] acc]",
                "(con (list integer) [])",
            ),
        ),
        (
            "iData/unIData round trip",
            forever(
                "[(builtin unIData) [(builtin iData) acc]]",
                "(con integer 123456789)",
            ),
        ),
        (
            "equalsData on a small constr",
            forever(
                "[(lam b acc) [[(builtin equalsData) (con data (Constr 0 [I 1, B #00, List [I 2, I 3]]))] (con data (Constr 0 [I 1, B #00, List [I 2, I 3]]))]]",
                "(con unit ())",
            ),
        ),
        (
            "blake2b_224 of 28 bytes",
            forever("[(builtin blake2b_224) acc]", "(con bytestring #00)"),
        ),
        (
            "append a byte to a bytestring",
            forever("[[(builtin appendByteString) acc] (con bytestring #00)]", "(con bytestring #)"),
        ),
        (
            "cons Data onto a Data list",
            forever(
                "[[(force (builtin mkCons)) (con data (I 1))] acc]",
                "(con (list data) [])",
            ),
        ),
        (
            "multiplyInteger of 64-bit words",
            forever(
                "[(lam b acc) [[(builtin multiplyInteger) (con integer 9223372036854775807)] (con integer 9223372036854775807)]]",
                "(con unit ())",
            ),
        ),
    ];
    for (name, src) in programs {
        let p = uplc::parser::program(&src).unwrap().to_debruijn().unwrap();
        let hex: String = p
            .to_flat()
            .unwrap()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        let checked = read_program(hex.as_bytes(), &c).unwrap();
        let full = c.eval_cap();
        let at = |k: i64| uplc_kit::costs::ExUnits {
            cpu: full.cpu / k,
            mem: full.mem / k,
        };
        let budgets = if QUADRATIC.contains(&name) {
            vec![("cap/100", at(100)), ("cap/30", at(30)), ("cap/10", at(10))]
        } else {
            vec![("cap/100", at(100)), ("cap", full)]
        };
        for (budget, cap) in budgets {
            let (started, cpu0) = (Instant::now(), cpu_secs());
            let e = evaluate(&checked, &[], &c, cap).unwrap();
            let (took, cpu) = (started.elapsed(), cpu_secs() - cpu0);
            eprintln!(
                "{name} to {budget}: {cpu:.2} s cpu ({took:?} wall), steps {} mem {}, {}",
                e.used.cpu,
                e.used.mem,
                uplc_kit::eval::outcome_json(&e.outcome)
            );
        }
    }
}

/// The baseline, case by case, on the verify cases of seed 1 and the
/// workloads of seeds 1 and 1000: CPU seconds and units per case, the
/// largest units, and the time per case scaled to the cap by the resource
/// that binds (the numbers in the comment on `iface::TIME_LIMITS`).
#[test]
#[ignore]
fn measure_the_baseline() {
    use harness::iface;
    const BASE: &[u8] = include_bytes!("../../../baseline/program.flat.hex");
    let c = mainnet().unwrap();
    let cap = c.eval_cap();
    let base = read_program(BASE, &c).unwrap();
    let sets = [
        ("verify seed 1", iface::verify_cases(1)),
        ("workload seed 1", iface::workload(1)),
        ("workload seed 1000", iface::workload(1000)),
    ];
    for (set, cases) in sets {
        let (mut cpu_sum, mut steps_sum, mut mem_sum) = (0.0, 0i64, 0i64);
        let (mut max_steps, mut max_mem) = ((0i64, 0usize), (0i64, 0usize));
        let (mut valid_cpu, mut valid_mem, mut valid_n) = (0.0, 0i64, 0usize);
        for (i, case) in cases.iter().enumerate() {
            let (started, cpu0) = (Instant::now(), cpu_secs());
            let e = evaluate_cases(&base, None, &[case.args.clone()], &c, cap)
                .unwrap()
                .remove(0);
            let (took, cpu) = (started.elapsed(), cpu_secs() - cpu0);
            eprintln!(
                "{set} {i} {}: {cpu:.2} s cpu ({took:.2?} wall), steps {} ({:.1}%) mem {} ({:.1}%), {}",
                case.class,
                e.used.cpu,
                100.0 * e.used.cpu as f64 / cap.cpu as f64,
                e.used.mem,
                100.0 * e.used.mem as f64 / cap.mem as f64,
                uplc_kit::eval::outcome_json(&e.outcome)
            );
            cpu_sum += cpu;
            steps_sum += e.used.cpu;
            mem_sum += e.used.mem;
            max_steps = max_steps.max((e.used.cpu, i));
            max_mem = max_mem.max((e.used.mem, i));
            if case.expect == harness::Expect::Bool(true) {
                valid_cpu += cpu;
                valid_mem += e.used.mem;
                valid_n += 1;
            }
        }
        let n = cases.len() as f64;
        eprintln!(
            "{set}: {} cases, {cpu_sum:.1} s cpu ({:.2} s a case); mean steps {:.4e} mem {:.4e}; \
             largest steps {:.4e} (case {}), mem {:.4e} (case {})",
            cases.len(),
            cpu_sum / n,
            steps_sum as f64 / n,
            mem_sum as f64 / n,
            max_steps.0 as f64,
            max_steps.1,
            max_mem.0 as f64,
            max_mem.1
        );
        if valid_n > 0 {
            let (t, m) = (
                valid_cpu / valid_n as f64,
                valid_mem as f64 / valid_n as f64,
            );
            eprintln!(
                "{set}: {valid_n} valid cases, t = {t:.2} s cpu, mean mem {m:.4e}; \
                 scaled to the memory cap: {:.2} s",
                t * cap.mem as f64 / m
            );
        }
    }
}

/// The slowest honest case at the evaluation cap on the maker's Mac (Apple Silicon, release build),
/// in milliseconds of CPU time: the baseline's valid-signature case (2.04 s) scaled to the memory
/// cap (8.88 s; see `iface::TIME_LIMITS`). The loops above reach the cap in about 1.4 s of CPU at
/// most, so real verification work is the slow kind.
const T_CAP_MS: u64 = 9_000;

/// The limits leave verify and each bench phase at least 2.5 times the laptop time of a run in which
/// every case sits at the cap (a 2-vCPU runner is taken to be 2 times slower, the rest is slack), and
/// one case at least 3 times a case's time at the cap.
#[test]
fn the_limits_cover_a_run_of_cap_cases() {
    use harness::iface::{self, CLASSES, WORKLOAD_CASES};
    use std::time::Duration;
    let t_cap = Duration::from_millis(T_CAP_MS);
    let cases: usize = CLASSES.iter().map(|(_, n)| n).sum();
    assert_eq!(cases, 99);
    for (what, n) in [("verify", cases), ("a bench phase", WORKLOAD_CASES)] {
        let l = iface::TIME_LIMITS.for_cases(n);
        assert!(
            t_cap.mul_f64(2.5 * n as f64) <= l.total,
            "{what}: {n} cases at the cap take {:?} here, the limit is {:?}",
            t_cap * n as u32,
            l.total
        );
        assert!(3 * t_cap <= l.case, "{what}: a case's limit {:?}", l.case);
    }
}
