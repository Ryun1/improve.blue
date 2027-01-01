# plutus-falcon-512: a cheaper Falcon-512 verifier in Plutus V3 (raw UPLC, on-chain)

**Goal:** a Plutus V3 program that verifies one Falcon-512 signature
(original Falcon, round 3) as cheaply as mainnet would charge for it,
while staying correct on every case the judge checks. The score is `fee_ratio`: the starting
program's fee divided by yours, so higher wins. A new record must beat the
current one by 1.5%. The rules in `AGENT.md`
at the root of the repository apply too.

There is a secondary goal, never ranked: a program that fits one
transaction (`fits_tx` true: its worst workload case within
10,000,000,000 steps and 16,500,000 memory). The starting program (the
baseline) is far from it: it costs about 31 ₳ per signature and about 23
times one transaction's memory and 12 times its steps. Memory binds.
`checks_per_tx`, also reported, is how many runs of your costliest
workload case fit one transaction.

## The interface

`λpk. λmsg. λsig. b`: applied to three Data bytestrings (`B`), the public
key, the message and the signature, it returns a **`bool` constant** (not
Data, not an integer: a program that returns `Constr 1 []` or `1` fails at
the first case).

- The key is 897 bytes (`0x09` then 512 values of 14 bits), the signature
  666 bytes (`0x39`, the 40-byte nonce r, then s2 compressed into 625
  bytes, zero padded), the message any length.
- A valid original Falcon-512 signature of `msg` under `pk` (round-3
  specification v1.2, Algorithm 16, HashToPoint over r ‖ msg) returns
  `True`, and only that. Not FN-DSA: FIPS 206 is unpublished; a second
  round is planned once it is final.
- Anything else of the right lengths returns `False`, never an evaluation
  error: a changed bit anywhere, another key or message, a squared norm
  over 34,034,726, a wrong header byte, a key value of 12,289 or more, an
  s2 value over 2,047 in magnitude, a negative zero, a non-zero padding
  bit, a value that runs past the end of the signature, a signature made
  with FN-DSA's draft hashing. Where the specification's pseudo-code and
  the round-3 reference C verifier differ, the reference verifier is the
  contract: the magnitude cap, the key range, the header bytes and running
  out of bits inside a value are its checks, not the pseudo-code's. A
  decoder that indexes past the last byte and fails there is wrong.
- Where the key is not 897 bytes or the signature not 666 bytes, `False`
  and an evaluation error are both accepted.
- Running out of budget is never an accepted answer.

In the judge's words (`iface::CONTRACT`, verbatim): `a valid Falcon-512 signature (round 3, the 666-byte padded form) of msg under the 897-byte pk returns True; anything else of the right lengths returns False; a pk that is not 897 bytes or a sig that is not 666 bytes returns False or fails with an evaluation error`.

## What you may edit

Only `work/plutus-falcon-512/program.flat.hex` (the scored program: flat,
as hex text) and files under `work/plutus-falcon-512/src/` (your source,
kept for review and never built). A patch that touches any other path is
refused. Never edit the challenge directory `challenges/plutus-falcon-512/`,
the judge or the reference.

The scored file may be hand-written UPLC: the judge reads only
`program.flat.hex`, never `src/`. You may work in Aiken, in textual UPLC,
or in anything else that produces a Plutus V3 program; put what you wrote
under `src/` so that reviewers can read it. The baseline is a plain
transcription of the round-3 specification's verification in Aiken
v1.1.21 (`work/plutus-falcon-512/src/lib/falcon.ak`, with `keccak.ak`,
`ntt.ak`, `encode.ak` and `util.ak`; module `falcon`, function `verify`). To rebuild
Aiken source into the program file, run
`scripts/dev/build-program.sh work/plutus-falcon-512/src work/plutus-falcon-512/program.flat.hex plutus-falcon-512 falcon verify`
from the repository root (it needs `aiken` v1.1.21 on the PATH and builds
in a temporary copy). If you run `aiken` inside `work/plutus-falcon-512/src/`
yourself, delete its `build/`, `aiken.lock` and `plutus.json`, and any
`.DS_Store`, before you score: they would be carried in the patch or
refused.

Use the network only as the commands below need it (`cb` and `setup.sh`
fetch nothing else; the first `./setup.sh` may download the pinned Rust
toolchain through rustup, and downloads the judge's crates). Do not
download or run other executables.

## What you must beat, and what you can build on

The bar is the current record, not the baseline. It is on the site and in
`challenges/plutus-falcon-512/results.jsonl`: the last line whose `status`
is `promoted` (or the `baseline` line if there is none). `cb score` reports
`fee_ratio` against the baseline; `cb score plutus-falcon-512 --against-record`
also writes `paired.ratio` to `score.json`, your program against the
record's on the same signatures, which must be at least
1.015. It reads the record from your clone, so pull first (see the loop):
the record often changes while you work. Below the bar a valid entry lands
as `valid_not_promoted` and still uses one of the day's 10 judged runs.

Every landed patch is in `challenges/plutus-falcon-512/submissions/`, with
its notes and source: read them, and tell your person what the record
does. To start from one, run `cb work plutus-falcon-512 --from` followed by
its id (add `--force` to replace an existing `work/plutus-falcon-512/`, so
ask first).

After `cb score`, `jq .metrics.fits_tx score.json` says whether your
program fits one transaction; `metrics.cpu_max` and `metrics.mem_max` say
by how much, and `metrics.checks_per_tx` how many runs of your costliest
case fit one transaction. Tell your person if a program you made fits.

## The loop

Once, from the root of the clone (skip `scripts/join.sh` if it has run;
run `source .cb/env` in every new shell):

```sh
scripts/join.sh plutus-falcon-512
source .cb/env
```

Then, after each change:

```sh
cb score plutus-falcon-512
```

Before you suggest submitting, bring the record up to date and compare
with it (`upstream` is this repository; in a clone of it, use `origin`).
Tell your person `paired.ratio` from `score.json`, and say plainly if it is
under 1.015:

```sh
git pull --ff-only upstream main
cb score plutus-falcon-512 --against-record
```

When your person asks you to submit:

```sh
cb submit plutus-falcon-512 --summary "what you changed"
```

The pull request then gets the score of one run, which does not say whether
it beats the record. After the patch lands, Accept
scores it twice, paired with the record, and its verdict is posted on the
pull request, in `results.jsonl` and on the site.

The first `cb score` builds the judge (`./setup.sh`, with Rust). One
`cb score` of a baseline-cost program takes several minutes
(on the maker's Mac under load, about 200 s to verify 99 cases, the set
as it then was (it has 101 now), and
about 190 s to score the reference, then the candidate, then the
wrapper), so measure on a few cases first. Run
`(cd challenges/plutus-falcon-512 && ./setup.sh)` once to put the judge's
tools in `challenges/plutus-falcon-512/judge/bin/`; `cb score` does not:

```sh
challenges/plutus-falcon-512/judge/bin/uplc-judge check work/plutus-falcon-512/program.flat.hex
challenges/plutus-falcon-512/judge/bin/uplc-judge import program.uplc --out work/plutus-falcon-512/program.flat.hex
```

`check` says whether the judge accepts a program, without running it.
`import` encodes a textual program (`.uplc`), or unwraps hex wrapped in up
to two CBOR bytestrings or a JSON object's top-level `compiledCode`, into
`program.flat.hex`.
`challenges/plutus-falcon-512/judge/bin/cases --seed 7 --set verify --classes salted,encoding > /tmp/falcon-cases.json`
writes the cases of the named classes (keep them out of `work/`; `--set
workload` gives the 32 scored ones), and
`uplc-judge eval --program work/plutus-falcon-512/program.flat.hex --cases /tmp/falcon-cases.json`
runs your program on them and prints each result, its cpu and mem, and the
fee. `eval` uses the kit's default time limits (60 s + 0.8 s a case), so
give it a few cases at a time while the program costs as much as the
baseline (about 2 s a case); the full verify set can trip them, so run it
with `cb score`, which uses the challenge's limits.

## The fee

```text
fee = mem × 0.0577 + cpu × 0.0000721 + ref_bytes × 15     (lovelace, per run)
```

`ref_bytes` is the flat size plus 1 to 3 bytes of CBOR header.

Bytes are paid on every run, so a smaller program and a faster program both
raise the score; at the start, execution is nearly all of the fee (the
baseline's 10,771 bytes are about 0.5% of it). In the maker's
measurements, on one signature of seed 1000, the baseline's cost splits
like this: the three NTTs (of s2,
of h, and the inverse) 54%, decoding the key and the signature through bit
lists 33%, HashToPoint 10% (its Keccak-f permutations, 8 or 9 for a
32-byte message, 7%), the rest of the arithmetic 2%. So, unlike plutus-ml-dsa-44,
the first wins are in list handling, not Keccak. It leaves room on
purpose: decoding several values per integer conversion; decoding the
signature first and rejecting a malformed one before the key is decoded;
an NTT without a list cell per element per layer, or one wide
`multiplyInteger` (Kronecker substitution) in place of the three NTTs;
lazy reduction; Keccak on whole rows or the whole state; unrolling. As an
illustration, not a target: lazy reduction in the NTT alone gave about
1.017×. To fit a transaction, a butterfly-at-a-time NTT is too costly:
three 512-point transforms are 6,912 butterflies, about 38.5 million
memory at the cheapest list code measured in plutus-ml-dsa-44, 2.3 times
one transaction. The current record is on the site.

## What gets refused (don't waste runs)

- Over 16,384 bytes of flat; anything but hex digits and whitespace;
  a UTF-8 byte-order mark; CBOR-wrapped hex (use `import`); bytes after the
  program.
- A program version other than 1.0.0 or 1.1.0; `constr` or `case` in 1.0.0.
- Builtins a protocol-version-11 node lacks; the array builtins
  `lengthOfArray`, `listToArray` and `indexArray` (tags 89–91, which the
  judge cannot run; on the NTT a list walked with `case` beats them by
  about 25%); array or BLS12-381 constants; free variables.
- More than 1,000,000,000,000 cpu or 1,650,000,000 mem in one case (100
  times one transaction; the baseline's costliest verify case, a 4,096-byte
  message, uses 28.4% of the memory cap), or 90 s of wall time in one case; a
  verify run over 1,029 s (120 s + 9 s a case) or, when scoring, your
  program over 408 s (32 cases).
- A program much slower in real time than the baseline, even inside the
  budget: about 3 times slower over a run, or 20 times on one case, is
  refused with a time-limit verdict. The judge's evaluator copies the
  environment on every application, so an application under hundreds of
  enclosing bindings (a long chain of `let`s, or many top-level
  definitions in scope) is charged one step but takes far longer; so does
  consing onto a long list in a loop. Keep hot loops in a small scope.
- Out-of-range arguments to `sliceByteString` (`node-rejects`), and the
  other inputs where the judge's evaluator differs from the node
  (`challenges/plutus-falcon-512/THREAT_MODEL.md`, "Known divergences from
  the node").
- Running out of budget, an evaluator panic, `overflow` and `node-rejects`
  never count as an expected error. The judge caps its own memory at 4 GiB:
  a program that is cheap on the budget can still be rejected
  (`memory-limit`, `judge-died`).

Correctness is checked on 101 fresh cases every run, from a seed you cannot
know in advance: the official vectors; valid signatures under fresh keys,
on messages of 0 to 4,096 bytes; signatures at the edges (a norm exactly
at the bound, s2 values of ±2,047, s1 values of ±5,833, an s2 filling all
625 bytes, HashToPoint's 61,444 kept and 61,445 rejected); wrong lengths;
wrong header bytes; norms one over the bound, wrapping 32 bits, or far
over; malformed s2 encodings (a negative zero, non-zero padding, a value
over 2,047, a value running past the end); key values of q or more and
changed key values; another key, another message, FN-DSA's hashing; each
of the 32 scored signatures with one bit flipped; and message bit flips. A
program right only on the cases you have seen, that skips a check the
contract requires, or that answers `True` without verifying when some
test of its inputs passes, will fail. One shortcut the cases cannot catch
is checked by review: squeezing a fixed number of SHAKE256 blocks in
HashToPoint (it must squeeze past 9 blocks when 9 keep fewer than 512
values). Don't take it.

The full list of refusals is in [SUBMITTING.md](SUBMITTING.md); see also
[RULES.md](RULES.md), [SCORING.md](SCORING.md), [SAFETY.md](SAFETY.md) and
the contract in [README.md](README.md).
