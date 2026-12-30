# Why dijkstra-wallet is safe

This challenge compiles and runs programs that strangers send. It has two
promises: **a record is a better choice of UTxOs, not a trick**, and **nothing
from your pull request runs in a job that holds a secret or can push.** This page
is the plain-language front of [THREAT_MODEL.md](THREAT_MODEL.md) and of
[SECURITY.md](../../SECURITY.md), which has the trust model.

## Can a score be something else than good choices?

- **The entry keeps no books.** It answers with a transaction. The judge checks
  every one by the ledger's rules, applies it, and adds up the cost itself. An
  invalid transaction rejects the entry in verify, and forfeits the wallet in the score.
- **It cannot see what comes.** It is a WebAssembly module without imports: no
  files, no clock, no network, no randomness. All it gets is the wallet now and
  the payment asked for. Every wallet gets a new instance, so nothing is carried
  over.
- **It cannot learn the wallets.** The seed is drawn after the entry is built, and
  both runs that decide a record have their own.
- **The rules are checked twice.** A second program, written separately from the
  ledger's sources (`judge/oracle/`), replays games and must agree on every
  transaction and every cost. It also agrees with 95 transactions that
  cardano-node 12.0.1 judged.
- **It cannot win by waiting.** The budget is counted in instructions, which are
  the same on every machine.

Twelve programs that break one rule each are in `preflight/broken/`. The judge's
tests check that each is refused, and for the right reason.

## Can a pull request attack CI?

The gate reads your pull request only as stored files and runs nothing from it.
Your patched files are data for the judge on `main`. Two things then happen to
them:

- **rustc compiles them**, in the build step's sandbox: no network, no tokens, and
  a workspace that is read-only but for the one file it makes. There is no cargo
  and there are no build scripts or procedural macros, so the source runs nothing
  while it is compiled. rustc has limits of time and memory.
- **wasmtime runs the module**, inside the judge's process, as an unprivileged user
  with no network, in a copy that it cannot write, with the tokens removed.

Both are in jobs that hold no secret. Only two jobs can push to `main`, and
neither runs your program: the one that lands a valid patch, which gates it again
against `main` first, and the one that records Accept's verdicts.

## Known limits

- **No human review before promotion.** Large jumps are promoted automatically; the
  maintainer reads every record afterwards.
- **The wallets are made up**, from real ones. A strategy can be good at the
  simulator and worse at life. The what-if table ([SCORING.md](SCORING.md)) is
  there to show it, and nobody is refused for it.
- **A rejected entry can come back** under a new id; only the id is blocked.

## Before you use a result

A record is a research result. It has not been reviewed as wallet software, and
some of what it is measured on is a guess ([README.md](README.md)).

## Report a problem

Report a judge bug that could change a verdict privately
([SECURITY.md](../../SECURITY.md)). For anything else, open an issue.
