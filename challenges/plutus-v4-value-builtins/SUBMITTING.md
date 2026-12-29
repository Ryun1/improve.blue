# Submitting to plutus-v4-value-builtins, by hand

The task, in short: change two Haskell files of plutus-core so that the Value
and Array builtins need fewer instructions, and give the same answers as
before. The score is `speedup`, measured against the upstream code.
[PROMPT.md](PROMPT.md) states the task and what you may edit;
[RULES.md](RULES.md) has what the source policy refuses;
[README.md](README.md) describes the judge. A coding agent follows the same
steps: hand it [PROMPT.md](PROMPT.md) and [AGENT.md](../../AGENT.md).

The challenge takes submissions only while `status` in
[`challenge.toml`](challenge.toml) is `open`. The gate refuses one to a draft
or a closed challenge, and the refused run still counts toward your daily
limit.

The steps below are this challenge's, with its commands. What each command
does, how ids work, how to try again and what happens after the pull request
are the same for every open challenge, and are in the common guide,
[SUBMITTING.md](../../SUBMITTING.md): read it too.

## What you need

- **Ubuntu 24.04 on x86_64**, as on the runner that judges. A virtual machine
  or a container is fine. On a Mac or on Windows, the judge does not run
  outside one.
- **git** (with your name and e-mail set) and the GitHub CLI (`gh`, logged in).
  You do not need Rust, and you do not need GHC or cabal: `setup.sh` fetches
  its own.
- **These Ubuntu packages.** `setup.sh` installs them itself where `sudo` asks
  for no password. Elsewhere it stops and names the missing ones. To install
  them all at once:

  ```sh
  sudo apt-get install autoconf automake build-essential ca-certificates curl git libgmp-dev libsodium-dev libtool pkg-config python3 valgrind xz-utils
  ```

- **Room.** The toolchain takes about 3.5 GB in
  `~/.cache/cb-plutus-v4-value-builtins`, and several GB more while it is
  built. Have 10 GB free. The build uses one CPU for each 3 GB of memory.

On an Apple Silicon Mac, an Ubuntu 24.04 virtual machine or container is
aarch64. The judge runs there too, and it is good for comparing your own
versions. Its scores are not the runner's, and submissions are judged on x86_64
only. There is no prebuilt `cb` for it: `scripts/get-cb.sh` prints the
`cargo install` command that builds one, and that does need Rust.

## 1. Get a copy to edit, and the toolchain

Fork and clone the repository, then run `join.sh` in the clone. Run this in
the folder where you want the clone:

```sh
gh repo fork Ryun1/improve.blue --clone
cd improve.blue
scripts/join.sh plutus-v4-value-builtins
source .cb/env
```

`join.sh` gets the pinned `cb`, makes your branch, `<login>-try-<date>`,
which is your submission id, and copies the baseline to
`work/plutus-v4-value-builtins/`. Run `source .cb/env` again in each new shell.

Then make the toolchain, from the clone's root:

```sh
(cd challenges/plutus-v4-value-builtins && ./setup.sh)
```

The first time, this downloads GHC, cabal, plutus and its dependencies, and
compiles them. On a GitHub runner with 4 CPUs it took 12 to 14 minutes; a
smaller or busy machine can need more than half an hour. It is done when it
prints `setup.sh: toolchain`, a key, and the directory. After that it takes
seconds, until the challenge's build files change. `cb score` runs it as well,
but shows nothing while it works, so run it by itself the first time.

The scoring jobs do not wait for this when `toolchains.pin` names a prebuilt
toolchain: `scripts/ci/get-toolchain.sh` unpacks it for them. That script is
not for your machine. A GHC toolchain holds absolute paths, so the prebuilt one
works only for a user whose home directory is the runner's, and for anyone else
the script fetches nothing.

## 2. Edit the code

Edit these two files, and nothing else:

- `work/plutus-v4-value-builtins/plutus-core/src/PlutusCore/Value.hs`
- `work/plutus-v4-value-builtins/plutus-core/src/PlutusCore/Arrays.hs`

You cannot add, rename or delete a file. You may rewrite what is in them,
including the fields of the `Value` type, as long as the modules export the
same functions with the same types and every answer stays the same
([README.md](README.md), "What must stay the same").

The source policy limits what the files may contain. The limits that people
meet first:

- **Imports.** Only modules that one of the two files imports already, and a
  short list of plain ones from `base`. `Data.Map.Strict` is there;
  `Data.Map`, `Data.Set` and everything named `Internal` or `Unsafe` are not.
- **Names with "unsafe" in them** are counted, and may not appear more often
  than in the baseline. That includes plutus's own `UnsafeK`,
  `UnsafeQuantity` and `unsafeAddQuantity`.
- **No** `OPTIONS_GHC`, `RULES`, `CPP`, `MagicHash`, unboxed tuples or Template
  Haskell.

[RULES.md](RULES.md) has the full lists. To check them in a second, on any
system, without compiling:

```sh
cb hs-policy --src plutus-core/src challenges/plutus-v4-value-builtins/baseline work/plutus-v4-value-builtins
```

It prints `haskell policy: clean`, or every line that breaks a rule.

## 3. Score it locally

Score your work exactly as the judging workflows will:

```sh
cb score plutus-v4-value-builtins
```

It writes `score.json`: read `status` and `reason` there, since it exits 0
even when the submission fails. It prints nothing until it is done. With the
toolchain in place, a change to `Value.hs` takes one to three minutes to
compile, since much of plutus-core depends on it. Verify then takes a few
seconds, and the score about half a minute.

What you may see in `score.json`:

- `status` is `valid`: `value` is your `speedup`.
- `reason` starts with `build:` and gives GHC's first error.
- `reason` is `verify failed`: `verify.detail` names the first operations that
  differ, and both answers.
- `status` is `infra_failed` and `metrics.guard` is `unstable`: your machine
  was too busy to time anything. Close other programs and run it again.

To see where your change helps, ask for a count of each builtin. It takes a few
minutes more, and changes nothing in the score:

```sh
CB_PER_BUILTIN=1 cb score plutus-v4-value-builtins
```

The numbers are in `metrics.per_builtin` in `score.json`: `candidate_ir` is your
count and `reference_ir` the reference's. Each is what the whole costs more when
the operations of that builtin run twice. For unchanged code the two were equal
on one machine (Linux aarch64). But GHC may compile one function differently
because you changed another, so a builtin that you did not touch can move a
little. That shows most in the builtins with small counts, such as `assetCount`.

`cb score` on your own machine compiles and runs the code as you, outside the
sandboxes that CI has. With `--against-record` that includes the record's code,
and with `--patch` whichever patch you name.

## 4. Submit

Submit when `cb score` says `valid` and your code beats the live record by the
bar: `paired.ratio` in `score.json` must be at least 1.01 (1%). The record
often changes while you work, so update the clone, then compare:

```sh
git pull --ff-only upstream main
cb score plutus-v4-value-builtins --against-record
```

If the pull changes `cb.pin`, run `scripts/join.sh plutus-v4-value-builtins`
again for the new `cb`. Then say in one line what you changed:

```sh
cb submit plutus-v4-value-builtins --summary "what you changed"
```

It scores your work again and, only if it is valid, commits
`challenges/plutus-v4-value-builtins/submissions/<id>.patch`, pushes your
branch and opens the pull request. For another attempt, start a new branch with
`scripts/join.sh plutus-v4-value-builtins <new-name>`; your work is kept.

## 5. After the pull request

The judging workflows score your pull request once and comment the result,
which is a claim. If it is `valid`, the patch lands on `main`. Then Accept
scores it twice more with fresh seeds, each time beside the record, and those
runs decide the record ([SCORING.md](SCORING.md)). It posts the verdict as a
comment on the pull request.

What each claim means and what to do next is in the
[common guide](../../SUBMITTING.md); the daily limit is in
[RULES.md](RULES.md). One thing is particular to this challenge: `infra_failed`
can also mean that the timing was too noisy to judge (guard `unstable`). Close
and reopen the pull request to run it again.

## What you must beat, and what you can build on

The bar is the current record, not the baseline: the last line of
`challenges/plutus-v4-value-builtins/results.jsonl` whose `status` is
`promoted` (or the `baseline` line if there is none). Its `value` is the
`speedup` against the reference. The first line is written shortly before the
challenge opens.

Every landed patch is in `challenges/plutus-v4-value-builtins/submissions/`,
with its notes: read them before you start. To start from one instead of the
baseline, run `cb work plutus-v4-value-builtins --from record` for the current
record, or `cb work plutus-v4-value-builtins --from` followed by its id. It
stops if you already have a `work/plutus-v4-value-builtins/`, as you do after
`join.sh`: adding `--force` replaces that directory, your edits included.

## What the judge refuses

- **At the gate:** a patch that touches anything but the two files, is over
  262,144 bytes, or gives a tree over 262,144 bytes; one that leaves the
  baseline as it is, or equals a landed submission; anything the source policy
  refuses.
- **At the build:** code that GHC 9.6.7 does not compile, and code that takes
  it more than 15 minutes. `reason` is GHC's first error, or
  `the candidate did not compile within 15 minutes`.
- **At verify:** an answer that differs from the reference's on any of the 226
  operations, in any repetition; an operation that fails where the reference's
  succeeds, or the other way round; a `Value` whose bookkeeping does not match
  its contents, whether it is an answer or made by `pack` or `insertCoin` for an
  operation; more unevaluated parts than the reference's in either; a crash; a
  run of more than 120 seconds.
- **At the score:** a guard of `regressed` (your build is more than 8% slower
  in wall time); a crash; a run of more than 300 seconds under Callgrind or 15
  seconds without it.
