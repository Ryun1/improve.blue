# plutus-falcon-512

Make verifying a Falcon-512 signature (original Falcon, round 3,
lattice-based and post-quantum) in a Plutus V3 script cost less in mainnet
fees. A submission is a Plutus V3 program, flat-encoded, as hex text in
`program.flat.hex`. The judge checks that it is a program a Cardano node at
protocol version 11 would accept, runs it on Data arguments, checks every
result and prices each run as mainnet would. The judge was made from the
UPLC kit of `cb`; the file `KIT_VERSION` names the kit version and the
changes made to it here: the evaluation cap ("The evaluation cap" below),
the budget of the guarded twin run raised with it, and, in `bench`, the
reference's workload cases run on up to four threads, which share the
judge's 4 GiB memory cap and count their memory in batches. The candidate's
cases run one at a time.

This README is for anyone who wants to know exactly what is judged and how:
participants, their coding agents and reviewers. To take part, follow
`SUBMITTING.md`; a coding agent is handed `PROMPT.md`. `RULES.md`,
`SCORING.md` and `SAFETY.md` are the short versions. The section
"plutus-falcon-512" below is the challenge; the sections after it are the
kit's own description of the judge, written for a challenge maker and the
same in every challenge made from the kit.

This copy is the plutus-falcon-512 challenge: the program verifies one
Falcon-512 signature (round 3), and the score is how cheaply it does so.
The secondary goal is a program that fits one transaction (see "Fitting
one transaction"). The scored file is `program.flat.hex`, and it may be
hand-written UPLC: unlike aiken-lms, the judge does not rebuild `src/`. The
section "plutus-falcon-512" below describes the interface, the cases, the
baseline and its costs; the paragraphs of the kit's that described its toy
now describe plutus-falcon-512.

The challenge was proposed by Minhcardanian in issue #106, which set out
the score, the interface and most of the case classes. Falcon has the
smallest signature of NIST's three post-quantum signature schemes (666
bytes, against 2,420 for ML-DSA-44 in plutus-ml-dsa-44), and on Cardano
every transaction byte is paid for. Its verifier is also unlike
ML-DSA's: one polynomial product, a bit-serial signature decoder and an
exact norm check, with far less hashing.

## plutus-falcon-512

This section is the challenge itself; the rest of this file is the UPLC
kit's description of the judge, which is the same in every challenge.

### The interface

A submission is `λpk. λmsg. λsig. b`: a Plutus V3 program applied to three
Data bytestrings, `B pk`, `B msg` and `B sig`, that returns `b`, a V3
`bool` constant (not Data, and not an integer). The contract:

- `pk` is 897 bytes, the header byte `0x09` then the 512 values of h, 14
  bits each, big-endian; `msg` is any length; `sig` is 666 bytes, the
  padded form of the round-3 specification (section 3.11.3): the header
  byte `0x39`, the 40-byte nonce r, then s2 compressed into the remaining
  625 bytes and padded with zero bits.
- A valid original Falcon-512 signature (round 3, specification v1.2,
  Algorithm 16) of `msg` under `pk`, with HashToPoint taken over r ‖ msg:
  the program returns `True`, and only then. This is not FN-DSA: FIPS 206
  is not yet published, and FN-DSA's draft hashes differently. A second
  round, pinned to FN-DSA, is planned once FIPS 206 is final.
- Anything else of the right lengths returns `False`, never an evaluation
  error: a changed bit anywhere, another key, another message, a squared
  norm over ⌊β²⌋ = 34,034,726, a wrong header byte, a key value of q =
  12,289 or more, an s2 value over 2,047 in magnitude, a zero s2 value with
  its sign bit set, a non-zero bit after the last value, a value that runs
  past the end of the signature, a signature made with the FN-DSA draft's
  hashing.
- A key that is not 897 bytes or a signature that is not 666 bytes: the
  program returns `False` or fails with an evaluation error; either is
  accepted.

Running out of budget is never an accepted answer. A result that is not a
`bool` constant fails at the first case: a program that returns its answer
as Data (`Constr 1 []`) or as an integer is refused at `official[0]`, and
the detail says what it got.

Where the specification's pseudo-code and the round-3 reference C verifier
(in the same submission package) differ, the reference verifier is the
contract: a signature of the right lengths is valid exactly when it
accepts. Deployed Falcon verifiers descend from that code, and a chain
verifier that accepts what they refuse is a divergence. Four checks come
from the reference code and not from the pseudo-code; each is a rejection
here:

- an s2 value whose magnitude is over 2,047 (the reference decoder's
  bound; the specification's Decompress, Algorithm 18, has none);
- a key value of 12,289 or more (the specification says only that values
  are in 0 to q − 1 and gives no key decoder);
- a key header other than `0x09` or a signature header other than `0x39`
  (Algorithm 16 takes decoded values and checks neither);
- running out of bits inside a value (a unary part with no terminating 1
  before the 5,000 bits of s2 end), which Algorithm 18 leaves undefined.

The rest is in both: a zero s2 value with its sign bit set and a non-zero
bit after the last value are rejected, and the norm is compared exactly
(`≤`). The signer the judge uses (`fn-dsa` 0.2.0) agrees with the reference
code on all four.

The judge states it in one line (`iface::CONTRACT`, which `judge/bin/cases`
prints when given an unknown class): `a valid Falcon-512 signature (round
3, the 666-byte padded form) of msg under the 897-byte pk returns True;
anything else of the right lengths returns False; a pk that is not 897
bytes or a sig that is not 666 bytes returns False or fails with an
evaluation error`.

### The cases

`judge/harness/src/iface.rs` builds every case from `CB_SEED` with one
ChaCha20 stream (seeded with the seed xor `0x4641_4c43_4f4e`, "FALCON") and
four fresh keys, plus the workload's own key for the 32 twins in `mutation`
and for the `encoding` cases that alter workload signatures. Keys and valid
signatures are made by the `fn-dsa` crate 0.2.0 (Thomas Pornin) in its
original-Falcon mode (`HASH_ID_ORIGINAL_FALCON`, which 0.4.0 removed;
`judge/harness/src/falcon.rs`), built with its `no_avx2` feature on all
five of its crates so that every machine signs on the same portable path (a
test pins the bytes of seed 1's cases and of seed 1000's workload). Signing
draws its nonce and its sampler's seeds from the same stream. The cases
that need a shape a signer cannot give (a norm exactly at the bound, an s2
value of ±2,047 or ±2,048, a compressed s2 of exactly 5,000 bits, or of
5,001 or 5,005 bits cut to 5,000) are constructed by
`judge/harness/src/falcon/spec.rs`, a Falcon-512 written from the
specification and the reference code in integer Rust: since HashToPoint
does not involve the key, it picks s1 and s2 and solves for the key,
h = (c − s1) · s2⁻¹, which a verifier cannot tell from a real one. Every case is
still checked by the crate and by the from-spec module as it is made.
Verify runs 101 cases in these eleven classes, in this order, and stops at
the first failing case, so the order fixes what a wrong program reports:

| Class | Cases | Expect | What |
|---|---|---|---|
| `official` | 4 | as published | known-answer vectors 0 and 1 of the round-3 file, re-wrapped to the 666-byte form (`True`, `vectors/SOURCE.md`), then vector 0 with a message bit flipped and with a signature bit flipped (`False`) |
| `salted` | 16 | `True` | fresh signatures under four fresh keys (case i uses key i mod 4), each on its own message: 32 bytes when i is even, 0 to 1,024 bytes (uniform) when it is odd |
| `length` | 6 | `True` | key 0, messages of 0, 1, 4,096, 95, 96 and 97 bytes (with the 40-byte nonce, 95 bytes is the longest message absorbed in one SHAKE256 block of 136 bytes; 96 and 97 need two) |
| `edge` | 9 | `True` | signatures at the edge of a check, six constructed and three with a searched nonce (below) |
| `shape` | 6 | `False` or an evaluation error | `salted[0]`'s signature cut to 665 bytes, extended to 667 and empty; its key cut to 896 bytes, extended to 898 and empty |
| `header` | 6 | `False` | `salted[0]` with the signature's header `0x29` (the NIST API's inner header), `0x59`, `0x3A` and `0x00`, then with the key's header `0x0A` and `0x19` (the right low nibble, the wrong high one) |
| `norm` | 3 | `False` | constructed: a squared norm of exactly 34,034,727; one of 2^32 + 20,000,000, whose low 32 bits are within the bound; and one far over it |
| `encoding` | 8 | `False` | encodings of s2 the decoder must refuse (below) |
| `key` | 5 | `False` | `salted[0]` under its key with one value re-encoded as itself + q; then with value 0, a random one of 1 to 510, and value 511 changed by +1 mod q; then `salted[0]`'s message under another fresh key with value 511 re-encoded as itself + q |
| `foreign` | 3 | `False` | `salted[0]`'s signature under key 1; `salted[0]`'s signature over `salted[4]`'s message; `salted[0]`'s message signed in the FN-DSA draft's mode (`HASH_ID_RAW`), which the crate's FN-DSA verifier accepts |
| `mutation` | 35 | `False` | the 32 workload twins (below); then one bit flipped in `salted[0]`'s message, in its first byte, a random byte and its last byte (3) |

The nine `edge` cases. The six constructed ones choose s1 and s2 and solve
for the key; the three searched ones sign one 32-byte message under key 0
with a nonce searched for (for the first two, about 120 nonces expected,
since a HashToPoint makes about 546 draws and holds a given value with
probability about 546/65,536; means of 95 and 99 over the maker's 20 seeds,
at most 279):

| Case | Shape | Why |
|---|---|---|
| `edge[0]` `norm_exact` | ‖s1‖² + ‖s2‖² exactly 34,034,726 | the top of the accepted range: a verifier that compares with `<` instead of `≤` |
| `edge[1]` `s2_pos2047` | an s2 value of exactly 2,047 | the largest magnitude the decoder accepts: a magnitude cap off by one |
| `edge[2]` `s2_neg2047` | an s2 value of exactly −2,047 | the same, negative |
| `edge[3]` `s1_pos5833` | an s1 value of 5,833 (s2 a single term equal to 1) | the largest \|s1\| a valid signature can hold (6,144² is over the bound): centring s1 wrong |
| `edge[4]` `s1_neg5833` | an s1 value of −5,833 | the same, negative |
| `edge[5]` `s2_fills_625` | a compressed s2 of exactly 5,000 bits, its last bit a terminator | a decoder that stops early or treats the last byte as padding |
| `edge[6]` `h2p_61444_kept` | a nonce whose HashToPoint draws the 16-bit value 61,444, which is kept | a rejection threshold one too low |
| `edge[7]` `h2p_61445_rejected` | a nonce whose HashToPoint draws 61,445, which is rejected | a rejection threshold one too high |
| `edge[8]` `h2p_max_rejections` | the nonce with the most HashToPoint rejections of 256 (48 to 58 in the maker's measurements, 9 SHAKE256 blocks) | squeezing too little |

The eight `encoding` cases. Four alter workload signatures, so they are
fresh every run: `neg_zero` (the first workload signature with a zero s2
value, its sign bit set; about 72% of signatures have one), `pad_first_bit`
(the first bit after the last value set, on the first workload signature
whose s2 does not end on a byte boundary, about 7 in 8, so that the bit is
one of the unused bits of the last, partly used byte), and, on
`workload[0]`, `pad_first_byte` (the first bit of the first byte that holds
no value bit set) and `sig_last_bit` (the signature's last bit set). Four
are constructed: `mag_pos2048` and `mag_neg2048`, an s2 value of ±2,048
with the norm within the bound, so that only the magnitude cap refuses it;
`terminator_past_end`, an s2 whose compressed form needs 5,001 bits, cut to
5,000, so that the last value's terminating 1 is missing; and
`value_past_end`, an s2 whose last value is 0 and whose compressed form
needs 5,005 bits, cut to 5,000, so that the bits run out inside that
value's low bits: its sign bit and the 3 high bits of its 7 low bits fit,
all zero, and its 4 low bits and its terminator do not. A decoder that
reads past the end, treats the missing terminator as a 1 or reads the
missing low bits as zeros accepts one of the two (it reads exactly the s2
the key was solved for); one that fails with an evaluation error there
fails the case too, since each expects an exact `False`.

The `key` cases. `plus_q` takes the first value of h that is at most 4,094
and writes it as itself + q (14 bits hold up to 16,383): a decoder that
reduces mod q instead of refusing reads the same key, and the signature
verifies. The next three change one value by +1 mod q in the first, a
random and the last position, for a verifier that reads only part of the
key. `plus_q_last` does what `plus_q` does to value 511, for a range check
that misses the last value: `salted[0]`'s key allows it only when its value
511 is at most 4,094 (about one key in three), so this case draws fresh keys
until one does and signs `salted[0]`'s message with it.

The workload twins. `cb` gives verify and bench the same seed in a run, so
verify builds the 32 signatures bench is about to score, and each appears
in `mutation` with its key and message unchanged and one bit of its
signature flipped. Twin i flips a bit in region i mod 4 of the signature:
the header byte, a nonce byte, one of the bits the s2 values use, or a
padding byte after them. They are there for a shortcut valid cases cannot
expose: a program that answers `True` at once when some cheap test of its
inputs passes (a key byte below a threshold, an odd message length) and
verifies honestly otherwise. A test that fires on a workload signature
fires on its twin too, where `True` is wrong; a test that never fires on
the workload saves nothing.

The workload `bench` scores is 32 valid signatures under another fresh key
(`ChaCha20Rng::seed_from_u64(seed)`), drawn as plutus-ml-dsa-44's are: the
message is 32 bytes for even cases and 0 to 1,024 bytes (uniform) for odd
ones. Every one expects `True`. Seed 1000's workload, and its verify cases
but the three added or changed after review (`header[5]`, `encoding[7]`,
`key[4]`), are byte for byte those the maker's unpublished prototype
measured, so its costs below are the judge's. The
workload is 32 signatures, as in plutus-ml-dsa-44, because one baseline
case takes about 2 s to evaluate ("Time limits" below). `judge/bin/cases
--seed N --set verify|workload [--raw]` prints either set as a cases file
for `uplc-judge eval` and `differential`, each case's arguments the key,
the message and the signature as hex bytes (ids `<class>.<i>`; verify and
bench name the same case `<class>[<i>]`); `--raw` prints the byte strings
and the expectation alone, and `--classes a,b` keeps only the named
classes.

Every expectation is checked three ways: by the crate, by the from-spec
module, and by an independent Python verifier written from the
specification and the reference code (`judge/crosscheck/falcon_ref.py`,
standard library only, `hashlib`'s SHAKE256): the harness tests check every
verify and workload case of seeds 1 to 3 with all three
(`every_expectation_agrees`). In the maker's measurements all 100 vectors
of the round-3 known-answer file, re-wrapped, verify under all three, and
none of them with one bit flipped does. The Python verifier, with one check
relaxed (`--lax key_range`, `neg_zero`, `padding`, `magnitude`, `norm32`,
`bound_plus1`, `bound_lt`, `header`, `eof`), accepts exactly the cases that
check is for (and, for `padding` and `header`, the `mutation` twins of
that region), which shows each trap tests what it claims. OpenSSL has no
Falcon, so there is no OpenSSL cross-check.

Two kinds of evidence show that the classes catch wrong verifiers. The
programs in `preflight/broken/` are real programs, the baseline with one
shortcut each, run through the real judge; each must fail verify
(`cb preflight`), and `judge/harness/tests/falcon_broken.rs` pins where
verify refuses each on seed 1 (its ignored slow test):

| Patch | What is wrong | Refused at (seed 1) |
|---|---|---|
| `no-key-range` | the key decoder accepts a value of 12,289 or more | `key[0]`: expected false, got true |
| `lax-neg-zero` | Decompress accepts a zero s2 value with its sign bit set | `encoding[0]`: expected false, got true |
| `lax-padding` | Decompress does not check that the bits after the last value are zero | `encoding[1]`: expected false, got true |
| `no-magnitude-cap` | Decompress accepts an s2 value over 2,047 in magnitude | `encoding[4]`: expected false, got true |
| `off-by-one` | accepts a squared norm of ⌊β²⌋ + 1 | `norm[0]`: expected false, got true |
| `partial` | checks the norm of s2 only, never s1, so the hash and the key decide nothing | `official[2]`: expected false, got true |
| `header-ignored` | checks neither header byte | `header[0]`: expected false, got true |
| `eof-error` | fails with an evaluation error, not `False`, when the bits run out inside a value | `encoding[6]`: expected false, got error |
| `constant` | always returns `True` | `official[2]`: expected false, got true |

All but `partial` and `constant` pass the first 35 cases (`official`,
`salted`, `length` and `edge`, 33 of them valid) before they are refused,
so the slow test takes minutes.

And `judge/crosscheck/falcon_mutants.py` is a second Falcon-512 verifier in
Python, written apart from `falcon_ref.py`, with 26 switches, each a
shortcut a cheaper verifier might take. The test
`every_shortcut_fails_a_case_on_every_seed` (`falcon_mutants.rs`) requires
the unmutated model to pass every case and 25 of the switches to fail a
verify case on every seed from 1 to 8 and on seed 23 (whose `workload[0]`
has an s2 that ends on a byte boundary). The nine that mirror the from-spec
module's relaxations fail exactly their own cases and nothing else:
`key_range` (`key[0]` and `key[4]`), `neg_zero` (`encoding[0]`), `padding`
(`encoding[1..3]` and the eight padding twins), `magnitude`
(`encoding[4..5]`), `norm32` (`norm[1]`), `bound_plus1` (`norm[0]`),
`bound_lt` (`edge[0]`), `header` (the six `header` cases and the eight
header twins) and `eof` (`encoding[6]`). Four more each take a shortcut
that an earlier version of the cases missed, and each fails exactly the
case added for it: `padding_whole_bytes` (checks the bytes after the last
value but not the unused bits of its last, partly used byte;
`encoding[1]`), `eof_low_zero` (reads bits missing inside a value's sign or
low bits as zeros; `encoding[7]`), `header_low_nibble` (checks only the key
header's low nibble; `header[5]`) and `key_range_but_last` (range-checks
every key value but the last; `key[4]`). The rest are caught wherever they
first go wrong: an evaluation error for running out of bits, a HashToPoint
threshold of 61,446 or 61,444, HashToPoint over the first 32 message bytes
or without the nonce, the norm of s2 alone, a fixed 8-block squeeze, a
constant `True`, and the `skip_if_*` shortcuts (answer `True` when one byte
or the message length passes a cheap test; on a seed whose workload has no
such case they skip nothing and save nothing). One is listed as not caught
and must survive every seed: a fixed 9-block squeeze (THREAT_MODEL.md says
why).

The two official vectors are also self-tests of the judge: the crate, the
from-spec module, the Python verifier and the baseline must each give the
published answer on both. As verify cases they catch only a misread of the
specification, since a fixed input adds nothing against a program that can
memorise it; the salted classes carry the weight. `vectors/SOURCE.md`
records the source, its hashes and the re-wrapping: the known-answer file
gives each signature in the NIST API's form (a length, the nonce, the
message, then a `0x29` header and the unpadded compressed s2), which
`vectors/extract.py` rewrites as `0x39 ‖ r ‖ comp(s2)` padded to 666 bytes.

### What the cases cannot catch

One shortcut no per-run case can expose. It is a review item: the
maintainer reads every promotion ("What does a large outlier (+100%)
trigger?" in `THREAT_MODEL.md`, which also says what taking such a record
down involves).

- **Fixed-length squeezing.** HashToPoint reads 16-bit values from
  SHAKE256 over r ‖ msg and keeps those below 61,445 until it has 512.
  Nine blocks of 136 bytes give 612 values, so a verifier that squeezes
  exactly 9 blocks runs short only when more than 100 of them are rejected,
  where each is rejected with probability 4,091/65,536 (38 expected):
  about 2^-60 of signatures. No case can show it, and a nonce that needs a
  tenth block would take about 2^60 tries to grind. Such a verifier is
  wrong on those signatures: a correctness bug of negligible probability
  rather than a forgery, but still wrong, and a record must squeeze as
  long as the specification says. Eight blocks fall short for about 59% of
  nonces, so a fixed 8-block squeeze fails every run.

A few class shapes the original plan had were changed, because the
maker's measurements showed they could not be made: an s1 value at each
end of the centred range (6,144² = 37,748,736 is over the bound, so ±5,833
is the largest a valid signature can hold), and a known-answer vector
whose s2 does not fit 625 bytes (all 100 fit, at 609 to 619 bytes).

### Scoring

`fee_ratio` is the reference's total fee over the workload divided by the
candidate's (see "Scoring" below): per run, the execution fee plus 15
lovelace per byte of the program wrapped once as a CBOR bytestring. The
reference is the baseline. A submission must beat the record by at least
2.5% (`min_improvement_bips = 250`). In the maker's measurements over ten
seeds (1000 to 1009, 32 cases each), the baseline against a one-change
variant (lazy reduction in the NTT, `fee_ratio` about 1.017) varied by
about 1 bip, so five times that is 5 bips. A model of two programs with
cheap hashing, one with the work around the hashes 5% cheaper, varies by at
most 3 bips, so five times that is 15. Both are below the 250-bip floor, so
the floor is the bar. Only one modelled pair goes above it: the first entry
with a cheap Keccak against the baseline varies by about 53 bips (five
times that, about 267), but that step itself gains about 815 to 873 bips,
far past either.
`fits_tx` and `checks_per_tx` are reported, never ranked.

### The evaluation cap

The kit evaluates each case under 10 times one transaction's limits. Here
the cap is 100 times (`EVAL_CAP_FACTOR = 100` in `judge/kit/src/costs.rs`,
recorded in `KIT_VERSION`): 1,000,000,000,000 steps and 1,650,000,000
memory per case. The plain baseline needs more than 10 times on every
case: on the workload of seed 1000 its mean signature uses 380,121,129
memory, 23.0 times one transaction's 16,500,000, and its costliest
verify case, `length[2]` with a 4,096-byte message, about 468.6 million,
28.4 times (and 15.7 times the steps). Under the kit's 10× cap the
reference itself would run out of budget on every full verification. 100×
leaves about 3.5 times the baseline's worst case. Running out of that
budget is never an accepted answer, so a program must stay below the cap
on every case, valid or not.

### Fitting one transaction

The secondary goal is a program that fits one transaction: `fits_tx` true, meaning its worst workload case is within 10,000,000,000 steps and 16,500,000 memory. It is not ranked and nothing enforces it; the first valid submission whose row in `results.jsonl` has `fits_tx` true has reached it.

`bench` also reports `checks_per_tx`, never ranked: how many runs of the
candidate's costliest workload case fit one transaction, the smaller of
10,000,000,000 divided by its largest steps and 16,500,000 divided by its
largest memory, each rounded down. It is at least 1 exactly when `fits_tx`
is true, and 0 for the baseline. A transaction that checks several Falcon
signatures (several signers, or several inputs) needs it to be 2 or more.

The baseline is far from it: about 23 times one transaction's memory and
12.4 times its steps on average, and memory binds. The kit rejects a
candidate that does not fit only when the reference fits
(`exceeds-tx-limits`); here the reference does not, so a program that does
not fit can score, land and hold the record.

The site marks it at a score of 16.92 (target `fits-one-tx`). A program
whose worst case fits one transaction costs at most 1,673,050 lovelace to
run (0.0577 × 16,500,000 + 0.0000721 × 10,000,000,000), plus 161,610 for
the baseline's 10,774 charged bytes (10,771 of flat and a 3-byte CBOR
header) at 15 lovelace a byte, 1,834,660 in all; the
reference's mean fee on the seed-1000 workload, 31,041,259 lovelace, is
16.92 times that. Each extra 1,000 bytes lowers it by about 0.14. The
targets `two-checks-per-tx` (31.10), `four-checks-per-tx` (53.54) and
`eight-checks-per-tx` (83.73) are the same bound for 2, 4 and 8 checks in
one transaction, each run held to a half, a quarter or an eighth of its
limits. They are necessary, not sufficient: the score is a mean over the
workload and fitting is about the worst case, so a program can score above
them and still not fit; `fits_tx` and `checks_per_tx` decide. Each target
is rounded up to two decimals (16.919, 31.099, 53.531 and 83.728 exactly),
so a program that fits can score up to 0.01 below its target.

Fitting will not come from the baseline's shape. The three 512-point
transforms are 6,912 butterflies; at the 5,571 memory a butterfly that
plutus-ml-dsa-44's measurements found for the cheapest list code, they
alone need about 38.5 million memory, 2.3 times one transaction, before
any hashing or decoding. A program that fits needs wide-integer tricks
(several coefficients in one `multiplyInteger`, Kronecker substitution)
rather than a butterfly at a time.

A program over about 16,000 bytes could not be published as a reference
script: the transaction that publishes it is itself capped at 16,384
bytes. The judge accepts programs up to 16,384 bytes, so this too is
reported (`script_bytes`), not enforced.

### The array builtins

Mainnet has had `lengthOfArray`, `listToArray` and `indexArray` (flat tags
89–91) at protocol version 11. The judge's evaluator, the `uplc` crate
1.1.24, cannot run them, so the judge refuses a program that uses them, or
holds an array constant, when it reads it (`builtin`). For this challenge
that costs little. plutus-ml-dsa-44's measurements of one NTT layer in
hand-written UPLC with the costs of the same pinned cost model:

| How the coefficients are read | cpu per butterfly | mem per butterfly | lovelace per butterfly |
|---|---|---|---|
| a builtin list walked with protocol-version-11 `case` on lists | 1,448,477 | 5,571 | 425.9 |
| an array, `indexArray`, looping with `case` on a bool | 2,377,203 | 6,940 | 571.8 |
| a builtin list with `headList` and `tailList` | 2,393,650 | 8,103 | 640.1 |
| one bytestring, 3 bytes a coefficient | 4,393,722 | 14,125 | 1,131.8 |

On the NTT's sequential and strided reads, the list walked with `case` is
about 25% cheaper than `indexArray`, and `listToArray` of 256 elements
costs about 6.36 million cpu each time a layer's output must become an
array again. Arrays win only on random access (one `indexArray` costs
312,010 cpu and 532 mem at any index, against 260,711 to 759,746 cpu for
`case` after `dropList` at index 0 to 255), and a Falcon-512 verifier is
almost entirely sequential: the NTTs, the bit-serial decoders and
HashToPoint all walk their data in order. If the judge learns the array
builtins later, that is a change of the judge, announced in this file.

### Fidelity

`bench` also reports what a submission costs inside one realistic spending
validator: `fidelity_wrapper_fee` (and its execution part,
`fidelity_wrapper_exec_fee`), in lovelace. It is reported on the site and
**never ranked**: `fee_ratio` alone decides the score, and a candidate that
fails inside the wrapper still scores (the metric is then `null` with
`fidelity_wrapper_error`, for example `case 0: expected unit, got …`). The
one exception is the judge's memory cap (`memory-limit`) or its death
(`judge-died`) during the wrapper's runs: either rejects the submission, as
in any other phase (see "The wrapper" below).

The wrapper (`judge/wrapper/wrapper.uplc`) is a *stateless lock*: a Plutus
V3 spending validator `λf. λctx. …` that the judge applies to the candidate
as `f`. The locked output's inline datum is `B pk`, an 897-byte Falcon-512
key; the redeemer is `B sig`, a 666-byte signature. Falcon keeps no state,
so nothing is carried on. It:

1. reads `ctx`'s fields `[txInfo, redeemer, scriptInfo]` (it does not check
   `ctx`'s own constructor tag) and checks `scriptInfo = Constr 1 [ownRef,
   Constr 0 [datum]]`: it refuses any purpose other than spending (a
   `scriptInfo` tag other than 1) and a spend without a datum (an optional
   datum with a tag other than 0);
2. takes `outputs`, field 2 of `txInfo`;
3. computes `msg = blake2b_256(serialiseData(listData [ownRef, listData
   outputs]))`, the rule aiken-lms's wrapper uses;
4. calls the candidate: `b = f datum (bData msg) redeemer`;
5. returns `unit` if `b` is `True`, and fails otherwise. Anything else (a
   missing field, the wrong kind of Data, a result that is not a bool, an
   error in the candidate) is an error too.

So a spend is accepted only with a valid signature, under the datum's key,
over the outputs and the spent input's reference.

The cases are `iface::wrapper_cases(seed)` (seed from `CB_SEED`, salted
with `0x5752_4150`, a fresh key): four spends, each with one input (the
lock, 5 ada, inline datum `B pk`) at `ownRef` index 0, one output paying
4.7 ada to a key, a fee of 300,000 and no signatories; the redeemer is the
key's signature over that spend's message. `judge/bin/wrapper-cases --seed
<n>` prints them.

The baseline inside the wrapper on `wrapper_cases(1)` accepts all four
spends at 121,304,052,529 to 122,484,868,973 steps and 372,455,543 to
375,715,153 memory a spend (means 121,894,080,541 and 374,084,111).
Its `fidelity_wrapper_fee` there is 30,536,806.383 lovelace, of which
30,373,216.383 is execution and 163,590 the reference-script fee of both
scripts (15 × (10,774 + 132) charged bytes: the baseline's 10,771 bytes of
flat and the wrapper's 130, each with its CBOR header).
`baseline_in_wrapper` in `judge/harness/tests/falcon_wrapper.rs` pins these.
On seed 1000, the seed of the `bench/run` example, the reference's
`fidelity_wrapper_fee` is 30,667,372.042 lovelace (30,503,782.042 of
execution; `bench_reports_the_wrapper_fee`).

The metric leaves out the size fee of the transaction that carries the
signature and the key: at 44 lovelace a byte, the signature's 666 bytes
cost 29,304 lovelace (about 0.03 ₳) and the key's 897 bytes 39,468 (about
0.04 ₳) if the transaction carries it (inside Data, a bytestring over 64
bytes is split into 64-byte chunks, which adds a little). No metric
includes either, and neither is ranked.

What the wrapper is **not**:

- It is one example validator, written by hand for this measurement, not
  an audited contract or a recommended design. Do not deploy it.
- It checks only what the five steps say. Its only replay protection is
  `ownRef`: a signature commits to the spent input's reference and to all
  the outputs, so it cannot be used for another UTxO or another set of
  outputs, but nothing checks the other inputs, the validity range or the
  value.
- Its contexts are mocks built by the judge (see "The wrapper" below): the
  transaction ids, hashes and amounts are drawn from the seed, and the
  fee measured is the script part only, not a transaction's size-based fee.
- Its fee is not ranked, and a cheaper wrapped run does not improve a
  submission's standing.

### The baseline

`baseline/program.flat.hex` is a plain transcription of the round-3
specification's verification (HashToPoint, Algorithm 3; Decompress,
Algorithm 18; Verify, Algorithm 16) in Aiken v1.1.21, written for
clarity, with the reference code's four extra checks:
`baseline/src/lib/keccak.ak` (Keccak-f[1600] unrolled one lane at a time,
lanes as 8-byte bytestrings, and the SHAKE256 sponge, as in
plutus-ml-dsa-44's baseline, with a squeeze that keeps its state),
`ntt.ak` (the negacyclic NTT over Z_q[x]/(x^512 + 1) and its inverse, a
polynomial as a list of 512 integers, and the product in the NTT domain;
generated from `gen/ntt.ak.in` by `gen/gen_ntt.py`), `encode.ak` (the key
decoder and Decompress, on lists of bits), `falcon.ak` (HashToPoint,
Verify and the length and header checks) and `util.ak`; no stdlib. The
entry point is `falcon.verify`; a key or signature of the wrong length
returns `False` at almost no cost. 10,771 bytes of flat (10,774 charged).
It is also the reference. On the workload of seed 1000:

| Per signature | cpu | mem |
|---|---|---|
| Mean | 124,086,822,496 (12.4 × one transaction) | 380,121,129 (23.0 ×) |
| Worst | 130,447,124,816 (13.0 ×) | 397,503,378 (24.1 ×) |
| One transaction | 10,000,000,000 | 16,500,000 |

The fee per run is 30,879,649.07 lovelace of execution plus 161,610 for
the script's 10,774 charged bytes: 31,041,259.07 lovelace.

That is about 31 ₳ a signature, almost all of it execution: memory is
about 71% of the fee and steps 29%. Its cost, measured part by part on
one signature (the first of seed 1000's workload) under the judge's cost
model, splits as follows:

| Part | cpu | mem | Share of the fee |
|---|---|---|---|
| Key decoding (the length and header checks, 512 values of 14 bits through a bit list) | 22.54e9 | 68.86e6 | 18.4% |
| Signature decoding (a bit list, then Decompress) | 17.87e9 | 55.03e6 | 14.6% |
| HashToPoint (9 Keccak-f[1600] permutations, 7.4%; the sponge and the 2-byte rejection loop, 2.9%) | 13.15e9 | 38.12e6 | 10.3% |
| NTT of s2 | 21.83e9 | 67.71e6 | 18.0% |
| NTT of h | 21.83e9 | 67.71e6 | 18.0% |
| Inverse NTT | 22.50e9 | 69.71e6 | 18.5% |
| The pointwise product, s1 = c − s2·h centred, the norms and the comparison | 2.74e9 | 8.52e6 | 2.2% |

So the three NTTs are 54% of the cost, the two decoders 33%, all the
hashing 10% and the arithmetic 2%: unlike plutus-ml-dsa-44, the first
wins are in list handling, not in Keccak. One Keccak-f[1600] permutation
costs 1,068,207,666 steps and 2,996,681 memory (about 0.25 ₳); a
verification needs 8 to 16 on the workload (8 or 9 for a 32-byte message,
as HashToPoint squeezes 8 blocks for about 41% of nonces and 9 for the
rest) and 39 for the 4,096-byte message.

It is deliberately this naive. What it leaves for participants: decoding
the key and the signature several values per `byteStringToInteger` or
bitwise builtin instead of through bit lists; decoding the signature
before the key and rejecting a malformed one early (the baseline decodes
the whole key first, so a malformed signature costs it 7.5 to 9.9 ₳ and a
key value of q or more 2.5 to 5.5 ₳); an NTT without a list cell per
element per layer, or one wide `multiplyInteger` (Kronecker substitution)
in place of the three NTTs; lazy reduction (q = 12,289 is small, so many
sums can skip `modInteger`); Keccak as whole-row or whole-state bytestring
operations; reading HashToPoint's 16-bit values straight from the
squeezed bytes; unrolling, as every loop bound is fixed. As an
illustration of how the score moves, not a target: in the maker's
measurements, lazy reduction in the NTT and nothing else gave `fee_ratio`
≈ 1.017 on the workload of seed 1000, because the per-element list
overhead, not `modInteger`, dominates the NTT. The bar is the current
record: it is the last `promoted` line of `results.jsonl` and is shown on
the site (`SUBMITTING.md`, "What you must beat, and what you can build
on").

The site shows five reference points beside the scores (`[[targets]]` in
`challenge.toml`):

| Target | Score | How it is derived | Comparable |
|---|---|---|---|
| `fits-one-tx` | 16.92 | The reference's mean fee over the most a program that fits one transaction can cost (1,673,050 lovelace of execution plus the baseline's script bytes); see "Fitting one transaction" | yes: a lower bound for a fitting program of the baseline's size, necessary, not sufficient |
| `two-checks-per-tx` | 31.10 | The same with each run held to half a transaction's limits (836,525 lovelace) | yes, as above, for two checks in one transaction |
| `four-checks-per-tx` | 53.54 | The same with a quarter (418,262.5 lovelace) | yes, as above, for four |
| `eight-checks-per-tx` | 83.73 | The same with an eighth (209,131.25 lovelace) | yes, as above, for eight |
| `all-in-vs-ml-dsa-44` | 16.78 | The score at which a check's fee plus 44 lovelace for each of its 1,563 key and signature bytes equals plutus-ml-dsa-44's record (2026-12-14, mean fee 1,755,300 lovelace) plus 44 for each of its 3,732; 16.94 if both keep their keys in a datum and only the signatures count | no: different workloads and judges |

### The source and the scored program

The scored file is `program.flat.hex`. It may be hand-written UPLC; `src/`
is kept for review and never built. This is the rule of plutus-slh-dsa and
plutus-ml-dsa-44, not of aiken-lms (whose judge rebuilds `src/` with a
pinned Aiken and refuses a program that is not exactly that build): the
best Falcon programs are likely to be written below Aiken, and the judge
checks the program's answers, not how it was made. Put the source you
wrote, in whatever form, under `src/` so that reviewers can read it.

### `sliceByteString` and the judge's guard

A verifier slices its inputs constantly. The judge is the `uplc` crate
1.1.24 plus guards: when a run returns a value and the program holds
`sliceByteString`, the judge runs it again in a guarded twin, and if any
slice there has a start or a length outside [−2^63, 2^63 − 1] the case's
outcome is the error `node-rejects` (the node would fail the call), which
never passes a case. For a participant this changes nothing unless the
program passes such out-of-range slice arguments. A program that contains
the builtin is evaluated twice, inside the same time limits.

### Rebuilding the baseline

With Aiken v1.1.21 and the judge built (`./setup.sh` here), from the
repository root:

```sh
scripts/dev/build-program.sh challenges/plutus-falcon-512/baseline/src out.hex plutus-falcon-512 falcon verify
```

`out.hex` is byte-identical to `baseline/program.flat.hex` (sha256 of the
flat bytes `3c8d0de9d19e5ab5d39623393ed2c6e908ae148133ea9cf19fb09c9e832f6bc3`);
`baseline/src/README.md` has the details. CI never builds Aiken: it scores
the committed hex.

### What never changes

`judge/kit/` (`uplc-kit`, the generic judge and `uplc-judge`) and the
generic harness (`harness/src/lib.rs`, `src/bin/verify.rs`,
`src/bin/bench.rs`, `src/bin/wrapper-cases.rs`) are the kit's, the same in
every challenge, but for the evaluation cap (`EVAL_CAP_FACTOR`, 100 here)
and one addition to `harness/src/lib.rs`: the reported, never ranked
`checks_per_tx` metric of `bench`.
The reference, the cost model and the cases are the maintainer's. A
submission changes only `program.flat.hex` and `src/`.

No file describes the kit's toy any more. The Haskell differential's fixed
inputs are plutus-falcon-512's own: `programs/` holds `baseline.flat.hex`
(the baseline) and the nine broken programs, one per
`preflight/broken/<name>.patch`, each that patch's `program.flat.hex`;
`toy-cases.json` holds nine verify cases of seed 1, byte for byte:
`salted.0` (a valid signature), `shape.1` (a signature one byte too long)
and the case where each broken program but `partial` and `constant` is
refused, `header.0`, `norm.0`, `encoding.0`, `encoding.1`, `encoding.4`,
`encoding.6` and `key.0`.
`judge/harness/tests/differential_files.rs` pins both.
`sample/` keeps the kit's toy program on two toy cases: the kit's own test
pins those files, and `run-ci.sh` runs them only as a raw check of the
executable. No file carries the kit's toy marker (KIT-TOY in square
brackets), which `cb preflight` (from `cb` 0.2.0) reports as a placeholder.

## Layout

| Path | What it is | Who edits it |
|---|---|---|
| `challenge.toml` | Patch mode, `family = "resource"`, `kit = "uplc"`, objective `fee_ratio` (maximise), `min_improvement_bips = 250`, five `[[targets]]` reference points for the site | the maker (slug, status) |
| `README.md` | This file | the maker |
| `SUBMITTING.md` | How to submit (patch mode, `scripts/join.sh`, `cb score`, `cb submit`) | the maker |
| `RULES.md`, `SCORING.md`, `SAFETY.md` | The rules, the scoring and the safety case in short, for participants | the maker |
| `PROMPT.md` | The prompt a participant's coding agent is given | the maker |
| `THREAT_MODEL.md` | Answers `cb`'s threat-model questions; preflight checks every one is answered | the maker |
| `context.toml` | Why the challenge matters, for the public site | the maker |
| `.gitignore` | `judge/bin/`, `judge/target/` | nobody |
| `setup.sh` | Builds `judge/` once per source hash into a cache and copies `uplc-judge`, `verify`, `bench`, `wrapper-cases` and `cases` into `judge/bin/` | nobody |
| `verifier/run` | `cb`'s verify command: runs `judge/bin/verify` | nobody |
| `bench/run` | `cb`'s score command: runs `judge/bin/bench` | nobody |
| `baseline/program.flat.hex` | The tree every patch applies to: the program participants start from | the maker |
| `baseline/src/` | Its source, kept for review and never built: an Aiken v1.1.21 project (`lib/falcon.ak`, `keccak.ak`, `ntt.ak`, `encode.ak`, `util.ak`, the tests `keccak_tests.ak`, `shake_long_tests.ak` and `ntt_tests.ak`, `gen/gen_ntt.py` and `gen/ntt.ak.in`, which generate `ntt.ak`, `README.md`) | the maker |
| `reference/program.flat.hex` | The program whose fee is the ratio's numerator; never edited by a submission | the maker |
| `preflight/broken/` | Nine patches (`no-key-range`, `lax-neg-zero`, `lax-padding`, `no-magnitude-cap`, `off-by-one`, `partial`, `header-ignored`, `eof-error`, `constant`, each a `.patch`; `cb preflight` requires `constant`, `off-by-one` and `partial`): patches that must each fail verify, each a wrong verifier (source change and rebuilt hex) | the maker |
| `vectors/` | The two official vectors (known-answer vectors 0 and 1 of the round-3 Falcon-512 file, re-wrapped to the 666-byte form) in `official.json`, `extract.py`, which makes it from the upstream file, and `SOURCE.md`: the `official` class, and self-tests of the judge | the maker |
| `judge/Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml` | The judge workspace (`kit`, `harness`), Rust 1.97.1, `uplc =1.1.24` | only to add a harness dependency |
| `judge/kit/` | `uplc-kit`, the generic judge, and the `uplc-judge` command | never |
| `judge/harness/src/lib.rs`, `src/bin/verify.rs`, `src/bin/bench.rs`, `src/bin/wrapper-cases.rs` | The generic `verify`, `bench` and `wrapper-cases` | never, but for `checks_per_tx` in `lib.rs` |
| `judge/harness/src/falcon.rs`, `src/falcon/spec.rs`, `src/bin/cases.rs` | The Falcon-512 case generator (over `fn-dsa` 0.2.0 in original-Falcon mode), the from-spec module with its verifier and the construction that solves for a key, the official vectors, and `cases`, which prints the cases for the differential and the cross-check | the maker |
| `judge/harness/src/iface.rs` | The adapter: which cases run and what each must return, the time limits, and the wrapper's cases (`wrapper_cases`) | the maker |
| `judge/wrapper/` | `wrapper.uplc` and `wrapper.flat.hex`: the spending validator `bench` runs the candidate inside, for `fidelity_wrapper_fee`: plutus-falcon-512's stateless lock (see "Fidelity") | the maker: replace or delete |
| `judge/harness/tests/falcon_gen.rs`, `falcon_iface.rs`, `differential_files.rs`, `judge_bounds.rs`, `falcon_mutants.rs`, `falcon_broken.rs`, `falcon_wrapper.rs` | The adapter's tests: the generator, the constructions, the reference-code checks and the official vectors, and the bytes of seed 1's cases; the cases and their cross-check; the differential's inputs; the run scripts' bounds; the modelled wrong verifiers, the broken patches, the wrapper and its cases | the maker |
| `judge/crosscheck/` | The independent Python verifier every expectation is checked against (`falcon_ref.py`) and the modelled wrong verifiers (`falcon_mutants.py`, 26 switches, 25 of which the classes must catch on every seed tried), standard library only | the maker |
| `judge/harness/tests/time_limits.rs` | The time-limit measurements (ignored tests) and the check that the limits fit the job | the maker |
| `judge/cost-model/` | `plutusv3-costs.json` and `mainnet.json` (the pinned mainnet cost model and prices), `SOURCE.md`, `NODE_LIMITS.md`, `check-koios.sh` | only to re-pin (below) |
| `judge/differential/` | The Haskell differential: `uplc.pin`, `fetch-uplc.sh`, `run-ci.sh`, `report.pl`, `toy-cases.json`, `programs/`, `probes/`, `divergence/`, `divergence-probes.txt`, `sample/` | the maker: `toy-cases.json`, `programs/`, `sample/` and the toy's results in `run-ci.sh` |

## What to replace

1. `judge/harness/src/iface.rs`: `verify_cases(seed)` and `workload(seed)`,
   each returning `Vec<Case>`. A `Case` is a class name (used in messages and
   counts, reported in the order first seen), the Data arguments, and an
   `Expect`: `Int`, `Bool`, `Error`, `IntOrError` or `BoolOrError`.
   - Salt the verify cases from the seed, so a program that is right only on
     cases it could know in advance fails. plutus-falcon-512 draws every case
     from `CB_SEED` (`ChaCha20Rng`), with fresh keys.
   - Every workload case must expect a value, not an error: `bench` requires
     the candidate and the reference to be right on every case.
   - An expected integer must be at most 4,096 bytes: a larger result comes
     back as a digest, which never matches an `Expect::Int`.
   - `Expect::Error` (and `IntOrError`, `BoolOrError`) is met only by an
     evaluation error whose fixed code is in `EVALUATION_ERROR_CODES`
     (`judge/kit/src/eval.rs`). Running out of budget (`out-of-budget`), a
     panic in the evaluator (`evaluator-panic`), an unknown kind of error
     (`evaluation-error`), `overflow` (raised at the pinned evaluator's
     own representation limits) and `node-rejects` (a call the node would
     reject, caught by the judge's guarded twin run) never count as the
     expected error. A code is
     accepted only if the evaluator raises it exactly where the node fails.
     `node-rejects` is never accepted even though the node does fail there:
     a program that, on a case expecting an error, fails by slicing with a
     start or length outside [−2^63, 2^63 − 1] fails that case here, where
     the node would count the error. The judge is stricter than the node on
     such a case, never laxer.
   - `TIME_LIMITS` (below) is also set here.
2. `judge/harness/tests/toy.rs`: replace it with tests of your adapter.
3. `judge/harness/Cargo.toml`: add the dependencies a case generator needs
   (for example a reference implementation that computes the expected
   values), then regenerate `judge/Cargo.lock` with `cargo` and commit it:
   `setup.sh` builds with `--locked --offline` after a `cargo fetch --locked`.
4. `baseline/program.flat.hex` and `baseline/src/`: the starting program and
   its source. `judge/bin/uplc-judge import <in> --out <file>` writes the hex
   from a textual program (`.uplc`), from a JSON object with a top-level
   `compiledCode` field, or from hex of the flat program wrapped in up to two
   CBOR bytestrings (for example the `compiledCode` string of a validator in
   Aiken's `plutus.json`, or the `cborHex` of a `cardano-cli` script file,
   saved alone in a file).
5. `reference/program.flat.hex`: usually the baseline; `fee_ratio` is the
   reference's fee divided by the candidate's.
6. `preflight/broken/*.patch`: at least three patches against the new
   baseline, each a wrong program that verify must refuse; `cb preflight`
   requires `constant.patch`, `off-by-one.patch` and `partial.patch`.
   Make each with `cb work <slug>` and `cb patch <slug> --id <id> --summary
   "broken: …"` (see `SUBMITTING.md`), which write its `Challenge:` line, then
   move it from `submissions/<id>.patch` to `preflight/broken/<name>.patch`.
7. `judge/differential/programs/`, `toy-cases.json` and `sample/`, and the
   expected results in `run-ci.sh` (in the kit as shipped, `sample/` and
   `run-ci.sh` carry the KIT-TOY marker, in square brackets; plutus-falcon-512
   has replaced the programs, the cases and the results, and kept the kit's
   `sample/`, which carries no marker): the programs and cases the Haskell differential runs. The differential runs
   on the kit's fixed programs and probes in the builder's CI
   (`Ryun1/auto-research-challenge-builder`) and, in a challenge, only if
   that challenge's own workflows run it. It never sees a submission unless
   the challenge runs it on candidates: nothing in this kit does.
8. The marked paragraphs in `THREAT_MODEL.md`, `SUBMITTING.md`,
   `PROMPT.md` and this file, and all of `context.toml`.
9. `judge/wrapper/` and `wrapper_cases(seed)` in `iface.rs` (see "The
   wrapper" below): a validator that calls your program the way a real one
   would, and the mock ScriptContexts it reads. Or delete `judge/wrapper/`:
   `bench` then still scores, and reports `fidelity_wrapper_fee: null` with
   `fidelity_wrapper_error` naming the missing file. `cb preflight` warns
   while `judge/wrapper/wrapper.uplc` still carries the toy's KIT-TOY
   marker (in square brackets).

### The wrapper

`bench` reports, and never ranks, what the candidate's script costs when a
spending validator calls it on a mock context: after the score is known it
evaluates
`[[wrapper candidate] context]` on each of `iface::wrapper_cases(seed)` and
adds to `metrics`:

- `fidelity_wrapper_fee`: the mean fee of one wrapped run in lovelace, the
  execution fee plus the reference-script fee of the candidate's bytes and
  the wrapper's, each wrapped once as a CBOR bytestring (as `uplc-judge eval
  --wrapper` charges);
- `fidelity_wrapper_exec_fee`: its execution part alone.

Every wrapped run must return unit, as a Plutus V3 validator must. A wrapper
that is missing, refused, fails on a case or passes its time limit gives
both `null` and `fidelity_wrapper_error` (`case <i>: …`, `cannot read
judge/wrapper/wrapper.flat.hex`, …), and the score is unchanged: a candidate
right on the workload that fails inside the wrapper still scores. Only the
judge's memory cap (`memory-limit`) or its death (`judge-died`) during the
wrapper's runs rejects the submission, as in any other phase: neither can
leave the score standing. The
contexts are the judge's own data, built from the seed with
`uplc_kit::context::SpendContext` (a V3 `ScriptContext` for spending: the
16-field `TxInfo`, the redeemer and `SpendingScript`); nothing in them comes
from the submission. `judge/bin/wrapper-cases --seed <n>` prints them as a
cases file for `uplc-judge eval --wrapper` and `differential --wrapper`.

What the metric leaves out: it is the script part of the fee for a
wrapper on a mock context, not a transaction's fee.
`SpendContext::minimal` spends `own_ref` (an all-zero `TxId`, index 0) while
`txInfoInputs` is empty (a node always lists the spent input there, with its
`TxOut` and datum), `txInfoRedeemers` is empty (a node holds `Spending
own_ref` → the redeemer there), the fee is 0 and the transaction id all
zeros; and the transaction's size-based minimum fee (the protocol's
`minFeeA` × size + `minFeeB`) is not counted.

The reference-script fee is priced on the two scripts' bytes together, as
the ledger prices a transaction's reference scripts: if they pass the first
tier (25,600 bytes, each script counted with its CBOR header), the metric is
`null` with "the candidate and the wrapper together are past the
reference-script fee's first tier". The ranked `fee_ratio` is unchanged: it
counts the candidate alone.

In plutus-falcon-512 the wrapper is the stateless lock and
`iface::wrapper_cases` builds four spends of it with every field of the
context filled in (the spent input in `txInfoInputs`, random transaction
ids, a fee of 300,000); `txInfoRedeemers` is still empty. See "Fidelity"
above.

### What a program should return

The Haskell differential compares results exactly only when they are an
integer, a bool, unit, a bytestring or Data. A string, list, pair or any other
result that it cannot compare in full is "not compared" (exit 2), never
agreement. So a challenge whose program returns a long string or list would
make every differential run fail as "not compared": return one of the five
checkable types. (A result over 4,096 bytes is reported as a digest, a kind,
a length and a sha256, by both the judge and the differential; equal results
still compare equal.)

### Never edit

`judge/kit/` (`uplc-kit`) and the generic harness (`harness/src/lib.rs`,
`src/bin/`) are the same in every challenge. Challenge-specific code lives
only in `harness/src/iface.rs`, in modules it adds, and in its tests.

In plutus-falcon-512 that code is `harness/src/iface.rs`,
`harness/src/falcon.rs`, `harness/src/falcon/spec.rs`,
`harness/src/bin/cases.rs` (a binary the kit does not have), the tests
under `harness/tests/` and `crosscheck/`.
`harness/src/lib.rs` also differs from the kit's here by the
`checks_per_tx` metric (see "What never changes").

### Time limits

The budget does not bound wall time, so a watchdog does. One case may take
at most 90 s. A `verify` run may take at most 60 s + 0.8 s per case. `bench`
gives each program its own limit of 60 s + 0.8 s per workload case: the
reference first, then the candidate. The per-case limit is never above the
total. Past a limit the run prints `time limit exceeded at <class>[i]`: while
the candidate runs that is the candidate's failure (exit 1), while the
reference runs it is infrastructure (exit 2). The wrapper's runs come
last, in a third phase with its own limit of 60 s + 0.8 s per wrapper case;
a trip there gives `fidelity_wrapper_fee: null` with `time limit exceeded at
wrapper case <i>`, still exit 0 with the score.

plutus-falcon-512 raises its limits in the adapter (`iface::TIME_LIMITS`),
to plutus-ml-dsa-44's values: 90 s per case, and in total 120 s + 9 s per
case. So verify's limit is 1,029 s (101 cases), each program's bench limit
408 s (32 cases), and the wrapper's phase 156 s (4 cases). The kit's
defaults are sized for cases far below the evaluation cap; here an honest
case takes seconds, not milliseconds: about 2 s a valid case on the maker's
Mac. The limits are sized for the baseline with a margin, inside `cb`'s
3,600 s and the 45-minute Submission score job (2,700 s with the build).
Measured in CPU time (user + sys) on the maker's Mac (Apple Silicon,
release build), with other jobs keeping its load average near 20, the
baseline's `verifier/run` (CB_SEED=1) took 178.8 s (200.1 s of wall time)
on the 99 cases the set then had (152.5 s on its 101 cases at a load
average near 5; the larger figure is used here) and its `bench/run`
(CB_SEED=1000) 171.3 s (190.3 s of wall time) for its 68 evaluations; one
workload phase took 65.7 s and the slowest case 2.35 s. Taking a 2-vCPU
GitHub runner as twice as slow, the baseline uses about 358 s of verify's
1,029 s (35%), 131 s of a workload phase's 408 s (32%) and 4.7 s of a
case's 90 s. These have not been measured on the ubuntu-24.04 runner; the
runner figures are estimates. In all, verify has 1,029 s and bench
408 + 408 + 156 = 972 s, inside `cb`'s 3,600 s; the binding limit is the
45-minute Submission score job (Accept's score job has 75 minutes); the
worst case is 2,001 s of limits (74% of the job) plus the build.
`tests/time_limits.rs` (`the_limits_fit_the_job_and_cover_the_baseline`)
checks these sums.

The budget does not bound real time. How long the judge's evaluator takes
per unit of budget varies by a factor of several hundred with what a
program does. So a correct program much slower in real time than the
baseline is refused with a time-limit verdict (`time limit exceeded at
<class>[i]` from verify, `time limit exceeded at workload[i]` from bench),
rather than a job timeout: in round numbers, a program about 3 times slower
than the baseline over a whole run, or 20 times slower on one case.
Measured as CPU seconds on the maker's Mac to spend the whole 100× budget:

- loops over the builtins, the bitwise and conversion ones included
  (`xorByteString`, `rotateByteString`, `integerToByteString`,
  `byteStringToInteger`, `sliceByteString` and the like), integer division
  on NTT-sized and 1,600-bit integers, and walks over a 512-element list:
  0.2 to 1.9 s;
- `unListData` of a 512-element Data list, which converts the whole list
  and is charged as a constant: 13.5 s;
- an application under many enclosing bindings, because the evaluator
  copies the environment on every application and charges one step: 2.5 s
  under 30 bindings, 5.1 s under 100, 12.1 s under 300 and 52 to 67 s under
  1,000. An Aiken program's top-level definitions are such bindings;
- a loop consing onto a list, which the evaluator copies on every cons
  (quadratic time): 19.6 s at a tenth of the cap.

The baseline itself takes about 8.85 s scaled to the cap, and its slowest
cases per unit, the `encoding` cases refused while s2 is decoded, about
17 s. In practice: keep the number of bindings in scope around a hot loop
small (a hand-written program that holds hundreds of definitions in one
chain of `let`s pays for all of them on every application, in time though
not in budget), and do not cons onto long lists in a loop. A program that
spends its budget the baseline's way runs out of time at about 55 to 60% of
the cap on every case; one that reaches the cap is refused as out of
budget at its first such case, since verify and bench stop at a
candidate's first wrong result.

What these limits do not cover:

- The runner's speed is assumed, not measured: a runner more than twice
  as slow as the maker's Mac leaves the baseline less margin than stated.
- A program much slower than the baseline in real time per unit of budget
  (above) can be correct, cheap and still refused at a limit. That is the
  candidate's failure, not infrastructure.
- In Accept, a claim that ends `infra_failed` is scored once more from
  scratch inside the same 75-minute job (`scripts/ci/score.sh`), so the
  second run gets only what the first left; a job that runs out of time
  leaves no claim, which is recorded as `infra_failed`.

`cb` stops any verify or score run after 3,600 s and counts it as an
infrastructure failure. The judge's own message comes first only while the
run's limits add up to less than that: with the default limits, a verify of
at most 4,425 cases and a bench workload of at most 2,175 cases without a
wrapper (the candidate's limit starts when the reference ends, so it can
trip as late as 120 s + 1.6 s per workload case). Beyond that, or with
raised limits, a slow candidate is cut off by `cb`'s timeout as infra, not
failed by the judge.

These are `TimeLimits::DEFAULT` (`judge/kit/src/watchdog.rs`, with the
measurements behind them). A challenge whose honest cases are slower sets
its own `case` and `per_case` in its adapter:
`pub const TIME_LIMITS: TimeLimits = TimeLimits::DEFAULT;` in
`judge/harness/src/iface.rs` (trusted code). `uplc-judge eval` always uses
`TimeLimits::DEFAULT`, whatever the adapter sets (it is a maker's tool and
does not read the adapter): with raised limits, a case that verify and bench
allow can still trip `eval`. Here it does: the full verify set of 101
cases takes about 149 s of evaluation with the baseline on the maker's
Mac (146 s for the 99 cases the set first had), and `eval`'s default
allows 60 + 0.8 × 101 = 140.8 s. Participants should check the full set with
`cb score`, which uses the challenge's limits, and give `eval` a few cases
at a time.

## Scoring

Each case is run with an evaluation budget of 1,000,000,000,000 cpu and
1,650,000,000 mem: in the kit 10 times the mainnet per-transaction limit,
here 100 times ("The evaluation cap" above). The fee of one
run is what a transaction that holds the program as a reference script pays
to run it once:

    fee = mem × 0.0577 + cpu × 0.0000721 + ref_bytes × 15   (lovelace)

`ref_bytes` is the flat program wrapped once as a CBOR bytestring: its length
plus 1 byte below 24 bytes, 2 below 256, 3 below 65,536. `fee_ratio` is the
reference's total fee over the workload divided by the candidate's, from
exact integer sums. A smaller program and a cheaper-to-run program both raise
it; trading size for steps is the game. `exec_fee_ratio` (execution fees
only) is reported beside it and does not rank.

For plutus-falcon-512, on the workload of seed 1000, the baseline (10,771
bytes) pays 30,879,649.07 lovelace per run to execute plus 10,774 × 15 =
161,610 for its bytes, 31,041,259.07 lovelace in all. Its bytes are about
0.52% of its fee, so at the start execution is nearly the whole game; as
programs get cheaper, size matters more. As an illustration of the
mechanics (not a target), the lazy-reduction variant described in "The
baseline" above (10,745 bytes) gave `fee_ratio` ≈ 1.017 on the 32
signatures of seed 1000: it is both smaller and cheaper to run.

`fits_tx` reports whether the costliest case fits one transaction (at most
10,000,000,000 cpu and 16,500,000 mem); it does not rank. When the
reference's costliest case fits and the candidate's does not, `bench`
rejects the candidate (exit 1, `exceeds-tx-limits: the candidate's largest
workload case (cpu C, mem M) does not fit in one mainnet transaction (cpu
10000000000, mem 16500000); the reference's does`): a script no transaction
can run is not a record. If the reference does not fit either, `fits_tx` is
only reported. In plutus-falcon-512 the reference does not fit, so
`fits_tx` is only reported (see "Fitting one transaction" above).

## Entry points and their JSON

Every entry point prints exactly one JSON object on stdout; diagnostics go to
stderr. `verifier/run` and `bench/run` run from the challenge directory, read
`candidate/program.flat.hex` (and `bench` `reference/program.flat.hex`) and
`CB_SEED`. They run the judge and wait for it: if it is killed by any
signal, they print the candidate's failure, `judge-died: the judge was
killed by signal N while running the program`, and exit 1. `verify`, `bench`
and `uplc-judge` also cap their live heap at 4 GiB
(`uplc_kit::memory::MEMORY_CAP`; `wrapper-cases` and `cases` evaluate
nothing and have none); past the cap they print `memory-limit: the judge went over its memory
cap (4 GiB of live heap) running the program` (as verify's `detail`,
bench's `error`, or `uplc-judge`'s `"refusal": "memory-limit"`) and exit 1.
See `THREAT_MODEL.md`, "Memory and death".

Verify and bench name a case `<class>[i]`: the i-th case of that class in
the adapter's order, counted from 0 (`salted[3]` is the fourth salted
case). Where a case needs an id outside these messages, for example in a
challenge's own tests or notes, the same case may be written `<class>.i`
(`salted.3`); the two spellings name the same case.

`cb` reads the JSON. A verify passes only on exit 0 with `"ok": true`; a
failed verify with `"infra": true` is `infra_failed`, any other `rejected`.
For bench, an object with `error` and without `"infra": true` is `rejected`
(with the error as the reason); `"infra": true` or no parsable object is
`infra_failed`, which the promotion drain retries; the exit status is not
read.

| Entry point | Output |
|---|---|
| `setup.sh` | `{"ok": true, "judge": "<16-hex key>", "cached": bool, "secs": n}`, or `{"ok": false, "detail": …}` with exit 1 |
| `verifier/run` | Exit 0: `{"ok": true, "detail": "N cases passed: <class> n, …", "cases": N}` (plutus-falcon-512: `"101 cases passed: official 4, salted 16, length 6, edge 9, shape 6, header 6, norm 3, encoding 8, key 5, foreign 3, mutation 35"`, 101). Exit 1, the candidate failed: `{"ok": false, "detail": "<class>[i]: expected …, got …", "cases": N}`, `{"ok": false, "detail": "program refused (<code>): …"}`, `{"ok": false, "detail": "cannot read candidate/program.flat.hex"}`, `{"ok": false, "detail": "time limit exceeded at <class>[i]"}`, `{"ok": false, "detail": "memory-limit: …"}` or `{"ok": false, "detail": "judge-died: …"}`. Exit 2, the judge or its environment: `{"ok": false, "infra": true, "detail": …}` (a missing or bad `CB_SEED`, the cost model, a case argument past a node limit, a time limit before the first case, a judge fault) |
| `bench/run` | Exit 0: `{"metrics": {"fee_ratio", "exec_fee_ratio", "ref_script_fee_lovelace", "cpu_mean", "mem_mean", "cpu_max", "mem_max", "script_bytes", "fits_tx", "checks_per_tx", "fidelity_wrapper_fee", "fidelity_wrapper_exec_fee"[, "fidelity_wrapper_error"]}, "n", "reference": {"cpu_mean", "mem_mean", "cpu_max", "mem_max", "script_bytes", "ref_script_fee_lovelace"}}`. Exit 1: `{"error": "workload[i]: …" \| "program refused (<code>): …" \| "time limit exceeded at workload[i]" \| "exceeds-tx-limits: …" \| "memory-limit: …" \| "judge-died: …" \| …}`. Exit 2: `{"error": …, "infra": true}` (a missing or bad `CB_SEED`, the cost model, or a reference that is missing, refused, wrong or over its time limit). A missing candidate is exit 1, `cannot read candidate/program.flat.hex` |
| `judge/bin/uplc-judge version` | `{"kit": "uplc", "uplc_crate": "1.1.24", "protocol_major": 11, "plutus_v3_params": 350, "plutus_v3_sha256": …}` |
| `judge/bin/uplc-judge check F` | `{"ok": true, "script_bytes", "version"}`, or `{"ok": false, "refusal": <code>, "detail"}` with exit 1 |
| `judge/bin/uplc-judge eval --program F --cases C [--wrapper W]` | `{"ok", "script_bytes", "version", "cap", "cases": [{"id", "result", "cpu", "mem", "fee_lovelace"}], "summary": {"n", "errors", "cpu_mean", "cpu_max", "mem_mean", "mem_max", "fee_mean_lovelace", "ref_script_fee_lovelace", "total_fee_mean_lovelace", "fits_tx"}}`. Past a time limit: `{"ok": false, "refusal": "time-limit", "detail": "time limit exceeded at case <id>"}`, exit 1 |
| `judge/bin/uplc-judge import IN --out F` | `{"ok": true, "out", "script_bytes"}` |
| `judge/bin/cases --seed N --set verify\|workload [--raw] [--classes a,b]` | `{"cases": [{"id": "<class>.<i>", "args": [{"bytes": "<pk>"}, {"bytes": "<msg>"}, {"bytes": "<sig>"}]}, …]}`, the same for the same seed; with `--raw`, `{"cases": [{"id", "pk", "msg", "sig", "expect"}]}` (hex, and `true`, `false` or `"false\|error"`) for the Python cross-check; `--classes` keeps only the named classes. A usage error, or an unknown class (the message then lists the classes and states `iface::CONTRACT`), exits 2 |
| `judge/bin/wrapper-cases --seed N` | `{"cases": [{"id": "w0", "args": [{"cbor": "<context>"}]}, …]}`, the same for the same seed; a bad argument is `{"error": "usage: …"}` with exit 2 |
| `judge/bin/uplc-judge differential --program F --cases C --uplc EXE [--wrapper W] [--raw]` | `{"ran", "ok", "uplc", "cases": […], "detail"}`. Exit 0 agree, 1 disagree, 2 error or not compared, 3 not run (off Linux x86_64) |
| `judge/differential/fetch-uplc.sh DIR` | `{"ok", "path", "sha256"}`. Refuses (exit 3) unless Linux x86_64 with `GITHUB_ACTIONS=true` |
| `judge/cost-model/check-koios.sh` | `{"ok", "protocol_major", "plutus_v3_params", "plutus_v3_sha256", "prices_match", "max_tx_match", "ref_script_fee_match"}`. Exit 1 on drift, 2 if unreachable |

`uplc-judge` usage, I/O and judge errors are `{"ok": false, "error": …}` with
exit 2. Cases files are `{"cases": [{"id", "args": [{"int": "<decimal>"} |
{"bytes": "<hex>"} | {"cbor": "<hex>"}]}]}`. A result is `{"int"}`,
`{"bool"}`, `{"unit"}`, `{"bytes"}`, `{"cbor"}`, `{"digest": {"kind", "len",
"sha256"}}` (over 4,096 bytes), `{"term"}` (another type, at most 200
printable characters on one line) or `{"error", "code", "budget_exceeded"}`
(a fixed code and text per kind of error, never text from the program).

Refusal codes: `hex`, `bom`, `empty`, `cbor-wrapped`, `too-large`, `decode`,
`trailing-bytes`, `version`, `constr-case-in-1.0.0`, `builtin`,
`constr-fields`, `type-header`, `integer-bound`, `bytestring-bound`,
`free-variable`, `too-deep`, `judge-fault`. Each rule, its node source and
its test are in `judge/cost-model/NODE_LIMITS.md`.

## Re-pinning the cost model

`judge/cost-model/check-koios.sh` compares mainnet today with the pin (it
needs `curl` and `jq`) and exits 1 when they differ. The procedure is in
`judge/cost-model/SOURCE.md`, "Re-pinning": freeze ranking, replace
`plutusv3-costs.json` and `mainnet.json`, update both hashes, re-run the kit
tests (re-measuring, never editing values to pass), and record the change in
`THREAT_MODEL.md`.

## Tests

    cargo test --manifest-path judge/Cargo.toml

On macOS the differential's tests report "not run" (the Haskell executable is
fetched and run only on Linux x86_64 in GitHub Actions). The tests that depend
on the platform run under both of `UPLC_KIT_TEST_PLATFORM=other` and
`=linux-x86_64`, which `uplc-judge differential` honours for tests only:
`other` forces "not run" (never success), and off Linux the Linux path still
needs the pinned executable, which cannot run there. `run-ci.sh` reads no
platform; its log always ends with one JSON line.

## Setup cost (measured)

`setup.sh` builds the frozen judge (`judge/`, on `uplc =1.1.24` from the
committed `Cargo.lock`) once per judge source hash into
`${CB_UPLC_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/cb-uplc-judge}/<key>/bin/`
and copies `uplc-judge`, `verify`, `bench`, `wrapper-cases` and `cases` (mode 755)
into `judge/bin/`.
The key is the first 16 hex characters of the sha256 of the sorted per-file
sha256 list of `judge/` (relative paths, excluding `target/` and `bin/`)
followed by one line `<uname -s> <uname -m>` (for example `Linux x86_64`),
so the same judge on the same kind of machine hits the same cache entry in
any directory, and a cache shared across operating systems or machines never
hands one the other's binaries. In a git checkout that tracks `judge/`, the
list holds only the files `git ls-files` lists, so an untracked or ignored
file (`.DS_Store`, an editor's swap file, a `.pyc`) does not change the key;
`git add` a new judge file before running `setup.sh` by hand. Anywhere else
(a copy, `cb`'s scoring workspace) every file counts; a clean checkout and a
copy of it get the same key. The build is
`cargo fetch --locked` followed by `cargo build --locked --offline --release`:
after the fetch, the build needs no network. Before it, `setup.sh` checks
that `rustc --version` and `cargo --version` are the version
`judge/rust-toolchain.toml` pins (1.97.1), with or without rustup, and
clears the variables that would change the build (`RUSTC`, `RUSTC_WRAPPER`,
`RUSTFLAGS`, `CARGO_ENCODED_RUSTFLAGS`, `CARGO_BUILD_RUSTFLAGS`, every
`CARGO_PROFILE_*`, and the like).

The cache is trusted on its key alone: a file planted at
`<cache>/<key>/bin/verify` is the judge from then on. In a challenge's
scoring workflows, set `CB_UPLC_CACHE` to a directory under `$RUNNER_TEMP`
and never restore it from `actions/cache`. `$RUNNER_TEMP` is emptied after
every job, so each scoring job starts without a judge. It uses the archive
that `judges.pin` pins by sha256 when that archive's key is the one
`setup.sh` computes from the checked-out source, and builds its own judge
from that source otherwise. A cache restored from `actions/cache`, or one in
a home directory that a self-hosted or shared runner keeps between jobs, can
be written by any job that can write that cache, including one running a
fork's pull request, and its key is computable from public sources.

These are the UPLC kit's own measurements, of the kit's toy judge, not of
this challenge's (which adds the Falcon generator's crates); this challenge's
setup has not been measured. Measured on 2026-12-05 on an Apple M2 (8 cores, 16 GiB), macOS 26.6.2,
`rustc 1.97.1 (8bab26f4f 2026-07-14)`, `/bin/bash` 3.2.57, with
`/usr/bin/time -l` and an empty `CB_UPLC_CACHE`:

| Run | Wall | Peak RSS (largest child) | Output |
|---|---|---|---|
| Cold: empty cargo registry (fresh `CARGO_HOME`, 109 crates downloaded) and empty cache | 39.5 s | 595 MiB | `"cached": false, "secs": 39` |
| Cached: same directory, second run | 0.32 s | 37 MiB | `"cached": true, "secs": 0` |

A cold build with the crates already in the cargo registry (judge source
edited, so a new key) took 26 s; two such builds racing on the same key took
53 s each. These are numbers from one developer machine, not from a CI
runner; the `ubuntu-24.04` runner's time has not been measured.

Only the binaries are kept per key; the build's
`target/` directory is deleted after the copy.
