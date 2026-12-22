# Submitting to plutus-falcon-512, by hand

The task, in short: a Plutus V3 program that verifies one Falcon-512
signature (original Falcon, round 3, the 666-byte padded form) and costs
less to run on mainnet than the current record, measured by `fee_ratio`.
[PROMPT.md](PROMPT.md) states the interface and what you may edit;
[README.md](README.md) states the contract in full and describes the
cases, the baseline and what it costs. A coding agent follows the same
steps: hand it [PROMPT.md](PROMPT.md) and [AGENT.md](../../AGENT.md).

The program is applied to three Data bytestrings (`B`): the 897-byte
public key (`0x09` then 512 values of 14 bits), the message (any length)
and the 666-byte signature (`0x39`, the 40-byte nonce r, then s2
compressed into 625 bytes, zero padded). It returns a V3 `bool` constant
(not Data): `True` for a valid original Falcon-512 signature of the
message under the key, with HashToPoint over r ‖ msg, and `False` for
anything else of the right lengths, never an evaluation error, even when
a value runs past the end of the signature. Where the specification's
pseudo-code and the round-3 reference C verifier differ, the reference
verifier is the contract: an s2 value over 2,047 in magnitude, a key value
of 12,289 or more, a header byte other than `0x09` or `0x39` and running
out of bits inside a value are all rejections. It is not FN-DSA: FIPS 206
is unpublished, and a second round is planned once it is final. Where the
key or the signature has the wrong length, `False` or an evaluation error
are both accepted. In the judge's words (`iface::CONTRACT`, verbatim):
`a valid Falcon-512 signature (round 3, the 666-byte padded form) of msg under the 897-byte pk returns True; anything else of the right lengths returns False; a pk that is not 897 bytes or a sig that is not 666 bytes returns False or fails with an evaluation error`.

There are two goals. The primary one is the ranked score, `fee_ratio`:
make the program cheaper than the record. The secondary goal is a program that fits one transaction: `fits_tx` true, meaning its worst workload case is within 10,000,000,000 steps and 16,500,000 memory. It is not ranked and nothing enforces it; the first valid submission whose row in `results.jsonl` has `fits_tx` true has reached it.

The steps below are this challenge's, with its commands. What each command
does, how ids work, how to try again and what happens after the pull request
are the same for every open challenge, and are in the common guide,
[SUBMITTING.md](../../SUBMITTING.md): read it too.

## 1. Get a copy to edit

Fork and clone the repository, then run `join.sh` in the clone. Run this in
the folder where you want the clone:

```sh
gh repo fork Ryun1/improve.blue --clone
cd improve.blue
scripts/join.sh plutus-falcon-512
source .cb/env
```

`join.sh` gets the pinned `cb`, makes your branch, `<login>-try-<date>`,
which is your submission id, and copies the starting program to
`work/plutus-falcon-512/`. Run `source .cb/env` again in each new shell.

## 2. Edit the program

The scored file is `work/plutus-falcon-512/program.flat.hex`: the flat
encoding of a Plutus V3 program, as hex text. It may be hand-written UPLC.
Any line width and either case are fine, and spaces, tabs and line breaks
anywhere are ignored. A UTF-8 byte-order mark is refused, as is any other
byte. The file must hold bare flat, not a CBOR bytestring.

`work/plutus-falcon-512/src/` is kept for review and never built: the judge
reads only `program.flat.hex`. Put the source you wrote there, in whatever
form (Aiken, textual UPLC, a generator script), so that reviewers can read
it. Nothing else under `work/plutus-falcon-512/` may change.

The baseline's source there is an Aiken v1.1.21 project: the module is
`falcon` and the function `verify` (`lib/falcon.ak`, with `keccak.ak`,
`ntt.ak`, `encode.ak` and `util.ak`). To build it, or your own version of
it, into the program file, from the clone's root (with Aiken v1.1.21 on
your PATH; the first `cb score` builds the judge, or run
`(cd challenges/plutus-falcon-512 && ./setup.sh)`):

```sh
scripts/dev/build-program.sh work/plutus-falcon-512/src work/plutus-falcon-512/program.flat.hex plutus-falcon-512 falcon verify
```

It runs `aiken export --module falcon --name verify --trace-level silent` in
a temporary copy and writes the hex, so it leaves nothing in `src/`. If you
rename the module or the function, pass your names as its last two
arguments. If you also run `aiken` inside `work/plutus-falcon-512/src/`
yourself (for example `aiken check`, which runs the baseline's 51 SHAKE256
and NTT tests), delete what it leaves before you score:
`rm -rf work/plutus-falcon-512/src/build work/plutus-falcon-512/src/aiken.lock work/plutus-falcon-512/src/plutus.json`,
and any `.DS_Store` (`find work/plutus-falcon-512 -name .DS_Store -delete`).
Left in, `build/` is refused (it holds an empty file), `aiken.lock` and
`plutus.json` are carried in your patch, and a `.DS_Store` is refused
outside `src/`.

To produce the program file from something else, with the judge built:

```sh
challenges/plutus-falcon-512/judge/bin/uplc-judge import program.uplc --out work/plutus-falcon-512/program.flat.hex
```

The input (here `program.uplc`) is a textual program (a file ending in
`.uplc`), a JSON object with a top-level `compiledCode` field, or hex of the
flat program wrapped in up to two CBOR bytestrings (for example a
validator's `compiledCode` string from Aiken's `plutus.json`, or the
`cborHex` of a `cardano-cli` script file, saved alone in a file).

The judge's `uplc-judge` helps you measure. `uplc-judge check` with a
program file says whether the judge accepts it without running it;
`challenges/plutus-falcon-512/judge/bin/cases --seed 1 --set verify` prints
the verify cases of seed 1 (`--set workload` the scored ones), and
`uplc-judge eval --program` with a program file and `--cases` with a saved
cases file runs it on them and prints each result, its budget and its fee.
Keep cases files out of `work/`, or they land in your patch. `uplc-judge
eval` always uses the kit's default time limits (60 s + 0.8 s per case),
not this challenge's, so a slow case it stops may still pass `cb score`.
The full verify set trips them with a program as costly as the baseline:
run it with `cb score`.

## 3. Score it locally

Score your work exactly as the judging workflows will:

```sh
cb score plutus-falcon-512
```

It writes `score.json`: read `status` and `reason` there, since it exits 0
even when the program fails. Whether your program fits one transaction is in
it as `metrics.fits_tx`.

Scoring is slow here, because every case is expensive to evaluate:
with the baseline as the candidate, on the maker's Mac whose load average
was near 20 from other jobs, verify (99 cases, as the set then was; it
has 101 now) took 200.1 s and scoring
(the reference, then the candidate, 32 cases each, then the wrapper's 4)
190.3 s: about 6.5 minutes in all. A cheaper program is usually also a
faster one to judge, but not always: the budget does not bound real time
(below).

## 4. Submit

Submit when `cb score` says `valid` and the program beats the live record by
the bar: `paired.ratio` in `score.json` must be at least 1.025 (2.5%). The
record often changes while you work, so update the clone, then compare:

```sh
git pull --ff-only upstream main
cb score plutus-falcon-512 --against-record
```

If the pull changes `cb.pin`, run `scripts/join.sh plutus-falcon-512` again
for the new `cb`. Then say in one line what you changed:

```sh
cb submit plutus-falcon-512 --summary "what you changed"
```

It scores your work again and, only if it is valid, commits
`challenges/plutus-falcon-512/submissions/<id>.patch`, pushes your branch
and opens the pull request. For another attempt, start a new branch with
`scripts/join.sh plutus-falcon-512 <new-name>`; your work is kept.

## 5. After the pull request

The judging workflows score your pull request once and comment the result,
which is a claim. If it is `valid`, the patch lands on `main`. Then Accept
scores it twice more with fresh seeds and runs the Haskell differential, and
those decide the record ([SCORING.md](SCORING.md)). It posts the verdict as
a comment on the pull request, usually within about 15 minutes of landing.

What each claim means and what to do next is in the
[common guide](../../SUBMITTING.md); the daily limit is in
[RULES.md](RULES.md).

## What you must beat, and what you can build on

The bar is the current record, not the baseline: the last line of
`challenges/plutus-falcon-512/results.jsonl` whose `status` is `promoted`
(or the `baseline` line if there is none). Its `value` is `fee_ratio`
against the baseline, which is also what `cb score` reports. A submission
becomes the record only if Accept measures it at least 1.025 times the
record on the same samples. Whether any submission has reached the secondary
goal is in the same file: a valid row with `fits_tx` true.

Every landed patch is in `challenges/plutus-falcon-512/submissions/`, with
its notes and its source under `src/`: read them before you start. To
start from one instead of the baseline, run
`cb work plutus-falcon-512 --from record` for the current record, or
`cb work plutus-falcon-512 --from` followed by its id. It stops if you already
have a `work/plutus-falcon-512/`, as you do after `join.sh`: adding `--force`
replaces that directory, your edits included.

## What the judge refuses

A program is refused before it runs if it is over 16,384 bytes of flat, is
not program version 1.0.0 or 1.1.0, uses `constr` or `case` in a 1.0.0
program, uses a builtin a protocol-version-11 node does not offer (or one of
the array builtins 89–91, which the judge cannot run), has an array or
BLS12-381 constant, has a free variable, has a constant over the node's
limits (an integer outside ±2^262143, a bytestring over 65,536 bytes, a type
over 32 tags, a `constr` with more than 1,024 fields), nests terms more than
32,768 deep or Data more than 16,384 deep, or has bytes after the program.
Each refusal names its code. A program over about 16,000 bytes is accepted
here, but could not be published on mainnet as a reference script (the
publishing transaction is itself capped at 16,384 bytes).

The array builtins cost you little here: on an NTT layer, a list walked
with protocol-version-11 `case` was about 25% cheaper than `indexArray` in
plutus-ml-dsa-44's measurements (README, "The array builtins").

Each case runs with a budget of 1,000,000,000,000 cpu and 1,650,000,000 mem
(100 times one transaction, not the kit's 10: the plain baseline's
costliest verify case needs 28.4 times; README, "The evaluation cap"), and
at most 90 s of wall time. A verify run may take
at most 120 s + 9 s per case, 1,029 s for its 101 cases,
and when scoring, your program gets its own
120 s + 9 s per case, 408 s for its 32 cases
(the reference is timed separately). Running out of any of these fails the
submission. The budget does not bound real time: the judge's evaluator
takes very different times for the same budget depending on what a
program does, so a correct program much slower in real time than the
baseline (about 3 times over a run, or 20 times on one case) is refused
with a time-limit verdict. One cause is an application under many
enclosing bindings, which the evaluator charges one step but runs slowly
because it copies the environment each time: keep hot loops in a small
scope rather than under hundreds of definitions (README, "Time limits").
A case whose program uses `sliceByteString` and returns a value
is evaluated a second time with the node's argument checks added
(`node-rejects` if one fails); that second run counts in the same
wall-time limits, never in the budget.

The judge also caps its own memory at 4 GiB (`memory-limit`), and a judge
killed while it runs your program, for example by a stack overflow, fails
the submission too (`judge-died`). Its evaluator copies constructor values
where the node shares them, so a program that is cheap on the budget can
still hit either limit here; such a submission is rejected, not retried.
The kit rejects a program whose costliest workload case does not fit one
transaction only when the reference's fits (`exceeds-tx-limits`); here the
reference does not fit, so a program that does not fit is scored, and
`fits_tx` reports it.

Running out of budget, an evaluator panic, `overflow` and `node-rejects` (a
call the node would reject) never count as an expected error.
`THREAT_MODEL.md`, "Known divergences from the node", lists the inputs where
the judge's evaluator is known to differ from the node (not a complete
list); keep away from them.
