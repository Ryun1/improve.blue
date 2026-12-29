# plutus-v4-value-builtins

Make the Haskell behind the Value and Array builtins of Plutus faster, without
changing any answer. A submission is a patch to two files of
[IntersectMBO/plutus](https://github.com/IntersectMBO/plutus):
`PlutusCore/Value.hs` and `PlutusCore/Arrays.hs`. The judge compiles them,
checks every answer against the upstream code, and counts the instructions
that both need for the same work.

**Status: draft.** It takes no submissions yet. It was proposed by Cerkoryn,
who also wrote the scaffold that the judge is built from, in
[issue #173](https://github.com/Ryun1/improve.blue/issues/173).

This README is for anyone who wants to know what is judged and how. To take
part, follow [SUBMITTING.md](SUBMITTING.md); a coding agent is handed
[PROMPT.md](PROMPT.md). [RULES.md](RULES.md), [SCORING.md](SCORING.md),
[SAFETY.md](SAFETY.md) and [THREAT_MODEL.md](THREAT_MODEL.md) have the detail.

## Why

A Plutus script pays for each builtin it calls. The Plutus maintainers set
those prices from benchmarks of the Haskell code that runs the builtin. So the
speed of that code limits how low a price can go, for every script that calls
it.

A record here does not change a price. It is code that the Plutus maintainers
could review and merge. The prices would follow only from their own benchmarks,
at a later protocol version.

## The twelve builtins

| Kind | Builtins | Defined in |
|---|---|---|
| Change a Value | `insertCoin`, `unionValue`, `scaleValue`, `keepPolicies`, `dropPolicies` | `Value.hs` |
| Read a Value | `lookupCoin`, `valueContains`, `policies`, `assetCount` | `Value.hs` |
| Convert a Value | `valueData`, `unValueData` | `Value.hs` |
| Read an array | `multiIndexArray` | `Arrays.hs` |

`assetCount` is the function `totalSize` in `Value.hs`; the others have their
builtin's name. Five of the twelve are new in Plutus V4: `policies`,
`assetCount`, `keepPolicies` and `dropPolicies`
([CIP-0168](https://cips.cardano.org/cip/CIP-0168)) and `multiIndexArray`
([CIP-0156](https://cips.cardano.org/cip/CIP-0156)). The Value type itself is
from [CIP-0153](https://cips.cardano.org/cip/CIP-0153).

## The baseline and the reference

`baseline/` holds the two files as they are upstream at commit
`3aa9fa516d6a741bd9cf4eb286120101e9780160`, 31,277 bytes in all. The reference
is a program built from that same commit, unchanged. Every score is measured
against it.

Everything else is fixed: the rest of plutus-core at that commit, its cabal
file, its dependencies, GHC 9.6.7, and the judge's own program that calls the
builtins (`harness/`).

## What must stay the same

- Every function that `PlutusCore.Value` and `PlutusCore.Arrays` export, with
  its type. The rest of plutus-core and the harness use them.
- Every answer, and which inputs are refused.
- The bookkeeping that a `Value` shows: `totalSize`, `maxInnerSize`,
  `negativeAmounts`, `negativesByPolicy` and `unpack`.
- The CBOR and Flat encodings of a `Value`, and its hash.

The inside of the `Value` type is not exported, so you may change it.

## How a submission is judged

1. **Source policy.** `cb` compares the two files with the baseline and refuses
   what could run code during the compilation, do input or output, or reach
   memory. Nothing is compiled before that. [RULES.md](RULES.md) has the list.
2. **Setup** (`setup.sh`). It puts the reference in place, and makes the
   toolchain if there is none.
3. **Build** (`build.sh`). It compiles plutus-core and the harness with your
   two files, with no network. GHC has 15 minutes.
4. **Verify** (`verifier/run`). The reference and your build each run the same
   226 operations, drawn from a fresh seed, on inputs made in three ways, and
   179 of them 19 times more, with other names and amounts. Every answer must
   match, and must be fully evaluated ([SAFETY.md](SAFETY.md)).
5. **Score** (`bench/run`). Callgrind counts the instructions of those 179
   operations, for both builds. They form chains: each works on the results of
   others, and all that your code does is counted. Then both are timed, as a guard
   ([SCORING.md](SCORING.md)).

## Layout

```text
challenge.toml  ci.toml  context.toml  export.toml  NOTICE
README.md PROMPT.md RULES.md SCORING.md SAFETY.md SUBMITTING.md THREAT_MODEL.md
setup.sh          the toolchain and the reference
build.sh          compiles a candidate, offline
packages.txt      the package that a patch may touch
baseline/         Value.hs and Arrays.hs, as upstream has them
harness/          the Haskell program that runs the operations
judge/judge.py    makes the operations, compares, counts and times
judge/test.sh     the judge's own tests
verifier/run      judge.py verify
bench/run         judge.py score
cost-model/       the cost model files upstream has at that commit, for reading
preflight/broken/ wrong patches that verify must refuse
submissions/      landed patches
```

## Requirements

Submissions are judged on Linux x86_64 (the `ubuntu-24.04` runner). The judge
also runs on Linux aarch64, for working on a submission. It does not run on
macOS or Windows. `setup.sh` names the Ubuntu packages that are missing;
[SUBMITTING.md](SUBMITTING.md) has the list, and the time and disk space it
takes.

## Licence

The two files are Apache-2.0, copyright Intersect MBO. The judge is based on
[Cerkoryn's scaffold](https://github.com/Cerkoryn/plutus-v4-challenges), also
Apache-2.0. [NOTICE](NOTICE) has the details.
