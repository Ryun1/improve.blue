# plutus-falcon-512: design

2026-12-14. Status: approved and built as `challenges/plutus-falcon-512/`; the last section, "Spike results", records what the spike settled and wins over the text above it.

Each decision below is marked **(Ryan)** when Ryan made it in the design
conversation and **(my call)** when Claude filled it in; my calls are
open to correction. Facts marked **(confirm in spike)** are from memory or
estimate and have not been checked against the spec or measured.

## Intent

Add a second raw-UPLC challenge: verify a Falcon-512 signature in a
Plutus V3 program for the lowest mainnet fee. It is built like
`challenges/plutus-ml-dsa-44/` and judged by the same UPLC kit.

Why (from the community proposal, issue #106 by Minhcardanian, which Ryan
chose to build from): Falcon has the smallest signature of the three NIST
post-quantum signatures, and the smallest signature and key together (666
and 897 bytes, against 2,420 and 1,312 for ML-DSA-44; SLH-DSA's key is
smaller but its signature is 7,856 bytes), and on Cardano every
transaction byte is paid for.
Nobody has measured what Falcon verification costs to run in Plutus. Its
cost profile also differs from ML-DSA's: one polynomial product, a
bit-serial signature decoder and an exact norm check, on top of far less
hashing. So the contest is on new ground, not a rerun.

## Goals

- A challenge `plutus-falcon-512` that can go through the normal launch
  (`MAINTAINING.md`, "Launching a challenge"): merged as draft, Preflight
  passes, baseline recorded, then opened.
- The scored workload is real Falcon-512 signatures from a real signer.
- A program that skips any check the spec requires (key range, canonical
  signature encoding, the full norm bound, the header bytes) fails verify.
- Reference lines that say what the scores mean in practice (see Targets).

## Non-goals

- FN-DSA as FIPS 206 will define it. FIPS 206 is unpublished; a second
  round pins it once it is final, as mldsa44-verify got a round 2. **(Ryan)**
- Falcon-1024, signing or key generation in Plutus, the variable-length
  signature format.
- A key in any form other than the standard 897-byte encoding. **(Ryan)**
- Changes to the UPLC kit beyond what plutus-ml-dsa-44 changed (the
  evaluation cap factor and the guarded-twin budget that goes with it;
  its `KIT_VERSION` records both).

## Anti-goals

- A spec pin that forces a reset of the leaderboard later.
- A baseline that contains the ML-DSA record's hand-tuned Keccak. **(Ryan:
  "don't splice it in")**
- A workload that is not real signatures (approach B below).
- Verify plus bench running past the workflow timeouts for a candidate
  that burns the whole evaluation cap on every case.

## Approaches

The build has one sensible shape: copy `challenges/plutus-ml-dsa-44/`,
keep the kit, cost model, wrapper, differential, runners and file layout,
and replace the ML-DSA parts. The fork was where the judge's test
signatures come from.

- **A. Real signer for valid cases, constructed cases for the edges.**
  **(Ryan picked this.)** Valid signatures come from a pinned Rust Falcon
  signer. Edge cases are built without a signer: in original Falcon the
  message hash `c = HashToPoint(r ‖ msg)` does not involve the key, so for
  any chosen short `(s1, s2)` with `s2` invertible the judge solves
  `h = (c − s1) · s2⁻¹ mod (x^512 + 1, q)`, and `(h, r, s2)` verifies
  exactly when the norm of `(s1, s2)` is within the bound. A verifier
  cannot tell such an `h` from a real key. This mirrors ML-DSA (a library
  signer plus a from-spec module for the edges). Cost: one more pinned
  dependency whose signing uses floating point.
- **B. Constructed cases for everything.** No signer; smallest judge. But
  the workload is no longer real signatures. Rejected.
- **C. A signer written from the spec in the judge.** No dependency, but
  Falcon signing is the hardest part of the scheme and nothing here needs
  us to own it. Rejected.

## The spec that is pinned

Original Falcon-512, the round-3 submission (specification v1.2, 2020).
**(Ryan)**

Tie-break **(my call)**: where the specification's pseudo-code and the
round-3 reference C implementation in the same submission package differ,
the reference implementation's verifier is the contract: a signature is
valid exactly when it accepts. The known candidates are the 2,047 cap on
an `s2` magnitude and the rejection of a key coefficient ≥ q, which may be
in the reference decoders only. Reason: deployed verifiers descend from
the reference code, and a chain verifier that accepts what they refuse is
a divergence. The signer crate's verifier is a second opinion, not the
contract; where it disagrees with the reference code on a class, the
reference code wins and that class is not asserted against the crate. The
docs say which checks come from the reference code.

The facts the builder needs, all **(confirm in spike)** against the spec
text, the reference code and the official vectors:

- n = 512, q = 12,289, arithmetic in Z_q[x]/(x^512 + 1).
- Public key, 897 bytes: header byte `0x09`, then the 512 coefficients of
  `h`, 14 bits each, packed big-endian. A coefficient ≥ q is invalid.
- Signature, 666 bytes (the fixed-length padded form) **(my call:** padded,
  not variable-length**)**: header byte `0x39`, the 40-byte nonce `r`, then
  `s2` compressed into the remaining 625 bytes, zero-padded.
- Compressed `s2`, per coefficient: one sign bit, the low 7 bits of the
  magnitude, then the high part in unary (that many 0 bits, then a 1). The
  decoder rejects a magnitude over 2,047, a zero with the sign bit set,
  running out of bits before 512 coefficients, and any non-zero bit after
  the last coefficient.
- HashToPoint: SHAKE256 over `r ‖ msg`; read 16-bit big-endian values `t`;
  keep `t mod q` when `t < 61,445`; stop at 512 coefficients.
- Verify: `s1 = c − s2·h`, coefficients centred around 0; accept exactly
  when `‖s1‖² + ‖s2‖² ≤ 34,034,726`.
- Official vectors: the round-3 known-answer file for Falcon-512. Its
  signatures use the NIST API wrapping (a length, the nonce, the message,
  then a `0x29` header and the compressed `s2`). They are re-wrapped into
  the 666-byte form, the way the ML-DSA vectors had the CIP-0206 envelope
  stripped; a vector whose `s2` does not fit 625 bytes is not used.
  `vectors/SOURCE.md` records the source, hashes and the re-wrapping.

## The interface **(my call, after plutus-ml-dsa-44)**

A submission is `λpk. λmsg. λsig. b`: a Plutus V3 program applied to three
Data bytestrings (`B pk`, `B msg`, `B sig`) that returns a V3 `bool`
constant.

- A valid Falcon-512 signature of `msg` under the 897-byte `pk`: `True`,
  and only then.
- Anything else with an 897-byte key and a 666-byte signature: `False`.
  That includes a wrong header byte in either, a key coefficient ≥ q, and
  every encoding of `s2` the spec's decoder rejects.
- A key that is not 897 bytes or a signature that is not 666 bytes:
  `False` or an evaluation error; either is accepted.
- Running out of budget is never an accepted answer.

## Scoring **(my call, after plutus-ml-dsa-44)**

- `fee_ratio`: the reference's fee divided by the candidate's on the same
  salted workload; higher is better. Fee per run = 0.0577 × mem +
  0.0000721 × cpu + 15 × script bytes, in lovelace, the kit's formula and
  the kit's pinned cost model files (byte copies of plutus-ml-dsa-44's).
- Workload: 32 valid signatures, with the same message-length mix as
  plutus-ml-dsa-44's workload. Each appears in verify as a twin with one
  bit flipped.
- `min_improvement_bips`: 250, unless the spike's measured spread says
  otherwise. Rule, as for ML-DSA: measure `fee_ratio` spread over 10 seeds;
  the bar is the larger of 250 and five times that spread. The spread
  that matters is between a candidate and the record on the same samples,
  and after the first entries both will have cheap hashing. So the spike
  measures the baseline against a one-change variant, and also models two
  cheap-hash programs from per-case permutation counts (one with its
  non-hash work 5% cheaper) and reports that spread; the bar comes from
  the modelled pair. If it comes out well above 250, the workload's odd
  cases move to 32-byte messages (length variation stays in verify) before
  a higher bar is accepted. Falcon's sources of per-signature variation:
  the message length (0 to 1,024 bytes is 0 to 8 extra permutations),
  HashToPoint squeezing 8 blocks about 40% of the time and 9 about 60%,
  and the compressed length.
- Evaluation cap: the kit's default (10 × one transaction) if the
  baseline's worst case is under 7 × a transaction in both steps and
  memory; otherwise 100 ×, as plutus-ml-dsa-44. **(my call; this refines
  the "100 × as in ML-DSA" I first told Ryan, because a lower cap bounds
  the judge's worst-case run time. See the baseline estimate below: 100 ×
  is the likely result.)**
- Array builtins (tags 89 to 91) stay refused, as in the kit.
- `editable = ["program.flat.hex", "src/"]`; `src/` is kept for review and
  never built. **(Ryan: raw UPLC again.)**

## The cases **(my call; classes from #106 plus additions)**

Built from `CB_SEED` by one ChaCha20 stream, with four fresh real keys
plus the workload's key, as in plutus-ml-dsa-44's `iface.rs`. "Constructed"
means made by solving for `h` (Approaches, A). Verify stops at the first
failing case, so the order below is the order of reports. Counts are a
starting point; the spike fixes them from what is feasible and how long
each search takes.

| Class | Expect | What |
|---|---|---|
| `official` | as published | re-wrapped known-answer vectors (`True`), then one with a message bit flipped and one with a signature bit flipped (`False`) |
| `salted` | `True` | 16 fresh signatures under four fresh keys; messages 32 bytes when even, 0 to 1,024 bytes when odd |
| `length` | `True` | messages of 0, 1 and 4,096 bytes, and 95, 96 and 97 bytes (with the 40-byte nonce these straddle one SHAKE256 block of 136 bytes) |
| `edge` | `True` | constructed: norm exactly 34,034,726; an `s2` coefficient of +2,047 and of −2,047; an `s1` coefficient at each end of the centred range; an `s2` whose compression fills all 625 bytes. Searched: a nonce whose hash contains the value 61,444 (kept) and one containing 61,445 (rejected); the hash with the most rejections of N candidates |
| `shape` | `False` or an error | signature of 665 and 667 bytes and empty; key of 896 and 898 bytes and empty |
| `header` | `False` | signature header `0x29`, `0x59`, `0x3A`, `0x00`; key header `0x0A`, `0x00` |
| `norm` | `False` | constructed: norm exactly 34,034,727; a norm of 2^32 plus a small in-bound value (a sum kept in 32 bits wraps to an accepted one); a far larger norm |
| `encoding` | `False` | starting from valid cases, encodings a lax decoder reads as the same `s2`: a zero coefficient with its sign bit set; a non-zero first padding bit; a non-zero last bit of the signature; constructed: a coefficient of 2,048 with the norm in bound, so only the range check refuses it; a last coefficient whose unary terminator falls past the end |
| `key` | `False` | a valid case with one `h` coefficient below 4,095 re-encoded as itself plus q (a decoder that reduces mod q accepts it); one coefficient of `h` changed, in the first, a random and the last position |
| `foreign` | `False` | a valid signature checked under another key; a valid signature of another message; if the signer offers it, a signature made with the FN-DSA hashing |
| `mutation` | `False` | the 32 workload twins, one bit flipped each, cycling through the signature's regions (header, nonce, `s2` body, padding); then message bit flips as in plutus-ml-dsa-44 |

What the cases cannot catch goes in `THREAT_MODEL.md` for review, as in
plutus-ml-dsa-44. Known item: a program that always squeezes exactly nine
SHAKE256 blocks. Nine fall short only with a probability I estimate at
about 10^-24, so no case can show it. It gets the same rule and wording
plutus-ml-dsa-44 gives its fixed-squeeze verifier (the builder reads that
challenge's `RULES.md` and `THREAT_MODEL.md` and applies it). The
4,096-byte `length` case needs about 38 permutations, which matters for
the baseline's worst case and so for the cap.

## The judge

A copy of plutus-ml-dsa-44's `judge/`. If the cap is 100 ×, its kit is
copied unchanged. If the cap is 10 ×, the kit comes from plutus-slh-dsa
instead (the stock kit; plutus-ml-dsa-44's differs from it in
`src/costs.rs`, `src/eval.rs` and `tests/cli.rs`). New or replaced in
`judge/harness`:

- **Signer.** The `fn-dsa` crate (Thomas Pornin), pinned to an exact
  version, in its original-Falcon mode. **(confirm in spike:** that the
  mode exists and produces the 666-byte form; that its verifier accepts the
  re-wrapped official vectors; that a seed gives the same bytes on macOS
  arm64 and Linux x86_64, since signing uses floating point.**)** If it
  fails any of these, fall back in this order: the `falcon-rust` crate,
  then `pqcrypto-falcon` (PQClean's C). If none passes, stop and bring it
  to Ryan before considering approach B.
- **From-spec module.** Decode, compress, HashToPoint, multiplication mod
  q, verify, and the solve-for-`h` construction, written from the spec and
  the reference code (see the tie-break) in integer Rust. Every case the generator emits is checked by both this
  module and the signer crate's verifier against its expected result.
- **`iface.rs`.** The contract line, the classes above, the workload.
- **Cross-check.** A Python verifier written from the spec, and a mutant
  model: one lax verifier per trap (no key range check, no negative-zero
  check, no padding check, no magnitude check, 32-bit norm, off-by-one
  bound, header ignored), with a test that each mutant is caught by its
  class and passes the others. OpenSSL has no Falcon, so there is no
  OpenSSL check; an optional local check against another implementation is
  left to the builder.
- **Broken patches** in `preflight/broken/`, one per way a submission
  should be refused, as in plutus-ml-dsa-44.

## The baseline **(Ryan: plain Aiken, nothing spliced in)**

A plain Aiken v1.1.21 transcription of the spec, written for clarity,
built once with `scripts/dev/build-program.sh` into
`baseline/program.flat.hex`; `reference/program.flat.hex` is the same
bytes. Modules: Keccak and the SHAKE256 sponge, the key and signature
decoders, an NTT mod 12,289 for the product, and verify. Aiken tests cover
the SHAKE vectors and the NTT.

**(my call)** The Keccak module starts from plutus-ml-dsa-44's own
baseline `keccak.ak` (our plain Aiken, not the record's hand-tuned one).
The product uses an NTT, not schoolbook multiplication, which would cost
tens of ₳.

Estimates, to place the targets and nothing else: baseline 20 to 40 ₳ a
check and 20 to 30 × one transaction's memory, scaled from the ML-DSA
spike's measurements of the same plain-Aiken style (one 256-point NTT
about 2.5 ₳, decoding 1,024 packed key values about 10 ₳), so the 100 ×
cap is the likely outcome of the cap rule above; a tuned program 0.3 to
0.6 ₳. The ML-DSA record implies a
permutation now costs at most about 18,000 lovelace, and Falcon needs
8 or 9 for a short message, so the first entry that ports that
Keccak should fit one transaction.

## Targets **(Ryan chose these three)**

Each is a `[[targets]]` line in `challenge.toml` on the `fee_ratio` scale,
derived from the baseline's recorded mean fee, with its assumptions in the
note, in the style of plutus-ml-dsa-44's.

- **`all-in-vs-ml-dsa-44`**: the score at which a Falcon check costs the
  same all-in as the ML-DSA-44 record on the launch date. All-in = the
  challenge's fee plus 44 lovelace for each signature and key byte carried
  in the transaction (1,563 bytes for Falcon, 3,732 for ML-DSA-44). **(my
  call:** both signature and key counted, as the upper case; the note says
  a key held in a datum is not paid per transaction, and gives the date
  and value of the ML-DSA record used.**)**
- **`checks-per-tx`**: the scores at which 2, 4 and 8 checks fit one
  transaction's execution budget (necessary, not sufficient, as the
  fits-one-tx note says). **(my call:** also report a secondary, never
  ranked `checks_per_tx` metric from bench, the whole number of worst-case
  runs that fit 10,000,000,000 steps and 16,500,000 memory, if that can be
  done in the harness without touching the kit; otherwise the target lines
  only.**)**
- **`fits-one-tx`**: as in plutus-ml-dsa-44, with `fits_tx` as the
  secondary metric.

## Order of work

1. **Spike**, in a throwaway local prototype (unpublished; results
   written up as the ML-DSA spike's were). It settles:
   every **(confirm in spike)** above; the signer choice; that each case
   class can be generated and how long its search takes; the Aiken
   baseline and its cost per case; the spread over 10 seeds and so the
   bar; the evaluation cap; verify and bench run time against the workflow
   timeouts; how long `cb preflight` takes, and so whether CI's challenges
   job skips it as it does for plutus-ml-dsa-44.
2. **Draft challenge**: a pull request adding `challenges/plutus-falcon-512/`
   with `status = "draft"`, the CI shard wiring, and a `site.toml`
   `[[upcoming]]` entry.
3. **Launch**, by the runbook: Preflight, Accept records the baseline, a
   pull request sets `status = "open"` with the targets filled in from the
   recorded baseline.
4. **Issue #106**: label it as a proposal, reply with what was built and
   how it differs, and credit Minhcardanian as proposer in the challenge
   README.

## Constraints

- Nothing is pushed, opened, merged, commented or dispatched on GitHub
  without Ryan saying so; merges need `--admin`, which Ryan runs or asks
  for.
- No skip marker (`[skip ci]`, `[skip actions]`) in any commit message,
  even quoted.
- `rm` is blocked by a hook; use `mv` or `git rm`.
- Pins: Aiken v1.1.21, `uplc =1.1.24`, the signer crate at an exact
  version, `runs-on: ubuntu-24.04`.
- Work in a sibling worktree, not in the main clone.

## Left to the builder

- Exact case counts and search budgets, from the spike.
- Module layout of the harness and of the Aiken baseline.
- The docs set (`README.md`, `PROMPT.md`, `RULES.md`, `SCORING.md`,
  `SAFETY.md`, `SUBMITTING.md`, `THREAT_MODEL.md`, `context.toml`,
  `export.toml`), adapted from plutus-ml-dsa-44's in the same style.
- Which official vectors are used, given which re-wrap.
- Whether to add an optional local cross-check against another Falcon
  implementation.

## Spike results (2026-12-14)

The spike is the maker's unpublished local prototype; its write-ups
(`RESULTS-A.md`, `RESULTS-B.md`) are not in the repository. Where it and
the text above disagree, this section wins.

- **Signer:** `fn-dsa` =0.2.0 with its four sub-crates pinned to the same
  version, in `HASH_ID_ORIGINAL_FALCON` mode. The mode was removed in
  0.4.0, and 0.3.0 gives different keys for a seed, so the pin is part of
  how the cases are defined. Its verifier accepts all 100 re-wrapped
  official vectors, and it agrees with the reference C code on every
  class. Output is byte-identical on arm64 and x86_64 without AVX2; Linux
  with AVX2 was not tested, so the judge builds with `no_avx2` on all five
  crates and a test compares a workload against a committed hash, which CI
  runs on Linux.
- **Reference-code checks** (not in the pseudo-code): the 2,047 magnitude
  cap, a key value ≥ q, the header bytes, and running out of bits inside a
  value. All four are part of the contract by the tie-break.
- **Cases:** (101 in the committed challenge, `encoding` 8 and `key` 5;
  the plan's amendments say why.) 99 a seed, generated in about 0.35 s: official 4, salted 16,
  length 6, edge 9, shape 6, header 6, norm 3, encoding 7, key 4, foreign
  3, mutation 35. The `s1` edge is ±5,833 (6,144 squared is over the
  bound). Each lax verifier wrongly accepts only its own class.
- **A value that runs past the end of the signature returns `False`, not
  an evaluation error (my call),** as every other right-length input does.
- **Baseline:** 10,771 bytes; 31.0 ₳ a check on the seed-1000 workload
  (mean), 23 × one transaction's memory; the 4,096-byte message case is
  the worst at 28.4 × memory and 39 permutations. NTTs are 54% of the
  cost, the two decoders 33%, hashing 10%.
- **Cap:** 100 ×; plutus-ml-dsa-44's kit is copied unchanged.
- **Bar:** 250. Between two cheap-hash programs five times the ten-seed
  range is 15 basis points or less (modelled); baseline against a
  one-change variant, 5 (measured). The workload keeps the ML-DSA
  message-length mix.
- **Nine-block squeeze:** falls short with probability 7.8 × 10^-19.
- **Run time:** about 2.75 s of CPU a case at the baseline's cost on the
  Mac; a candidate that burns the whole cap on every case is the case to
  check against the workflow timeouts when the time limits are set.
