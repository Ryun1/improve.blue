# Threat model

Required before launch; reviewed in the PR that opens the challenge. The
judge is the C verify kit of [`mldsa44-verify`](../mldsa44-verify/README.md)
at version 2, so everything about how untrusted C and assembly is compiled,
checked and run is answered in full in
[that challenge's threat model](../mldsa44-verify/THREAT_MODEL.md) and only
summed up here. What is new, SLH-DSA's cases and the SHA instructions, is
answered in full. What is not yet measured is marked **planned**.

## How could a wrong answer pass the verifier?

- Finite or reusable inputs (is the input set fresh per run? how many?): Fresh, all of them. Every case is a function of `CB_SEED` (`judge/harness/src/cases.rs`): 257 verify cases and 2,078 differential cases, and for the score 256 more, each set presented in an order drawn from the seed. The contract (`cases::contract`): `slhdsa_sha2_128s_verify returns 1 for a signature FIPS 205 accepts (pure, empty context: M' = 00 00 msg) of the 32-byte msg under the 32-byte pk, and 0 for anything else`. NIST's published vectors test the judge, not submissions (none has a 32-byte message and an empty context).
- Caching or precomputation (can a table or memo pay off without knowing the
  seed?): No. In the scored workload every case has its own key, message and
  signature. The verify and differential sets reuse 6 and 16 keys, but nothing
  is timed there. Tables that do not depend on the seed (round constants) are
  allowed and are `.rodata`. The sandboxed child is a fresh process per pass,
  the objects may hold no writable data, and what the stack keeps from one case
  to the next answers no other case.
- Reading the reference, oracle, seed or expected output: Not possible through any call, and nothing of the kind is in the memory of a process that runs tree code. The kit's answer holds unchanged: the child holds the runner's image, the C library, its stacks and the current case; the tools' runs hold their tool's memory besides; no judge process passes its environment on.
- Partial comparison: The verdict is one comparison of 16 bytes, so this is the
  first shortcut to stop. Class `root` has, for each of the 128 bits of
  PK.root, a signature whose computed root differs from PK.root in that bit
  only, in the verify cases and again in the differential set. A verify that
  skips any single bit accepts one of them, every run.
- Partial work: `mutation` flips a bit in each structural part of a signature,
  and the differential set in each half of each of its 491 values, so a verify
  that skips a tree, a chain, a path node, the checksum or a layer accepts one.
  `chain` moves a chain value along its chain without touching the checksum's,
  the one forgery anyone can compute. `index` puts each index at the ends of
  its range (the baseline's 54-bit tree index needs 64-bit arithmetic, which a
  32-bit slip breaks only for some digests).
- Statistical or approximate answers accepted: No. The answer is one bit, and
  one wrong answer fails.
- Wrong mode or layout: `foreign`: a context, the internal interface, pre-hash
  mode, the other hash family's signature under its own key, exchanged key
  halves. A valid signature of each kind, so only the layout tells it apart.
- Telling the judge's signatures from ordinary ones: Most accepted signatures
  have random values where an honest signer has hash-tree nodes, in the six
  lower layers and as FORS paths (`slh.rs`, module documentation). Both are
  16-byte strings that look uniform, and telling them apart means finding the
  preimage structure of a tree from one path, which needs the signer's secrets.
  What a verify could do is treat something rare as impossible, and every class
  makes its rare thing on purpose. Four `honest` signatures a run (and NIST's
  vectors in the judge's tests) stand against an error in the judge's own
  construction; RustCrypto's crate checks every case.
- Is the reference right: Two independent verifiers check every case on every
  run (the crate when it is made, the reference C before the candidate is
  judged). The judge's own signer is byte-identical to the crate's on both hash
  families, and both agree with NIST's ACVP vectors (`tests/vectors.rs`).
  OpenSSL 4.1.0 agrees with every case of all three kinds for ten seeds, 25,910
  cases (`judge/crosscheck/`, 2026-12-22).

## Does the benchmark interface match real use?

The C signature is what a `cardano-crypto-class` wrapper would call: raw FIPS
205 encodings, a fixed 32-byte message, a returned int. Outside it: the FFI
call, CIP-0206's version header (parsed in Haskell), other message lengths,
contexts, and the Plutus benchmark machine. `implied_cpu_units` scales
Ed25519's intercept by CPU time and is a projection. The message length does
not matter much for this scheme: a longer message adds one hash of it, against
about 2,500 fixed-size ones.

**The worst case.** A verify's cost depends on the signature: 245 chains of 0
to 15 steps. The checksum ties the message digits to the checksum digits, so
the most a layer can ask for is bounded, and the bound over all layers with the
fixed calls is 3,894 hash calls (`slh::Hash::max_calls`, checked in
`tests/cases.rs`). Nobody can reach it: each layer's digits are a hash output,
and long ones have to be searched for. The workload's ground half searches 2^14
keys a layer and reaches about 2,940 calls; an attacker who spends more gets a
little further. A constant builtin price has to cover the bound or something
close to it, and both figures are on every score line. A submission whose
advantage holds only on short chains scores less, since half of the time
measured is spent on long ones.

## What is the known bound or headroom?

No proof of a bound. The number of hash calls is fixed by the input, so what is
left is the time of one: the baseline runs one SHA-256 block at a time on
instructions whose latency is several times their throughput, so interleaving
independent chains should be worth a good part of a factor of two; eight-way
AVX2 is an alternative where the SHA instructions are slow. Expected headroom
of a factor of 1.5 to 2: a judgement, not a measurement.

## What does a large outlier (+100%) trigger?

Nothing automatic: Accept promotes on two runs that both clear the bar. The
maintainer reads every promotion. Look first for a declassified value that is
not a chain length, for a branch that tells ground inputs from random ones, for
a return address the code computed, and for behaviour that differs under
Valgrind.

## Known judge limits

- **Valgrind never runs the SHA instructions.** Version 3.22 cannot execute
  them (nor can its development head, checked 2026-12). The frozen header has
  three functions that are one instruction each in the scored build and the
  same computation in plain C in the two builds Valgrind runs (`gcc-soft` for
  memcheck, `ct`). The builds' preprocessed sources are compared, so everything
  else in them is the scored code; a SHA instruction that reaches those builds
  by any other way (a pasted intrinsic, a `.S` file) is refused there. What
  memcheck then does not see is what only the real instructions could do: they
  read and write registers, not memory, and take no data-dependent time. The C
  forms are checked against the instructions by the two builds' answers on
  every case.
- **The compiled code differs between those builds** around the three
  functions: register pressure and scheduling change. A memory error that
  exists only in the scored binary's compiled form would be a compiler bug;
  ASan and the guard pages around the inputs run against builds with the real
  instructions.
- **A CPU without the instructions fails as infrastructure.** Every GitHub
  x86_64 runner sampled had them (ten sampled on 2026-12-22, of six models, and
  every one that has run this judge since). If GitHub adds one that lacks them,
  runs there fail and are retried.
- **The aarch64 path is checked by its answers only**, under an emulator, and
  the baseline has none. No aarch64 machine has run this judge.
- **Callgrind's count is reported for the portable path, never ranked.** It
  cannot run the native one.
- **The cross-compiles name a generic aarch64 CPU.** clang's macOS target
  assumes an Apple one otherwise and turns plain C into SHA3 instructions,
  which the allowlist refuses; found here with the first aarch64 test tree,
  fixed in kit v2.
- **From the kit, unchanged:** the machine-code check is a linear sweep, so a
  `ret` to a computed address is stopped by the sandboxes and review, not by
  the build; plain loads can read the process's own memory; the stack is not
  scrubbed between cases of one child; code can behave differently under
  Valgrind and only review would see it; failures of the judge's own tools
  during a build count against the patch.

## The workflows

Unchanged: the gate, Submission, Comment, Accept and Preflight workflows take
this challenge by its slug. The build runs in cb's sandbox with ten output
files writable; verify and score run without network as an unprivileged user in
jobs that hold no secret ([SECURITY.md](../../SECURITY.md)).

## What the pipeline does not prevent

A record that is fast because it is unmaintainable, or that breaks a review
rule nobody noticed. Records can be removed by hand. Two challenges with one
judge also share its bugs: a mistake in the kit or in `slh.rs` would be in
both.
