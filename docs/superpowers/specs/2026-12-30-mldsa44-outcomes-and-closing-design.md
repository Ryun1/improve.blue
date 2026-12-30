# ML-DSA-44 outcomes, then closing both ML-DSA-44 challenges

Date: 2026-12-30. Status: waiting for Ryan's approval.

## Intent

`plutus-ml-dsa-44` (a Plutus script that checks an ML-DSA-44 signature) and
`mldsa44-verify` (the C a future Plutus builtin would call) are to close. Ryan
wants each to leave a strong example in `outcomes/` that other people can pick
up, as `aiken-lms` and `plutus-slh-dsa` did, and only then close.

Together the two should tell one story: what checking a post-quantum signature
costs on Cardano today, and what it would cost with a builtin, using the same
contracts.

## Goals

1. `outcomes/plutus-ml-dsa-44/` runs the final record on preview, with fresh
   evidence.
2. `outcomes/mldsa44-verify/` (new) holds a C library made from the final
   record, a Haskell binding, and a patched Plutus evaluator with
   `verifyMlDsaSignature` that runs the same contracts.
3. Both challenges are closed, each with a results page.

## Non-goals

- No pull request, issue or comment on cardano-base, plutus or the CIPs repo.
- No ML-DSA-65 or -87, no `verifySlhDsaSignature`, no signing or key
  generation in the C library.
- No change to the ledger, a node, Plinth or Aiken. No chain runs the builtin.
- No study of how far the on-chain record is from its floor.

## Anti-goals

- A reader believes the builtin exists on Cardano, or takes our price for an
  official one. Every page that shows the price calls it a projection and says
  how it was made.
- A reader believes the C library is the record unchanged, or that the judge
  vouches for what we added.
- An example that only its author can run.

## Approaches

Ryan was shown three for the C example on 2026-12-30 and picked B:

- **A. Library and Haskell binding.** The first step towards upstream. Smaller.
- **B. A plus a prototype builtin in a patched evaluator (picked).** Shows the
  difference a builtin makes on the same contracts. More work, and the patch
  goes stale as Plutus moves; pinning a commit keeps it reproducible.
- **C. C library only.** Quickest, but leaves the Haskell work undone.

For the ML-DSA-44 demo there is one sensible way: move the existing demo to the
final record and run it again.

## What was checked before writing this

- The final on-chain record, `colll78-v8-20261218` (11,015 bytes), works in the
  demo's contracts unchanged. Over 200 keys, evaluated locally, the worst vault
  spend used 86.53% of the memory limit and 83.08% of the steps, and the worst
  account spend 86.79% and 84.39%. The 13 December record used 96.84% and
  90.51% at worst for the vault (1,000 keys).
- That holds for a 32-byte message, which is what the contracts sign. The
  judge's own workload has messages up to 1,024 bytes, and there the record
  still goes over the memory limit (`fits_tx: false`).
- The C record, `lisicky-seamless`, takes a 32-byte message only. The message is
  absorbed in one function, `pq_mu32` in `src/lanes.inc`, one copy per
  architecture family. The portable path already takes any length inside
  (`mld_sign_verify`).
- CIP-0206 was merged on 2026-12-21 with status Proposed. Its builtin takes a
  message of any length, and objects with a 4-byte header (version, two-byte
  identifier, kind). Its vectors use a 47-byte message.
- Searches of cardano-base, plutus and cardano-ledger found no pull request or
  issue about ML-DSA.
- `challenges/plutus-v4-cost-redteam/judge/build.sh` already builds `uplc` from
  Plutus commit `3aa9fa516d6a741bd9cf4eb286120101e9780160` on Linux x86_64 and
  aarch64. Builtin tag 106 is free on Plutus master; tags have 7 bits.
- `web/src/closing.ts` needs a `[demo]` and at least one `[[tx]]`, so today it
  cannot show an outcome that is not a testnet run.

## Part 1: `outcomes/plutus-ml-dsa-44/`

- `verifier/` moves to `colll78-v8-20261218`: the program, its sha256,
  `PROVENANCE.md` and `check.sh`. The contracts are rebuilt; their sources do
  not change.
- The headroom study is run again on 1,000 keys.
- The demo's steps are run again on preview with `--submit`, from the existing
  demo wallet (`~/.config/improve-blue/preview-demo/`) and the existing ML-DSA
  key. The last run was ten transactions and about 10.5 tADA in fees, plus a
  2 tADA deposit that cannot be recovered. The wallet had about 9,970 tADA.
- Before that run, the demo learns to save the full script context of every
  spend, withdrawal and mint it evaluates, and of all nine refused cases, as an
  evidence file. Part 2 needs them, and they cannot be recovered afterwards:
  refused transactions never reach the chain, and signing is randomised.
- `results/preview.json` becomes the new run. The old run stays in git history,
  and the README links to that commit.
- The README, the comparison in `outcomes/README.md`, the test fixtures and the
  entry's row are brought up to date. The README keeps the point that long
  messages do not fit.

## Part 2: `outcomes/mldsa44-verify/`

Four pieces, each usable without the next.

### The C library (`c/`)

- The final record's `src/` plus one small patch of ours, both visible: a
  `check.sh` rebuilds the tree from the challenge's baseline, the record's patch
  and our patch, and compares every byte.
- Our patch makes the message any length on the two native paths. A message that
  fits the first SHAKE256 block takes the record's route; a longer one is
  absorbed first. The three frozen entry points stay, so the challenge's judge
  can still run its checks and its score on the patched tree with 32-byte
  messages. That run must pass, and its speed against the unpatched record is
  reported whatever it is.
- One public function: public key, message, length, signature in; valid or not
  out. It picks the native x86_64 code only when the CPU and the operating
  system support all it needs (AVX2, POPCNT, BMI1, BMI2, ADX), the aarch64 code
  on aarch64, and the portable code otherwise. Tests can force a path.
- Tests, on every path the machine has: the CIP's ML-DSA-44 vectors, the
  challenge's Wycheproof vectors, and a differential against an independent
  implementation (RustCrypto `ml-dsa`, which the judge already uses) over
  message lengths 0 to 1,024 and some up to 16,384, with every length around the
  SHAKE256 block edges. Also under ASan and UBSan.

### The Haskell package (`haskell/`)

- A small cabal package around the library: `verify` on raw keys and
  signatures, and the CIP's `verifyMlDsaSignature`, which decodes the headers
  and separates "false" from "malformed".
- It is not a `Cardano.Crypto.DSIGN` instance: that class needs signing and key
  generation, which the challenge never had. The README says what is missing
  for one.
- Tests: every CIP vector that applies to ML-DSA-44. The ML-DSA-65, -87 and
  SLH-DSA ones are listed as not supported, never counted as passed. An
  ML-DSA-65 or -87 object is refused as an unsupported identifier.

### The evaluator (`plutus/`)

- A patch to Plutus at the commit above adding `verifyMlDsaSignature` as
  builtin 106, calling the Haskell package, with a cost that is constant in key
  and signature and linear in message length, as the CIP says.
- Only what the `uplc` tool needs is patched: `plutus-core`, its cost model, and
  `plutus-metatheory` if it turns out to need the new builtin, since `uplc`
  depends on it. This is the least certain part, so it is tried first.
  The README lists what a real change also needs (the ledger's cost parameters,
  the protocol version, Plinth, the formal specification).
- `build.sh` builds it on Linux, in the manner of the V4 challenge's judge, and
  a Dockerfile does it anywhere Docker runs.

### The contracts and the comparison (`contracts/`, `results/`)

- A verifier of a few dozen bytes with the record's interface: it adds the two
  headers and calls the builtin. It goes into the same vault, account and mint
  contracts as Part 1.
- Both versions are evaluated on the script contexts saved in Part 1, the nine
  refused cases included. The native version must accept and refuse exactly what
  the on-chain one does.
- `account-spend` and `pq-mint` have the hash of `account-verify` built in, and
  the saved contexts name the on-chain one. For this comparison they keep that
  hash and only the verifier is swapped. The README says so: it shows the same
  answers at another price, not a set of scripts ready to deploy.
- The README opens with the result: script size, memory, steps and fee, side by
  side.
- **The price is a projection.** Method: time the library against libsodium's
  Ed25519 on the same machine, and scale Plutus's price for
  `verifyEd25519Signature`, the judge's own `implied_cpu_units` method. Two
  prices are shown, the native x86_64 path and the portable path, because a real
  price has to cover the slowest node. From the record's scoring runs these are
  about 14 and 79 million steps, or 0.001 and 0.006 ₳, against about 1.41 ₳ of
  execution for the vault today. The evaluator uses the portable one, at the highest
  ratio to Ed25519 measured on any of the runners, because which CPU a runner
  has is luck. Earlier rows of `results.jsonl` suggest 83 to 86 million on other
  x86_64 models.
- Timings come from GitHub's x86_64 and aarch64 runners, for messages of 32,
  1,024 and 16,384 bytes. The evidence file names the CPU, the commit and the
  run.

### CI

- The existing outcomes job gains the C library and its tests on x86_64; the arm
  job gains them on aarch64.
- The Haskell package and the evaluator get a workflow of their own that runs
  when their files change, or by hand, because the build is long (the V4 judge's
  takes about 21 minutes on a runner). `scripts/test/workflows.test.sh` allows
  only seven named workflows, so this one is added to its list, with read-only
  permissions and no secrets.
- The aarch64 timings are taken in `ci.yml`'s `arm` job, the only place that test
  allows an arm runner.
- The committed comparison is checked against the committed evidence on every
  pull request.

## Part 3: closing

- `closing.toml` may hold a `[bench]` table instead of `[demo]` and `[[tx]]`.
  Its rows are read from the outcome's evidence file, never typed into the TOML,
  as the transactions are. Files with `[demo]` work as before.
- Both challenges get `status = "closed"`, a `closing.toml` and the wording
  changes in MAINTAINING.md, "Closing a challenge". The root README's entry
  steps move from `plutus-ml-dsa-44` to `plutus-falcon-512`.
- Reasons given on the pages: for `plutus-ml-dsa-44`, no entry since 18 December
  and the last records only just past the 2.5% bar, without claiming the record
  is near its floor; for `mldsa44-verify`, one entry since 16 December, and
  gains close to the 1% bar, where runner noise has made scoring runs disagree.
- Things to pick up, for `plutus-ml-dsa-44`: build on the contracts; find out how
  much room is left; use the Keccak library. For `mldsa44-verify`: take the C to
  cardano-base; calibrate a real cost model; add ML-DSA-65 and -87; review the
  assembly.
- Just before closing, check that no submission is waiting. If a new record
  lands before then, it counts, and the page says the outcome ran an earlier
  one. We do not start over.

## Delivery

Four pull requests, in this order: Part 1; the C library and Haskell package;
the evaluator and comparison; the closing. Ryan merges each. Both challenges
stay open until the last one is merged. As with the last two, there is no notice
period.

## Calls made without asking Ryan

- The demo's old evidence is replaced, not kept beside the new.
- The evaluator uses the higher, portable price.
- The Haskell package is not a DSIGN instance.
- The comparison swaps the verifier only, and keeps the on-chain script hashes.
- One workflow is added to the list the workflow policy test allows.
- No prebuilt evaluator is published: people build it or use the Dockerfile.
- Four pull requests, and `plutus-falcon-512` as the README's new example.

## Left to the builder

File layout inside each directory, the shape of the evidence file, the wording
of pages, how the long-message route fits the record's hashing schedule, and how
the library is linked into the evaluator.
