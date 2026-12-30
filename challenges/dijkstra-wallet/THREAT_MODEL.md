# Threat model

Required before launch; reviewed in the PR that opens the challenge.
Answer every question. "N/A" needs a reason.

## How could a wrong answer pass the verifier?

- Finite or reusable inputs (is the input set fresh per run? how many?): Fresh. A run plays 3,000 wallets, each drawn from SHA-256 of `CB_SEED` and the wallet's number, and `CB_SEED` is drawn after the entry is built. Accept's two runs have seeds of their own. Verify plays 180 more, and 5 fixed ones that are only checked, never scored.
- Caching or precomputation (can a table or memo pay off without knowing the seed?): A table of what wallets usually do is allowed, and the planner has one: a real wallet could have it too. The starting wallets come from 649 published shapes. An entry could recognise one, but that tells it nothing: arrivals, payments and tokens are drawn separately, the coins are moved by up to 5%, and the shape is in front of it anyway.
- Reading the reference, oracle, seed or expected output: Not possible. The module has no imports. It sees the wallet and the payment that is asked for, and no message says which run, class or wallet it is in, or how many payments are left. It does see numbers that the seed made, such as policy ids, but these come from SHA-256 in counter mode, and arrivals, payments, lengths and names come from separate streams.
- Timing tricks (detecting the benchmark, doing less work when measured): Not possible. There is no clock in the module, and verify and score play by the same rules. The score is not a time.
- Writing the score file directly, or editing anything outside the editable paths: Not possible. A submission is one patch that may touch only `src/`; the gate refuses anything else, and `cbuild` compares the rest of the tree with `baseline/` again. The judge's process prints the score, and the module cannot reach it.
- A wrong transaction taken for a right one: Two programs, written separately, have the same rules: `judge/core` in Rust and `judge/oracle/oracle.py` in Python, which writes every transaction out as CBOR and measures it. The judge's tests, in every CI run, have them agree on 360 games, 300 of them with damaged replies, and have the Python one agree with 95 transactions that cardano-node 12.0.1 judged. The node never saw change with repeated, unordered or zero tokens; the judge refuses all three.
- Making the reference worse: Not possible. One big UTxO is compiled into the judge from `judge/strategies/`, and plays its own copy of each wallet. An entry that changes `one_big.rs` in `baseline/src/` changes only itself.
- Luck: Over twenty runs of 3,000 wallets the ratio between the planner and one big UTxO had a standard deviation of 0.17%, and between two entries that choose more alike it is smaller. The bar is 1%, and two runs must clear it. Sending the same idea many times to get a lucky draw does not pay.
- Knowing how the simulator works: An entry that was given the generator's own rules, to the letter, was 0.4% cheaper than the planner, under the bar. Most of that is fair (tokens of one policy that were never sent are equally likely to be sent), and 0.1% to 0.2% fits this simulator only: the first three kinds that a wallet receives always move, tokens of quantity 1 are first sent when no other kind that moves is left, and how often kinds are sent is steered to fixed shares. Findings that rest on one of these three do not belong in the CIP. Knowing the kinds of the payments to come would be worth 5%, but nothing shows them.
- Being good at the simulator only: Possible, and allowed within the rules. The what-if table (`SCORING.md`) shows it.

## Does the benchmark interface match real use?

Partly. A strategy sees what a wallet sees, and its transactions keep to the ledger's sizes, fees and limits at protocol version 12. The Dijkstra era is not on mainnet yet, so how people will use spendable accounts is a guess. `README.md` lists the guesses and what the data is biased towards.

- The game has one wallet, no rollbacks and a node that takes every transaction at once. A real wallet whose first transaction is lost must send again everything that was built on it.
- Exchange orders were counted as payments, and a real one also carries data, whose bytes the simulator does not charge.

Three differences between the generator and what it was meant to do are known. They are the same for every entry:

- `kind_repeat` says how often a wallet sends its first, second and later kinds of token. Its last number is meant for all later places together. When a payment is drawn it goes to the 21st place alone, while for an arrival each later place has it whole. Few wallets ever have more than 20 kinds that move.
- Those chances lean against what has already happened, so that the shares come out right within one wallet's game although kinds run out. So the kinds a wallet sends are a little more regular than chance would make them, and a strategy may learn that.
- The generator exists twice, in Python (`lab/gen.py`) and in Rust. Of 9,000 scenarios, 2 differ, each by one unit of a token, because the two round a number differently. The judge uses only the Rust one.

## What is the known bound or headroom?

Unknown. The author of the planner guessed, for the first prototype, that 3% to 6% is left below it. `lab/bound.py` argues a lower bound for that prototype, but it is loose: less than half the planner's cost. Most of what is left is probably in tokens (`README.md`).

## What does a large outlier (+100%) trigger?

Promoted automatically, with no human review: a patch that verifies and beats the record by `min_improvement_bips` becomes the record, however large the jump. A jump of that size would mean a hole in the judge: `cost_ratio` 2 is far beyond anything thought possible.

- Who reviews: nobody before promotion; the maintainer reads every record afterwards.

## What untrusted code can do

**While it is compiled.** `cbuild` calls rustc 1.97.1 three times, with a command line of its own, an empty environment and a directory made for it. No cargo, so no build scripts, procedural macros or dependencies. It then reads which files rustc used. A build may take 240 s of processor time a call and write 256 MiB of files. In CI it is inside `cb`'s build sandbox: no network, the workspace read-only but for `.bin/entry.wasm`. A hole in rustc would give an attacker that sandbox, as the job's user, with no secret in it.

- **macOS has no limit on rustc's memory.** The limit of 4 GiB works on Linux only. It matters to somebody who scores other people's patches on a Mac.

**While it runs.** wasmtime 48.0.12 runs the module inside the judge's process: no imports, no threads, no SIMD, NaNs made canonical, 1,000,000,000 instructions and 256 MiB for a wallet, a new instance for each.

- **A bug in wasmtime** could let a module out of its sandbox and into the judge's process, where it could print a score of its own. It would still be an unprivileged user without network or secrets, but the score would be false. That is the one hole that nothing else covers. Version 48 is a long-term release, so that fixes can be taken without a newer Rust.
- **The native stack.** A module that calls itself without end is stopped at 16 MiB of machine stack. How deep that is depends on the processor: a call takes a little more on one than on another. An entry that stops just short of the limit on one machine could fail on another. Nothing honest comes near.
- A module can be slow to compile. `cbuild` loads it once in a process of its own with limits of time and memory, so that such a module is refused there and not in verify or score.

## A record that keeps others out

The record is scored beside each challenger, and a run in which the record is rejected decides nothing. So a record that fails now and then, by design or not, could hold its place for good. That is why the score forfeits a wallet and goes on: such a record only makes itself worse, by about 4% a wallet. Verify still rejects, but a record that fails verify often enough to matter forfeits several wallets in each score.

- When the two runs of Accept disagree about the bar, the entry is tried again. So one that is truly 0.95% better has a chance of about 11%, not 7%, to be promoted. All challenges here work like that.

## Making a run fail as infrastructure

A run that fails for the machine's sake is repeated with a new seed, so an entry that could cause that at will could throw away its bad draws. It can: a load that misses the cache takes a hundred times as long as another instruction and counts the same, so an entry can burn time until the run's limit of 15 minutes, which is an infrastructure failure.

- It is worth little. Luck has a standard deviation of about 0.2% or less, against a bar of 1%. Nor does an entry know that a draw is bad: it sees one wallet at a time.
- It shows. The message gives the wallets played and the instructions a second on each thread: an honest entry does thousands of millions a second (on a laptop of 2022), one that waits for memory a few tens. It asks whoever reads it to look before running it again.
- **The workflows do not wait for that.** Accept tries again by itself after an infrastructure failure, up to three verdicts, and only then does the maintainer look. A baseline or a promotion that fails so is scored once more at once. So the message is for reading afterwards.

## Known limits

- The build step cannot say "the judge failed": `cb` takes any failed build for the entry's fault. `setup.sh` therefore compiles `baseline/` first, so that a compiler that does not work fails there, as infrastructure. A machine that breaks between the two steps would still cost an entry its id.
- A garbled reply cannot be sent by an entry written in safe Rust, so `preflight/broken/malformed-reply.patch` sends one that is too long. The judge's tests send garbled ones from modules written by hand.
