# Outcomes: the plutus-ml-dsa-44 record on Cardano's preview testnet

Status: draft, awaiting approval.

## Why

The plutus-ml-dsa-44 challenge took one ML-DSA-44 verification in Plutus from
about 114 ₳ to about 1.78 ₳ in four days. That is a score on a judge. Nobody
has yet seen the winning program run on a chain.

Ryan wants **a cool demo of the work**: the record verifier inside real
contracts, deployed and used on the preview testnet, with evidence anyone can
check. It is the first entry in a new place in the repository for what the
challenges produced. *(Ryan's words: "a cool demo of the work", "plutus
ml-dsa-44 demo somehow", network "preview".)*

## What was measured before this design

- The record is `maxalexweber1-try13-20261213` (builds on `colll78-v7-20261212`;
  patch sha `1bb9a00a…`, 8,931 bytes of flat, Apache-2.0).
- Its `results.jsonl` rows say `fits_tx: false`. That is the scoring workload,
  whose messages run up to 1,024 bytes. Inside the judge's lock wrapper, where
  the message is a 32-byte hash, it fits: over 12 keys and 48 spends
  (`wrapper-cases --seed 1..12`) the worst spend used 9,048,115,187 steps and
  15,963,510 memory.
- Preview (epoch 1511) is at protocol version 11 with 10,000,000,000 steps and
  16,500,000 memory per transaction, the limits the judge assumes. Prices are
  the judge's (0.0577 per memory unit, 0.0000721 per step, 15 lovelace per
  reference-script byte). Maximum transaction size is 16,384 bytes. Its 350
  Plutus V3 cost-model parameters equal the judge's pinned mainnet ones
  exactly (compared 2026-12-14), so the judge's evaluator prices a script as
  preview does.
- So one verification fits one transaction with about 3.3% of the memory and
  9.5% of the steps to spare, and **only one verification fits per
  transaction**.
- Koios's public preview API answers without a key: chain tip, UTxO queries,
  CLI-format protocol parameters (`/cli_protocol_params`), an Ogmios proxy
  (`/ogmios`, for `evaluateTransaction`) and submission. `cardano-cli`
  11.0.0.0, Node 24 and Aiken 1.1.21 are installed. No local node is synced.

## Goals

1. A new directory `outcomes/plutus-ml-dsa-44/` holding the contracts, the
   demo that drives them, the recorded evidence and a write-up that tells the
   story to someone who has never seen the challenge.
2. The record verifier, **byte for byte**, running inside contracts on
   preview, with every claim in the write-up backed by a transaction hash.
3. One command that replays the whole demo against preview for anyone with a
   funded preview key.
4. The chain's numbers beside the judge's. A transaction records only the
   execution units it *declared*, and the fee is charged on those. So three
   figures are kept apart and labelled: what the judge predicts for the
   contract; what evaluation of the exact submitted transaction used (Ogmios
   and the local evaluator); and what the transaction declared and paid,
   read from the chain. *(My call, after the reviewer's correction.)*
5. A headroom study: how close to the transaction limits verification runs
   over many keys and signatures, since a signature that does not fit cannot
   be spent with.

## Non-goals

- Mainnet. Nothing here is deployed or tested with real ada.
- Audited or production contracts. These are demonstrations.
- A browser wallet or any live page. *(Considered as approach B and dropped.)*
- Site changes. A second pull request adds the outcome to improve.blue once
  real transaction hashes exist; it gets its own short design. The results
  file here is shaped so that the site can read it.
- Changing the challenge, its judge or its records.
- The CIP-0206 envelope, long messages, pre-hash mode or contexts. The
  contracts sign a 32-byte hash in pure mode with an empty context, the
  challenge's interface.
- A new CI workflow. *(My call: the demo needs network access and an npm
  install, and the existing jobs hold tokens. Existing CI must still pass.)*

## Anti-goals (a failure even if it works)

- A claim without evidence: a number or "it worked" in the write-up that
  does not trace to a transaction on preview or to a command the reader can
  run.
- A verifier that is not the record. No edits, no re-encoding that changes a
  byte; the directory states where the bytes came from and a check proves it.
- Any signing key, seed or mnemonic in git, in a log or in the results file.
- Wording that lets a reader think the contracts are safe for real funds.
- Paying for failures: no transaction is submitted that is expected to fail
  its script.
- npm dependencies reaching the Site workflow or `web/`.

## Constraints

- About 540,000 memory and 950,000,000 steps are left per transaction after
  the verifier's worst measured case. Everything a contract does beyond
  calling the verifier must fit in that, including every other script that
  runs in the same transaction.
- A signature cannot cover the transaction id: the id commits to the
  redeemers, and the signature is in a redeemer. A contract signs a hash of
  transaction fields instead.
- Collateral must be a key-locked output, so every transaction still carries
  one Ed25519 witness. The write-up says so.
- A reference script of about 9,100 bytes needs about 40 tADA locked in the
  output that holds it.
- Merges to `main` need Ryan's `gh pr merge --squash --admin`.
- Commit messages must not contain CI skip markers.

## Approaches

- **A. Scripted demo (chosen).** Contracts plus a TypeScript program that
  runs the story on preview and records the evidence; a write-up with
  explorer links. *(Ryan left the how open; this is my pick.)* It proves the
  point, anyone can replay it, and it is a few days of agent work.
- **B. A plus a browser wallet.** A page where a visitor makes a key and
  spends. Several times the work (wallet connection, in-browser transaction
  building, hosting) and it adds nothing to the proof.
- **C. Shell scripts and a results file.** Cheapest, but a lab notebook, not
  a demo.

## The contracts

All are Plutus V3. Wrappers are written as UPLC text, like the judge's
wrapper, and applied to the record program; the result is one flat program
per contract. *(My call: Aiken cannot take a function as a parameter, and
hand-written UPLC keeps the overhead inside the 3% that is left.)*

### 1. Vault

The judge's stateless lock (`challenges/plutus-ml-dsa-44/judge/wrapper/`),
unchanged, applied to the record. The locked output's inline datum is `B pk`
(1,312 bytes); the redeemer is `B sig`; the message is
`blake2b_256(serialiseData(List [ownRef, List outputs]))`.

Its purpose is fidelity: it is exactly what `fidelity_wrapper_fee` prices, so
the chain's charge can be compared with the judge's number.

### 2. Account: an address controlled by an ML-DSA-44 key

Three small pieces around one verification, so that one signature authorises
a whole transaction. *(My design; Ryan asked only for "a demo somehow".)*

- **`account-verify`**, a withdrawal script (the record plus a wrapper, about
  9,200 bytes). Run by a zero-ada withdrawal. Its redeemer is
  `List [B pk, B sig]`. It computes
  `msg = blake2b_256(serialiseData(fields))`, where `fields` are **all
  `TxInfo` fields except `redeemers`, `data` and `id`** (V3 fields 0–8 and
  12–15: inputs, reference inputs, outputs, fee, mint, certificates,
  withdrawals, validity range, signatories, votes, proposals, treasury
  amount, treasury donation), and succeeds only if the record returns `True`
  for `(pk, msg, sig)`. The inputs are in the message, so a signature cannot
  be reused: its inputs are gone once spent.
  For the certifying purpose it accepts a stake-registration certificate and
  nothing else, so that its credential can be registered and never
  deregistered or delegated by a stranger. Every other purpose fails.
- **`account-spend`**, a tiny spending script with `account-verify`'s hash
  as a constant. An output's inline datum is `B blake2b_256(pk)`. It succeeds
  only if the transaction's redeemers hold an entry for the rewarding purpose
  of `account-verify`, and the `pk` in that redeemer hashes to the datum. It
  does no cryptography: the ledger ran `account-verify` with that redeemer,
  or the transaction is invalid.
- **`pq-mint`**, a tiny minting policy with `account-verify`'s hash and one
  key hash as constants. It succeeds on the same condition, so only that
  ML-DSA key can mint under the policy. The demo mints one commemorative
  token.

An "ML-DSA address" is then `account-spend` as the payment credential with a
key-hash datum; many outputs, one signature, one transaction.

If a zero withdrawal from a script credential turns out to need something
preview refuses (see "Risks"), the fallback keeps the same idea without a
withdrawal: one spent input carries the signature and does the verification,
and the other inputs only check that it is in the transaction with the same
key hash.

### What the contracts are not

Not audited, not a recommended design, testnet only. The write-up repeats the
judge README's warning and lists what each contract does and does not check.

## The demo

On preview, in this order, each step recorded:

1. **Publish.** Reference-script outputs for `vault` and `account-verify`,
   one transaction each (two do not fit 16,384 bytes together), and the tiny
   scripts as reference scripts or inline; register
   `account-verify`'s stake credential.
2. **Vault.** Make an ML-DSA-44 key, lock tADA to it, spend it with a
   signature.
3. **Account.** Pay three outputs to the ML-DSA address; spend all three in
   one transaction with one signature.
4. **Mint.** Mint the commemorative token under the key's policy.
5. **Refusals.** For each contract, build transactions that must fail and
   show the evaluator refuses them, without submitting: one bit of the
   signature flipped; another key's valid signature; a valid signature with
   an output changed afterwards; a vault signature replayed on another
   output. *(My call: evaluator refusals, not paid failures.)*

Before any paid submission, the transaction is evaluated through Koios's
Ogmios proxy and locally; only a transaction that passes is submitted.
Execution units are declared at what evaluation of that exact transaction
reports, plus the smallest margin that is safe (the evaluator is
deterministic, so the margin can be zero or near it); the margin is recorded,
because it is paid for. If a
signature's evaluation does not fit the limits, the signer signs again
(hedged signatures differ in cost) and the write-up counts how often that
happened.

### Evidence

`results/preview.json`: for every step the transaction hash, slot, declared
and consumed execution units, fee, transaction size, script hashes and sizes,
addresses, the public key, and the judge's prediction for the same contract
where there is one. The write-up's tables are generated from it, with
explorer links. Declared units, fee and size are read back from the chain
after submission; used units come from evaluation and are labelled so.

### Headroom study

Locally, with the judge's evaluator: the vault over at least 1,000 fresh
keys and signatures on 32-byte messages, reporting the distribution and the
worst case against preview's and mainnet's limits, and the same for
`account-verify` with the demo's transaction shape. This is what tells a
reader whether "it fits" is luck.

## How it is built

- **Layout** (my call; the builder may adjust names):

  ```text
  outcomes/README.md                      what this directory is
  outcomes/plutus-ml-dsa-44/README.md     the story, results, how to replay, limits, credits
  outcomes/plutus-ml-dsa-44/verifier/     the record's program.flat.hex + where it came from + a check
  outcomes/plutus-ml-dsa-44/contracts/    *.uplc sources, built *.flat.hex, hashes, a build script
  outcomes/plutus-ml-dsa-44/demo/         the TypeScript demo and its tests
  outcomes/plutus-ml-dsa-44/results/      preview.json, headroom data
  ```

- **TypeScript run directly by Node 24**, as `web/` does. Dependencies pinned
  exactly with a lockfile: an audited-in-the-open ML-DSA library
  (`@noble/post-quantum`) and its hash library; nothing else at runtime.
  *(Ryan: "or use some JS lib will work too".)*
- **`cardano-cli` 11 builds and signs transactions; Koios's public preview
  API reads the chain, evaluates and submits.** *(My call: the installed CLI
  matches protocol version 11, where JavaScript transaction libraries may
  lag. Ryan agreed to Koios with `cardano-cli`.)*
- **The judge's `uplc-judge`** (built by the challenge's `setup.sh`) checks
  that each contract is a program a node accepts and prices local runs.
- **Keys** live outside the repository, in
  `~/.config/improve-blue/preview-demo/` (overridable by an environment
  variable): one Ed25519 operator key for fees, collateral and funding, and
  the demo's ML-DSA key. Testnet only. Ryan funds the operator address from
  the preview faucet; 200 tADA covers everything.
- **Built by Opus subagents at medium effort**, each on its own piece; Claude
  reviews each piece and merges it into the branch
  `outcomes-plutus-ml-dsa-44`. *(Ryan's instruction.)* One pull request to
  `main`.
- **Who spends.** Claude runs the paid preview steps from the main session
  once the operator address is funded; build subagents work locally and with
  free evaluation only, and never hold the operator key. The pull request is
  opened after the real transaction hashes are in the results file. *(Ryan:
  "test contracts that you will deploy and test on testnet".)*
- **Credits.** The write-up credits maxalexweber1 and colll78 for the
  verifier and links the submissions.

### Checks the build must include

- The verifier file equals the baseline with the record's patch applied.
- Signatures from the JavaScript library verify in the record program, and
  the challenge's official vectors verify in the JavaScript library.
- Each composed contract passes `uplc-judge check`; the vault composed here
  costs what `uplc-judge eval --wrapper` reports on the judge's wrapper
  cases.
- The off-chain message for the account equals the one the script computes:
  proven by evaluation of real transactions before anything is paid for.
- Local tests of every refusal case on built contexts.

## Risks

| Risk | What happens then |
|---|---|
| A zero withdrawal from a script credential needs more than registration on preview (for example a vote delegation) | A smoke test with a trivial script comes first. If registration alone is not enough, allow the one extra certificate; if that fails, the fallback design above. |
| The account's extra work does not fit the 3% | Measure before deploying. Cut what the message hashes least usefully, lower the number of inputs in the demo, or re-sign for a cheaper signature. The write-up reports what was needed. |
| The off-chain encoding of the transaction fields differs from the ledger's | Evaluation is free and repeatable; the encoder is corrected against it before submission. |
| Koios's public tier rate-limits or its evaluator lags protocol version 11 | Local evaluation is the fallback for evaluation; a Blockfrost key or a synced node from Ryan is the fallback for the rest. |
| The faucet or preview is down | The local work and the headroom study proceed; the chain steps wait. |

## Left to the builder

File and function names; how the wrapper and the verifier are composed into
one flat program; the encoding details of the account's message as long as
the fields above are covered; whether the tiny scripts are reference scripts
or carried inline; the token's name; the shape of `preview.json` beyond the
fields listed; how the write-up is laid out.

## Later

- The site pull request (an outcomes window on improve.blue).
- The same treatment for the other challenges' records.
