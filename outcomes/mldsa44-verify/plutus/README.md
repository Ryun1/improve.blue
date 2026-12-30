# `uplc` with `verifyMlDsaSignature`

A patch to [Plutus](https://github.com/IntersectMBO/plutus) that gives its
command-line tool `uplc` the builtin of
[CIP-0206](https://github.com/cardano-foundation/CIPs/tree/master/CIP-0206), so
that a script can call it and you can see the answer and the units.

- **No Cardano network has this builtin.** The CIP is a proposal. A script that
  uses it works in this tool and nowhere else.
- **Its price is a projection.** The numbers in [`price.json`](price.json) come
  from timings on GitHub's runners. They are not a calibrated cost: see below.
- **Nothing here is audited**: not the patch, not the Haskell package, not the C
  library.
- The patch is ours. It has not been proposed to Plutus.

## The builtin

```
verifyMlDsaSignature : [ bytestring, bytestring, bytestring ] -> bool
```

The arguments are the public key, the message and the signature. The key and the
signature are the CIP's objects: a header of four bytes, then the bytes of
FIPS 204. In flat, the builtin's tag is 106, the first free one at this commit.
A real one may get another.

| The key and the signature | The builtin |
| --- | --- |
| well formed, and the signature is valid | returns true |
| well formed, and the signature is not valid | returns false |
| malformed, or not of ML-DSA-44 | fails the evaluation; `--trace-mode Logs` shows the reason |

The CIP also wants ML-DSA-65 and ML-DSA-87. This prototype has ML-DSA-44 only,
and fails on the others' genuine signatures.

A message of more than 65,536 bytes fails the evaluation too. That is not the
CIP's limit but Plutus's own: at this commit the hash builtins and
`verifyEd25519Signature` have it, so a real one would likely have it as well.

## Build

On Linux, x86_64 or aarch64:

```sh
./build.sh BIN WORK                      # BIN/uplc, patched
./build.sh --unpatched BIN2 WORK         # BIN2/uplc, to compare with
./test.sh BIN/uplc BIN2/uplc
```

It says what is missing: Ubuntu 24.04's packages, GHC 9.6.7 and cabal
3.16.0.0. `WORK` is for its sources and builds, and can be used again.

Anywhere Docker runs, from `outcomes/mldsa44-verify`:

```sh
docker build -f plutus/Dockerfile -t uplc-mldsa44 .
docker run --rm -i uplc-mldsa44 evaluate --counting < script.uplc
```

`build.sh` and `test.sh` have passed on x86_64 and aarch64. The Dockerfile was
tried on aarch64 only.

The parts:

| File | What it is |
| --- | --- |
| `verifyMlDsaSignature.patch` | The change to Plutus, at commit `3aa9fa516d6a741bd9cf4eb286120101e9780160` |
| `price.json` | The builtin's price. `build.sh` writes it into Plutus's five cost models. The patch alone has the highest price there is |
| `cabal.project.freeze` | The version of every Haskell package. `build.sh` stops if cabal picks another |
| `build.sh`, `Dockerfile` | The build. The library comes from [`../haskell`](../haskell/) and [`../c`](../c/), and a change there makes a new copy of it |
| `test.sh`, `long-messages.json` | The tests, and two genuine signatures over long messages for them |

## The price

`price.json` has three numbers: the execution steps of a call, the steps for each
8 bytes of the message, and the memory units of a call. CIP-0206 ("Cost scaling")
describes memory as a constant plus a small part that grows with the message; here
it is a constant, 10 units, as Plutus has it for its own signature builtins
(Ed25519, and ECDSA and Schnorr over secp256k1). To change the price, edit the file and run `build.sh`
again: the tool cannot read a price when it runs.

The projection is made like this: time the portable code of the C
library, or of the record it is made from, and libsodium's Ed25519 on the same
machine, and multiply Plutus's price for
`verifyEd25519Signature` by the ratio. The portable code, because a real price
has to cover the slowest node. The highest ratio of all readings sets the price.
[`../results/`](../results/README.md) has the readings and how far apart they
are, and [`../src/price.ts`](../src/price.ts) makes `price.json` of them. A real
price comes from Plutus's own benchmarks, on its own reference machine.

What scripts cost with this price, next to what they cost today, is in
[the README above](../README.md).

## Which `-S` to use

`uplc evaluate -S` picks a cost model and the details of some builtins. For a
Plutus V3 script at protocol version 11, as on mainnet in December 2026, use
`-S E`. With it this tool gives, for the on-chain verifier in
[`../../plutus-ml-dsa-44`](../../plutus-ml-dsa-44/), exactly the units that the
challenge's judge gives. The tool's default, `G`, is for protocol version 12 and
gives the same there. `A`, `B`, `C`, `D` and `F` do not.

## What is tested

`test.sh` runs both tools on scripts, and holds every answer against four
outcomes: true, false, a failed evaluation with its reason, and anything else,
such as a crash.

- The CIP's vectors: 3 end in true or false for ML-DSA-44; 19 checks of malformed
  input fail, each for the right reason; of the 4 pairs in the encoding group,
  ML-DSA-44's gives true and the others fail. The 7 vectors for ML-DSA-65 and
  ML-DSA-87 that end in true or false are **not supported**: they fail. The 3
  vectors of the CIP's other builtin, for SLH-DSA, are not run.
- Flat: tag 106, there and back.
- The price, in each cost model, and for messages of 0 to 65,536 bytes.
- Genuine signatures over messages of 1,000 and 65,536 bytes, made with RustCrypto's
  `ml-dsa` by the C library's [`test/gen`](../c/test/gen/), and the same with the
  message's last bit flipped. `long-messages.json` says how to make them again.
- A message of 65,537 bytes, one over Plutus's limit.
- The unpatched tool has the same cost models without the new builtin. It gives the same answers and units for five scripts without
  the new builtin, the on-chain ML-DSA-44 verifier among them.

## What does not work

`uplc optimise --certify` ends in an error for a script with the new builtin:
"Agda: unreachable code reached". The certifier is generated from the formal
specification, which this patch leaves alone. `optimise` without `--certify`
works.

## What a real change also needs

This patch changes `plutus-core` only, and only what `uplc` needs. The rest of
the way:

- **The CIP accepted**, and ML-DSA-65 and ML-DSA-87.
- **The ledger**: the parameters' names in `plutus-ledger-api`
  (`V1` to `V4`, `ParamName.hs`), so that the price is a protocol parameter, and
  the protocol version from which scripts may use the builtin
  (`Common/Versions.hs`). Then a hard fork.
- **A measured price**: benchmarks in `plutus-core/cost-model`, with their models
  (`CreateBuiltinCostModel.hs`, `BuiltinMemoryModels.hs`, `models.R`).
- **The formal specification**: `plutus-metatheory`, its Agda sources and the
  Haskell generated from them.
- **Plinth**: `plutus-tx` and `plutus-tx-plugin`. Other languages, such as Aiken,
  would add it themselves.
- **Plutus's own tests**: conformance tests and golden files.
- **The library**: audited, and in a place that node builds take their
  cryptography from, such as cardano-base. And the same builtin in every other
  node's evaluator.
