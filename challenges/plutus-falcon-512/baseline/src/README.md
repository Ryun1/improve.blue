# The baseline's source

`lib/falcon.ak` is the baseline program: a plain Falcon-512 verifier
(original Falcon, round 3, specification v1.2), written for clarity, from
the maker's unpublished prototype (the spike). `verify(pk, msg, sig)`
returns `True` when the 666-byte padded signature (`0x39 ‖ r ‖ compressed
s2`) is valid for the message under the 897-byte key (`0x09 ‖ 512 × 14
bits`), HashToPoint taken over r ‖ msg, and `False` otherwise, including
for a key that is not 897 bytes or a signature that is not 666 bytes.

Where the specification's pseudo-code and the round-3 reference C verifier
differ, it does what the reference verifier does, and refuses:

- an s2 value whose magnitude is over 2,047 (the reference decoder's
  bound; Algorithm 18 has none);
- a key value of q = 12,289 or more;
- a key header other than `0x09` or a signature header other than `0x39`;
- a signature whose bits run out inside a value (a unary part with no
  terminating 1 before the 5,000 bits end).

As the specification says, it also refuses a zero s2 value with its sign
bit set and a non-zero bit after the last value.

- `lib/keccak.ak`: Keccak-f[1600] and the SHAKE128/SHAKE256 sponge, as in
  plutus-ml-dsa-44's baseline, with a squeeze that keeps its state
  (HashToPoint reads two bytes at a time; Falcon uses only SHAKE256).
- `lib/ntt.ak`: the negacyclic NTT over Z_q[x]/(x^512 + 1) and its
  inverse, and the product in the NTT domain. It is generated:
  `python3 -I gen/gen_ntt.py gen/ntt.ak.in > lib/ntt.ak` (in this
  directory) fills the template's zeta tables and n^-1 and rewrites
  `lib/ntt.ak` byte-identically.
- `lib/encode.ak`: the public key decoder (section 3.11.4) and Decompress
  (Algorithm 18, with the checks above), on lists of bits.
- `lib/falcon.ak`: HashToPoint (Algorithm 3), Verify (Algorithm 16) and the
  length and header checks.
- `lib/util.ak`: list and byte string helpers (no stdlib).
- `lib/keccak_tests.ak` (40 SHAKE256 vectors), `lib/shake_long_tests.ak`
  (6 SHAKE256 vectors with 1,224 bytes of output, as much as HashToPoint
  reads) and `lib/ntt_tests.ak` (5 NTT tests): 51 Aiken tests in all
  (`aiken check`).

The judge never reads this directory, and CI never builds it: it scores
`../program.flat.hex`. The source is kept so that the program can be
reviewed and rebuilt. With Aiken v1.1.21 and the judge built
(`cd challenges/plutus-falcon-512 && ./setup.sh`), from the repository root:

```sh
scripts/dev/build-program.sh challenges/plutus-falcon-512/baseline/src out.hex \
    plutus-falcon-512 falcon verify
```

`out.hex` is then byte-identical to `../program.flat.hex`: 10,771 bytes of
flat, sha256 `3c8d0de9d19e5ab5d39623393ed2c6e908ae148133ea9cf19fb09c9e832f6bc3`.
`../../reference/program.flat.hex` is the same program. Delete what the
build leaves behind (`build/`, `aiken.lock`) before committing.
