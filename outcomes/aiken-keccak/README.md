# Keccak, SHA-3 and SHAKE for Aiken

An Aiken library (Plutus V3, Aiken v1.1.21, no dependencies) for Keccak-f[1600],
SHA3-224/256/384/512, SHAKE128/256 and the Keccak sponge in general, alone or on up to 32
inputs at once. It carries into plain Aiken the ways the plutus-ml-dsa-44 participants found
to compute Keccak cheaply in UPLC. They needed SHAKE for an ML-DSA-44 verifier, and Plutus
has no builtin for it.

Plutus V3 has `sha3_256` and `keccak_256` as builtins, and they cost about 600 times less
than any script: use those where they fit. Everything else built on Keccak needs a script:
SHAKE128 and SHAKE256 (ML-DSA, FIPS 204; ML-KEM, FIPS 203; SLH-DSA-SHAKE, FIPS 205), the
other SHA-3 widths, cSHAKE, KMAC, TurboSHAKE and other sponges.

| | Challenge baseline (list of lanes) | `keccak` | `keccak/parallel` |
| --- | ---: | ---: | ---: |
| One Keccak-f[1600] permutation | 289,911 lovelace | 100,949 (2.87× cheaper) | 5,592 per state at width 32 (51.8×) |
| ML-DSA-44 ExpandA, 16 × SHAKE128 (34 B → 840 B) | 24,471,857 (17.7 transactions' memory) | 8,078,905 (5.8 tx) | 871,503 at x16 (28.1×; 58% of one tx) |
| SLH-DSA-SHAKE-128 F, 32 × SHAKE256 (48 B → 16 B) | 10,036,227 | 3,263,353 | 312,197 at x32 (32.2×) |

Every figure is an exact execution cost from the Plutus V3 cost model at mainnet prices
(`mem × 0.0577 + cpu × 0.0000721` lovelace). All the numbers, with memory and cpu, are in
[`results/benchmarks.md`](results/benchmarks.md) (and `.json`), made by `bench/run.py`.

Nothing here is audited. The code is tested against Python's hashlib and the Plutus builtins
(below), and it is a demonstration, like everything in [`outcomes/`](../).

## Contents

| Path | What it is |
| --- | --- |
| `lib/keccak.ak` | The library, one state at a time: `keccak_f1600`, `sha3_224/256/384/512`, `shake128`, `shake256`, `sponge`, and an incremental XOF (`shake128_absorb`, `shake256_absorb`, `squeeze`). |
| `lib/keccak/parallel.ak` | The same on up to w inputs at once, for w = 2, 4, 8, 16, 32: `keccak_f1600_xW`, `sponge_xW`, `shake128_xW`, `shake256_xW`. |
| `lib/keccak_test.ak`, `lib/keccak/parallel_test.ak` | 300 tests (`aiken check`). |
| `scripts/` | The generators of the four `.ak` files, a plain Python model of Keccak (`model.py`, checked against hashlib by `check_model.py`), NIST's test vectors (`nist.py`) and the model of the transposition the parallel module uses (`transpose.py`, which checks itself). |
| `bench/` | The benchmark: the challenge baseline's `keccak.ak`, unchanged, as `bench/lib/baseline_keccak.ak`, and `run.py`. |
| `results/` | The benchmark results. |

## How the participants made Keccak cheap

The plutus-ml-dsa-44 challenge scored an ML-DSA-44 verifier by its mainnet fee. The baseline,
written for clarity in Aiken, cost 114 ADA a verification. Between 10 and 13 December 2026
the record went to 63.9 times cheaper (maxalexweber1-try13, PR #122). Keccak was one of the
largest costs: a verification needs more than 90 permutations. The records' write-ups (in each
patch's `src/README.md`, under `challenges/plutus-ml-dsa-44/submissions/`) and the generators
they shipped show four ideas. This package uses all four.

### 1. Count steps, not bytes

The Plutus machine charges 16,000 cpu and 100 memory units for every step: every variable,
application, constant or builtin it evaluates. That is about 6.9 lovelace, and memory is most
of it. The builtins' own costs come on top, and on a 200-byte state they are the smaller
part. A round of `lib/keccak.ak` evaluates 478 terms, and those steps are 79% of a
permutation's fee. logicalmechanism measured 81% for theirs (PR #64). Every idea below cuts
steps, mostly by doing the same work in fewer, larger builtin calls.

### 2. One string instead of 25 lanes (maxalexweber1, PR #55; elRaulito, PR #54)

The baseline keeps the state as a list of 25 eight-byte lanes. A round takes the list
apart, makes 156 builtin calls on 8-byte lanes, and builds a new list.

The records keep the whole 1,600-bit state in one 200-byte string. Each round step is then a
few calls on the whole state:

- **Layout.** elRaulito stored the FIPS 202 state bytes in reverse order. Read as a
  big-endian integer, the string is then `sum L_i 2^(64 i)`, each lane is big-endian,
  `rotate_bytearray` on a lane is the FIPS lane rotation, and rotating the whole string by
  64 k bits moves every lane i to i + k. maxalexweber1 got the same by bit-reversing each
  byte instead. `lib/keccak.ak` uses elRaulito's form, because absorbing a block and reading
  output are then each one fixed-width integer conversion.
- **θ.** Rotating the state by whole planes (320 bits) and XORing three times puts the
  column parity C[x] in every lane of its column. D = C[x−1] ⊕ rotl(C[x+1], 1) is three
  rotations of that string and one mask, for the bit that crosses a lane boundary.
- **ρ and π.** Each of the 25 lanes is sliced, rotated and appended in its new place, with
  the appends in a balanced tree.
- **χ.** The x+1 and x+2 neighbours are whole-state rotations by one or two lanes. The lanes
  that wrap around in their plane come from a second rotation, merged in with one mask as
  `a ⊕ ((a ⊕ b) ∧ m)` (elRaulito).
- **ι.** The constant is XORed into lane 0.
- **24 rounds**, each bound once with its constant, applied one inside the other
  (maxalexweber1-try7, PR #61), rather than walking a list of constants.

A round is then 102 builtin calls in all, and a permutation costs 2.87 times less than the
baseline's, written in the same language (Aiken v1.1.21; `results/benchmarks.md`).

### 3. Many states at once (maxalexweber1, PR #55; michele-nuzzi, PRs #56 and #59; cardanobikes, PR #57; logicalmechanism, PR #64)

ML-DSA-44 hashes 16 independent SHAKE128 streams to expand its matrix A. maxalexweber1 ran
all 16 in one permutation by **bit-interleaving** them. Lane L of all w states becomes one
string of 8w bytes in which bit z of state i is bit w z + i. Rotating every state's lane by
r is then one `rotate_bytearray` by w r, and the round in section 2 runs unchanged on all
w states at once. The number of builtin calls stays the same, and only the bytes grow. Since
steps are most of the cost, the cost per state falls fast with w. michele-nuzzi (18-way,
then 32-way), cardanobikes (32-way bit planes: about 145K lovelace a permutation, against
194K for an 18-way lane-major layout) and logicalmechanism (any width, `kwide.py`: about
2.4k lovelace per state against 77k for one state alone) took it further. Measured here:

| Width w | One permutation | Per state | Cheaper per state than `keccak` |
| ---: | ---: | ---: | ---: |
| 1 (`keccak`) | 100,949 | 100,949 | |
| 2 | 104,916 | 52,458 | 1.92× |
| 4 | 109,700 | 27,425 | 3.68× |
| 8 | 116,522 | 14,565 | 6.93× |
| 16 | 137,553 | 8,597 | 11.74× |
| 32 | 178,950 | 5,592 | 18.05× |

The states go into the interleaved layout, and back out, by a **bit transposition** done
as a chain of delta swaps (`t = ((x >> d) ⊕ x) ∧ m; x ⊕ t ⊕ (t << d)`), each exchanging two
bits of the bit index. maxalexweber1 used 13 swaps for 16 streams; michele-nuzzi and
cardanobikes used 9 and 10 for theirs.

### 4. Whole-byte moves are slices (maxalexweber1-try7, PR #61; lodl, PR #62)

`rotate_bytearray` costs cpu in proportion to the string's length. A slice costs the same at
any length. So a rotation by whole bytes is cheaper as one slice of the string appended to
itself, and from width 8 every whole-state rotation in a round moves whole bytes.

The later records went much further, rewriting the record's Flat directly to save single
steps and bytes: a 19-read gather for the scalar ρ and π, two guard bytes per parallel lane,
precomputed continuations for all 24 rounds, and blocks of the public key absorbed in spare
slots of the parallel state (maxalexweber1, PRs #70, #114 and #122; colll78's hand-written
UPLC, PRs #69 to #116). Those tricks belong to one program and cannot be written in Aiken, so
this package does not try.

## What this package adds for Aiken

The ideas above were written as hand-built UPLC (Python generators, Pebble, raw UPLC) inside
one verifier. To make them a library in plain Aiken:

- **No integer reversals on long strings.** A fixed-width integer conversion costs about
  30,000 cpu per byte (122 million cpu to reverse 4 KB, against 1.2 million for an XOR). For
  w ≥ 2, `keccak/parallel` therefore keeps lane 0 first. The transposition reads FIPS-order
  bytes directly, with three extra delta swaps that reverse the bytes within each lane. Its
  ι is one padded XOR into the front of the state.
- **Swaps by whole bytes use slices.** 11 to 15 of the 14 to 18 swaps per width move whole
  bytes. They use two slices and a padded XOR instead of two `shift_bytearray` calls: on
  4 KB, a shift costs 4.8 million cpu and a slice 0.1 million.
- **Constants are built, not stored.** The masks and the spread round constants of a width
  are built at the start of each call, in 10,000 to 20,000 lovelace. Stored, those of width
  16 alone would be about 82 KB, five times what a transaction can hold. A width's whole
  SHAKE is 3.6 to 4.1 KB of script, and the scalar SHAKE is 1.8 KB.
- **A sponge of its own.** Every width runs the full sponge with any message length (all the
  inputs of one call the same length), any rate, any domain byte and any output length,
  checked against hashlib.

## What did not carry over

Aiken writes `xor_bytearray(False, a, b)` with the constant `False` at every call, and it has
no way to bind a builtin partially applied to constants (`xorByteString False`,
`sliceByteString 8 8`) once and reuse it. Hand-written UPLC does both: logicalmechanism
counts about 380 evaluated terms a round in theirs, against 478 here. The gap, against the
participants' own figures:

- One permutation: 100,949 lovelace here, against about 77k in logicalmechanism's hand-built
  UPLC (PR #64, their measurement): about 1.3×.
- A 32-way permutation: 178,950 lovelace here, against about 145K in cardanobikes' Pebble
  (PR #57, their measurement): about 1.23×.

A compiler that hoisted partial applications of builtins to constants would close much of
that gap, for any bytestring-heavy Aiken code and not only this.

Two bugs of Aiken v1.1.21 turned up on the way. In both, `aiken check` exits 1 with no
message, while `aiken build` succeeds:

1. a module named `bench` (`bench` is now a keyword);
2. a type with a field of function type, or a tuple holding a function, even when unused.
   `keccak/parallel` passes its closures as arguments instead.

## Using it

Copy `lib/keccak.ak` (and `lib/keccak/parallel.ak`, if you want the parallel forms) into
your project's `lib/`. Neither depends on anything but `aiken/builtin`.

```aiken
use keccak
use keccak/parallel

// One SHAKE256 output of 64 bytes.
let tr = keccak.shake256(public_key, 64)

// Output read a piece at a time, as FIPS 204's G.Squeeze and H.Squeeze do.
let ctx = keccak.shake128_absorb(seed)
let (ctx, first_three) = keccak.squeeze(ctx, 3)

// Sixteen SHAKE128 streams of one length at once: 840 bytes each, in order.
let streams = parallel.shake128_x16(seeds, 840)

// Any Keccak sponge: rate in bytes, the domain byte (0x06 SHA-3, 0x1f SHAKE,
// 0x04 cSHAKE, 0x01 original Keccak), output length in bytes.
let digest = keccak.sponge(msg, 136, 0x01, 32)
```

Limits: `sponge` and `sponge_xW` take a rate of 1 to 199 bytes and a domain byte of 0x01 to
0x7f, and fail on any other: a rate of 200 leaves the sponge no secret capacity, and a domain
byte outside that range runs into the padding. Every function that takes an output length
fails on a negative one. The parallel functions take 1 to w inputs of one length, and fail on
more, none, or inputs of different lengths; `keccak_f1600` and `keccak_f1600_xW` take 200-byte
states and fail on any other length. A width only pays if it is mostly full: its constants cost 10,000 to 20,000
lovelace per call, and a call costs about as much as w permutations' worth of its width, so
pick the smallest width that holds your inputs.

The checks run once per call, not once per block. They cost 244 lovelace in `sponge` (0.24% of
a one-block hash), about 100 in `squeeze`, and 61 to 92 in each `shake128_xW` and `shake256_xW`,
and 35 to 37 bytes of script in the parallel functions. `sha3_224` to `sha3_512`, `shake128` and
`shake256` cost what they did without them: their rate and domain are fixed, and
`integer_to_bytearray` already refuses a negative length.

## Checking it

From this directory, with Aiken v1.1.21 and Python 3.9 or later (standard library only):

```sh
aiken check
python3 -B scripts/check_model.py
python3 -B scripts/transpose.py
python3 -B bench/run.py
```

- `aiken check` runs 300 tests. `keccak` is checked against hashlib on 33 message lengths
  (every rate boundary ±1, up to 1,000 bytes) for all six functions, on 12 output lengths
  across block boundaries, and on an XOF read in uneven pieces. `sha3_256` and Keccak-256
  (via `sponge`) are checked against the Plutus builtins on every message length from 0 to
  399. Every width of `keccak/parallel` is checked against hashlib with different inputs per
  state, with fewer inputs than its width, with outputs of several blocks, through the
  generic sponge (SHA3-512, Keccak-256) and on each way it should fail. Both modules are
  checked against 28 of NIST's own SHA-3 and SHAKE vectors, on the outermost rates, domain
  bytes and lengths they take, and on refusing the ones just outside.
- `check_model.py` checks the Python model against hashlib, and `transpose.py` checks the
  transposition's swaps bit by bit against a direct construction, both ways, for every
  width, and the slice form of each whole-byte swap against the shift form.
- `bench/run.py` rewrites `results/`. Every benchmark case also checks its output against
  hashlib, so a fast wrong answer cannot be benchmarked.

The `.ak` files are generated. To change them, edit the generators and run:

```sh
python3 -B scripts/gen_keccak.py
python3 -B scripts/gen_tests.py
python3 -B scripts/gen_parallel.py
python3 -B scripts/gen_parallel_tests.py
aiken fmt
```

## Taking it upstream

These are options, not yet decided:

- **A package of its own.** Aiken fetches a dependency from the root of a GitHub repository,
  so a standalone repository holding this directory would make it a normal dependency.
- **aiken-lang/stdlib.** `aiken/crypto` already wraps the `sha3_256` and `keccak_256`
  builtins. SHAKE and the other SHA-3 widths could sit next to them, as a module of their own.
- **The Aiken compiler.** The two bugs above, and the partial application of builtins to
  constants, which accounts for much of the 478 against 380 terms a round.
- **A Plutus builtin.** A builtin Keccak-f[1600] or SHAKE would cost about as little as
  `sha3_256` does now, some 600 times less than this, and would serve every post-quantum
  scheme that uses SHAKE.

## Credits and thanks

Everything fast in this package was found by the plutus-ml-dsa-44 participants. In three days
they took an ML-DSA-44 verifier from 114 ADA to under 2, and wrote down how they did it
openly enough that it could be carried over here. Thank you all. Their entries are in
`challenges/plutus-ml-dsa-44/submissions/` and their results in that challenge's
`results.jsonl`.

- @elRaulito (PR #54, the first record): the reversed-byte state read as one integer, which
  this package's scalar layout is, the one-mask merge `a ⊕ ((a ⊕ b) ∧ m)`, and an 18-way
  permutation.
- @maxalexweber1 (PRs #55, #58, #60, #61, #70, #114, #122, and the current record): the
  state as one string with θ, χ and ι on the whole state, ρ and π by slice, rotate and append,
  16-way bit-interleaving and its delta-swap transposition, slices of the doubled state, and
  the rounds bound once with their constants.
- @michele-nuzzi (PRs #56 and #59): 18-way lane-major, then 32-way bit-sliced permutations.
- @cardanobikes (PR #57): 32-way bit planes, and the measurement comparing them with
  lane-major layouts.
- @lodl (PR #62): slices of the doubled state in θ and χ, and a 16-way state with spare lanes
  so that χ's neighbours are plain slices.
- @logicalmechanism (PR #64): the permutation at any width (`kwide.py`), and the measurement
  showing that steps, not bytes, are most of the cost.
- @colll78 (PRs #69, #77, #86, #97, #107, #116): hand-written UPLC records that kept pushing
  the floor down.

The baseline Keccak in `bench/lib/baseline_keccak.ak` is the challenge's own, unchanged.
