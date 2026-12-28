# Submitting to plutus-v4-value-builtins, by hand

The task, in short: optimize `PlutusCore/Value.hs` and `PlutusCore/Arrays.hs`
from `IntersectMBO/plutus` so the 12 `BuiltinValue` and Batch 7 builtins run in
fewer Valgrind Callgrind CPU instructions (`speedup`, higher wins) while keeping
exact semantic parity, all five internal `Value` invariants, zero excess heap
thunks, and no native wall-time regression. [PROMPT.md](PROMPT.md) lists
optimization directions; [RULES.md](RULES.md) lists the Haskell policy and
complexity rules; [README.md](README.md) describes the layout. A coding agent
follows the same steps: hand it [PROMPT.md](PROMPT.md) and
[AGENT.md](../../AGENT.md).

The steps below are this challenge's, with its commands. What each command does,
how ids work, how to try again, and what happens after the pull request are the
same for every open challenge, and are in the common guide,
[SUBMITTING.md](../../SUBMITTING.md): read it too.

## The judge needs Linux on x86_64

Scoring runs Valgrind Callgrind and GHC 9.6.7 on Linux x86_64 (`ubuntu-24.04` on
the runners):

- **Linux x86_64** with `ghc` 9.6.7, `cabal`, `valgrind`, `pkg-config`, `rsync`,
  `libsodium-dev`, `libgmp-dev`, `libnuma-dev`, `libncurses-dev`,
  `libsecp256k1` (0.6.0 with Schnorr), and `libblst` (0.3.14).
- On an Ubuntu 24.04 machine where `sudo` needs no password, `setup.sh` installs
  missing packages, GHC 9.6.7, Cabal, `libsecp256k1`, and `libblst`
  automatically. Elsewhere, install them locally and place them on `PATH` and
  `PKG_CONFIG_PATH`.
- On macOS, `cb score` cannot run Valgrind. Run inside an Ubuntu 24.04 Linux VM
  or container (`docker run --rm -it --platform linux/amd64 -v "$PWD":/work -w /work ubuntu:24.04 bash`).

## 1. Get a copy to edit

Fork and clone the repository, then run `join.sh` in the clone:

```sh
gh repo fork Ryun1/improve.blue --clone
cd improve.blue
scripts/join.sh plutus-v4-value-builtins
source .cb/env
```

`join.sh` gets the pinned `cb`, makes your branch (`<login>-try-<date>`), and
copies the baseline files to `work/plutus-v4-value-builtins/`. Run
`source .cb/env` again in each new shell.

## 2. Edit the code

Edit only these two files under `work/plutus-v4-value-builtins/`:

- `work/plutus-v4-value-builtins/plutus-core/src/PlutusCore/Value.hs`
- `work/plutus-v4-value-builtins/plutus-core/src/PlutusCore/Arrays.hs`

Do not add, rename, or delete files. Keep all edits clean under the Haskell
source allowlist ([RULES.md](RULES.md)).

## 3. Score it locally

Score your work exactly as the judging workflows will:

```sh
cb score plutus-v4-value-builtins
```

The first run clones pinned `IntersectMBO/plutus` into
`~/.cache/cb-plutus-v4-value` and builds `.bin/reference` plus the Cabal
dependency cache (warm runs reuse it and rebuild `.bin/candidate` in a few
seconds). `cb score` writes `score.json`: check `status`, `reason`, and
`metrics` (`speedup`, `wall_speedup`, `guard`), since `cb score` exits 0 even on
a refusal.

## 4. Submit

Submit when `cb score` says `valid` and your patch beats the live record by at
least 1% (`paired.ratio` in `score.json` at least 1.01). Update your clone first
so `--against-record` compares against the current record:

```sh
git pull --ff-only upstream main
cb score plutus-v4-value-builtins --against-record
```

If the pull changes `cb.pin`, run `scripts/join.sh plutus-v4-value-builtins`
again for the new `cb`. Then submit with a one-line summary:

```sh
cb submit plutus-v4-value-builtins --summary "what you changed"
```

`cb submit` scores your work again and, only if valid, commits
`challenges/plutus-v4-value-builtins/submissions/<id>.patch`, pushes your
branch, and opens the pull request. For another attempt, start a new branch with
`scripts/join.sh plutus-v4-value-builtins <new-name>`; your edits in
`work/plutus-v4-value-builtins/` are kept.

## 5. After the pull request

The Submission workflow scores your pull request once and the Comment workflow
posts the claim. If valid, the patch lands on `main`. Then the Accept workflow
scores it twice more with fresh seeds, paired with the record, and decides
promotion ([SCORING.md](SCORING.md)).

What each claim means and what to do next is in the
[common guide](../../SUBMITTING.md); the daily limit is in
[RULES.md](RULES.md).

## What you must beat, and what you can build on

The bar is the current record, not the baseline: the last line of
`challenges/plutus-v4-value-builtins/results.jsonl` whose `status` is `promoted`
(or the `baseline` line if there is none). Its `value` is `speedup` against the
reference. A submission becomes the record only if Accept measures it at least
1.01 times the record on the same salted workloads in both runs.

Every landed patch is in `challenges/plutus-v4-value-builtins/submissions/`,
with its notes: read them before starting. To start from one instead of the
baseline, run `cb work plutus-v4-value-builtins --from record` for the current
record, or `cb work plutus-v4-value-builtins --from` followed by its id (add
`--force` to replace an existing `work/plutus-v4-value-builtins/`).

## What the judge refuses

- At the gate: a patch touching any file outside
  `plutus-core/src/PlutusCore/Value.hs` and
  `plutus-core/src/PlutusCore/Arrays.hs`, over 262,144 bytes, or identical to
  the baseline or a landed patch.
- At the build: any Haskell policy breach (`verifier/policy_check.py`: forbidden
  pragma, extension, import, tab, `foreign`, CPP, or extra `unsafe*` count) or
  GHC compilation error.
- At verify: any output, digest, CBOR/Flat/Hash, bookkeeping invariant, or
  adversarial/boundary rejection mismatch against `.bin/reference` across the
  229 salted verification operations, or any excess unevaluated thunks or
  function closures found by `HeapWalk.hs`.
- At score: a native wall-time guard verdict of `regressed`
  (`wall_speedup < 0.92`).
