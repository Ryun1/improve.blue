# Why plutus-falcon-512 is safe

Two promises: **a wrong verifier can't take the record**, and **nothing from
your pull request runs in a job that holds a secret or can push.** This page
is the plain-language front of [THREAT_MODEL.md](THREAT_MODEL.md), which has
the evidence, and of [SECURITY.md](../../SECURITY.md), which has the trust
model.

## Can a wrong verifier win?

Not by being right only on cases it has seen. Every run draws a fresh seed
and fresh keys, so there is no fixed test set beyond two published
vectors. Each of the 101 cases belongs to a class that exists to catch one
kind of shortcut:

| Class | Cases | Expects | Catches |
|---|---|---|---|
| `official` | 4 | as published | a misread of the specification (two round-3 known-answer vectors, and vector 0 with a bit flipped in the message or in the signature) |
| `salted` | 16 | `True` | constants, tables, wrong hashing, decoding or arithmetic |
| `length` | 6 | `True` | message handling that assumes a length (0, 1 and 4,096 bytes, and 95, 96 and 97, around the first SHAKE256 block) |
| `edge` | 9 | `True` | bounds off by one: a norm exactly at the bound, s2 values of ±2,047, s1 values of ±5,833, an s2 filling all 625 bytes, HashToPoint's threshold on both sides, a hash with many rejections |
| `shape` | 6 | `False` or an error | accepting truncated, extended or empty keys and signatures |
| `header` | 6 | `False` | ignoring the key's or the signature's header byte, or half of the key's |
| `norm` | 3 | `False` | a norm bound one too high, a norm kept in 32 bits, no norm check |
| `encoding` | 8 | `False` | a lax s2 decoder: a negative zero, non-zero padding (including the unused bits of the last, partly used byte), a value over 2,047, a value that runs past the end in its unary part or in its low bits (which must give `False`, not an error) |
| `key` | 5 | `False` | a key value of q or more read mod q, at the start or at the end; reading only part of the key |
| `foreign` | 3 | `False` | not binding the key or the message; accepting FN-DSA's draft hashing |
| `mutation` | 35 | `False` | skipping any part of the check (one bit flipped in each region of the 32 scored signatures, and in the message); answering `True` early on a cheap test of the inputs |

Every expectation is checked three ways: by the generator (the `fn-dsa`
crate, in original-Falcon mode), by a second Falcon-512 written from the
specification and the reference code, and by an independent Python
verifier. All three accept the two official vectors (and, in the maker's
measurements, all 100 of the known-answer file). Where the specification's
pseudo-code and the round-3 reference C verifier differ, the reference
verifier is the contract, and the cases check its four extra rejections.
As evidence that the classes bite, nine real broken programs (the baseline
with one shortcut each, in `preflight/broken/`) must each fail verify, and
of 26 wrong verifiers modelled in Python, 25 fail a case on every seed
from 1 to 8 and on seed 23; the other is listed as not caught, with the
reason ([THREAT_MODEL.md](THREAT_MODEL.md)).

One shortcut can't be caught by any case a run can afford, so a person
checks it: squeezing a fixed 9 blocks of SHAKE256 in HashToPoint (wrong
only on signatures that need a tenth block, about 2^-60 of them, too rare
to generate, and about 2^60 tries to grind). The maintainer reads every promotion, and a record
that takes it is not a valid record; taking one down is not automated yet
([THREAT_MODEL.md](THREAT_MODEL.md)).

## Can a pull request attack CI?

The gate reads your pull request only as stored files and runs nothing from
it. Your patched files are data for the judge on `main`, built from `main`.
Your program is decoded and evaluated, never executed as code on the
runner; `src/` is never built or read. Verify and score run as an
unprivileged user with no network, in a copy they cannot write, with the
tokens removed, in jobs that hold no secret. Only two jobs can push to
`main`, and neither runs your program: the one that lands a valid patch,
which gates it again against `main` first, and the one that records
Accept's verdicts.

## Where the judge differs from the node

The judge evaluates with the Rust `uplc` crate (1.1.24), not the Haskell
node, plus guards where the two were found to differ. In the divergences
found so far, both fail, or the judge refuses what the node would run; none
lets the judge accept what the node rejects. The list is not complete:
[THREAT_MODEL.md](THREAT_MODEL.md), "Known divergences from the node", has
it. Keep away from those inputs.

Gaps run the other way too. The node's run-time limits on oversized
integers and bytestrings passed to builtins are not checked by the judge,
only by the Haskell differential, which runs after a patch lands, on every
landed patch, before any promotion. The judge refuses the array builtins,
which the node runs. And the judge's own memory and time limits can reject
a program the node would run: the budget does not bound real time, so a
correct program much slower in real time than the baseline is refused at
a time limit.

The judge evaluates each case under 100 times one transaction's budget,
where the kit's default is 10 times, because the plain baseline's costliest
case needs 28.4 times one transaction's memory. That changes how much the
judge will run, not what it accepts: the budget counts the same steps and
memory, and running out is still a failure.

## Known open issues

- **No human review before promotion.** Large jumps are promoted
  automatically; the maintainer reads every promotion afterwards, and that
  reading is where the review item above is checked.
- **The differential is not sandboxed.** Accept's differential job runs the
  landed program as the runner's own user, with network access. It holds no
  secret, has a read-only token and cannot push, but the verdict trusts its
  result: a program that escaped an evaluator there could forge a record,
  which the maintainer can correct. Such an escape is in scope for a
  private report.
- **A rejected program can come back** under a new id; only the id is
  blocked.

## Before you use a result

Records are not audited: the judge checks a program's answers on its cases,
not its design. A record checks original Falcon-512 (round 3) signatures in
the 666-byte padded form under an 897-byte key, and nothing else: not
FN-DSA (FIPS 206, unpublished), not Falcon-1024, not the variable-length
signature format. The example wrapper validator is a measurement tool, not
a recommended design. Treat a record as a fast starting point for a proper
review.

## Report a problem

If you find a wrong verifier that passes, or a judge bug that could change a
verdict, report it privately ([SECURITY.md](../../SECURITY.md)). For
anything else, open an issue.
