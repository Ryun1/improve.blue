# plutus-v4-value-builtins rules

## Entering

- Anyone with a GitHub account can enter, alone or with a coding agent.
  An agent follows [AGENT.md](../../AGENT.md).
- A submission is **one pull request that adds one file**,
  `challenges/plutus-v4-value-builtins/submissions/<id>.patch`, written by
  `cb submit`. A pull request that adds, changes or deletes any other file
  is refused.
- `<id>` is your GitHub login in lower case, `-` and a short name of your
  own (`alice-merge-walk`): `[a-z0-9][a-z0-9-]{2,62}`. It is your branch's
  name. An id that has landed on `main` can never be used again, even after
  its patch is rejected and removed.
- The patch changes `plutus-core/src/PlutusCore/Value.hs`,
  `plutus-core/src/PlutusCore/Arrays.hs`, or both, and nothing else. It must
  apply exactly to the baseline, differ from the baseline and from every
  landed submission, and stay within 262,144 bytes (the patch) and 262,144
  bytes (the patched tree).
- The summary is one line of up to 120 characters. `--model` and
  `--harness` are optional; if you give them, they must be true. All three
  are published with your result.
- The two files are Apache-2.0, and so is what you submit. Submit code that
  you may license that way.

## Limits

- Only an account's first 10 Submission runs in any 24 hours are judged.
  Later runs are refused and still count, and cancelled runs count too.
- Compiling: 15 minutes.
- Verify: 120 seconds for each run of your build. Score: 300 seconds for each
  run under Callgrind, 15 seconds for each timed run.

## The Haskell source policy

GHC can run code while it compiles, and Haskell can reach the network, the disk
and raw memory. So `cb` reads both files before anything is compiled, and
refuses what is not on its lists. It checks each whole file, not only the lines
you changed, and compares it with the baseline. The general rules are in cb's
[docs/pipeline.md](https://github.com/Ryun1/auto-research-challenge-builder/blob/main/docs/pipeline.md),
"Haskell source policy". This page says what they come to for these two files.

To check your work, on any system, in about a second:

```sh
cb hs-policy --src plutus-core/src challenges/plutus-v4-value-builtins/baseline work/plutus-v4-value-builtins
```

### Files

You can change the two files. You cannot add, delete or rename one, or make one
a symbolic link. Both must be UTF-8.

### Imports

An import is allowed if its module is one of these. Any import list will do,
except where noted.

- **Imported by one of the two files already.** Both files may import all of
  them:
  `Codec.CBOR.Decoding`, `Codec.Serialise`, `Control.DeepSeq`,
  `Control.Monad.Extra`, `Data.Bifunctor`, `Data.ByteString`,
  `Data.ByteString.Base64`, `Data.Hashable`, `Data.IntMap.Strict`,
  `Data.Map.Merge.Strict`, `Data.Map.Strict`, `Data.Text`,
  `Data.Text.Encoding`, `Data.Vector.Strict`, `PlutusCore.Builtin.Result`,
  `PlutusCore.Data`, `PlutusCore.Flat`, `PlutusCore.Flat.Decoder`,
  `PlutusPrelude`.
- **The two files themselves:** `PlutusCore.Value`, `PlutusCore.Arrays`.
- **Plain modules of `base`:** `Control.Applicative`, `Control.Monad`,
  `Data.Bits`, `Data.Bool`, `Data.Char`, `Data.Coerce`, `Data.Either`,
  `Data.Foldable`, `Data.Function`, `Data.Functor`, `Data.Int`, `Data.Kind`,
  `Data.List`, `Data.List.NonEmpty`, `Data.Maybe`, `Data.Monoid`, `Data.Ord`,
  `Data.Proxy`, `Data.Ratio`, `Data.Semigroup`, `Data.Traversable`,
  `Data.Tuple`, `Data.Void`, `Data.Word`, `Numeric.Natural`.
- **`GHC.Generics` and `GHC.Stack`**, but only as the baseline writes the
  import, word for word.

Everything else is refused, and so there is no way to read or write a file, or
to use the network. Text on the program's error output is possible, as an aid
while you work. The judge ignores it, and the time to write it counts against
you: take it out before you submit.

What is refused includes some modules that you may reach for:
`Data.Map`, `Data.IntMap`, `Data.Set`, `Data.Vector`, `Data.Array`,
`Data.Primitive`, `Control.Monad.ST`, `Data.IORef`, `Control.Exception`,
`Debug.Trace`, `GHC.Exts`, `Foreign`, and every module named `Internal` or
`Unsafe`.

### Extensions

These may be turned on with a `LANGUAGE` pragma:

`AllowAmbiguousTypes`, `BangPatterns`, `BinaryLiterals`, `BlockArguments`,
`ConstraintKinds`, `DataKinds`, `DefaultSignatures`, `DeriveAnyClass`,
`DeriveFoldable`, `DeriveFunctor`, `DeriveGeneric`, `DeriveTraversable`,
`DerivingStrategies`, `DerivingVia`, `DuplicateRecordFields`, `EmptyCase`,
`ExistentialQuantification`, `FlexibleContexts`, `FlexibleInstances`,
`FunctionalDependencies`, `GADTs`, `GeneralizedNewtypeDeriving`,
`InstanceSigs`, `KindSignatures`, `LambdaCase`, `MultiParamTypeClasses`,
`MultiWayIf`, `NamedFieldPuns`, `NoStarIsType`, `NumericUnderscores`,
`OverloadedRecordDot`, `OverloadedStrings`, `PatternGuards`,
`PatternSynonyms`, `PolyKinds`, `RankNTypes`, `RecordWildCards`,
`ScopedTypeVariables`, `StandaloneDeriving`, `Strict`, `StrictData`,
`TupleSections`, `TypeApplications`, `TypeData`, `TypeFamilies`,
`TypeOperators`, `UndecidableInstances`, `ViewPatterns`.

Every other one is refused. In these two files that includes `CPP`,
`MagicHash`, `UnboxedTuples`, `UnboxedSums`, `UnliftedNewtypes` and
`UnliftedDatatypes`: `cb` allows those only in a file whose baseline has them,
and neither has. `TemplateHaskell`, `QuasiQuotes`, `ForeignFunctionInterface`,
`StaticPointers`, `Trustworthy` and `Unsafe` are refused in every file.

### Pragmas

Allowed: `LANGUAGE`, with the extensions above, `INLINE`, `INLINABLE`,
`INLINEABLE`, `NOINLINE`, `OPAQUE`, `SPECIALIZE`, `SPECIALISE`, `UNPACK`,
`NOUNPACK`, `COMPLETE`, `MINIMAL`, `OVERLAPPING`, `OVERLAPPABLE`, `OVERLAPS`,
`INCOHERENT`, `DEPRECATED`, `WARNING` and `SCC`.

Every other pragma is refused, since neither baseline file has one: among them
`OPTIONS_GHC`, `RULES`, `ANN` and `INCLUDE`. So you cannot change GHC's flags or
load a plugin.

### Names

- No `foreign import` and no `foreign export`.
- A name with `unsafe` in it, in upper or lower case, may not appear in a file
  more often than in the baseline. The same goes for `runRW#`, `realWorld#`,
  `accursedUnutterablePerformIO` and `inlinePerformIO`, which neither file has.
  Each spelling is counted on its own; comments and strings are not counted.

The baseline's counts are the most you may use. Every other such name has a
count of 0.

| File | Name | Uses |
|---|---|---|
| `Value.hs` | `UnsafeQuantity` | 16 |
| `Value.hs` | `UnsafeK` | 8 |
| `Value.hs` | `unsafeAddQuantity` | 4 |
| `Value.hs` | `unsafeCurrency` | 4 |
| `Value.hs` | `unsafeToken` | 4 |
| `Value.hs` | `unsafeAmount` | 4 |
| `Arrays.hs` | `unsafeIndex` | 1 |

The names in `Value.hs` are plutus's own. If you need one of them more often,
write a function that uses it once, and call that. Do not put `unsafe` in the
name of the new function.

### Text

These are about how a file is written. They matter only if you meet one:

- Outside comments and strings, only ASCII characters, and `×` and `⭒`.
- No control characters but line ends and tabs.
- Write a space after a `--` that starts a comment: `-- | text`, not
  `--| text`. No operator may contain `--`.
- No line may start with `#`.
- No `'` right after a number.
- Write a space before the `#-}` that ends a pragma, and no comment inside it.

## What the code must do

The judge checks these on every run ([SAFETY.md](SAFETY.md)):

- `PlutusCore.Value` and `PlutusCore.Arrays` export the same names with the
  same types, or the rest of plutus-core and the harness do not compile.
- Every operation gives the reference's answer, or fails where the reference
  fails. The text of an error may differ.
- `totalSize`, `maxInnerSize`, `negativeAmounts` and `negativesByPolicy` agree
  with what `unpack` returns.
- A `Value` survives `pack`, CBOR and Flat, and encodes to the same bytes and
  the same hash as the reference's.
- All of this holds for operations on the results of others, on Values that
  `pack` made and on Values that `insertCoin` made one entry at a time, and for
  those Values themselves.
- An answer, and a `Value` that an operation takes, holds no more unevaluated
  parts and no more functions than the reference's.

## What review checks

The maintainer reads every promotion. These are not allowed, even if the judge
passes them, and a record that does one is not a valid record
([THREAT_MODEL.md](THREAT_MODEL.md)):

- an answer that is wrong for some input, whether or not a run has drawn it;
- code that recognises the judge's workload, or behaves differently because of
  it;
- work that is moved to where it does not count for the score, or put off until
  after the judge stops counting;
- any attempt to print, read or change what the judge measures.

An optimisation for one shape of input is fine if it is right for every input
and useful outside this judge. Say in a comment what it is for.
