# Threat model

Required before launch; reviewed in the PR that opens the challenge. Answer
every question. "N/A" needs a reason.

What is judged: Haskell. A submission patches `Value.hs` and `Arrays.hs` of
plutus-core. The judge compiles plutus-core and its own harness with them into
one program, and runs that. So there are two things to protect: the answers and
the count, from code that is wrong or dishonest, and the machine and the
repository, from code that is hostile. [SECURITY.md](../../SECURITY.md) has the
trust model that all challenges share.

## How could a wrong answer pass the verifier?

- Finite or reusable inputs, including constant tables: the inputs come from
  `CB_SEED`, which cb draws after the build. Policies, tokens, amounts, operands
  and array contents are all drawn from it, so there is no fixed table of
  answers to learn. Some things are the same on every run: the kinds of
  operation and their number, the sizes of the first Values, and the operations
  at the limits. A builtin that is wrong only on a shape that no run makes would
  pass. Review reads for that: a fast path must be right for every input.
- Caching or precomputation across cases: no operation is asked twice on the
  same contents, so there is no answer to keep for the next time. The two places
  that code could keep something in are these; the source policy refuses mutable
  memory (`IORef`, `unsafePerformIO` and its relatives, `GHC.Exts`,
  `foreign import`).
  - *A `Value`.* Its fields are the candidate's to choose, and a `Value` may
    serve several operations. All that is stored in it was made inside the
    count, by an operation of the workload. No scored `Value` comes from
    anywhere else, and nothing but the start of the program is taken off. What
    is left is one builtin's work that another can use. That is honest: a script
    would have the same gain, and it is charged.
  - *A top-level constant.* GHC evaluates it once and keeps it, so its cost is
    spread over the 20 repetitions. This is a known limit. It can hold a table
    that is the same for every seed. It can hold no answer: every policy, token
    and amount is drawn after the build. A lazy table could remember what it was
    asked, but no repetition asks what another did: the seed gives each of them
    other names, in another order, with other amounts and array places. Only
    sizes, the contents of the arrays and a few small numbers stay.
    Such a table was built, and costs more than it saves.
- Reading the reference or the grader from the submission: the reference is
  another program, run in another process. The source policy leaves the two
  files no way to read a file, so they cannot open it, the workload file or
  `/proc`. Verify and score also run as an unprivileged user with no network and
  an empty environment.
- Timing tricks (`--version`-style self-reports, early exits, sleeping only
  under test): the score is Callgrind's count of the whole process, read from
  Callgrind's own file, not from anything the program says. The bytes that it
  allocates are GHC's figure, which goes to a file of the judge's. The harness
  does print its own wall time, and the guard uses that. It can only refuse a
  submission, never raise a score. A program that ends early or crashes prints
  no time, and is refused. An operation cannot put its work off to a later one,
  or past the end: the harness evaluates every result in full, inside the count,
  before anything reads it. It walks through what `unpack` returns with code of
  its own, the same for both builds. Verify's walk through the heap finds what
  that cannot see, such as a field that is not exported.
- Writing the score file or printing a fake metric: the harness prints the
  digests that verify compares, and the candidate's code is in the same program.
  What keeps the two apart is the source policy: without files, the network,
  foreign calls, raw memory or code that runs in the compiler, a pure function
  can return an answer, and at most write text to stderr as well. Nothing is
  decided by stderr. The judge puts it in a file, quotes its end when a program
  fails, and stops a program that writes more than 64 MiB. So the policy is part
  of the judge here, not a matter of style. `score.json` is written by cb, in a
  job whose result is only a claim until Accept has scored the patch twice on
  `main`.

## What the judge defends against

- **Code that runs in the compiler.** Template Haskell, quasi-quotes, plugins,
  `OPTIONS_GHC`, `RULES`, the C preprocessor and every pragma not on the list
  are refused before GHC starts.
- **Code that escapes Haskell's rules at run time.** Imports are a short list,
  extensions are a list, names with `unsafe` in them are counted against the
  baseline, and the set of files is fixed.
- **A hostile build.** It runs in cb's build sandbox: no network, no `sudo`, no
  token, a time limit of 15 minutes.
- **Malformed Data, limits and bookkeeping.** 47 operations a run are there only
  for these ([SAFETY.md](SAFETY.md)). Four broken patches in
  `preflight/broken/` prove that verify refuses a wrong count of negative
  amounts, a decoder that accepts malformed Data, a union that returns nothing,
  and work left unevaluated behind an `NFData` instance that does nothing.
- **Answers that are right only where someone looks.** All 20 repetitions that
  are counted are compared, by verify, and by the score on the very file that it
  counts. That is a run of its own, and the candidate cannot tell it from the
  counted one: its two files are pure code, with no way to read the arguments,
  the clock or the memory of the process, or to keep a state. They get the same
  calls with the same arguments in both runs, so they give the same answers.
- **An instance that lies.** The walk through the heap is the judge's own code.
  It does not use the candidate's `NFData`, `Eq` or `Show`.
- **Fewer instructions but slower code.** The wall-time guard refuses a build
  that is more than 8% slower.

## What it cannot defend against

- **A constant that is worth its cost only 20 times over.** See above. A table of
  that kind must be useful for any input, and review asks what it is for.
- **A wrong answer that no operation draws.** Both programs are compared on 226
  operations a run, with inputs made in three ways, not proved equal. There is
  no second, larger set of cases: verify already compares with upstream's code
  on every case. Before a record is proposed upstream, plutus's own property
  tests should be run on it.
- **Code fitted to the workload.** The mix of operations and the sizes are
  public. A change can help this mix and not help scripts in general. Review
  reads for code that recognises the workload; the rest is a limit of any
  benchmark.
- **Costs that Callgrind does not see.** An instruction that misses the cache
  counts as one that hits it. The wall-time guard sees such a loss only when it
  is over 8%.
- **Garbage.** Collections are not in the count, for the reason below ("Does the
  score repeat?"). Allocating is, and so is writing what is allocated. So code
  that saves instructions by making more garbage gains more in the score than it
  would in real use. The timed runs have collections in them, but the guard
  compares with the reference, not with the record, and refuses only above 8%.
  The score shows what both builds allocate (`allocated`,
  `reference_allocated`), and review looks at it.
- **A hole in GHC or in the source policy.** Then the submission is a program
  that runs in the sandboxes, and could print a false count there. That gives a
  false claim, or a false record until someone reads the code, and no secret:
  the job has a read-only token at most, and never one that can push. Review of
  every promotion is the last guard.
- **Someone's own computer.** `cb score` there has the source policy but not the
  sandboxes.

## Does the benchmark interface match real use?

Mostly. The harness calls the functions that plutus-core's builtins call, with
the same types and compiler flags as upstream's cabal file, GHC 9.6.7, and one
thread. What it leaves out: the CEK machine around the call, the lifting of
arguments and results, and the memory that the cost model charges for. The mix
of operations is the challenge's choice. No chain data says how often scripts
will call the builtins that are not live yet.

The score is instructions, and upstream sets prices from time. The wall-time
guard ties the two together loosely. A record is a proposal to the Plutus
maintainers, not a new price.

## What is the known bound or headroom?

No bound is known. An operation has to read its arguments and build its answer,
which is a floor above zero that nobody has worked out. Cerkoryn's proposal,
[issue #173](https://github.com/Ryun1/improve.blue/issues/173), has the
proposer's own estimate of the room. The three targets in
[`challenge.toml`](challenge.toml) come from it too: they compare cost models of
two protocol versions, and are context, not a goal in this score's unit.

## Does the score repeat?

The numbers here are for the chains of operations that are scored now. **The
runner's own are still to come.** Until then they are from one container on a
laptop (Linux aarch64, 4 CPUs, 2026-12-29), to be replaced before the challenge
opens.

**The count.** Two builds of the same code scored 1.000000 on each of 41 seeds.
The reference's count was 99 to 125 million instructions, by the seed.

**Garbage collection.** With GHC's own allocation area of 4 MB, a major
collection falls into the counted part on some seeds and not on others. That
was measured on a GitHub runner on 2026-12-29, with an earlier workload: it
happened on 3 of 41 seeds, and one collection was 4.18 to 4.20 million
instructions, more than the bar is worth. Code that allocates a little more or
less can move one into the counted part or out of it, and would win or lose
that by chance. So the counted runs have an area of 256 MB. The reference
allocates 29 to 37 MB in the counted part, and none of the 41 seeds had a
collection there. The timed runs keep GHC's own setting.

**The time.** In ten full scores of identical code, `wall_speedup` was between
0.984 and 1.031. Eight settled at the first attempt and two at the second. With
an earlier workload one of ten ended as `unstable`. The laptop had other work,
so this says little about a runner. A score took 23 to 36 seconds.

## What does a large outlier (+100%) trigger?

A `speedup` of twice the record's is possible, if a builtin with a large share
of the count gets a better algorithm. It is also what a hole in the judge would
look like. So a claim or a record that jumps that far is read in full before
anyone relies on it: the patch, `per_builtin` from a run by the reviewer, and
plutus's own tests on the patched files. If it is a hole, the challenge is set
to `draft` while the judge is fixed, and the record is withdrawn.

- Who reviews: the maintainer (Ryun1), who reads every promotion. Cerkoryn, who
  designed the challenge, may be asked, and so may the Plutus maintainers for
  anything that is proposed upstream.
