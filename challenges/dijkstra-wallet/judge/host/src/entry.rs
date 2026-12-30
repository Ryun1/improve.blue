//! Runs an entry: a WebAssembly module that nobody has reason to trust.
//!
//! This sandbox is what the score relies on. The module has no imports, so all
//! it can do is compute on its own memory and answer. Every wallet gets a new
//! instance, a budget of instructions and a limit of memory.
//!
//! **What an instruction is.** wasmtime's fuel, with the prices in
//! [`operator_costs`]: one for each WebAssembly instruction that runs, except
//! `block`, `loop`, `end`, `else`, `return`, `nop` and `drop`, which are free; ten
//! for a division, a remainder or a square root; one for each function entered;
//! one for each byte that `memory.copy` and `memory.fill` move, since one of them
//! can touch the whole memory. It is counted on the WebAssembly, not on the
//! machine code, so it is the same on every machine. One budget covers everything
//! that the judge calls in a wallet: `start`, and `buffer` and `pay` for each
//! payment, so also reading the question. Making the instance is free.
//!
//! **No clock.** Nothing here looks at the time. An entry that is slow for its
//! instruction count is slow, and its result does not change.

use std::fmt;
use std::panic::{catch_unwind, AssertUnwindSafe};
use wallet::{wire, Output, Settings, Tx, View};
use wasmparser::{Parser, Payload, WasmFeatures};
use wasmtime::{
    Config, Engine, ExternType, InstancePre, Linker, Memory, Module, OperatorCost, OptLevel,
    ResourceLimiter, Store, Trap, TypedFunc, WasmBacktraceDetails,
};

/// What an entry may use. [`Limits::SCORED`] in every run of the judge.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// Instructions for one wallet.
    pub instructions: u64,
    /// Bytes of linear memory.
    pub memory: usize,
    /// Entries of the module's function table.
    pub table: usize,
    /// Bytes of machine stack. This is the one limit that depends on the
    /// machine: a call takes a little more or less stack on x86_64 than on arm64.
    /// It is far above what a strategy needs, and Rust keeps arrays in a stack of
    /// its own in linear memory (1 MiB), whose end is the same everywhere. So an
    /// endless recursion fails on every machine, and only one that stops
    /// just short of the limit could tell them apart.
    pub stack: usize,
    /// Bytes of reply. A transaction is at most 16,384 bytes, and a token takes at
    /// least 3 of them for at most 69 here: no valid reply comes near.
    pub reply: usize,
    /// Bytes of WebAssembly.
    pub module: usize,
    /// Bytes of one function, and its local variables. The time and memory of
    /// compiling grow with their product (measured: 128 KiB of loops over 1,000
    /// variables take some seconds and a gigabyte), and the largest function of an
    /// ordinary entry has 20 KiB and 50. `cbuild` limits the whole as well.
    pub function: usize,
    pub locals: u32,
    pub functions: u32,
}

impl Limits {
    pub const SCORED: Limits = Limits {
        instructions: 1_000_000_000,
        memory: 256 << 20,
        table: 10_000,
        stack: 16 << 20,
        reply: 1 << 20,
        module: 4 << 20,
        function: 128 << 10,
        locals: 1_000,
        functions: 20_000,
    };
}

/// Stack of a thread that plays wallets: the entry's, and room for the judge's.
pub const THREAD_STACK: usize = Limits::SCORED.stack + (8 << 20);

/// Why a module is not an entry.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Refused(pub String);

impl fmt::Display for Refused {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// Why a wallet was not played to its end.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Stop {
    /// The entry's doing. It is rejected.
    Rejected(Rejected),
    /// The judge's or its machine's doing: an infrastructure failure.
    Judge(String),
}

/// The reason is one of the judge's own sentences: nothing that the entry wrote
/// is in it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rejected {
    /// Class and number, such as "medium 17".
    pub wallet: String,
    /// The payment, from 0, as in transcripts. `None` before the first one.
    pub payment: Option<usize>,
    pub reason: String,
}

impl fmt::Display for Rejected {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        write!(f, "wallet {}, ", self.wallet)?;
        match self.payment {
            None => write!(f, "before the first payment: {}", self.reason),
            Some(n) => write!(f, "payment {n}: {}", self.reason),
        }
    }
}

impl fmt::Display for Stop {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Stop::Rejected(r) => r.fmt(f),
            Stop::Judge(e) => f.write_str(e),
        }
    }
}

/// What a wallet took.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Used {
    pub instructions: u64,
    pub memory: usize,
}

/// One wallet's game, as the host sees it: questions out, replies in. The real
/// one is [`wallet_core::Game`].
pub trait Game {
    type Costs;
    fn next(&mut self) -> Option<(View, Vec<Output>)>;
    /// An invalid transaction is an `Err` with the rule it breaks.
    fn reply(&mut self, tx: Option<Tx>) -> Result<(), String>;
    fn finish(self) -> Self::Costs;
}

/// A compiled module, ready to play any number of wallets on any threads.
pub struct Entry {
    engine: Engine,
    module: InstancePre<Host>,
    limits: Limits,
}

impl Entry {
    /// Checks and compiles a module. The result depends on its bytes alone.
    pub fn load(wasm: &[u8], limits: &Limits) -> Result<Entry, Refused> {
        check_shape(wasm, limits)?;
        let engine = Engine::new(&config(limits)).expect("the judge's own configuration");
        // Validation is part of `new`. wasmtime should not panic on any bytes;
        // if it does, it is these bytes that did it.
        let module = catch_unwind(AssertUnwindSafe(|| Module::new(&engine, wasm)))
            .map_err(|_| Refused("the module does not compile".into()))?
            .map_err(|e| Refused(format!("not a valid module: {}", e.root_cause())))?;
        check_exports(&module)?;
        let module = Linker::new(&engine)
            .instantiate_pre(&module)
            .map_err(|_| Refused("the module has imports".into()))?;
        let entry = Entry {
            engine,
            module,
            limits: *limits,
        };
        // A module that cannot even start (its memory is too large, its data do
        // not fit) is refused here, so that a failure to start later is the machine's.
        match Running::new(&entry) {
            Ok(_) => Ok(entry),
            Err(e) => Err(Refused(format!("the module does not start: {}", e.0))),
        }
    }

    /// Plays one wallet, from nothing: a new instance and the whole budget. The
    /// thread needs [`THREAD_STACK`]; [`crate::run::play_all`] sees to that.
    pub fn play<G: Game>(
        &self,
        wallet: &str,
        settings: &Settings,
        mut game: G,
    ) -> Result<(G::Costs, Used), Stop> {
        let mut run = Running::new(self).map_err(|e| {
            Stop::Judge(format!("wallet {wallet}: cannot make an instance: {}", e.0))
        })?;
        let mut payment = None;
        let result = (|| {
            run.start(settings)?;
            while let Some((view, outputs)) = game.next() {
                payment = Some(payment.map_or(0, |n: usize| n + 1));
                let tx = run.pay(&view, &outputs)?;
                game.reply(tx)
                    .map_err(|rule| Failed(format!("invalid transaction: {rule}")))?;
            }
            Ok(())
        })();
        if run.machine_failed() {
            return Err(Stop::Judge(format!(
                "wallet {wallet}: the machine ran out of memory"
            )));
        }
        match result {
            Ok(()) => Ok((game.finish(), run.used())),
            Err(Failed(reason)) => Err(Stop::Rejected(Rejected {
                wallet: wallet.into(),
                payment,
                reason,
            })),
        }
    }
}

/// The price of each instruction: 1, but more for the few that take far longer
/// than the others, so that the budget bounds the time as well as it can. What it
/// cannot price is a load that misses the cache: see [`crate::report::deadline`].
fn operator_costs() -> OperatorCost {
    const DIVISION: u8 = 10;
    // These call into the judge's process. rustc's output has few of them.
    const CALL: u8 = 10;
    const GROW: u8 = 255;
    OperatorCost {
        I32DivS: DIVISION,
        I32DivU: DIVISION,
        I32RemS: DIVISION,
        I32RemU: DIVISION,
        I64DivS: DIVISION,
        I64DivU: DIVISION,
        I64RemS: DIVISION,
        I64RemU: DIVISION,
        F32Div: DIVISION,
        F64Div: DIVISION,
        F32Sqrt: DIVISION,
        F64Sqrt: DIVISION,
        MemoryCopy: CALL,
        MemoryFill: CALL,
        MemoryInit: CALL,
        TableCopy: CALL,
        TableFill: CALL,
        TableInit: CALL,
        MemoryGrow: GROW,
        TableGrow: GROW,
        ..OperatorCost::new()
    }
}

fn config(limits: &Limits) -> Config {
    let mut c = Config::new();
    c.consume_fuel(true)
        .operator_cost(operator_costs())
        .max_wasm_stack(limits.stack)
        // Not used, but it may not be the smaller one.
        .async_stack_size(limits.stack)
        // Every NaN has the same bits, whatever the processor makes of it.
        .cranelift_nan_canonicalization(true)
        // Only what rustc's output needs: no SIMD, no threads, no exceptions.
        .wasm_features(WasmFeatures::all(), false)
        .wasm_features(FEATURES, true)
        // Copy the module's data into each instance rather than map them: with
        // mapping, making an instance costs fuel on macOS and none on Linux.
        .memory_init_cow(false)
        .cranelift_opt_level(OptLevel::Speed)
        .wasm_backtrace_max_frames(None)
        .wasm_backtrace_details(WasmBacktraceDetails::Disable);
    // Naming the target stops wasmtime from asking the processor what it can
    // do: the machine code, and so the stack a call takes, is then the same on
    // every x86_64 and on every arm64 machine.
    if let Some(target) = TARGET {
        c.target(target).expect("a target that this is built for");
    }
    c
}

/// The WebAssembly that modules may use.
const FEATURES: WasmFeatures = WasmFeatures::FLOATS
    .union(WasmFeatures::MUTABLE_GLOBAL)
    .union(WasmFeatures::SIGN_EXTENSION)
    .union(WasmFeatures::SATURATING_FLOAT_TO_INT)
    .union(WasmFeatures::MULTI_VALUE)
    .union(WasmFeatures::BULK_MEMORY)
    .union(WasmFeatures::REFERENCE_TYPES);

const TARGET: Option<&str> = if cfg!(all(target_arch = "x86_64", target_os = "linux")) {
    Some("x86_64-unknown-linux-gnu")
} else if cfg!(all(target_arch = "aarch64", target_os = "linux")) {
    Some("aarch64-unknown-linux-gnu")
} else if cfg!(all(target_arch = "x86_64", target_os = "macos")) {
    Some("x86_64-apple-darwin")
} else if cfg!(all(target_arch = "aarch64", target_os = "macos")) {
    Some("aarch64-apple-darwin")
} else {
    None
};

/// What can be told from the module without compiling it.
fn check_shape(wasm: &[u8], limits: &Limits) -> Result<(), Refused> {
    let refuse = |why: String| Err(Refused(why));
    if wasm.len() > limits.module {
        return refuse(format!(
            "the module has {} bytes, the most is {}",
            wasm.len(),
            limits.module
        ));
    }
    let invalid = |_| Refused("not a WebAssembly module".into());
    for part in Parser::new(0).parse_all(wasm) {
        match part.map_err(invalid)? {
            Payload::Version { encoding, .. } if encoding != wasmparser::Encoding::Module => {
                return refuse("not a WebAssembly module".into());
            }
            Payload::ImportSection(s) if s.count() > 0 => {
                return refuse("the module has imports: an entry can call nothing outside".into());
            }
            Payload::StartSection { .. } => {
                return refuse("the module has a start function".into());
            }
            Payload::CodeSectionStart { count, .. } if count > limits.functions => {
                return refuse(format!(
                    "the module has {count} functions, the most is {}",
                    limits.functions
                ));
            }
            Payload::CodeSectionEntry(body) => {
                let bytes = body.range().len();
                if bytes > limits.function {
                    return refuse(format!(
                        "a function has {bytes} bytes of code, the most is {}",
                        limits.function
                    ));
                }
                let mut locals = 0u64;
                for l in body.get_locals_reader().map_err(invalid)? {
                    locals += u64::from(l.map_err(invalid)?.0);
                }
                if locals > u64::from(limits.locals) {
                    return refuse(format!(
                        "a function has {locals} local variables, the most is {}",
                        limits.locals
                    ));
                }
            }
            _ => {}
        }
    }
    Ok(())
}

/// The module must export what the judge calls, with the types it expects.
fn check_exports(module: &Module) -> Result<(), Refused> {
    for (name, params, results) in [
        ("buffer", "i32", "i32"),
        ("start", "i32", ""),
        ("pay", "i32", "i64"),
    ] {
        let Some(ExternType::Func(f)) = module.get_export(name) else {
            return Err(Refused(format!("the module does not export `{name}`")));
        };
        let list = |types: Vec<String>| types.join(" ");
        if list(f.params().map(|t| t.to_string()).collect()) != params
            || list(f.results().map(|t| t.to_string()).collect()) != results
        {
            return Err(Refused(format!("`{name}` has the wrong type")));
        }
    }
    match module.get_export("memory") {
        Some(ExternType::Memory(_)) => Ok(()),
        _ => Err(Refused("the module does not export `memory`".into())),
    }
}

/// What the entry did wrong, in the judge's words.
struct Failed(String);

fn failed<T>(why: &str) -> Result<T, Failed> {
    Err(Failed(why.into()))
}

/// The store's data: the memory limits, and what became of them.
struct Host {
    memory: usize,
    table: usize,
    /// The entry asked for more memory than it may have. It is told no, as on
    /// any machine that is full; a Rust program then usually gives up.
    memory_refused: bool,
    /// The largest size that was allowed.
    granted: usize,
}

impl ResourceLimiter for Host {
    fn memory_growing(
        &mut self,
        _current: usize,
        desired: usize,
        maximum: Option<usize>,
    ) -> wasmtime::Result<bool> {
        let ok = desired <= self.memory.min(maximum.unwrap_or(usize::MAX));
        if ok {
            self.granted = desired;
        } else {
            self.memory_refused = true;
        }
        Ok(ok)
    }

    /// Either the machine had no memory to give, or the entry asked for more than
    /// a memory can address, which [`Host::memory_growing`] is not asked about.
    /// Both stop the wallet; [`Running::machine_failed`] tells them apart, so that
    /// an entry cannot pass its own doing off as the machine's.
    fn memory_grow_failed(&mut self, error: wasmtime::Error) -> wasmtime::Result<()> {
        self.memory_refused = true;
        Err(error)
    }

    fn table_growing(
        &mut self,
        _current: usize,
        desired: usize,
        maximum: Option<usize>,
    ) -> wasmtime::Result<bool> {
        Ok(desired <= self.table.min(maximum.unwrap_or(usize::MAX)))
    }

    fn instances(&self) -> usize {
        1
    }
    fn memories(&self) -> usize {
        1
    }
    fn tables(&self) -> usize {
        // rustc's output has one.
        4
    }
}

/// One instance, playing one wallet.
struct Running {
    store: Store<Host>,
    limits: Limits,
    memory: Memory,
    buffer: TypedFunc<u32, u32>,
    start: TypedFunc<u32, ()>,
    pay: TypedFunc<u32, u64>,
}

impl Running {
    fn new(entry: &Entry) -> Result<Running, Failed> {
        let limits = entry.limits;
        let mut store = Store::new(
            &entry.engine,
            Host {
                memory: limits.memory,
                table: limits.table,
                memory_refused: false,
                granted: 0,
            },
        );
        store.limiter(|host| host);
        // Copying the module's data costs fuel. It is paid from this, and the
        // wallet starts with the whole budget.
        let fuel = |store: &mut Store<Host>, n| store.set_fuel(n).expect("fuel is on");
        fuel(&mut store, u64::MAX);
        let instance = entry
            .module
            .instantiate(&mut store)
            .map_err(|e| describe(&e, &limits, store.data()))?;
        fuel(&mut store, limits.instructions);
        let missing = |_| Failed("an export is missing".into());
        Ok(Running {
            memory: instance
                .get_memory(&mut store, "memory")
                .ok_or(Failed("an export is missing".into()))?,
            buffer: instance
                .get_typed_func(&mut store, "buffer")
                .map_err(missing)?,
            start: instance
                .get_typed_func(&mut store, "start")
                .map_err(missing)?,
            pay: instance
                .get_typed_func(&mut store, "pay")
                .map_err(missing)?,
            store,
            limits,
        })
    }

    fn start(&mut self, settings: &Settings) -> Result<(), Failed> {
        let len = self.send(&wire::encode_settings(settings))?;
        let r = self.start.call(&mut self.store, len);
        r.map_err(|e| describe(&e, &self.limits, self.store.data()))
    }

    fn pay(&mut self, view: &View, payment: &[Output]) -> Result<Option<Tx>, Failed> {
        let len = self.send(&wire::encode_question(view, payment))?;
        let r = self.pay.call(&mut self.store, len);
        let reply = r.map_err(|e| describe(&e, &self.limits, self.store.data()))?;
        // Both halves are the entry's word: nothing is taken on trust.
        let (at, len) = ((reply >> 32) as usize, reply as u32 as usize);
        if len > self.limits.reply {
            return failed("the reply is too long");
        }
        let Some(bytes) = self.memory.data(&self.store).get(at..at + len) else {
            return failed("the reply is outside the module's memory");
        };
        match wire::decode_reply(bytes) {
            Some(tx) => Ok(tx),
            None => failed("malformed reply"),
        }
    }

    /// Puts a message where the module wants it.
    fn send(&mut self, message: &[u8]) -> Result<u32, Failed> {
        let len = message.len() as u32;
        let r = self.buffer.call(&mut self.store, len);
        let at = r.map_err(|e| describe(&e, &self.limits, self.store.data()))? as usize;
        match self
            .memory
            .data_mut(&mut self.store)
            .get_mut(at..at + message.len())
        {
            Some(room) => room.copy_from_slice(message),
            None => return failed("`buffer` answered with an address outside the module's memory"),
        }
        Ok(len)
    }

    /// Memory that the entry was allowed to have is not there.
    fn machine_failed(&self) -> bool {
        self.memory.data_size(&self.store) < self.store.data().granted
    }

    fn used(&self) -> Used {
        Used {
            instructions: self.limits.instructions - self.store.get_fuel().expect("fuel is on"),
            memory: self.memory.data_size(&self.store),
        }
    }
}

/// A trap, in words that say what to do about it.
fn describe(e: &wasmtime::Error, limits: &Limits, host: &Host) -> Failed {
    Failed(match e.downcast_ref::<Trap>() {
        Some(Trap::OutOfFuel) => format!(
            "ran out of instructions ({} for a wallet)",
            limits.instructions
        ),
        Some(Trap::StackOverflow) => "the call stack overflowed".into(),
        // What a Rust program does when an allocation fails.
        Some(Trap::UnreachableCodeReached) if host.memory_refused => {
            format!("ran out of memory ({} MiB)", limits.memory >> 20)
        }
        Some(Trap::UnreachableCodeReached) => "panicked".into(),
        Some(Trap::MemoryOutOfBounds) => {
            "accessed an address outside its memory (or its stack overflowed)".into()
        }
        Some(Trap::IntegerDivisionByZero) => "divided by zero".into(),
        Some(trap) => format!("trapped: {trap}"),
        // Too large a memory or table, at the start or later.
        None => format!(
            "over the limits of memory ({} MiB) or tables",
            limits.memory >> 20
        ),
    })
}
