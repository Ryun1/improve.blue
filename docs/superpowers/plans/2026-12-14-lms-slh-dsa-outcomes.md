# Outcomes for aiken-lms and plutus-slh-dsa: implementation plan

**Goal:** two more entries under `outcomes/`, built on code shared with `outcomes/plutus-ml-dsa-44/`.

**Spec:** `docs/superpowers/specs/2026-12-14-lms-slh-dsa-outcomes-design.md` (and the ML-DSA design it extends).

**Tech:** TypeScript run directly by Node 24 (erasable syntax only, `.ts` imports, `node:test`),
`@noble/post-quantum` 0.7.1, `@noble/hashes` 2.4.0, `cardano-cli conway` 11, Koios preview API,
each challenge's judge binaries (`challenges/<slug>/setup.sh` builds `judge/bin/`).

## Global constraints

- Preview testnet (magic 2) only. Nothing on mainnet.
- Keys live in `~/.config/improve-blue/preview-demo/` and never in git, logs, test output or results.
  Build agents never read `operator.skey`, never sign with it, never pass `--submit`, never submit.
  Dry runs (no `--submit`) against Koios are allowed, except where a task says otherwise.
- The verifier in each entry is the challenge's record, byte for byte, rebuilt from baseline + patch
  by `verifier/check.sh`.
- Nothing under `challenges/`, `web/`, `cb/` or `.github/` changes. No new CI workflow.
- No new npm dependencies.
- In `outcomes/plutus-ml-dsa-44/`: `results/preview.json`, `results/headroom.json`,
  `verifier/program.flat.hex` and `contracts/build/*` stay byte-identical.
- Commit messages never contain a CI skip marker (the bracketed "skip actions" / "skip ci" forms).
- Temporary files go under `/tmp` (a hook rejects `rm` anywhere else; use `mv` or leave them).
- Plain technical English in every doc and comment; no first names of maintainers beyond what the
  repo already has; no absolute local paths; no email addresses.
- Every claim in a README is backed by a file in the entry or a transaction hash.

## Task 1: shared library (`outcomes/lib/`), one package at `outcomes/`

Move what is not ML-DSA-specific out of `outcomes/plutus-ml-dsa-44/` so that a new entry needs only
its signer, its contracts, its steps, its report and its README.

- `outcomes/package.json`, `package-lock.json`, `tsconfig.json` (one package; `npm test` runs every
  `*/test/*.test.ts`; `npm run typecheck`). Remove the entry-level ones.
- `outcomes/lib/src/`: `hex`, `data`, `ctx`, `script`, `koios`, `cli`, `tx`, `settle`, `judge`,
  `wallet`, `results`, `compose`, `steps/common`, the shared fee arithmetic now in `report.ts`
  (`sizeFee`, `feeParts`, `execFee`, `tada`, `replaceBlock`, `ogmiosBrief`), and
  `blake2b256`/`blake2b224`. Tests move with their modules to `outcomes/lib/test/`.
- `outcomes/lib/contracts/`: `account-verify.uplc`, `account-spend.uplc`, `pq-mint.uplc`,
  `always-true.uplc` (the sources shared by entries whose verifier returns a bool).
- What is entry-specific today (the challenge directory, `O_ROOT`, `VERIFIER_HEX`, the results
  file, the name of the post-quantum key in the keys directory and in the results header) becomes
  an explicit entry description passed in or registered once by the entry, for example
  `type Entry = { slug: string; root: string; challenge: string /* challenges/<slug> */; verifierHex: string; keyFile: string /* e.g. mldsa.seed */ }`.
  The results header must stay readable for the existing `results/preview.json` (its `mldsa` field
  stays as it is in that file).
- **Produces** (for Tasks 2 and 3): `outcomes/lib/README.md` listing each module's exports in a
  line each and showing, in about 30 lines, what a new entry must provide.
- Verify: `npm ci && npm test` at `outcomes/` (at least the 127 existing tests, all passing),
  `npm run typecheck`, `node plutus-ml-dsa-44/contracts/build.ts` leaves `git status` clean,
  `node plutus-ml-dsa-44/src/report.ts --check` says current after the README's commands and paths
  are updated, `./plutus-ml-dsa-44/verifier/check.sh` passes, `node plutus-ml-dsa-44/demo.ts status`
  works, `git diff --stat` shows the byte-identical files untouched.

## Task 2: `outcomes/plutus-slh-dsa/` (after Task 1; parallel with Task 3)

- `verifier/`: `program.flat.hex` = record `cardanochest-shared-prefix` (baseline + 
  `challenges/plutus-slh-dsa/submissions/cardanochest-shared-prefix.patch`), `PROVENANCE.md`,
  `check.sh` (model: the ML-DSA entry's).
- `src/slhdsa.ts`: `keygen(seed)`, `sign(sk, msg)` (deterministic, pure, empty context),
  `verify(pk, msg, sig)`; `PK_BYTES = 32`, `SIG_BYTES = 7856`. Tests: the challenge's
  `vectors/official.json`; a signature of ours accepted by the record through `uplc-judge`; one bit
  flipped refused.
- Contracts: vault = `challenges/plutus-slh-dsa/judge/wrapper/wrapper.uplc` applied to the record;
  `account-verify`, `account-spend`, `pq-mint` from `outcomes/lib/contracts/` applied to the record.
  `contracts/build.ts`, `contracts/build/*`.
- Steps and `demo.ts` (same shape and flags as the ML-DSA entry): `setup` (key
  `slhdsa.seed`), `publish` (register the account-verify stake credential, publish reference
  scripts), `vault` (lock, two spends, refusals), `account` (three outputs, one signature,
  refusals), `mint` (token `SLH-DSA-128s`). The always-true smoke step is not repeated.
  Same refusal cases as the ML-DSA entry.
- `src/headroom.ts` + `results/headroom.json`: units over fresh keys (n at least 200; say n), and
  the transaction's size against 16,384 bytes, which is the limit that binds here.
- `src/report.ts` (+ `--check`) and `README.md` with the generated block; before the paid run the
  block renders from an empty results file without failing.
- Tests for all of it; a dry run of every step that needs no earlier confirmed step works.

## Task 3: `outcomes/aiken-lms/` (after Task 1; parallel with Task 2)

- `verifier/`: record `cardanochest-marker-byte`
  (`challenges/aiken-lms/submissions/cardanochest-marker-byte.patch`), `PROVENANCE.md`, `check.sh`.
- `src/lms.ts`: RFC 8554 with SHA-256: key generation from a seed (Appendix A), `sign(key, q, msg)`,
  `verify(pk, msg, sig) → q | -1`; HSS L=1, `LMS_SHA256_M32_H10`, `LMOTS_SHA256_N32_W4`; 60-byte
  key, 2,512-byte signature. Tests: RFC 8554 Appendix F (`challenges/aiken-lms/vectors/`), the
  judge's wrapper cases verify under our `verify`, and our signatures return q from the record
  through `uplc-judge`.
- `src/signer.ts`: the stateful signer. State file beside the seed (`lms.seed`, `lms.state.json`),
  written and flushed before a signature is returned. `sign(msg)`: if the last leaf used is bound
  to this exact message, return that signature again; otherwise take the next leaf, bind it to the
  message, persist, sign. Never signs at an earlier leaf; refuses when the tree is exhausted;
  refuses if the state file is missing while the results file shows leaves used. Tests pin every
  rule, including a crash between persist and return.
- Contract: vault = `challenges/aiken-lms/judge/wrapper/wrapper.uplc` applied to the record. Datum
  `Constr 0 [B pk, I next_index]`, redeemer `B sig`, first output carries
  `Constr 0 [B pk, I (q + 1)]`.
- Fee-first settling (in the entry; do not change `outcomes/lib/src/settle.ts`'s behaviour for the
  other entries): declared units = a bound taken from `results/headroom.json` (max + margin); the
  fee is computed from a draft with a placeholder signature of the right length; then outputs are
  final, the message is signed once, local units must be ≤ declared, Ogmios units must equal local
  units, and only then may the main session submit.
- Steps and `demo.ts`: `setup`, `publish` (reference script), `lock` (lock A, counter 0),
  `spend` (three spends in a chain, each pays 1 tADA to the operator and continues the lock),
  `ahead` (lock B with the counter 8 past the signer's next leaf; the refusal of a leaf behind the
  counter; later the signer skips to that leaf and spends B), `close` (spend lock A's last output
  to the operator: the wrapper checks the first output's datum, not its address; the README says
  what that means). Refusals, evaluate-only: flipped bit and outputs-changed reuse the signature of
  the spend about to be made (no extra leaf); wrong-counter datum and leaf-behind-counter each use
  one fresh leaf; replay uses the previous spend's published signature.
- **Dry runs burn leaves** when they sign a new message. Build agents run the LMS demo only with a
  throwaway keys directory (`IMPROVE_BLUE_KEYS` or whatever the library's override is), never the
  real one.
- `src/headroom.ts` + `results/headroom.json`: at least 1,000 spends over several keys and leaves.
- `src/report.ts`, `README.md` (explains one-time signatures, the counter, per-UTxO caveat, why
  no account or mint), tests.

## Task 4: paid runs (main session only)

Merge Tasks 2 and 3, review, run each step with `--submit`, confirm on chain.

## Task 5: write-up and comparison (after Task 4)

`node <entry>/src/report.ts` for both; `outcomes/lib/src/compare.ts` (+ `--check`) generates the
side-by-side table in `outcomes/README.md` from the three results files; final whole-branch review.

## Review focus

1. An LMS leaf signed twice with different messages through any path (dry run, refusal, re-draft, crash).
2. A secret (seed, signing key, LMS state) reaching git, results or logs.
3. The ML-DSA entry's evidence or build output changing in the move.
4. A README number that no file backs.
5. SLH-DSA transactions near 16,384 bytes: the account spend and the mint carry the signature and the key.
