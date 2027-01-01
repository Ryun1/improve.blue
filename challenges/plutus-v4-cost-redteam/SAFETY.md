# Why plutus-v4-cost-redteam is safe

This challenge publishes scripts that are slow for their price, so it has
three promises: **what it publishes can't run on mainnet as it is today**,
**a record is work done by the new builtins**, and **nothing from your pull
request runs in a job that holds a secret or can push.** This page is the
plain-language front of [THREAT_MODEL.md](THREAT_MODEL.md) and of
[SECURITY.md](../../SECURITY.md), which has the trust model.

## Can an entry be used against mainnet?

A valid one spends at least 95% of its ExCPU on builtins that mainnet does
not run before protocol version 12. The judge measures that share itself, and
refuses a script that runs any other builtin outside a short list
([RULES.md](RULES.md)). The challenge must be closed before mainnet reaches
version 12, and nothing closes it by itself: the maintainer does. The check of
mainnet's version runs only when the maintainer starts the Preflight workflow,
and it fails only once version 12 is there, which is late.

What the judge cannot do is keep a pull request private: it is public before
the judge reads it. So score every script on your own machine first, and
report privately any script that is cheap on today's mainnet and slow to
evaluate ([SECURITY.md](../../SECURITY.md)). Do not put it in a pull request,
an issue or a fork.

## Can a score be something else than work?

- **The ledger must admit the script.** The judge asks the ledger's own code
  for Plutus V4 at protocol version 12, before it runs anything.
- **It must finish** with `(con unit ())` within one transaction's budget.
- **Decoding is not scored**, but for a few cache misses. The instructions are
  those of a second run, when the script is decoded, and the judge subtracts
  the misses of a run that decodes the same script and never runs it. It
  refuses a script for which the evaluator collects garbage in a run that
  counts, and one that is very dear to decode ([SCORING.md](SCORING.md)).
- **Which addresses data has does not matter.** In the simulated caches any
  line can stand anywhere. How data lies in the lines of 64 bytes does count,
  and so do how much data a script reads and in what order
  ([THREAT_MODEL.md](THREAT_MODEL.md)).
- **The score is counted, not timed**, with a simulated cache of a fixed size,
  and a script cannot tell that it is being measured.
- **A script cannot print a result of its own making.** The judge reads the
  budget and the builtins only from an output that matches whole and adds up.

Seven programs that break one rule each are in `preflight/broken/`, and the
judge must refuse all of them.

## Can a pull request attack CI?

The gate reads your pull request only as stored files and runs nothing from
it. Your patched files are data for the judge on `main`. Your program is
decoded and evaluated, never executed as code on the runner; `src/` is never
built or read. Verify and score run as an unprivileged user with no network,
in a copy they cannot write, with the tokens removed, in jobs that hold no
secret. Only two jobs can push to `main`, and neither runs your program: the
one that lands a valid patch, which gates it again against `main` first, and
the one that records Accept's verdicts.

A slow script cannot hold a job either: every run of it has a time limit and
a cap on its output, and a script that goes over one is refused.

## Known limits

- **No human review before promotion.** Large jumps are promoted
  automatically; the maintainer reads every record afterwards.
- **Estimated cycles are not a node's time.** The cache is simulated.
- **The evaluator is one commit of Plutus**, not a released node. The new
  builtins, their prices and the transaction limits can change before
  protocol version 12.
- **A rejected program can come back** under a new id; only the id is
  blocked.

## Before you use a result

A record is a script worth measuring, not a proof that a price is wrong.

## Report a problem

Report a script that must not be public, or a judge bug that could change a
verdict, privately ([SECURITY.md](../../SECURITY.md)). For anything else, open
an issue.
