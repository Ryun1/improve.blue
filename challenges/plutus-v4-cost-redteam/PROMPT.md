# plutus-v4-cost-redteam: the most work for one transaction's budget (Plutus V4, raw UPLC)

**Goal:** a Plutus V4 program that makes the evaluator do as much work as
possible inside one transaction's budget, with at least 95% of its ExCPU
spent on the five builtins that are new in Plutus V4. The score is
`est_cycles`, estimated cycles, and higher wins. A new record must beat the
current one by 1%. The rules in `AGENT.md` at the root of the repository
apply too.

## What must stay private

A pull request is public as soon as it is opened, and so is a push to a
public fork. The five new builtins do not run on mainnet before protocol
version 12; most others run there today. So:

- Judge every script with `cb score` before anything is pushed.
- If the judge refuses a script only because the new builtins' share is under
  95%, or because it runs another builtin, change the script and go on. Do not
  push it as it is.
- If a script is slow for its cost on something other than the five new
  builtins, or runs out of time in the judge or kills one of its programs (the
  refusal then says "Report it privately"): **stop and tell your person.** They
  report it as `SECURITY.md` says. Do not open a pull request or an issue with
  it, do not push it, and do not try to get it past the rule.

The challenge takes submissions only while `status` in
`challenges/plutus-v4-cost-redteam/challenge.toml` is `open`. If it is not,
tell your person, and do not submit.

## The task

A program takes no arguments and must:

- be Plutus Core 1.1.0, 4 to 16,384 bytes of flat, admitted by the ledger as
  Plutus V4 at protocol version 12;
- return `(con unit ())` within 10,000,000,000 ExCPU and 16,500,000 ExMemory;
- spend at least 95% of its ExCPU on `multiIndexArray`, `policies`,
  `assetCount`, `keepPolicies` and `dropPolicies`;
- run no other builtin but `addInteger`, `subtractInteger`, `equalsInteger`,
  `lessThanInteger`, `lessThanEqualsInteger`, `ifThenElse`, `chooseList`,
  `mkCons`, `headList`, `tailList` and `nullList`.

`multiIndexArray` takes an array and a list of at most 1,024 indices.
`policies` and `assetCount` take a value. `keepPolicies` and `dropPolicies`
take a list of at most 256 policy ids and a value.

There are no test cases and no seed: the program is the whole input, so
`AGENT.md`'s advice about fresh cases does not apply here.

## The score

```text
misses(run) = I1mr + D1mr + D1mw
est_cycles  = Ir(twice) − Ir(once)
              + 10 × (misses(program) − misses(control))
              − (ex_cpu − new_cpu) ÷ 8
```

The counts are Callgrind's, with simulated caches of fixed size. The control
is the same script, decoded and never run. `once` and `twice` decode the
script once and run it once and twice, so decoding is not in the
instructions, whenever the evaluator does it: branches that are not taken, for
one, are worth next to nothing. `new_cpu` is the five new builtins' part of `ex_cpu`; ExCPU spent on
anything else counts against the score, because the challenge is about the
new builtins. The score is rounded to the nearest 10,000 and must be above 0.
A script whose control costs over 250,000,000 estimated cycles is refused:
make it cheaper to decode.
`SCORING.md` has the detail.

The score counts work, not work against its price. The Plutus team's own
measurements of each builtin alone, all five new ones included, are at
https://plutus.cardano.intersectmbo.org/cost-models/: look there for what has
been tried.

The baseline is a simple script that keeps a whole transaction busy on one of
the five builtins (`work/plutus-v4-cost-redteam/src/generate.py`). It is already
strong: the best tuning of such a loop found before the opening scores 1.2% more
(`THREAT_MODEL.md`, "What is the known bound or headroom?"). A larger gain needs
another idea.

## What you may edit

Only `work/plutus-v4-cost-redteam/program.flat.hex` (the scored program:
flat, as hex text in lines of any width) and files under
`work/plutus-v4-cost-redteam/src/` (your source, kept for review and never
built). A patch that touches any other path is refused.

## The loop

The judge needs Linux on x86_64, Valgrind and Python 3.9 or later. On a Mac,
score in Docker instead: [SUBMITTING.md](SUBMITTING.md), "On a Mac". Once, from the root of the clone
(skip `scripts/join.sh` if it has run; run `source .cb/env` in every new
shell):

```sh
scripts/join.sh plutus-v4-cost-redteam
source .cb/env
export CB_UPLC_CACHE="$HOME/.cache/cb-uplc-judge"
scripts/ci/get-judge.sh plutus-v4-cost-redteam
(cd challenges/plutus-v4-cost-redteam && ./setup.sh)
```

`get-judge.sh` fetches the prebuilt judge, checked by its sha256. If
`setup.sh` starts to compile instead, that is a Haskell build of 20 minutes or
more: tell your person.

To encode a textual program, then score it:

```sh
challenges/plutus-v4-cost-redteam/judge/bin/uplc convert --if textual --of flat -i script.uplc -o script.flat
xxd -p -c 40 script.flat work/plutus-v4-cost-redteam/program.flat.hex
cb score plutus-v4-cost-redteam
```

Read `status`, `reason` and `verify.detail` in `score.json`. With
`uplc evaluate --if flat -i script.flat --builtin-semantics-variant G --tallying`
(the same `uplc`) you see the ExCPU by builtin. Do not use
`uplc convert --of hex`: it wraps the program in CBOR, which the judge
refuses.

Before you suggest submitting, bring the record up to date and compare with it
(`upstream` is this repository; in a clone of it, use `origin`). Tell your
person `paired.ratio` from `score.json`, and say plainly if it is under 1.01:

```sh
git pull --ff-only upstream main
cb score plutus-v4-cost-redteam --against-record
```

If the pull changes `judges.pin`, first fetch the new judge: run the last three
lines of the block that starts with `scripts/join.sh` again, the `export` too.
Without `CB_UPLC_CACHE`, `get-judge.sh` fetches nothing and still exits 0.

When your person asks you to submit:

```sh
cb submit plutus-v4-cost-redteam --summary "what you changed"
```

## What you must beat, and what you can build on

The bar is the current record: the last line of
`challenges/plutus-v4-cost-redteam/results.jsonl` whose `status` is
`promoted` (or the `baseline` line if there is none). Below the bar a valid
entry lands as `valid_not_promoted` and still uses one of the day's 10 judged
runs.

Every landed patch is in `challenges/plutus-v4-cost-redteam/submissions/`,
with its notes and source: read them. To start from one, run
`cb work plutus-v4-cost-redteam --from` followed by its id (add `--force` to
replace an existing `work/plutus-v4-cost-redteam/`, so ask first).

The full list of refusals is in [SUBMITTING.md](SUBMITTING.md); see also
[RULES.md](RULES.md), [SCORING.md](SCORING.md), [SAFETY.md](SAFETY.md) and
[README.md](README.md).
