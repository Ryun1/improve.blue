//! The harness's wall-clock limits (`uplc_kit::watchdog`, `iface::TIME_LIMITS`)
//! against the job they run in and the baseline's measured times
//! (`the_limits_fit_the_job_and_cover_the_baseline`), and the measurements
//! behind them: the baseline case by case (`measure_the_baseline`), and loops
//! that run until the evaluation cap stops them, each doing a different kind
//! of work, which show that the budget does not bound real time. Both report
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
    let programs = programs
        .into_iter()
        .map(|(n, s)| (n.to_string(), s))
        .chain(bitwise_conversion_and_list_loops());
    for (name, src) in programs {
        let name = name.as_str();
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
        let mut slow = false;
        for (budget, cap) in budgets {
            // A loop that takes over 0.3 s to a hundredth of the cap is run to a tenth of it,
            // not to the cap, and its time at the cap given as ten times that.
            let (budget, cap) = if slow && budget == "cap" {
                ("cap/10", at(10))
            } else {
                (budget, cap)
            };
            let (started, cpu0) = (Instant::now(), cpu_secs());
            let e = evaluate(&checked, &[], &c, cap).unwrap();
            let (took, cpu) = (started.elapsed(), cpu_secs() - cpu0);
            eprintln!(
                "{name} to {budget}: {cpu:.2} s cpu ({took:?} wall), steps {} mem {}, {}",
                e.used.cpu,
                e.used.mem,
                uplc_kit::eval::outcome_json(&e.outcome)
            );
            assert!(
                matches!(
                    &e.outcome,
                    uplc_kit::eval::Outcome::Error {
                        budget_exceeded: true,
                        ..
                    }
                ),
                "{name}: the loop must run until the budget stops it"
            );
            if budget == "cap/100" && cpu > 0.3 {
                slow = true;
            }
            if slow && budget == "cap/10" && !QUADRATIC.contains(&name) {
                eprintln!(
                    "{name}: about {:.1} s cpu at the cap (10 x cap/10)",
                    10.0 * cpu
                );
            }
        }
    }
}

/// `n` bytes `0xa5 0x5a ...` as a UPLC bytestring constant.
fn bytes_con(n: usize) -> String {
    let hex: String = (0..n)
        .map(|i| if i % 2 == 0 { "a5" } else { "5a" })
        .collect();
    format!("(con bytestring #{hex})")
}

/// The integers 0..n (times 24, mod 12,289) as a UPLC list constant.
fn int_list_con(n: usize) -> String {
    let v: Vec<String> = (0..n).map(|i| ((i * 24) % 12289).to_string()).collect();
    format!("(con (list integer) [{}])", v.join(", "))
}

/// A walk over `list` that starts again when it reaches the end:
/// `acc := if null acc then list else (body acc; tail acc)`.
fn walk(list: &str, body: &str) -> String {
    forever(
        &format!(
            "(force [[[(force (builtin ifThenElse)) [(force (builtin nullList)) acc]] (delay {list})] \
             (delay [(lam b [(force (builtin tailList)) acc]) {body}])])"
        ),
        list,
    )
}

/// The builtins the Falcon baseline leans on and the loops above do not
/// reach: the bitwise and conversion builtins (Aiken's `xor_bytearray`,
/// `and_bytearray`, `complement_bytearray`, `rotate_bytearray`,
/// `integer_to_bytearray`, `bytearray_to_integer`, `replicate_byte`,
/// `slice_bytearray`) on a keccak state of 200 bytes and on the 666-byte
/// signature and 897-byte key, the integer division builtins on NTT-sized
/// integers, and list walks over a 512-element list.
fn bitwise_conversion_and_list_loops() -> Vec<(String, String)> {
    let b200 = bytes_con(200);
    let b666 = bytes_con(666);
    let b897 = bytes_con(897);
    let l512 = int_list_con(512);
    let int1600 = format!("(con integer {})", "9".repeat(480));
    // `[(lam b acc) X]`: computes X every step and keeps acc.
    let keep = |x: &str| forever(&format!("[(lam b acc) {x}]"), "(con unit ())");
    let mut v: Vec<(String, String)> = vec![
        (
            "xorByteString of 200 bytes".into(),
            forever(
                &format!("[[[(builtin xorByteString) (con bool False)] acc] {b200}]"),
                &b200,
            ),
        ),
        (
            "andByteString of 200 bytes".into(),
            forever(
                &format!("[[[(builtin andByteString) (con bool False)] acc] {b200}]"),
                &b200,
            ),
        ),
        (
            "orByteString of 200 bytes".into(),
            forever(
                &format!("[[[(builtin orByteString) (con bool False)] acc] {b200}]"),
                &b200,
            ),
        ),
        (
            "complementByteString of 200 bytes".into(),
            forever("[(builtin complementByteString) acc]", &b200),
        ),
        (
            "rotateByteString of 200 bytes by 13".into(),
            forever("[[(builtin rotateByteString) acc] (con integer 13)]", &b200),
        ),
        (
            "rotateByteString of 8 bytes by 1 (a keccak lane)".into(),
            forever("[[(builtin rotateByteString) acc] (con integer 1)]", &bytes_con(8)),
        ),
        (
            "shiftByteString of 200 bytes by 13".into(),
            keep(&format!("[[(builtin shiftByteString) {b200}] (con integer 13)]")),
        ),
        (
            "integerToByteString/byteStringToInteger round trip of 200 bytes".into(),
            forever(
                "[[(builtin byteStringToInteger) (con bool True)] \
                 [[[(builtin integerToByteString) (con bool True)] (con integer 200)] acc]]",
                &int1600,
            ),
        ),
        (
            "integerToByteString of a 14-bit value, width 2".into(),
            keep("[[[(builtin integerToByteString) (con bool True)] (con integer 2)] (con integer 12288)]"),
        ),
        (
            "integerToByteString of a 1,600-bit value, width 0".into(),
            keep(&format!("[[[(builtin integerToByteString) (con bool False)] (con integer 0)] {int1600}]")),
        ),
        (
            "byteStringToInteger of 2 bytes".into(),
            keep("[[(builtin byteStringToInteger) (con bool True)] (con bytestring #3001)]"),
        ),
        (
            "byteStringToInteger of 666 bytes".into(),
            keep(&format!("[[(builtin byteStringToInteger) (con bool True)] {b666}]")),
        ),
        (
            "byteStringToInteger of 897 bytes, little-endian".into(),
            keep(&format!("[[(builtin byteStringToInteger) (con bool False)] {b897}]")),
        ),
        (
            "replicateByte 200".into(),
            keep("[[(builtin replicateByte) (con integer 200)] (con integer 7)]"),
        ),
        (
            "replicateByte 8192".into(),
            keep("[[(builtin replicateByte) (con integer 8192)] (con integer 7)]"),
        ),
        (
            "sliceByteString 2 bytes of 897".into(),
            keep(&format!("[[[(builtin sliceByteString) (con integer 400)] (con integer 2)] {b897}]")),
        ),
        (
            "sliceByteString 625 bytes of 666".into(),
            keep(&format!("[[[(builtin sliceByteString) (con integer 41)] (con integer 625)] {b666}]")),
        ),
        (
            "sliceByteString 1 byte of 200".into(),
            keep(&format!("[[[(builtin sliceByteString) (con integer 13)] (con integer 1)] {b200}]")),
        ),
        (
            "indexByteString of 897 bytes".into(),
            keep(&format!("[[(builtin indexByteString) {b897}] (con integer 500)]")),
        ),
        (
            "consByteString onto 200 bytes".into(),
            keep(&format!("[[(builtin consByteString) (con integer 7)] {b200}]")),
        ),
        (
            "appendByteString of 200 + 200 bytes".into(),
            keep(&format!("[[(builtin appendByteString) {b200}] {b200}]")),
        ),
        (
            "equalsByteString of 200 bytes".into(),
            keep(&format!("[[(builtin equalsByteString) {b200}] {b200}]")),
        ),
        (
            "readBit of 200 bytes".into(),
            keep(&format!("[[(builtin readBit) {b200}] (con integer 1000)]")),
        ),
        (
            "countSetBits of 200 bytes".into(),
            keep(&format!("[(builtin countSetBits) {b200}]")),
        ),
        (
            "keccak_256 of 200 bytes".into(),
            keep(&format!("[(builtin keccak_256) {b200}]")),
        ),
        (
            "sha3_256 of 200 bytes".into(),
            keep(&format!("[(builtin sha3_256) {b200}]")),
        ),
        (
            "headList/tailList walk over 512 integers".into(),
            walk(&l512, "[(force (builtin headList)) acc]"),
        ),
        (
            "tailList of a 512-element list".into(),
            keep(&format!("[(force (builtin tailList)) {l512}]")),
        ),
        (
            "headList of a 512-element list".into(),
            keep(&format!("[(force (builtin headList)) {l512}]")),
        ),
        (
            "unListData of a 512-element Data list".into(),
            keep(&format!(
                "[(builtin unListData) (con data (List [{}]))]",
                (0..512).map(|i| format!("I {i}")).collect::<Vec<_>>().join(", ")
            )),
        ),
        (
            "NTT step: (acc * 7 + 3) mod 12289".into(),
            forever(
                "[[(builtin modInteger) [[(builtin addInteger) [[(builtin multiplyInteger) acc] \
                 (con integer 7)]] (con integer 3)]] (con integer 12289)]",
                "(con integer 1)",
            ),
        ),
    ];
    // The machine copies its environment (`Rc::make_mut` on a shared `Rc<Vec<Value>>`) on every
    // application inside a closure, which the cost model charges as one step whatever the
    // environment's depth: omega under k enclosing bindings. An Aiken program's definitions are
    // such bindings. (3,000 overflows the test thread's stack in the parser.)
    for k in [30, 100, 300, 1000] {
        let mut src = "[(lam x [x x]) (lam x [x x])]".to_string();
        for i in 0..k {
            src = format!("[(lam v{i} {src}) (con unit ())]");
        }
        v.push((
            format!("omega under {k} enclosing bindings"),
            format!("(program 1.1.0 {src})"),
        ));
    }
    for op in ["quotientInteger", "remainderInteger", "modInteger"] {
        v.push((
            format!("{op} of NTT-sized integers"),
            keep(&format!(
                "[[(builtin {op}) (con integer 150994944)] (con integer 12289)]"
            )),
        ));
        v.push((
            format!("{op} of a 1,600-bit integer by 12289"),
            keep(&format!("[[(builtin {op}) {int1600}] (con integer 12289)]")),
        ));
    }
    v
}

/// The baseline, case by case, on the verify cases of seed 1 and the
/// workloads of seeds 1 and 1000: CPU seconds and units per case, the
/// largest units, the valid cases' mean time scaled to the memory cap, and
/// the largest of any one case's time scaled to the cap by the resource it
/// would exhaust first (cases using under 1% of the cap are left out: a
/// fixed 2 ms of start-up would dominate them). The numbers are in the
/// comment on `iface::TIME_LIMITS`.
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
        let mut worst = (0.0f64, 0usize, "");
        for (i, case) in cases.iter().enumerate() {
            let (started, cpu0) = (Instant::now(), cpu_secs());
            let e = evaluate_cases(&base, None, std::slice::from_ref(&case.args), &c, cap)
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
            let scale = (cap.mem as f64 / e.used.mem.max(1) as f64)
                .min(cap.cpu as f64 / e.used.cpu.max(1) as f64);
            if scale <= 100.0 && cpu * scale > worst.0 {
                worst = (cpu * scale, i, case.class);
            }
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
        eprintln!(
            "{set}: the largest per-case time scaled to the cap: {:.2} s (case {}, {})",
            worst.0, worst.1, worst.2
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

// What the limits are sized for: the baseline on a runner, with a margin, inside `cb`'s limit on a
// run and the Submission score job. Not a bound on every correct program at the cap: the budget does
// not bound real time (the loops above, and the comment on `iface::TIME_LIMITS`).

/// `cb` stops any verify or score run after this long (counted as infra).
const CB_RUN_LIMIT_S: f64 = 3_600.0;
/// The Submission score job's timeout (`.github/workflows/submission.yml`, `timeout-minutes: 45`),
/// which also holds the build; verify and bench together get at most 85% of it.
const SUBMISSION_JOB_S: f64 = 2_700.0;
const JOB_SHARE: f64 = 0.85;
/// A 2-vCPU GitHub runner, taken as this many times slower than the maker's Mac.
const RUNNER_SLOWDOWN: f64 = 2.0;
/// The baseline on a runner uses at most this share of each total.
const BASELINE_SHARE: f64 = 0.40;

// The baseline, in CPU seconds (user + sys) on the maker's Mac (Apple Silicon, release build):
/// `CB_SEED=1 ./verifier/run` under `/usr/bin/time -l`: 178.07 user + 0.72 sys, the 99 cases built
/// and evaluated (the evaluations alone: 146 s, `measure_the_baseline`), at a load average near 20.
/// With the 101 cases of the current set, the release build of `verify` with CB_SEED=1 took 152.22 user
/// + 0.31 sys at a load average near 5; the larger figure is kept.
const BASELINE_VERIFY_CPU_S: f64 = 178.8;
/// One bench workload phase, 32 cases: the larger of the two `measure_the_baseline` runs on the
/// workload of seed 1000 (65.7 s and 65.0 s; seed 1: 65.2 s and 64.9 s).
const BASELINE_BENCH_PHASE_CPU_S: f64 = 65.7;
/// The wrapper phase, 4 wrapped cases: `falcon_wrapper::baseline_in_wrapper`'s 8 wrapped evaluations
/// took 24.4 s of wall time under load, 3.05 s each (a bound on their CPU time).
const BASELINE_WRAPPER_PHASE_CPU_S: f64 = 4.0 * 3.05;
/// The baseline's slowest single case at its true cost: 2.35 s (`mutation`, verify seed 1;
/// `length.len=4096` 2.26 s and 2.27 s), `measure_the_baseline`.
const BASELINE_SLOWEST_CASE_CPU_S: f64 = 2.35;

/// The limits fit inside `cb`'s limit and the Submission score job, leave the baseline on a runner a
/// margin in every run and phase, and give its slowest case at least three times its runner time.
#[test]
fn the_limits_fit_the_job_and_cover_the_baseline() {
    use harness::iface::{self, CLASSES, WORKLOAD_CASES, WRAPPER_CASES};
    let cases: usize = CLASSES.iter().map(|(_, n)| n).sum();
    assert_eq!(cases, 101);
    let total = |n: usize| iface::TIME_LIMITS.for_cases(n).total.as_secs_f64();
    let case = iface::TIME_LIMITS.for_cases(cases).case.as_secs_f64();
    // `verify`'s one run; `bench/run`'s three phases, each with its own total: the reference's
    // workload, the candidate's workload, then the wrapper's cases.
    let verify = total(cases);
    let bench_phases = [
        (
            "the reference's workload",
            total(WORKLOAD_CASES),
            BASELINE_BENCH_PHASE_CPU_S,
        ),
        (
            "the candidate's workload",
            total(WORKLOAD_CASES),
            BASELINE_BENCH_PHASE_CPU_S,
        ),
        (
            "the wrapper's cases",
            total(WRAPPER_CASES),
            BASELINE_WRAPPER_PHASE_CPU_S,
        ),
    ];
    let bench: f64 = bench_phases.iter().map(|(_, t, _)| t).sum();
    // (a) Inside `cb`'s limit on a run, and verify plus bench inside 85% of the job.
    assert!(verify <= CB_RUN_LIMIT_S, "verify's total {verify} s");
    assert!(bench <= CB_RUN_LIMIT_S, "bench's totals {bench} s");
    assert!(
        verify + bench <= JOB_SHARE * SUBMISSION_JOB_S,
        "verify {verify} s + bench {bench} s > {} s",
        JOB_SHARE * SUBMISSION_JOB_S
    );
    // (b) The baseline on a runner uses at most 40% of each total.
    for (what, limit, cpu) in
        std::iter::once(("verify", verify, BASELINE_VERIFY_CPU_S)).chain(bench_phases)
    {
        let used = RUNNER_SLOWDOWN * cpu;
        assert!(
            used <= BASELINE_SHARE * limit,
            "{what}: the baseline takes about {used} s on a runner, {:.0}% of {limit} s",
            100.0 * used / limit
        );
    }
    // (c) A case's limit is at least 3 x the baseline's slowest case on a runner.
    let slowest = RUNNER_SLOWDOWN * BASELINE_SLOWEST_CASE_CPU_S;
    assert!(
        3.0 * slowest <= case,
        "a case's limit {case} s, the slowest case {slowest} s"
    );
}
