# ML-DSA-44 verify, from Haskell

A small package around the C library in [`../c`](../c/). It is what a Plutus
builtin `verifyMlDsaSignature` ([CIP-0206](https://github.com/cardano-foundation/CIPs/tree/master/CIP-0206))
would call.

**It is not audited, and neither is the C library.** No Cardano network has the
builtin: the CIP is a proposal. Do not guard anything of value with this.

## Use

```haskell
import PQ.MLDSA44

verifyRaw            :: ByteString -> ByteString -> ByteString -> Either Malformed Bool
verifyMlDsaSignature :: ByteString -> ByteString -> ByteString -> Either Malformed Bool
```

Both take the key, the message and the signature, in that order.

- `verifyRaw` takes the bytes of FIPS 204: a key of 1,312 bytes and a signature
  of 2,420.
- `verifyMlDsaSignature` takes the objects of CIP-0206: the same bytes, each
  after a header of four bytes (version, two bytes of identifier, kind).

There are three answers, and a builtin must not mix up the last two:

| Answer | Meaning | What the builtin does |
| --- | --- | --- |
| `Right True` | the signature is valid | returns true |
| `Right False` | the key and the signature are well formed, and the signature is not valid | returns false |
| `Left reason` | the key or the signature is malformed | fails the evaluation |

| Reason | When |
| --- | --- |
| `TooShort` | an object has fewer than four bytes |
| `BadVersion` | the version is not 1 |
| `UnsupportedAlgorithm` | the identifier is not one of ML-DSA's, or both objects are ML-DSA-65, or both ML-DSA-87 |
| `WrongKind` | not a public key in the key's place, or not a signature in the signature's |
| `AlgorithmMismatch` | the key and the signature are of two different ML-DSA parameter sets |
| `BadLength` | the key or the signature has the wrong length for ML-DSA-44 |

The CIP's builtin also takes ML-DSA-65 and ML-DSA-87. This package has only
ML-DSA-44, so it refuses their genuine signatures too, with
`UnsupportedAlgorithm`.

The package sets no limit on the message. Plutus does: 65,536 bytes for a
builtin's message. The call into C is an `unsafe` one: no garbage collection
can start until it returns, and a longer message takes longer.

## Build and test

Linux on x86_64 or aarch64, with GHC 9.6.7 and cabal 3.16.0.0, the versions it
was tested with. The library needs only `base` and `bytestring`, which come with
GHC, so there is no `cabal update` to run.

```sh
cd outcomes/mldsa44-verify/haskell
cabal test --test-show-details=direct
```

To use it in another project, add this directory to `packages:` in its
`cabal.project`. The directory must stay where it is in this repository:
`cbits` is a symbolic link to `../c`, so that the C sources are here only once.
For the same reason `cabal sdist` is not supported.

After a change in `../c`, delete `dist-newstyle` first. cabal does not see a
change in a file that a C file includes.

### Old x86_64 machines

The fast x86_64 code needs AVX2, POPCNT, BMI1, BMI2 and ADX. The C library
looks for them when it runs, and takes portable code where one is missing. That
works only if the portable code is compiled without those instructions. cabal's
`cc-options` cover a whole component, so the fast code is in a component of its
own, the internal library `native`, and only that one has the `-m` flags. Do not
add such a flag to the main library, or to `cc-options` for the whole project.

`scripts/ci/evaluator.sh haskell` builds the package, runs the tests, and then
disassembles what cabal compiled, to show that the portable code and the choice
of path hold no such instruction.

## What is tested

The test reads all 32 vectors of CIP-0206 ([`../vectors`](../vectors/)) and
prints these counts:

- **3** end in true or false for ML-DSA-44, and give that answer;
- **19** checks of malformed input are refused, each for the reason expected: 3
  verification vectors, and the 8 rejection vectors in the key's place and in
  the signature's;
- **7** are **not supported**: ML-DSA-65 and ML-DSA-87 vectors that end in true
  or false. They are listed by name and not counted as passed. The test checks
  that each is refused as `UnsupportedAlgorithm`.

The 3 vectors of the CIP's other builtin, `verifySlhDsaSignature`, are not run.
The 8 encoding vectors are four pairs of a key and a signature: ML-DSA-44's
gives `Right True`, and the other three are refused.

Beyond the vectors, it checks wrong lengths, headers with one field changed,
slices of longer strings, and the portable path. The C library has the larger
tests: see [`../README.md`](../README.md).

## Not a `Cardano.Crypto.DSIGN` instance

cardano-base's class `DSIGNAlgorithm` describes a whole signature scheme. This
package only verifies. An instance would also need:

- **key generation**: a signing key from a seed, and the seed's size;
- **signing**, and the public key from the signing key;
- types for the signing key, the public key and the signature, with their sizes,
  their serialisation, and memory that is locked and wiped for the signing key.

The challenge this code comes from asked for verification only, so none of that
exists here. It would have to come from another library and be reviewed as code
that handles secrets, which this code never does.
