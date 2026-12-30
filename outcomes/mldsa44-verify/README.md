# ML-DSA-44 verify, from the record of mldsa44-verify

[`challenges/mldsa44-verify`](../../challenges/mldsa44-verify/) asked for the
fastest C and assembly that checks one ML-DSA-44 signature (FIPS 204, a
post-quantum signature) of a 32-byte message. This directory makes a small C
library from the challenge's final record. A Plutus builtin as
[CIP-0206](https://github.com/cardano-foundation/CIPs/tree/master/CIP-0206)
describes it would need such code, and its messages have any length, so the
library takes any length too.

**Nothing here is audited.** Much of it is assembly tuned for a contest. It is
tested, as said below, and no more. Do not guard anything of value with it.

## Whose code this is

| Part | From |
| --- | --- |
| `c/src/`, but for the lines below | The record, `lisicky-seamless` ([pull request #210](https://github.com/Ryun1/cardano-pq-challenges/pull/210)), unchanged. It stands on earlier entries and on [mldsa-native](https://github.com/pq-code-package/mldsa-native) v2.1.0. The challenge's judge checked and timed it, for 32-byte messages. |
| `c/patches/any-length.patch` and what it adds to `c/src/` | Ours. It makes the message any length. The judge never ranked it and says nothing about it. |
| `c/dispatch.c`, `c/dispatch.h`, `c/include/mldsa44_verify.h`, `c/Makefile`, `c/test/` | Ours. The public functions, the choice of native or portable code, and the tests. |

`c/check.sh` proves the first two rows: it takes the challenge's baseline,
applies the record's patch and then ours, and compares every byte with
`c/src/`. Licences are in [`NOTICE`](NOTICE).

## Use

```c
#include "mldsa44_verify.h"

int ok = pq_mldsa44_verify(pk, msg, msglen, sig); /* 1 valid, 0 not */
```

`pk` is the raw 1,312-byte key and `sig` the raw 2,420-byte signature of
FIPS 204: pure ML-DSA-44 with an empty context. HashML-DSA and contexts are
not supported. The CIP's four-byte headers are not parsed here.

A Haskell package around the library, which does parse them, is in
[`haskell/`](haskell/).

Plutus's `uplc` with the builtin itself, calling that package, is in
[`plutus/`](plutus/).

```sh
cd c
make              # build/libmldsa44verify.a
make -j4 test     # every test; needs cargo, python3 and git
make bench        # timings as JSON; needs libsodium and cargo
```

It builds with gcc and clang. The Makefile was run on Linux (x86_64 and
aarch64) and on macOS (aarch64).

### Three paths

| Path | Runs on | Code |
| --- | --- | --- |
| x86_64 | CPUs with AVX2, POPCNT, BMI1, BMI2 and ADX, under a system that saves the YMM registers | assembly and AVX2 |
| aarch64 | every 64-bit Arm CPU (little-endian) | assembly and NEON |
| portable | every other machine; tested on little-endian x86_64 and aarch64 only | C99 |

`pq_mldsa44_verify` picks the native path if the machine can run it and the
portable one if not. `pq_mldsa44_chosen_path` says which that is, and
`pq_mldsa44_verify_path` runs one path of your choice, or returns -1 if this
machine cannot.

If you build the sources with something other than the Makefile, note two
things. Only the files of `c/src/x86_64/` may be compiled with
`-mavx2 -mpopcnt -mbmi -mbmi2 -madx`. With those flags on
`c/src/pqverify.c` or `c/dispatch.c`, the portable path could crash on the
machines it is for. And the units are `c/dispatch.c`, `c/src/pqverify.c`
and the `.c` and `.S` files directly in `c/src/x86_64/` or
`c/src/aarch64/`; every other file is included by one of them.

## How a long message fits the record

A verification hashes the message once: μ = SHAKE256(tr ‖ 00 00 ‖ message),
where tr is a 64-byte hash of the key. SHAKE256 takes 136 bytes at a time.
The record does not hash μ on its own. It runs that one Keccak permutation
beside three or four others that ExpandA needs, in assembly.

- **Up to 69 bytes** the message fits the first block, and the record's
  route stays: the same permutations, in the same order. Only the filling of
  the block changed, since the length is no longer fixed.
- **From 70 bytes** our code (`c/src/mu.inc`) absorbs all blocks but the last
  first, one plain permutation each. It leaves the state just before its last
  permutation, and the record's schedule takes it from there.

The assembly files are the record's, untouched. The portable path took any
length already; the patch only passes the length through.

The three functions of the challenge's `pqverify.h` are still there, for
32-byte messages.

## What is tested

`make test` runs all of this on every path the machine has, then most of it
again under ASan and UBSan. On an x86_64 machine without ADX (or another
feature of the table above) that is the portable path only, and `make test`
still passes: the native code was not tested there. `make REQUIRE_NATIVE=1
test` makes that a failure.

- CIP-0206's three ML-DSA-44 verification vectors
  ([`vectors/`](vectors/)); the challenge's 15 Wycheproof vectors and its own
  crafted one; NIST's two ACVP vectors with an empty context.
- A comparison with RustCrypto's `ml-dsa` 0.1.2, another implementation, on
  every message length from 0 to 1,024, then 4,096, 16,383 and 16,384. Each
  length has a valid case, and the same case with one bit of the message, the
  signature or the key flipped.
- Genuine signatures of something else: with a context, with HashML-DSA's
  first byte, without the prefix. All must be refused.
- For each valid case: the message one byte shorter, and one byte longer.
- For each length up to 349, and 1,024, 4,096 and 16,384: every byte of the
  message changed in turn. This runs without the sanitizers.
- An empty message given as NULL.
- The choice of path, with each x86_64 feature taken away in turn.

The key, the message and the signature lie against pages that cannot be read:
in one pass each ends right before such a page, in another each starts right
after one. So code that reads outside them crashes, assembly included. The
runs that change every byte use the first placing only.

The tests also check the library file itself: it holds the objects just built
and no others, and each entry point once.

Tests can show a mistake; they cannot show that there is none. We know of no
review of the record's assembly by a cryptographer.
