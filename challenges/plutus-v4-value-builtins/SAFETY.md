# Why plutus-v4-value-builtins is safe

Two promises: **a wrong builtin can't take the record**, and **nothing from
your pull request runs in a job that holds a secret or can push.** This page
is the plain-language front of [THREAT_MODEL.md](THREAT_MODEL.md), which has
the detail, and of [SECURITY.md](../../SECURITY.md), which has the trust
model. A submission here is Haskell that the judge compiles and runs, so the
second promise rests on the source policy and the sandboxes, below.

## Can a wrong builtin win?

Every run draws a fresh seed, after your code is compiled, and makes 226
operations from it. The upstream code and yours each run all of them, and must
agree on every one, those in the middle of a chain too. They do it three times:
as in the score, where operations take the results of others; then with the same
Values made in one step by `pack`; and then with the same Values made by
`insertCoin`, one entry at a time. The score counts 20 repetitions of the scored
operations, each with names and amounts of its own. So both also run the other
19, and must agree on those too.

| Group | Operations | Catches |
|---|---|---|
| The scored operations | 179 | a wrong answer in ordinary use: every builtin, on small, medium and large inputs |
| Malformed Data | 11 | `unValueData` that takes what it must refuse: keys out of order or repeated, an empty policy, a zero or oversized amount, a key over 32 bytes, the wrong kind of Data |
| Amounts and keys at their limits | 13 | a missing check for amounts outside signed 128 bits, keys over 32 bytes, or negative amounts in `valueContains` |
| Policy filters | 8 | an empty filter mistaken for one that names lovelace, and lists of 256 (allowed) and 257 (refused) policies |
| Insert, filter, then compare | 6 | a count of negative amounts that is wrong after `dropPolicies` |
| Array indices | 7 | a negative index, one past the end, one beyond 64 bits, and lists of 0, 1,024 (allowed) and 1,025 (refused) indices |
| The size limit of `valueData` | 2 | a Value of 40,000 entries (allowed) and of 40,001 (refused) |

For an operation that returns a `Value`, the judge compares its contents, its
bookkeeping, its hash and its CBOR and Flat encodings. It also works out the
bookkeeping again from the contents, and checks that the `Value` survives
`pack`, CBOR and Flat. A `Value` that is made for an operation gets the same
check, and must hold exactly the entries it was made from.

An operation can also be cheap because it did not finish. So the judge's own
code walks through each answer in memory, and through the Values that were made
for the operation, and counts the parts that are not evaluated yet and the
functions. You may have no more of either than the reference, and the reference
has none.

If the reference itself fails a check, the run stops as a fault of the judge,
not of your code.

Four broken patches in `preflight/broken/` test the judge. Each makes one
mistake, and verify must refuse all four: a count that misses negative amounts,
a decoder that accepts malformed Data, a union that returns nothing, and work
left unevaluated.

## What stops the code from doing harm

1. **Before it is compiled**, `cb` checks the source against a list of what is
   allowed. Code that runs inside the compiler, calls to C, reading or writing
   files, the network and raw memory access are not on it ([RULES.md](RULES.md)).
   One thing remains: the code can write text to the program's error output. The
   judge decides nothing by that text, and stops a program that writes more than
   64 MiB.
2. **While it is compiled**, it is in cb's build sandbox: no network, no `sudo`
   and no token. It has 15 minutes.
3. **When it runs**, verify and score run as a user without rights, with no
   network and an empty environment.
4. **The job that does this** can read the repository and nothing more. Other
   jobs write the comments and the results, and they never run your code.

On your own machine, `cb score` has the source policy, but not the sandboxes.
Someone else's patch is code from a stranger: read it before you run it.

## Can the numbers be wrong?

The score is a count of instructions, and both builds do the same operations in
the same job. Everything that a build does for them is in its count
([SCORING.md](SCORING.md), "Counting"). [THREAT_MODEL.md](THREAT_MODEL.md) has
how far scores of identical code differ. Garbage collection is kept out of the
count, because whether one falls into it is chance. A record is not taken from a
pull request: it takes two more runs on `main`, with fresh seeds, and both must
clear the bar ([SCORING.md](SCORING.md)).

## Reporting a problem

A wrong answer that passes, a way around the source policy, or a way out of a
sandbox: report it privately, as [SECURITY.md](../../SECURITY.md) describes.
