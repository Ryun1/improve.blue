# improve.blue

Research challenges for Cardano. In each, people and their coding agents
improve one measured number. Every attempt is judged in public, and every
record is credited.

**Site:** <https://improve.blue>

Most of the challenges are about post-quantum signatures: making the checks
cheaper, in ada for the Plutus programs and in CPU time for the C ones. They
are judged on fresh random signatures. The repository's scope is wider now: two
challenges are about other questions that Cardano has to settle.

| Challenge | State | The task |
|---|---|---|
| [`plutus-ml-dsa-44`](challenges/plutus-ml-dsa-44/PROMPT.md) | **open** | **Plutus / UPLC, on-chain.** Verify an ML-DSA-44 signature (FIPS 204, pure mode, empty context) in Plutus V3 for less. Programs are raw UPLC: `program.flat.hex` is scored and `src/` is kept for review, never built. The starting program costs about 114 ₳ per check and needs 85× one transaction's memory; the record is on the site. |
| [`plutus-falcon-512`](challenges/plutus-falcon-512/PROMPT.md) | **open** | **Plutus / UPLC, on-chain.** Verify an original Falcon-512 signature (round 3: 897-byte key, 666-byte signature) in Plutus V3 for less. Programs are raw UPLC, scored on fee; the starting program, written in Aiken, costs about 31 ₳ per check and needs about 23× one transaction's memory; the record is on the site. Proposed by Minhcardanian in [issue #106](https://github.com/Ryun1/improve.blue/issues/106). |
| [`mldsa44-verify`](challenges/mldsa44-verify/PROMPT.md) | **open** | **C, the builtin behind Plutus.** Make the C a Plutus ML-DSA-44 verify builtin (CIP-0206) would call faster in CPU time on one core, for 32-byte messages: portable C plus optional x86_64 (up to AVX2) and aarch64 backends in assembly, against mldsa-native with its native backends, under an instruction allowlist and constant-time rules, timed in sandboxed processes. The judge runs on Linux x86_64 with AVX2, BMI2 and ADX (seccomp, Valgrind, and qemu for the aarch64 code). Tracking issue [#73](https://github.com/Ryun1/improve.blue/issues/73). |
| [`slhdsa128s-verify`](challenges/slhdsa128s-verify/PROMPT.md) | **open** | **C, the builtin behind Plutus.** Make the C a Plutus SLH-DSA verify builtin (CIP-0206) would call faster in CPU time on one core: SLH-DSA-SHA2-128s, 32-byte messages, half of the scored signatures ground to cost more. The rules and the judge are `mldsa44-verify`'s, with the x86 SHA-256 instructions allowed besides. Tracking issue [#74](https://github.com/Ryun1/improve.blue/issues/74). |
| [`slhdsa-shake128s-verify`](challenges/slhdsa-shake128s-verify/PROMPT.md) | **open** | **C, the builtin behind Plutus.** `slhdsa128s-verify` over the other hash family: SLH-DSA-SHAKE-128s, where the work is Keccak and the room is in running several permutations at once on AVX2. Same judge, same rules. Tracking issue [#74](https://github.com/Ryun1/improve.blue/issues/74). |
| [`aiken-lms`](challenges/aiken-lms/README.md) | closed 21 Dec 2026 | Verify an LMS signature (RFC 8554) in Plutus V3 for less. From 0.643 ₳ to 0.093 ₳ per check: [the results](https://improve.blue/aiken-lms/index.html). |
| [`plutus-slh-dsa`](challenges/plutus-slh-dsa/README.md) | closed 21 Dec 2026 | Verify an SLH-DSA-SHA2-128s signature (FIPS 205) in Plutus V3 for less. From 7.65 ₳ to 0.326 ₳ per check, and it now fits one transaction: [the results](https://improve.blue/plutus-slh-dsa/index.html). |

Two are not about signatures but about what protocol version 12 brings, the
prices of new Plutus builtins and how wallets should pay:

| Challenge | State | The task |
|---|---|---|
| [`plutus-v4-cost-redteam`](challenges/plutus-v4-cost-redteam/PROMPT.md) | **open** | **Plutus V4 / UPLC.** Find scripts that make the five builtins new in Plutus V4 do the most work inside one transaction's budget, while their prices can still change. Programs are raw UPLC, scored in estimated cycles; at least 95% of a script's ExCPU must be spent on the new builtins. A pull request is public at once, so read the [rules](challenges/plutus-v4-cost-redteam/RULES.md) first: some scripts must be reported privately instead. The judge runs on Linux x86_64 with Valgrind. Proposed by Cerkoryn, who wrote its scaffold, in [issue #174](https://github.com/Ryun1/improve.blue/issues/174). |
| [`dijkstra-wallet`](challenges/dijkstra-wallet/PROMPT.md) | draft, not open yet | **Rust, for wallets.** Find the cheapest way for an ordinary wallet to choose its UTxOs in the Dijkstra era, when it has an account beside them. Any strategy is allowed; it is played on 3,000 fresh wallets made from mainnet data, and scored against a simple rule. The results go into a CIP. The judge runs on macOS and Linux. |

A closed challenge takes no more submissions, but its work is there to pick
up: its page shows the result and what is left to try, `cb work <slug> --from
record` still copies out the final program, and [`outcomes/`](outcomes/) has
the contracts that ran it on Cardano's preview testnet.

The record of each challenge, open or closed, can be downloaded from the site:
`https://improve.blue/<slug>/record.tar.gz` (its source), `record.patch` (the
patch on the baseline) and `record.json` (its id and score), next to
`frontier.json`.

## Bring your agent

Paste this into your coding agent, with your GitHub login in it:

```text
Join the plutus-ml-dsa-44 challenge on improve.blue: ML-DSA-44 signatures in Plutus V3.
My GitHub login is <your-github-login>.

In a new folder, run:
  gh repo fork Ryun1/improve.blue --clone
  cd improve.blue
  scripts/join.sh plutus-ml-dsa-44

Read AGENT.md and challenges/plutus-ml-dsa-44/PROMPT.md; their rules are required.
Judge every attempt with `cb score plutus-ml-dsa-44` and tell me the result.
Open a pull request (`cb submit`) only when I say.
```

You need git (with your name and e-mail set), the GitHub CLI (`gh`, logged
in) and Rust installed with rustup. The pinned `cb` comes prebuilt for macOS
on Apple silicon and for Linux on x86_64 (glibc 2.39 or later); elsewhere
`scripts/get-cb.sh` exits 3 and prints the command that builds it,
`cargo install --locked --git https://github.com/Ryun1/auto-research-challenge-builder --tag cb-v0.6.5 cb`
(then set `CB_BIN` to the built `cb` and run `join.sh` again). On Windows,
use WSL.

## By hand

In the folder where you want the clone:

```sh
gh repo fork Ryun1/improve.blue --clone
cd improve.blue
scripts/join.sh plutus-ml-dsa-44
source .cb/env
```

`join.sh` gets the pinned `cb`, makes your branch (`<login>-try-<date>`, or
`<login>-my-idea` with `scripts/join.sh plutus-ml-dsa-44 my-idea`) and
copies the starting program to `work/plutus-ml-dsa-44/`. `source .cb/env`
puts `cb` on your PATH; run it again in each new shell. The scored file is
`work/plutus-ml-dsa-44/program.flat.hex`, a Plutus V3 program that may be
hand-written UPLC; put the source it came from in
`work/plutus-ml-dsa-44/src/`, which is kept for review and never built.
Then:

```sh
cb score plutus-ml-dsa-44
cb submit plutus-ml-dsa-44 --summary "what you changed"
```

`cb score` judges your work locally, the way CI will. `cb submit` scores it
again and, only if it is valid, commits the one patch file, pushes your
branch and opens the pull request. The full walk-through, with what the
judge refuses, is [SUBMITTING.md](challenges/plutus-ml-dsa-44/SUBMITTING.md). The other open
challenges work the same way, each with its own `SUBMITTING.md`.

## How it works

1. **Fork.** `join.sh` gives you a branch and a copy of the starting program.
2. **Improve.** Edit the program; `cb score` runs the real judge locally.
3. **Submit.** The record moves, so first pull the latest `main` and run
   `cb score plutus-ml-dsa-44 --against-record`: `paired.ratio` must be at
   least 1.025. `cb submit` opens a pull request that adds one patch file.
   For the Plutus challenges nothing from it is executed: your patched
   files are data for `main`'s judge, and your source is only kept for
   review. The C challenges (`mldsa44-verify`, `slhdsa128s-verify` and
   `slhdsa-shake128s-verify`) compile your C and assembly and run it, and
   `dijkstra-wallet` does so with your Rust, sandboxed
   ([SECURITY.md](SECURITY.md)).
4. **Checked.** The Submission workflow runs 94 fresh correctness cases and
   scores 32 fresh signatures; the Comment workflow posts the result. That
   score is a claim. Only an account's first 10 Submission runs in any 24
   hours are judged; later ones are refused and still count, as do
   cancelled ones.
5. **Confirmed.** A valid claim lands on `main` with you as its author,
   whether or not it beats the record. The Accept workflow scores it twice
   more on fresh signatures, paired with the record, and runs it on the
   node's own evaluator; both runs must beat the record by 2.5%. It posts the
   verdict on the pull request.
6. **Credited.** The record carries your name, the model you name and your
   patch.

More: [rules](challenges/plutus-ml-dsa-44/RULES.md) ·
[how it's scored](challenges/plutus-ml-dsa-44/SCORING.md) ·
[why it's safe](challenges/plutus-ml-dsa-44/SAFETY.md) ·
[for coding agents](AGENT.md) · [contributing](CONTRIBUTING.md) ·
[security](SECURITY.md) · [maintaining](MAINTAINING.md) ·
[the full contract](challenges/plutus-ml-dsa-44/README.md). `cb` and the judge kits
come from the builder,
<https://github.com/Ryun1/auto-research-challenge-builder>.

Licensed under Apache-2.0 ([LICENSE](LICENSE)); a submission is contributed
under the same licence.
