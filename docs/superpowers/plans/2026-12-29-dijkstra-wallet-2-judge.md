# dijkstra-wallet, part 2: the judge and the challenge kit

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a draft challenge on improve.blue that scores any wallet strategy safely, repeatably and in time, with our planner as the opening record.

**Architecture:** an entry is a Rust crate compiled to WebAssembly and run by wasmtime with no imports and an instruction limit; it exchanges messages with the judge, one wallet per instance. The judge (Rust) makes the scenarios, checks every transaction and keeps the score. A Python checker written separately replays the same games from transcripts.

**Tech Stack:** Rust 1.97.1, wasmtime 48.0.12 (long-term release; 52 needs Rust 1.98), target `wasm32-unknown-unknown`; Python standard library for the checker; cb 0.6.5.

**Spec:** `docs/superpowers/specs/2026-12-29-dijkstra-wallet-design.md`. The rules in full: the docstrings of `lab/sim.py` (rules, score) and `lab/gen.py` (scenarios).

## Global Constraints

- Work in worktrees made from branch `dijkstra-wallet`. Paths are from `challenges/dijkstra-wallet/`. Local commits only: no push and no pull request without the coordinator.
- `cost_ratio = cost of one big UTxO / cost of the entry`, same wallets, higher wins. `min_improvement_bips = 100`. 3,000 wallets a run, 1,000 a class. A class's cost is the sum over its wallets / the sum of their payments; a score is the mean of the three.
- Scored settings: change at once, deposits at once, 1,000,000 lovelace per payment not made, 60 to 240 payments, 15% of arrivals to the account.
- An invalid transaction, a trap, running out of instructions or memory, or a malformed reply rejects the entry. "Cannot pay" does not. The judge's own failures are infrastructure failures (exit 2, `"infra": true`).
- About 1,000,000,000 instructions a wallet and 256 MiB. One scoring run ends within 10 minutes on a 4-core runner. If it does not: shrink the budget, to no less than twice the planner's need; then the wallets, to no fewer than 2,000; then ask Ryan.
- An input counts its real length (36 bytes for output index 0-23, 37 for 24-255); arrivals have index 0 or 1.
- Same answer on x86_64 Linux and arm64 macOS: no platform maths in the judge (crate `libm`), NaNs canonical, no relaxed SIMD, no threads in the entry.
- Every crate is pinned in `Cargo.lock`; `cargo fmt --check` and `cargo clippy --all-targets -- -D warnings` pass.
- No address, id or token name from mainnet in the repository. Nothing about nested transactions.
- The laptop is shared: at most 2 busy processes per task, `nice`d; 1 on battery.

## Review Focus

- An entry that defines the shim's exports itself, or imports something: refused at build, or harmless. (Task 3)
- A reply whose lengths or counts point outside its memory, or whose sums overflow 64 bits: rejected, and the judge lives. (Tasks 2, 3)
- A payment that the reference fails and the entry makes, or an account left with 1 lovelace: both sides of the score count it. (Task 2)
- An entry that keeps state across wallets, in memory or in instructions left over: each wallet starts from nothing. (Task 3)
- A runner slower than ours, or with 2 cores: the run still ends in time, or ends as infrastructure, never as a rejection. (Task 7)

## Files

| Path | What |
|---|---|
| `judge/wallet/` | the interface crate: types, sizes, messages, the shim. Frozen; the entry's only dependency |
| `judge/shim/` | makes the WebAssembly module from `candidate/`; built for each entry, outside the workspace |
| `judge/core/` | `model.rs` (bytes), `game.rs` (rules, score), `gen.rs` (scenarios), `traffic.json` (a copy of the lab's; a test compares them) |
| `judge/host/` | runs entries: `lib.rs`, and the binaries `cbuild`, `verify`, `bench`, `play`, `whatif` |
| `judge/oracle/` | the Python checker and the node's transactions |
| `baseline/` | `Cargo.toml` (frozen), `src/lib.rs`, `src/planner.rs`, `src/one_big.rs` |
| `judge/strategies/` | half and half, largest-first, random-improve; tests and reference lines only |
| `preflight/broken/`, `*.md`, `*.toml`, `setup.sh`, `build.sh`, `verifier/run`, `bench/run` | the kit |

---

### Task 1: the interface crate

**Files:** Create `judge/Cargo.toml` (workspace), `judge/rust-toolchain.toml`, `judge/wallet/{Cargo.toml,src/lib.rs,src/ledger.rs,src/wire.rs,src/shim.rs}`; tests beside them.

**Interfaces, produced for everybody:**

```rust
pub struct AssetId { pub policy: [u8; 28], pub name: AssetName }   // Ord as canonical CBOR orders them; AssetName: 0..=32 bytes
pub type Assets = Vec<(AssetId, u64)>;                             // ascending, no zeros
pub struct Settings { pub change_at_once: bool, pub deposits_at_once: bool, pub failed_payment: u64 }
pub struct Utxo { pub id: u32, pub key: u8, pub index: u16, pub coin: u64, pub assets: Assets, pub fresh: bool }
pub struct View { pub step: u32, pub keys: u8, pub account: u64, pub utxos: Vec<Utxo>, pub pending: Vec<Change> }  // utxos by id
pub enum Payee { Base, NoStake, Account }                          // 57 bytes, 29 bytes, a direct deposit
pub struct Output { pub payee: Payee, pub coin: u64, pub assets: Assets }
pub struct Change { pub key: u8, pub coin: u64, pub assets: Assets }
pub struct Tx { pub inputs: Vec<u32>, pub change: Vec<Change>, pub fee: u64, pub withdraw: u64, pub deposit: u64 }
pub trait Strategy { fn new(settings: &Settings) -> Self; fn pay(&mut self, view: &View, payment: &[Output]) -> Option<Tx>; }
// an entry's lib.rs names its strategy: `pub use planner::Planner as Entry;`. judge/shim makes the module from it: exports `memory`, `buffer`, `start`, `pay`
```

`ledger`: `value_size, output_size, min_coin, min_fee, floor_fee`, `Size` (the length of a transaction from its parts) and the constants.
`wire`: little-endian, length-prefixed; `encode_*`/`decode_*` for settings, a question (view and payment) and a reply; decoding never panics and refuses trailing bytes.

- [x] Tests: every type round-trips; decoding any prefix, and 100,000 random byte strings, returns an error or a value and never panics; `ledger` gives what `lab/ledger.py` gives on 150 random transactions (`judge/wallet/tests/ledger.txt`).
- [x] Implement; `cargo test`, and `cargo build --target wasm32-unknown-unknown` of a do-nothing entry. Commit.

### Task 2: the game and the scenarios in Rust

**Files:** Create `judge/core/`. Take `model.rs` and `cbor.rs` from branch `dijkstra-batcher` (`challenges/dijkstra-batcher/judge/core/src/`) and adapt them: 1-8 payment keys, one own account, payees' accounts, no intents.

**Interfaces, produced:** `gen::scenario(class, name: &str, &GenSettings) -> Scenario`; `Game::new(&Scenario, Settings)`, `next(&mut self) -> Option<(View, Vec<Output>)>`, `reply(&mut self, Option<Tx>) -> Result<(), Invalid>`, `finish(self) -> Costs { over, sweep, failed, asked }`; `Invalid { payment, reason }`; `score(&[(Class, Costs)]) -> f64`; `transcript` (below). Core shares no code with `wallet::ledger`; a test holds them equal.

Reasons: `inputs`, `withdrawal`, `change-key`, `change-assets`, `min-ada`, `value-size`, `balance`, `tx-size`, `fee`.

A transcript is one JSON line per game, ids counting UTxOs in the order they are made, from 0:

```text
{"class":"small","settings":{"change_at_once":true,"deposits_at_once":true,"failed_payment":1000000},"keys":2,
 "steps":[{"arrive":[[key,index,coin,[[policy,name,quantity],..]],..],"credit":0,"payments":[[[57|29|0,coin,assets],..],..]},..],
 "replies":[null | {"inputs":[..],"change":[[key,coin,assets],..],"fee":0,"withdraw":0,"deposit":0},..],
 "result":{"ok":true,"over":0,"sweep":0,"failed":0,"asked":0} | {"ok":false,"payment":0,"reason":"balance"}}
```

- [ ] Port `gen.py` so that a name gives the same scenario, SHA-256 streams and Python's `random` methods included. Test: 600 names, 200 a class, equal to `gen.py`'s, by hash; list and explain every difference (only a last-bit difference of a mathematical function is acceptable, at most 1%). The index of an arrival comes from a stream of its own.
- [ ] Port the rules. Tests: every case of `lab/test_sim.py`, hostile ones as `Invalid` with the right reason; amounts near `u64::MAX`; and games of `lab`'s one big UTxO, replayed from Python, cost the same.
- [ ] Commit.

### Task 3: running entries

**Files:** Create `judge/host/`. **Consumes:** Task 1; Task 2's `Game` once it is there (until then a stand-in with the same methods).

**Interfaces, produced:** `Entry::load(wasm, &Limits) -> Result<Entry, Refused>`; `Entry::play(&self, game) -> Result<(Costs, Used), Rejected>`, `Used { instructions, memory }`; `cbuild SRC OUT.wasm`; `verify`, `bench` printing cb's JSON; `play --class C --name N --entry X --transcript F`; all wallets of a run in parallel on the cores there are.

- [ ] `cbuild` compiles `candidate/` offline with the pinned `rustc`, refusing before it compiles: a changed `Cargo.toml`, `build.rs`, a symlink, a file that is not `.rs`, `include!`-like macros, `env!`, `#[path]`, inline assembly; and after: any import, a missing export, a start function, over 4 MiB. State in the code that these keep the build honest, and that the sandbox is what the score relies on.
- [ ] The engine: fuel as the instruction count, memory and table limits, a fresh instance per wallet, canonical NaNs, no threads, no relaxed SIMD, no wall clock.
- [ ] Tests, each with a small hostile entry: endless loop; endless loop in `start`; memory growth; stack overflow; trap; reply too long, truncated, pointing outside memory; a static that counts wallets (each sees 1); same result and fuel twice and on 1 or 8 threads.
- [ ] `verify`: 60 fresh wallets of each class plus fixed odd ones (one UTxO, all UTxOs with tokens, 500 UTxOs, a payment of nearly everything), and exits 1 on the first rejection with its reason. `bench`: 3,000 wallets for the entry and the reference; metrics `cost_ratio`, `cost`, `cost_small/medium/large`, the parts of the cost, `failed`, `locked_ada`, `utxos`, `instructions_max`, `wasm_bytes`.
- [ ] Commit.

### Task 4: the independent checker

**Files:** Create `judge/oracle/{oracle.py,test_oracle.py}`, `judge/oracle/fixtures/` (the batcher's 51 node transactions and the 44 in `lab/node/chain.jsonl`).

Written from the spec, the ledger's sources and the transcript format above. **It must not be written from `lab/sim.py`, `lab/ledger.py` or the Rust, nor by anyone who has read them for this.**

- [ ] `oracle.py replay FILE`: replays every game from its replies, by encoding each transaction to real CBOR and measuring it, and prints every line whose result it does not agree with. A refusal agrees if the judge's reason is one of those it finds.
- [ ] `oracle.py node FILE`: the node's transactions, sizes and fees.
- [ ] Tests with games worked out by hand in the test. Commit.
- [ ] With Task 2 done: 3,000 games of ordinary strategies and 3,000 with replies damaged at random; no disagreement.

### Task 5: the strategies in Rust

**Files:** Create `baseline/`, `judge/strategies/`. **Consumes:** Tasks 1 and 2.

- [ ] Port `lab/one_big.py`, `lab/planner.py`, `lab/simple.py`, and the two CIP-2 rules of `lab/rules.py`. Readable first: contestants start from `planner.rs` and `one_big.rs`.
- [ ] Test: on 60 scenarios made in Python, with every input 36 bytes, one big UTxO gives the same transactions as Python; the planner's score is within 0.3% of Python's on 300 wallets, with no invalid transaction.
- [ ] Report instructions per wallet, the mean and the largest, for the planner. Commit.

### Task 6: the kit

**Files:** Create the kit's files in the table above, modelled on `challenges/slhdsa128s-verify/` on `origin/main` (commands, exit codes, documents). Modify the root `README.md` (the scope is wider than post-quantum), `site.toml` (`[[upcoming]]`), `NOTICE`.

- [ ] `challenge.toml`: `family = "resource"`, `direction = "maximise"`, `status = "draft"`, `mode = "patch"`, `editable = ["src/"]`, `expr = "cost_ratio"`, `min_improvement_bips = 100`, `[inputs] salted = true`.
- [ ] Broken patches, each refused for its own reason: `partial`, `constant`, `off-by-one`, `min-ada`, `balance`, `tx-size`, `foreign-input`, `repeated-input`, `withdrawal`, `endless-loop`, `memory`, `malformed-reply`.
- [ ] `PROMPT.md`, `RULES.md`, `SCORING.md`, `SUBMITTING.md`, `THREAT_MODEL.md`, `SAFETY.md`, `README.md`: what is measured, what is a guess, what the data is biased towards, and how to try an idea in a minute.
- [ ] `whatif` table for the planner, one big UTxO and both CIP-2 rules. `cb preflight` and `scripts/ci/check-challenges.sh` pass. Commit.

### Task 7: attack, calibrate, hand over

- [ ] A fresh reviewer tries to win without choosing better: reading the future, guessing the seed, modelling the generator, recognising starting wallets, breaking the sandbox, making the reference worse, making the run an infrastructure failure to get another draw. Every hole is fixed or, if it stays, written in `THREAT_MODEL.md`.
- [ ] On a GitHub runner: time of one `bench`, the spread of `cost_ratio` over 10 seeds, the same score on x86_64 and arm64. Settle budget, wallets and bar.
- [ ] Whole-branch review; pull requests, judge first; Ryan merges. Then Preflight, the baseline record, and Ryan opens.
