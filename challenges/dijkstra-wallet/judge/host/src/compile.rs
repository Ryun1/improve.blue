//! From an entry's source to its module: `rustc` runs on text that anyone may
//! have sent.
//!
//! No cargo: `rustc` is called three times, with a command line that the entry
//! cannot add to, so there are no build scripts, no procedural macros, no
//! dependencies and no configuration files. It sees a directory made for it,
//! an environment with nothing in it, and limits of time and memory. It works
//! with paths relative to that directory, so that where a build runs does not end
//! up in the module.
//!
//! As with [`crate::source`], this keeps builds honest and repeatable. Whatever
//! comes out is still run as if it had been written by an attacker.

use crate::entry::{Entry, Limits};
use crate::source::Files;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// The compiler of `judge/rust-toolchain.toml`.
pub const RUSTC: &str = "1.97.1";
const TARGET: &str = "wasm32-unknown-unknown";

/// What a program that is started may use.
#[derive(Clone, Copy, Debug)]
pub struct Budget {
    /// Processor time. Generous, since a slow machine must not refuse an entry;
    /// and nothing is at stake in a build, which knows no seed.
    pub time: Duration,
    /// Bytes that it can write to, not what it reserves. Only Linux enforces it.
    pub memory: u64,
}

/// For each call of rustc. An ordinary entry takes a few seconds.
pub const COMPILE: Budget = Budget {
    time: Duration::from_secs(240),
    memory: 4 << 30,
};
/// For loading the module, which takes an ordinary one well under a second.
/// `verify` and `bench` load it again: this is why they can count on that being
/// quick.
pub const CHECK: Budget = Budget {
    time: Duration::from_secs(60),
    memory: 3 << 30,
};
const FILE_SIZE: u64 = 256 << 20;

#[derive(Debug)]
pub enum Error {
    /// The entry does not compile, or what it compiles to is refused.
    Entry(String),
    /// Something is missing on this machine.
    Judge(String),
}

/// Where the frozen sources are, and what rustc may use.
pub struct Kit<'a> {
    /// `judge/wallet/src`
    pub wallet: &'a Path,
    /// `judge/shim/src`
    pub shim: &'a Path,
    /// [`COMPILE`], but for tests.
    pub budget: Budget,
}

/// Compiles checked source in `dir`, an empty directory. The same files give the
/// same bytes.
pub fn compile(files: &Files, kit: &Kit, dir: &Path) -> Result<Vec<u8>, Error> {
    let judge = |what: &str| {
        let what = what.to_string();
        move |e: std::io::Error| Error::Judge(format!("{what}: {e}"))
    };
    for (path, text) in files {
        let to = dir.join("entry/src").join(path);
        fs::create_dir_all(to.parent().unwrap()).map_err(judge("the build directory"))?;
        fs::write(to, text).map_err(judge("the build directory"))?;
    }
    for (name, from) in [("wallet", kit.wallet), ("shim", kit.shim)] {
        let to = dir.join(name).join("src");
        fs::create_dir_all(&to).map_err(judge("the build directory"))?;
        for file in fs::read_dir(from).map_err(judge("the judge's sources"))? {
            let file = file.map_err(judge("the judge's sources"))?;
            fs::copy(file.path(), to.join(file.file_name()))
                .map_err(judge("the judge's sources"))?;
        }
    }

    let rustc = find_rustc()?;
    let run = |krate: &str, more: &[&str]| {
        let mut c = Command::new(&rustc);
        c.current_dir(dir)
            .arg(format!("{krate}/src/lib.rs"))
            .args(["--crate-name", krate, "--edition=2021", "--target", TARGET])
            .args(["-Copt-level=3", "-Ccodegen-units=1", "-Cpanic=abort"])
            .args(["-Cmetadata=dijkstra-wallet", "--emit=link,dep-info"])
            .args(["--out-dir", ".", "-Ldependency=.", "--color=never"])
            .args(more);
        // rustc writes a report of its own crashes unless told not to.
        limited(&mut c, dir, kit.budget, &[("RUSTC_ICE", "0")])
    };
    let library = "--crate-type=rlib";
    let wallet = "--extern=wallet=libwallet.rlib";
    let ours = |what: &str, end: std::io::Result<End>| match end {
        Ok(End { ok: true, .. }) => Ok(()),
        Ok(end) => Err(Error::Judge(end.failure(what))),
        Err(e) => Err(Error::Judge(format!("{what}: {e}"))),
    };
    ours("cannot compile judge/wallet", run("wallet", &[library]))?;

    // `unsafe` is not needed to choose UTxOs. Forbidding it also covers
    // `#[no_mangle]` and its kin, but not in what a macro of `wallet` makes: an
    // entry that calls `wallet::entry!` compiles here, and does not link below.
    let entry =
        run("entry", &[library, wallet, "-Awarnings", "-Funsafe-code"]).map_err(judge("rustc"))?;
    if !entry.ok {
        // rustc quotes the lines that it complains about.
        if quotes_other_files(&entry.stderr) {
            return Err(Error::Entry(OUTSIDE.into()));
        }
        return Err(Error::Entry(entry.failure("the entry does not compile")));
    }
    let used = fs::read_to_string(dir.join("entry.d")).map_err(judge("rustc's list of files"))?;
    check_used(&used, files).map_err(Error::Entry)?;

    // Optimising across crates happens here, so this too is work on the entry's
    // code, and may fail because of it.
    let shim = run(
        "shim",
        &[
            "--crate-type=cdylib",
            wallet,
            "--extern=entry=libentry.rlib",
            "-Clto=fat",
            "-Cstrip=symbols",
        ],
    )
    .map_err(judge("rustc"))?;
    if !shim.ok {
        return Err(Error::Entry(shim.failure(
            "the entry does not become a module (does lib.rs have `pub use .. as Entry;`?)",
        )));
    }
    fs::read(dir.join("shim.wasm")).map_err(judge("the module"))
}

/// Loads the module as the judge will, but in a process of its own (`program
/// --check FILE`), with limits: a small module can be made that takes a compiler
/// minutes or gigabytes. What passes here is compiled again by `verify` and
/// `bench`, without a limit that a slower machine could run into.
pub fn check_module(program: &Path, wasm: &Path, budget: Budget) -> Result<(), Error> {
    let mut c = Command::new(program);
    c.arg("--check").arg(wasm);
    let dir = wasm.parent().unwrap_or(Path::new("."));
    let end =
        limited(&mut c, dir, budget, &[]).map_err(|e| Error::Judge(format!("cbuild: {e}")))?;
    match end.ok {
        true => Ok(()),
        false => Err(Error::Entry(end.failure("the module is refused"))),
    }
}

/// The other side of [`check_module`].
pub fn check_module_here(wasm: &Path) -> Result<(), String> {
    let bytes = fs::read(wasm).map_err(|e| e.to_string())?;
    Entry::load(&bytes, &Limits::SCORED).map_err(|e| e.0)?;
    Ok(())
}

const OUTSIDE: &str = "the entry reads a file outside its src/ at build time";

/// Whether rustc's messages point into a file that is neither the entry's nor
/// the interface's. An attribute that a macro makes can get `#[path]` past
/// [`crate::source`], and the messages would show what is in that file.
fn quotes_other_files(stderr: &str) -> bool {
    let places = stderr.lines().filter_map(|l| {
        let l = l.trim_start();
        l.strip_prefix("--> ").or(l.strip_prefix("::: "))
    });
    let known = |p: &str| {
        let ours = p.starts_with("entry/src/") || p.starts_with("wallet/src/");
        (ours && !p.contains("..")) || p.starts_with("/rustc/")
    };
    places.into_iter().any(|p| !known(p))
}

/// Reads the dependency file that rustc wrote: every file that went into the
/// crate, and every environment variable that was asked for.
fn check_used(dep_info: &str, files: &Files) -> Result<(), String> {
    for line in dep_info.lines() {
        if line.starts_with("# env-dep:") {
            return Err("the entry reads an environment variable at build time".into());
        }
        // Each file has a line of its own, `name:`, besides the targets' lines.
        let Some(name) = line.strip_suffix(':') else {
            continue;
        };
        let known = Path::new(name)
            .strip_prefix("entry/src")
            .is_ok_and(|p| files.iter().any(|(f, _)| f == p));
        if !known {
            return Err(OUTSIDE.into());
        }
    }
    Ok(())
}

/// The path of the pinned compiler itself, not of rustup's stand-in for it, which
/// would look at the environment and the directory it is called in.
fn find_rustc() -> Result<PathBuf, Error> {
    let ask = |program: &Path, args: &[&str]| {
        let out = Command::new(program)
            .args(args)
            .env("RUSTUP_TOOLCHAIN", RUSTC)
            .stderr(Stdio::null())
            .output();
        let out = out.ok().filter(|o| o.status.success())?;
        Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
    };
    let missing = || Error::Judge(format!("no rustc {RUSTC} with the target {TARGET}"));
    let sysroot = ask(Path::new("rustc"), &["--print=sysroot"]).ok_or_else(missing)?;
    let rustc = Path::new(&sysroot).join("bin/rustc");
    let version = ask(&rustc, &["--version"]).ok_or_else(missing)?;
    let library = Path::new(&sysroot).join("lib/rustlib").join(TARGET);
    if version.split(' ').nth(1) != Some(RUSTC) || !library.is_dir() {
        return Err(missing());
    }
    Ok(rustc)
}

/// How a program ended.
struct End {
    ok: bool,
    how: String,
    /// The end of what it said.
    stderr: String,
}

impl End {
    /// What it said, and then in one line what went wrong: `cb` shows the last
    /// lines.
    fn failure(&self, what: &str) -> String {
        let said = &self.stderr;
        let error = said.lines().find(|l| l.starts_with("error"));
        let why = error.or(said.lines().last()).unwrap_or("");
        format!("{said}\n{what}: {}: {why}", self.how)
    }
}

/// Runs a program with an empty environment and limits, and kills it with all
/// that it started if it takes too long.
fn limited(
    c: &mut Command,
    dir: &Path,
    budget: Budget,
    env: &[(&str, &str)],
) -> std::io::Result<End> {
    c.env_clear()
        .env("TMPDIR", dir)
        .envs(env.iter().copied())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        c.process_group(0);
        // SAFETY: the closure only calls setrlimit, which may be called between
        // fork and exec.
        unsafe {
            c.pre_exec(move || {
                set_limit(libc::RLIMIT_CPU, budget.time.as_secs())?;
                set_limit(libc::RLIMIT_FSIZE, FILE_SIZE)?;
                set_limit(libc::RLIMIT_CORE, 0)?;
                #[cfg(target_os = "linux")]
                set_limit(libc::RLIMIT_DATA, budget.memory)?;
                Ok(())
            });
        }
    }
    let mut child = c.spawn()?;
    let mut pipe = child.stderr.take().expect("piped");
    // Read all of it, or the program would wait for us; keep the start.
    let reader = std::thread::spawn(move || {
        let mut kept = Vec::new();
        let _ = pipe.by_ref().take(64 << 10).read_to_end(&mut kept);
        let _ = std::io::copy(&mut pipe, &mut std::io::sink());
        kept
    });
    // Twice the limit of processor time: only a program that waits gets here.
    let end = Instant::now() + 2 * budget.time;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break Some(status);
        }
        if Instant::now() > end {
            break None;
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    #[cfg(unix)]
    // SAFETY: a signal to the process group made above.
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    child.wait()?;
    let stderr = String::from_utf8_lossy(&reader.join().unwrap_or_default()).into_owned();
    Ok(End {
        ok: status.is_some_and(|s| s.success()),
        how: how(status, budget.time),
        stderr: stderr.chars().take(4000).collect::<String>().trim().into(),
    })
}

#[cfg(unix)]
fn set_limit(what: LimitName, value: u64) -> std::io::Result<()> {
    let limit = libc::rlimit {
        rlim_cur: value,
        rlim_max: value,
    };
    // SAFETY: a valid struct, only read.
    match unsafe { libc::setrlimit(what, &limit) } {
        0 => Ok(()),
        _ => Err(std::io::Error::last_os_error()),
    }
}

#[cfg(all(target_os = "linux", target_env = "gnu"))]
type LimitName = libc::__rlimit_resource_t;
#[cfg(all(unix, not(all(target_os = "linux", target_env = "gnu"))))]
type LimitName = libc::c_int;

fn how(status: Option<std::process::ExitStatus>, time: Duration) -> String {
    let Some(status) = status else {
        return format!("not finished after {} s", 2 * time.as_secs());
    };
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        match status.signal() {
            Some(libc::SIGXCPU) | Some(libc::SIGKILL) => {
                return format!("over {} s of processor time", time.as_secs())
            }
            Some(signal) => return format!("ended by signal {signal} (out of memory?)"),
            None => {}
        }
    }
    status.to_string()
}

/// A directory for one build, removed when dropped.
pub struct Scratch(PathBuf);

impl Scratch {
    pub fn new() -> std::io::Result<Scratch> {
        static COUNT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = COUNT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let time = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |t| t.as_nanos());
        let name = format!("dijkstra-wallet-{}-{time}-{n}", std::process::id());
        let dir = std::env::temp_dir().join(name);
        // Not `create_dir_all`: a directory that is there already is not ours.
        fs::create_dir(&dir)?;
        Ok(Scratch(dir.canonicalize()?))
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
