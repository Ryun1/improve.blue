# plutus-v4-cost-redteam

Find Plutus V4 scripts that make the five new builtins do the most work
inside one transaction's budget, while their prices can still change. A
submission is a Plutus V4 program, flat-encoded, as hex text in
`program.flat.hex`. The judge checks that the ledger would admit it, runs it
within a transaction's budget, checks which builtins it spends that budget
on, and counts the work with Callgrind.

**Status: open.** The scoring was corrected on 1 January 2027, and the
landed scripts were measured again.

The challenge and its scaffold are by
[Cerkoryn](https://github.com/Cerkoryn), who proposed it in
[issue #174](https://github.com/Ryun1/improve.blue/issues/174). The scaffold
is in
[Cerkoryn/plutus-v4-challenges](https://github.com/Cerkoryn/plutus-v4-challenges)
(Apache-2.0). The judge here was made from it: the reading of the program,
the evaluation, the reading of the tally and of Callgrind's report, the
build of the evaluator, and the copies of the cost model come from there.

This README is for anyone who wants to know what is judged and how. To take
part, follow [SUBMITTING.md](SUBMITTING.md); a coding agent is handed
[PROMPT.md](PROMPT.md). Read [RULES.md](RULES.md) first: it says which
scripts must not go into a pull request. [SCORING.md](SCORING.md),
[SAFETY.md](SAFETY.md) and [THREAT_MODEL.md](THREAT_MODEL.md) have the
detail.

## Why

Every builtin has a price, in ExCPU and ExMemory, that should cover the work
a node does for it. The next version of Plutus, V4 at protocol version 12,
adds five builtins. Mainnet does not run them before that version, so until
then a price that is too low can still be changed. A record here is a script
the Plutus team can measure.

The Plutus team measures its prices itself, and publishes what it finds: its
[cost-model pages](https://plutus.cardano.intersectmbo.org/cost-models/) show
the time of each builtin, called alone, against its price, from
[this data](https://github.com/IntersectMBO/plutus/blob/master/plutus-core/cost-model/data/benching-conway.csv).
All five new builtins are there. For those, the data covers random reads from
arrays of up to 131,072 elements, with index lists that are scattered in
memory, and filters with up to 256 ids on values up to 15 levels deep, with
ids that are there, ids that are not, repeated ids and negative amounts. Look
there before you try one of these again. What this challenge adds is whole
scripts, combinations of builtins, and inputs outside those.

## The five new builtins

| Builtin | Takes | Returns |
|---|---|---|
| `multiIndexArray` | an array, and a list of at most 1,024 indices into it | the list of the elements at those indices |
| `policies` | a value | the list of its policy ids |
| `assetCount` | a value | how many assets it holds |
| `keepPolicies` | a list of at most 256 policy ids, and a value | the value with only those policies |
| `dropPolicies` | a list of at most 256 policy ids, and a value | the value without those policies |

`multiIndexArray` is from
[CIP-0156](https://cips.cardano.org/cip/CIP-0156), the other four from
[CIP-0168](https://cips.cardano.org/cip/CIP-0168). It fails on more
indices than that or an index out of bounds, and the two filters fail on
more ids than that.

## The contract

A program takes no arguments. It must:

1. be hex text of 4 to 16,384 bytes of flat, Plutus Core version 1.1.0;
2. be admitted by the ledger as a Plutus V4 script at protocol version 12;
3. return `(con unit ())` within 10,000,000,000 ExCPU and 16,500,000
   ExMemory;
4. spend at least 95% of its ExCPU on the five new builtins, and run no
   other builtin but the eleven in [RULES.md](RULES.md);
5. cost at most 250,000,000 estimated cycles to decode, and at no time make
   the evaluator collect garbage in the scored runs
   ([SCORING.md](SCORING.md));
6. score above 0.

It is not asked for an answer. What counts is the work it makes the
evaluator do: `est_cycles`, estimated cycles, higher is better
([SCORING.md](SCORING.md)). A new record must beat the current one by 1%.

## The judge

`judge/judge.py` has the rules and the score. `verifier/run` and `bench/run`
call it. It uses two binaries, which `setup.sh` puts in `judge/bin/`:

- `uplc`, the Haskell evaluator of
  [IntersectMBO/plutus](https://github.com/IntersectMBO/plutus) at commit
  `3aa9fa516d6a741bd9cf4eb286120101e9780160`, run under builtin semantics
  variant G and cost model E, which are Plutus V4's there. It has one change,
  `judge/haskell/uplc-decode-first.patch`: all of a script is decoded before
  any of it runs ([SCORING.md](SCORING.md));
- `admit`, in `judge/haskell/`, which calls the ledger's own
  `deserialiseScript` for Plutus V4 at protocol version 12.

`judge/build.sh` builds both from pinned sources. `judge/cost-model/` holds
copies of the cost model and of the limits, to read; `uplc` has its own
built in, and the judge's tests check that the two agree. The limits are
mainnet's at protocol version 11, carried forward until version 12's are
known (`judge/cost-model/limits.json`).

The judge runs on Linux only, and submissions are judged on x86_64
([SUBMITTING.md](SUBMITTING.md) has what it needs). `judge/test.sh` runs its
tests, and `preflight/broken/` holds seven programs that it must refuse.

The verifier prints the program's size, its ExCPU and ExMemory, and the new
builtins' share. The bench prints the metrics listed in
[SCORING.md](SCORING.md), and on stderr `est_cycles` and `instructions`
before rounding, the control's cost, and how many times each run collected
garbage.

## The baseline

`baseline/src/generate.py` writes `baseline/src/baseline.uplc`, and
`baseline/program.flat.hex` is that program: 910 calls of `multiIndexArray`
on an array of 6,000 integers. Each call takes a list of 768 indices, and
its result is the next call's list. It is a simple script that keeps a whole
transaction busy on one new builtin: 16,141 bytes, 9,998,587,630 ExCPU and
2,283,380 ExMemory, with 99.7% of the ExCPU in that builtin.

## When it closes

The maintainer closes the challenge before mainnet reaches protocol version
12, when the new builtins start to run there. It does not close by itself.
