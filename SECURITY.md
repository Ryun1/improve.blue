# Security

## Reporting a vulnerability

Report it privately, through GitHub's private vulnerability reporting:
the repository's **Security** tab, then **Report a vulnerability**
(<https://github.com/Ryun1/improve.blue/security/advisories/new>).
Do not open a public issue or pull request for it: a pull request is
public as soon as it is opened, and the workflows run on it.

Report privately anything that could:

- give a pull request a token with write access or a secret, or run its
  code in a job that holds one, or in the Submission, Comment, Accept or
  Site workflow (the submitted code of the C challenges and of
  plutus-v4-value-builtins does run in the `score` jobs of Submission and
  Accept, in the sandboxes described below: there, report anything it can do
  that they are meant to stop);
- write to `main` other than through the pipeline described below, or
  forge or change an entry in a challenge's `results.jsonl`;
- make a judge accept a wrong program (one that does not do what the
  challenge's contract says) or score a program higher than it should,
  including an input on which the judge's evaluator accepts what a Cardano
  node would reject;
- let a program escape an evaluator, in particular in Accept's
  differential job (below), or let a C challenge's submitted C or
  assembly get past the build's checks or out of a sandbox, while it is
  compiled or while it runs;
- get Haskell submitted to plutus-v4-value-builtins past the source policy,
  so that it does more than compute an answer, or out of a sandbox;
- make `scripts/get-cb.sh` run a `cb` other than the pinned one.

A problem in `cb` itself can be reported here too; it comes from the
builder, <https://github.com/Ryun1/auto-research-challenge-builder>, and
will be followed up there.

## The trust model, in short

The workflows are in `.github/workflows/` and their scripts in
`scripts/ci/`. Submission, Comment, Accept and Site run `main`'s copy.
CI runs a pull request's own copy of the workflows and scripts, with a
read-only token and no secrets, and skips pull requests that only add a
submission.

- **The untrusted side has no secrets.** The Submission workflow
  (`pull_request_target`) gates and scores a pull request with a read-only
  token (`contents: read`, and `actions: read` in the gate job for the
  daily cap), no secrets and no environment. It fetches the pull request's
  head as git objects and never checks it out, and runs no workflow or
  script from it. The gate writes the patched files out as data, and the
  judge, built from `main` by the challenge's `setup.sh`, takes it from
  there. For the Plutus challenges nothing of a submission is executed but
  by the judge's evaluator. (For aiken-lms, the Aiken compiler pinned on
  `main` in `challenges/aiken-lms/aiken.pin`, installed by `setup.sh` after
  a sha256 check, also compiles the submission's `src/` to check that it
  builds to the submitted program. Aiken has no build scripts or macros; it
  evaluates module constants, pure code with no I/O, under a time and memory
  limit; dependencies are refused.) On Linux the evaluator and that compiler
  run as `nobody` with no network. The C challenges and the Haskell
  challenge are the exceptions:
- **The C challenges compile and run what is submitted.** They are
  mldsa44-verify, slhdsa128s-verify and slhdsa-shake128s-verify; a
  submission to one is C and assembly. The `score` job of Submission, and
  both `score` jobs of Accept, compile it and run the result; no other job
  does. These jobs have a read-only token, no secret and no environment, and
  cannot push. In them:
  - *The build* first checks the source against a policy (no inline
    assembly, no pragmas, no includes but the allowed ones, and more), then
    compiles it, then checks the machine code against an instruction
    allowlist before any of it runs. It runs as the job's own user in
    `cb`'s build sandbox: no network, no `sudo`, its own process
    namespace, the CI tokens taken out of its environment, and the home
    directory, the checkout and the build's workspace read-only, except
    the files it is there to build (`[build_sandbox]` in the challenge's
    `challenge.toml` lists them).
  - *Verify and score* run as `nobody`, with no network, no way to gain
    privileges and a cleared environment, in a workspace they cannot write.
    Inside that, native runs call the submitted code only in a fresh child
    process under a seccomp filter: it can read its next token, write its
    answer and exit. The runs under Valgrind, the sanitizers and the
    aarch64 emulator need more system calls, so they go through the judge's
    launcher, whose seccomp filter and Landlock rules allow no new process,
    no socket, no signal to another process and no file write but
    Valgrind's own scratch.
  - *What it cannot reach*, even outside those sandboxes, is a secret, the
    deploy key or a push: no job that holds one runs it.
  - *What an escape could do* is forge its job's `score.json`. From
    Submission that is only a claim; from Accept it could become a false
    entry in `results.jsonl` (a false record), which a maintainer can
    correct. Such an escape is in scope for a report.
  - *On your own machine* `cb score` does not use `cb`'s sandboxes: it
    compiles and runs the submission as you, and with `--against-record`
    the current record too. The judge's checks, the child's filter and the
    launcher still apply. Use a virtual machine or a container if that is
    not enough for you.

  The three judges share one kit. The details are in
  [mldsa44-verify's threat model](challenges/mldsa44-verify/THREAT_MODEL.md)
  and [`SAFETY.md`](challenges/mldsa44-verify/SAFETY.md); the other two's
  threat models (below) add what is their own.
- **plutus-v4-value-builtins compiles and runs submitted Haskell.** It is a
  draft and takes no submissions yet. Its submissions change two files of
  plutus-core. The same `score` jobs compile and run them, and no other job
  does. In them:
  - *Before anything is compiled*, `cb` checks both files against a source
    policy: a list of allowed imports, language extensions and pragmas, and
    a fixed set of files. GHC can run code while it compiles, so the policy
    refuses what would let a submission do that: Template Haskell,
    quasi-quotes, compiler options and plugins, rewrite rules and the C
    preprocessor. It also refuses what would let the compiled code do more
    than compute an answer: foreign calls, the modules for files, the network
    and raw memory, and more uses of a name with `unsafe` in it than
    upstream's file has. Writing text to stderr is still possible, and the
    judge decides nothing by it. The gate checks this first, and the
    `score` job again. The lists are in the challenge's
    [`RULES.md`](challenges/plutus-v4-value-builtins/RULES.md).
  - *The build* runs GHC as the job's own user in the same build sandbox as
    the C challenges': no network, no `sudo`, its own process namespace, and
    the CI tokens taken out of its environment. It has 15 minutes.
  - *Verify and score* run the compiled program as `nobody`, with no network,
    no way to gain privileges and a cleared environment.
  - The judge's harness and the submitted code are one program, and that
    program prints what verify compares. There is no seccomp filter between
    the two, as the C challenges have. The source policy is what keeps them
    apart, so a way around it is a way to forge a result, and is in scope for a
    report. What such a program could do is what an escape could do above: a
    false claim or a false record, and no secret and no push.
  - *On your own machine* `cb score` checks the source policy, but does not
    use `cb`'s sandboxes: it compiles and runs the submission as you.

  The details are in its
  [threat model](challenges/plutus-v4-value-builtins/THREAT_MODEL.md).
- **Only two jobs push to `main`:** the Comment workflow's `comment` job,
  which logs each scored attempt and lands a valid patch, and the Accept
  workflow's `record` job, which logs verdicts and deletes rejected
  patches. Both run in the `results` environment, and push with a deploy
  key that is a secret of that environment only (`RESULTS_DEPLOY_KEY`), not
  of the repository; the environment is restricted to `main`. Comment takes
  the pull request's number and author from the event and the API; Accept
  takes them from the landing commit's trailers, which only Comment writes;
  neither takes them from an artifact. Commit messages carry only checked
  ids, logins and numbers, and the only file either job writes from a pull
  request is its patch file.
- **The verdict comment holds no secret.** Accept's `notify` job posts
  each promotion verdict on the entry's pull request. It has a token with
  `contents: read` and `pull-requests: write`, no environment and no
  secret, and runs only `scripts/ci/accept-notify.sh` from `main`, which
  reads the verdict from `results.jsonl` on `main` (never an artifact). The
  verdict's reason can carry compiler output about the participant's code:
  it is cut to one line of printable ASCII, without backticks or `@`, and
  shown only inside a code block. A missing or failed comment never holds
  up the drain.
- **Landing re-gates.** Comment gates the patch again against `main` as
  just fetched, immediately before each push attempt, so of two pull
  requests with the same patched files only one lands. Nothing gates a
  landed patch again.
- **The differential runs before recording.** Accept scores each landed
  patch twice with fresh seeds (sandboxed, as above) and runs the Haskell
  differential (the node's own evaluator) on its program before
  `cb record`. A differential that ran and disagreed turns every valid
  claim into `infra_failed`; one that could not run logs nothing, and the
  patch waits for the next Accept run. Either way the patch cannot be
  promoted without a differential that ran and agreed. The C challenges
  are not Plutus challenges and have no Haskell differential: Accept records
  it as not applicable, and their judges compare the submission's own paths
  with each other inside verify. plutus-v4-value-builtins has none either:
  its verify compares every answer with the upstream code's.
- **The differential job is not sandboxed.** Accept's `differential` job
  evaluates the landed program with both evaluators (the judge's and
  Haskell `uplc`) as the runner's own user (which has passwordless sudo on
  GitHub's runners), with network access, outside
  the sandbox the scoring uses. It holds no secret and a read-only token,
  and cannot push; but the `record` job trusts the `differential.json` it
  uploads. A program that escaped an evaluator there could forge that
  result, and might also upload or replace the `score-*` artifacts that
  the `record` job reads by name in the same run, so the sandboxed scores
  do not bound it. It still holds no secret and cannot push: the worst
  case is a false entry in `results.jsonl` (a false record), which a
  maintainer can correct. Such an escape is in scope for a report.
- **Pinned tools.** Every action is pinned by commit SHA. In the
  workflows that run `main`'s copy, `cb` comes only from
  `scripts/get-cb.sh`, which checks the sha256 in `main`'s `cb.pin` before
  it makes the download executable. Any other change to `main` needs a
  pull request approved by the code owner; repository admins and deploy
  keys can bypass that rule
  ([`.github/rulesets/main.json`](.github/rulesets/main.json)).

What this does not cover: no human reviews a submission before it lands or
is promoted; a score comment on a pull request is a claim, and only
Accept's verdict can make a submission the record; and anyone can copy an
open pull request's public patch and land it first under their own id.

Each challenge's threat model says what its judge defends against and
what it does not:

- aiken-lms: [`challenges/aiken-lms/THREAT_MODEL.md`](challenges/aiken-lms/THREAT_MODEL.md)
- mldsa44-verify: [`challenges/mldsa44-verify/THREAT_MODEL.md`](challenges/mldsa44-verify/THREAT_MODEL.md)
- plutus-falcon-512: [`challenges/plutus-falcon-512/THREAT_MODEL.md`](challenges/plutus-falcon-512/THREAT_MODEL.md)
- plutus-ml-dsa-44: [`challenges/plutus-ml-dsa-44/THREAT_MODEL.md`](challenges/plutus-ml-dsa-44/THREAT_MODEL.md)
- plutus-slh-dsa: [`challenges/plutus-slh-dsa/THREAT_MODEL.md`](challenges/plutus-slh-dsa/THREAT_MODEL.md)
- plutus-v4-value-builtins: [`challenges/plutus-v4-value-builtins/THREAT_MODEL.md`](challenges/plutus-v4-value-builtins/THREAT_MODEL.md)
- slhdsa128s-verify: [`challenges/slhdsa128s-verify/THREAT_MODEL.md`](challenges/slhdsa128s-verify/THREAT_MODEL.md)
- slhdsa-shake128s-verify: [`challenges/slhdsa-shake128s-verify/THREAT_MODEL.md`](challenges/slhdsa-shake128s-verify/THREAT_MODEL.md)
