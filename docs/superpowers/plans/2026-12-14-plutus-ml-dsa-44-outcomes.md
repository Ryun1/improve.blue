# plutus-ml-dsa-44 Outcomes Demo Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put the plutus-ml-dsa-44 record verifier inside real Plutus V3 contracts, run them on the preview testnet, and keep the contracts, the demo and the evidence in `outcomes/plutus-ml-dsa-44/`.

**Architecture:** UPLC-text wrappers are applied to the record program to make flat contracts. A TypeScript program models each transaction once (`Plan`), and from that one model derives both the `cardano-cli` transaction and the Plutus script context, so the message it signs and the units it predicts locally (with the judge's evaluator) can be checked against Ogmios before anything is paid for. Koios's public preview API reads the chain, evaluates and submits.

**Tech Stack:** Node 24 running TypeScript directly; `@noble/post-quantum` and `@noble/hashes`; `cardano-cli` 11.0.0.0; the judge binaries of `challenges/plutus-ml-dsa-44` (`uplc-judge`, `wrapper-cases`); `aiken uplc decode` (1.1.21); Koios preview (`https://preview.koios.rest/api/v1`).

**Spec:** `docs/superpowers/specs/2026-12-14-plutus-ml-dsa-44-outcomes-design.md`

## Global Constraints

- Everything lives in `outcomes/` (root `O = outcomes/plutus-ml-dsa-44`). Nothing under `challenges/`, `web/`, `scripts/` or `.github/` changes.
- The verifier is the record `maxalexweber1-try13-20261213`, byte for byte: 8,931 bytes of flat, sha256 of its hex digits `af024d52a1196cbf19ce8f2b0d2b58617aef2b447679e3e463db166384d6a616`.
- TypeScript is run by Node 24 without a build: erasable syntax only (no `enum`, `namespace` or parameter properties), relative imports end in `.ts`, ES modules. Tests are `node:test`, run from `O` as `node --test "test/*.test.ts"`; `npx tsc -p . --noEmit` must be clean.
- Runtime dependencies are exactly `@noble/post-quantum` and `@noble/hashes`, pinned to exact versions with a lockfile, installed with `--ignore-scripts`. No transaction-building library.
- Network is preview only: testnet magic 2, addresses `addr_test…`; code refuses anything else.
- Per-transaction limits: 10,000,000,000 steps and 16,500,000 memory. Prices: 0.0577 lovelace per memory unit, 0.0000721 per step, 15 per reference-script byte. Maximum transaction size 16,384 bytes.
- Keys live in `~/.config/improve-blue/preview-demo/` (override `PQ_DEMO_KEYS`), never in the repository, a log or a results file. **Build subagents never read `operator.skey`, never sign with it and never submit a transaction.** Paid steps are run by the main session.
- No transaction expected to fail its script is ever submitted.
- Amounts in JSON are decimal strings; execution units are numbers.
- Commit after each task step that passes. Commit messages are plain sentences and never contain a CI skip marker.
- Judge binaries come from `challenges/plutus-ml-dsa-44/setup.sh` (writes `judge/bin/`, gitignored). A missing binary is an error that names that command.

## Review Focus

1. A step re-run after a crash between "submitted" and "recorded": it must find the transaction on chain and carry on, not build a second one. (Task 5)
2. Koios not yet showing an output that was just created: poll until it appears or time out with a clear message, never proceed on stale UTxOs. (Task 4)
3. A signature whose evaluation exceeds the declared units or the limits: re-sign a bounded number of times, count it, then stop with a clear error. (Task 5)
4. A missing or wrong tool (`judge/bin` not built, `cardano-cli` not 11.x, `aiken` absent): fail at start with the fix, not halfway through a paid sequence. (Tasks 1, 4)
5. Datum or redeemer of the wrong Data shape (an integer where bytes are expected, a longer list, no datum): the contract fails, it never accepts. (Task 3)

---

## File map

```text
outcomes/README.md                       what the directory is (Task 7)
O/README.md                              the write-up (Task 7)
O/package.json, package-lock.json, tsconfig.json, .gitignore   (Task 1)
O/verifier/program.flat.hex, PROVENANCE.md, check.sh           (Task 1)
O/src/hex.ts, data.ts, mldsa.ts, judge.ts                      (Task 1)
O/src/ctx.ts, script.ts                                        (Task 2)
O/contracts/*.uplc, build.ts, build/                           (Task 3)
O/src/compose.ts                                               (Task 3)
O/src/koios.ts, cli.ts, wallet.ts, tx.ts                       (Task 4)
O/src/settle.ts, results.ts, steps/*.ts, O/demo.ts             (Task 5)
O/src/headroom.ts                                              (Task 6)
O/src/report.ts                                                (Task 7)
O/results/preview.json, headroom.json                          (chain run, Task 6)
O/test/*.test.ts                                               (each task)
```

Order: 1 → 2 → (3 and 4 in parallel) → (5 and 6 in parallel) → chain run by the main session → 7.

---

### Task 1: Foundation: verifier, Data, ML-DSA, judge runner

**Files:** create `O/package.json`, `package-lock.json`, `tsconfig.json`, `.gitignore` (`node_modules/`), `verifier/program.flat.hex`, `verifier/PROVENANCE.md`, `verifier/check.sh`, `src/hex.ts`, `src/data.ts`, `src/mldsa.ts`, `src/judge.ts`, `test/verifier.test.ts`, `test/data.test.ts`, `test/mldsa.test.ts`, `test/judge.test.ts`.

**Interfaces (produces):**

```ts
// hex.ts
export function toHex(b: Uint8Array): string;
export function fromHex(s: string): Uint8Array;            // throws on odd length or a non-hex digit
// data.ts
export type Data =
  | { constr: number; fields: Data[] } | { map: [Data, Data][] }
  | { list: Data[] } | { int: bigint } | { bytes: Uint8Array };
export const C: (tag: number, ...fields: Data[]) => Data;
export const B: (b: Uint8Array) => Data;
export const I: (n: bigint | number) => Data;
export const L: (...xs: Data[]) => Data;
export const M: (...entries: [Data, Data][]) => Data;
export function serialiseData(d: Data): Uint8Array;        // byte-identical to the Plutus builtin
export function decodeData(cbor: Uint8Array): Data;
export function dataEquals(a: Data, b: Data): boolean;
// mldsa.ts
export const PK_BYTES = 1312, SIG_BYTES = 2420;
export function keygen(seed: Uint8Array): { pk: Uint8Array; sk: Uint8Array };   // 32-byte seed
export function sign(sk: Uint8Array, msg: Uint8Array, rnd?: Uint8Array): Uint8Array; // pure mode, empty context; rnd omitted = fresh randomness
export function verify(pk: Uint8Array, msg: Uint8Array, sig: Uint8Array): boolean;
export function blake2b256(b: Uint8Array): Uint8Array;
export function blake2b224(b: Uint8Array): Uint8Array;
// judge.ts
export const REPO_ROOT: string; export const O_ROOT: string; export const VERIFIER_HEX: string; // absolute paths
export type Units = { mem: number; cpu: number };
export type Outcome = 'true' | 'false' | 'unit' | 'error' | 'other';
export type CaseResult = { id: string; outcome: Outcome; units: Units; raw: unknown };
export function judgeBin(name: 'uplc-judge' | 'wrapper-cases'): string;   // throws naming challenges/plutus-ml-dsa-44/setup.sh
export function check(flatHexFile: string): { ok: boolean; scriptBytes: number; detail: string };
export function importUplc(uplcTextFile: string, outHexFile: string): { scriptBytes: number };
export function evalCases(flatHexFile: string, cases: { id: string; args: Data[] }[], opts?: { wrapperHexFile?: string }): CaseResult[];
export function wrapperCases(seed: number): { id: string; args: Data[] }[];
```

- [ ] **Step 1: Verifier.** `verifier/check.sh` copies `challenges/plutus-ml-dsa-44/baseline` to a temporary directory, applies `submissions/maxalexweber1-try13-20261213.patch` with `git apply`, and compares the resulting `program.flat.hex` (hex digits only) with `verifier/program.flat.hex`; exit 0 only if equal. `PROVENANCE.md` gives the submission id, pull request 122, patch sha `1bb9a00a0e4733d7fd07135e664b2afd82437571`, the base `colll78-v7-20261212`, the authors, the licence and the sha256 above. Test `verifier.test.ts`: `check.sh` exits 0; the file's digits hash to the sha256 above; it is 8,931 bytes.
- [ ] **Step 2: `judge.ts`.** Learn the JSON shapes by running the binaries (`uplc-judge eval --program … --cases …` takes `{"cases":[{"id","args":[{"cbor":"<hex>"}]}]}`). Tests: `evalCases(VERIFIER_HEX, wrapperCases(1), {wrapperHexFile: judge wrapper})` gives four `unit` results with `units` `{cpu: 9008086269, mem: 15897460}` for `w0`; `judgeBin` pointed (by an env override `PQ_DEMO_JUDGE_BIN`) at an empty directory throws a message containing `setup.sh`.
- [ ] **Step 3: `data.ts`.** Ground truth is the builtin itself: a two-argument UPLC program `λd. λe. equalsByteString (serialiseData d) (unBData e)` built with `importUplc`, run with `evalCases` on `[d, B(serialiseData(d))]`, must return `true`. Test values: integers 0, 23, 24, −1, 2^64, −2^64 − 1, 2^600; bytes of length 0, 64, 65, 1,312 and 2,420; the empty list, a nested list, an empty and a two-entry map; constructors with tags 0, 6, 7, 127 and 128; a constructor with no fields. Also `dataEquals(decodeData(serialiseData(d)), d)` for each.
- [ ] **Step 4: `mldsa.ts`.** Tests: every vector in `challenges/plutus-ml-dsa-44/vectors/official.json` verifies as its file says (read `vectors/SOURCE.md` for the shape); a signature made here from seed `0x00…01` over a 32-byte message evaluates `true` in the record (`evalCases(VERIFIER_HEX, [{id, args: [B(pk), B(msg), B(sig)]}])`) and `false` with one bit of the signature flipped; `sign` with the same `rnd` is deterministic and without it differs between calls.
- [ ] **Step 5:** `npx tsc -p . --noEmit` clean, all tests pass, commit.

### Task 2: Transaction model, script context and script hashing

**Files:** create `O/src/ctx.ts`, `O/src/script.ts`, `O/test/ctx.test.ts`, `O/test/script.test.ts`.

**Interfaces (consumes Task 1; produces):**

```ts
// script.ts
export type Built = { name: string; flatHex: string; hash: Uint8Array; bytes: number };
export function scriptHash(flatHex: string): Uint8Array;      // blake2b_224(0x03 ‖ cbor_bytes(flat)), 28 bytes
export function textEnvelope(flatHex: string): { type: 'PlutusScriptV3'; description: string; cborHex: string }; // cbor_bytes(cbor_bytes(flat))
export function built(name: string, flatHex: string): Built;
// ctx.ts
export type OutRef = { txId: Uint8Array; index: number };
export type Credential = { kind: 'key' | 'script'; hash: Uint8Array };
export type Address = { payment: Credential; stake?: Credential };
export type Asset = { policy: Uint8Array; name: Uint8Array; qty: bigint };
export type Value = { lovelace: bigint; assets: Asset[] };
export type TxOut = { address: Address; value: Value; datum?: Data; refScript?: Uint8Array }; // datum is inline; refScript is a script hash
export type TxIn = { ref: OutRef; resolved: TxOut };
export type Purpose =
  | { kind: 'spend'; ref: OutRef } | { kind: 'mint'; policy: Uint8Array }
  | { kind: 'reward'; cred: Credential } | { kind: 'cert'; index: number };
export type Cert = { kind: 'regStake'; cred: Credential; deposit?: bigint };
export type TxModel = {
  inputs: TxIn[]; refInputs: TxIn[]; outputs: TxOut[]; fee: bigint;
  mint: Asset[]; certs: Cert[]; withdrawals: { cred: Credential; amount: bigint }[];
  validFromMs?: number; validToMs?: number; signatories: Uint8Array[];
  redeemers: { purpose: Purpose; data: Data }[]; txId: Uint8Array;
};
export function outRefData(r: OutRef): Data;
export function txOutData(o: TxOut): Data;
export function txInfoFields(tx: TxModel): Data[];            // the 16 Plutus V3 TxInfo fields, in order
export function scriptContext(tx: TxModel, purpose: Purpose): Data;  // Constr 0 [txInfo, redeemer, scriptInfo]
export function vaultMessage(ownRef: OutRef, outputs: TxOut[]): Uint8Array;   // blake2b_256(serialiseData(List [ownRef, List outputs]))
export function accountMessage(tx: TxModel): Uint8Array;      // blake2b_256(serialiseData(List of fields 0–8 then 12–15))
export function accountRedeemer(pk: Uint8Array, sig: Uint8Array): Data;       // List [B pk, B sig]
export function rewardingPurposeData(scriptHash: Uint8Array): Data;           // Constr 2 [Constr 1 [B hash]]
```

The encodings are Plutus V3's (`plutus-ledger-api` V3): `TxOutRef` is `Constr 0 [B txId, I index]`; the fee is an integer of lovelace; an output's value always carries the ada entry first; the mint field carries no ada entry; inputs and reference inputs are sorted by `(txId, index)`; policies and token names ascend bytewise; the redeemers map is ordered spend, mint, cert, reward, then by position; `data` is the empty map when every datum is inline; votes an empty map, proposals an empty list, both treasury fields `Nothing`. `scriptContext` for a spend puts the input's inline datum in `scriptInfo` as `Just`. The ledger is the final judge of these: Task 5 compares local evaluation with Ogmios on every transaction.

- [ ] **Step 1: `script.ts`.** Tests: `scriptHash` of the judge's `wrapper.flat.hex` equals `cardano-cli hash script --script-file` on its `textEnvelope` written to a temporary file; the same for the verifier.
- [ ] **Step 2: failing tests for `ctx.ts`.** (a) For each of `wrapperCases(1)`: take `ownRef`, the outputs list, the datum `pk` and the redeemer `sig` out of the judge's mock context as Data; the message recomputed from that Data verifies under `mldsa.verify`. (b) A hand-built `TxModel` with one script input, one key input, two outputs (one with a token), a mint, a zero withdrawal and a validity upper bound: `txInfoFields` has 16 entries; `scriptContext(tx, {kind:'spend',…})` run through a UPLC probe (`importUplc`) that returns `equalsData` of a chosen field against an expected constant is `true` for: the fee field, the `scriptInfo` tag, the datum, and the redeemer. (c) `accountMessage` changes when any of fee, an output's lovelace, an input's index, the mint quantity or `validToMs` changes, and does not change when only a redeemer's data or `txId` changes. (d) Inputs given unsorted come out sorted.
- [ ] **Step 3: implement, tests pass, `tsc` clean, commit.**

### Task 3: The contracts

**Files:** create `O/contracts/vault.uplc`, `account-verify.uplc`, `account-spend.uplc`, `pq-mint.uplc`, `always-true.uplc`, `contracts/build.ts`, `contracts/build/{vault,account-verify,account-spend,always-true}.flat.hex`, `contracts/build/scripts.json`, `O/src/compose.ts`, `O/test/contracts.test.ts`.

**Interfaces (consumes Tasks 1–2; produces):**

```ts
// compose.ts
export function applyToVerifier(wrapperUplcFile: string, outHexFile: string): void;
//   writes (program 1.1.0 [ <wrapper term> <verifier term> ]); the verifier's text comes from
//   `aiken uplc decode --hex`, and re-importing that text alone must reproduce VERIFIER_HEX exactly, or it throws
export function withConstants(uplcTemplateFile: string, consts: Record<string, Uint8Array>): string; // replaces #{{NAME}} with hex
export function builtScripts(): { vault: Built; accountVerify: Built; accountSpend: Built; alwaysTrue: Built }; // reads contracts/build
export function buildMint(keyHash: Uint8Array): Built;       // pq-mint for one 32-byte ML-DSA key hash, built in a temp dir
```

`node contracts/build.ts` rebuilds `contracts/build/` and `scripts.json` (`{name, hash, bytes}` each); it is deterministic, and a test fails if the committed files differ from a fresh build.

**What each contract does** (each is `λctx`, returns unit or fails; every unlisted case fails):

- `vault`: the text of `challenges/plutus-ml-dsa-44/judge/wrapper/wrapper.uplc` unchanged, applied to the verifier.
- `account-verify` (`λf. λctx`, applied to the verifier): `scriptInfo` tag 2 (rewarding): the redeemer is a list of exactly two items `[pkD, sigD]`; `msg = blake2b_256(serialiseData(listData(fields 0–8 ++ fields 12–15 of txInfo)))`; unit iff `f pkD (bData msg) sigD` is `True`. `scriptInfo` tag 3 (certifying): unit iff the certificate's constructor tag is 0 (stake registration). Any other tag fails.
- `account-spend` (constant `VERIFY_HASH`, 28 bytes): `scriptInfo` tag 1 with a datum `B kh`; in `txInfo` field 9 (redeemers) there is an entry whose key equals `Constr 2 [Constr 1 [B VERIFY_HASH]]`; its value is a list whose head is `B pk`; unit iff `blake2b_256(pk) = kh`.
- `pq-mint` (constants `VERIFY_HASH`, `KEY_HASH` of 32 bytes): `scriptInfo` tag 0; the same lookup; unit iff `blake2b_256(pk) = KEY_HASH`.
- `always-true`: `(program 1.1.0 (lam ctx (con unit ())))`, for the smoke test.

- [ ] **Step 1: compose and vault.** Tests: `vault.flat.hex` passes `check`; `evalCases(vault, wrapperCases(1))` equals, case for case in outcome and units, `evalCases(VERIFIER_HEX, wrapperCases(1), {wrapperHexFile})`; `applyToVerifier` throws if the verifier file is altered by one digit (use a temporary copy via an override argument or env).
- [ ] **Step 2: failing tests for the account**, on a `TxModel` built with `ctx.ts`: three inputs at `account-spend` with datum `B blake2b256(pk)`, one key input, two outputs, a zero withdrawal from `account-verify`, redeemer `accountRedeemer(pk, sig)` with `sig` over `accountMessage(tx)`.
  - `account-verify` (reward purpose) is `unit`. It is `error` when: one signature bit is flipped; the signature is another key's over the same message; an output's lovelace changes after signing; the fee changes after signing; the redeemer has three items; the redeemer is `B sig` alone; the purpose is spend, mint or a made-up tag 4.
  - Certifying with a certificate of tag 0 is `unit`; of tag 1 or 2, `error`.
  - `account-spend` is `unit` for each of the three inputs. It is `error` when: there is no rewarding redeemer; the rewarding entry is for another script hash; the datum is another key's hash; the datum is `I 1`; there is no datum; the purpose is mint.
  - `pq-mint` built for the key is `unit` in a transaction that mints one token and carries the withdrawal; `error` when built for another key hash, and when there is no rewarding redeemer.
  - **Budget:** the sum of units of `account-verify` + three `account-spend` + `pq-mint` in one transaction is within 16,500,000 memory and 10,000,000,000 steps; the test prints the sum and what is left. If it does not fit, stop and report the numbers rather than weakening a contract.
- [ ] **Step 3: write the UPLC, build, tests pass.** Keep the wrappers lean: every builtin call costs memory and about 540,000 is all there is.
- [ ] **Step 4:** every built contract passes `check`; `scripts.json` written; committed build equals a fresh build; `tsc` clean; commit.

### Task 4: Chain access and transaction building

**Files:** create `O/src/koios.ts`, `cli.ts`, `wallet.ts`, `tx.ts`, `O/test/koios.test.ts`, `tx.test.ts`, `wallet.test.ts`.

**Interfaces (consumes Tasks 1–2; produces):**

```ts
// koios.ts — base https://preview.koios.rest/api/v1, override PQ_DEMO_KOIOS; fetch is injectable for tests
export type Utxo = { ref: OutRef; out: TxOut; address: string /* bech32 */ };
export function tip(): Promise<{ slot: number; epoch: number; height: number }>;
export function utxosAt(address: string): Promise<Utxo[]>;
export function paramsFile(): Promise<string>;                // /cli_protocol_params saved to a temp file, cached per run
export type Evaluated = { purpose: 'spend' | 'mint' | 'withdraw' | 'publish'; index: number; units: Units };
export function evaluate(txCborHex: string): Promise<{ ok: true; scripts: Evaluated[] } | { ok: false; error: string }>; // Ogmios evaluateTransaction through /ogmios
export function submit(txCborHex: string): Promise<string>;   // returns the transaction hash
export function txOnChain(hash: string): Promise<null | { slot: number; fee: bigint; bytes: number; declared: Evaluated[] }>;
export function awaitTx(hash: string, timeoutMs?: number): Promise<{ slot: number; fee: bigint; bytes: number; declared: Evaluated[] }>; // default 300,000
export function awaitUtxo(address: string, ref: OutRef, timeoutMs?: number): Promise<Utxo>;
// cli.ts
export function cli(args: string[], opts?: { input?: string }): string;      // runs cardano-cli, throws with stderr
export function requireTools(): void;                          // cardano-cli 11.x, aiken, judge binaries; throws naming what is missing and the fix
// wallet.ts
export function keysDir(): string;
export function operator(): { address: string; keyHash: Uint8Array; skeyFile: string; vkeyFile: string };
export function mldsaKey(): { pk: Uint8Array; sk: Uint8Array; keyHash: Uint8Array };  // blake2b_256(pk); creates mldsa.seed (mode 0600) on first use
export function scriptAddress(payment: Uint8Array, stake?: Uint8Array): string;       // bech32, preview
// tx.ts
export type ScriptUse = { script: Built; ref?: Utxo };         // ref: the UTxO holding it as a reference script; absent = carried in the witness set
export type Plan = {
  inputs: { utxo: Utxo; script?: { use: ScriptUse; redeemer: Data; units: Units } }[];
  outputs: (TxOut & { refScriptFlatHex?: string })[];         // an output may publish a reference script
  fee: bigint;
  collateral?: Utxo;                                           // required when any script runs
  mint?: { use: ScriptUse; assets: { name: Uint8Array; qty: bigint }[]; redeemer: Data; units: Units };
  withdrawal?: { use: ScriptUse; redeemer: Data; units: Units };  // zero ada from the script's reward account
  certs?: { kind: 'regStake'; use: ScriptUse; redeemer: Data; units: Units }[];
  validToSlot?: number;
};
export function toModel(plan: Plan, txId?: Uint8Array): TxModel;   // reference inputs are the ScriptUse refs
export function buildUnsigned(plan: Plan): Promise<{ cborHex: string; txId: Uint8Array; bytes: number }>; // cardano-cli … transaction build-raw
export function signWithOperator(cborHex: string): string;
export function minFee(plan: Plan): Promise<bigint>;           // cardano-cli calculate-min-fee: size, declared units and reference-script bytes
export function minLovelace(out: TxOut & { refScriptFlatHex?: string }): Promise<bigint>;
export const PREVIEW_MAGIC = 2;
export function slotToMs(slot: number): number;                // preview: (1666656000 + slot) × 1000
```

Find the exact `cardano-cli` 11 flags from its `--help` (reference-script spending, withdrawal and mint variants; inline datums; `--tx-in-collateral`). `tx.test.ts` and `wallet.test.ts` point `PQ_DEMO_KEYS` at a temporary directory with a throwaway key generated in the test; they never touch the real keys directory.

- [ ] **Step 1: `koios.ts`** with an injected `fetch`. Tests with canned responses: `utxosAt` maps lovelace, assets, inline datum and reference-script hash into `Utxo`; `awaitUtxo` polls until the output appears and rejects with a message naming the address after the timeout (**Review Focus 2**); `evaluate` maps an Ogmios failure to `{ok:false}`; a response for a mainnet tip is refused. One live read-only test (skipped when `PQ_DEMO_OFFLINE=1`): `tip()` returns a slot above 130,000,000 and `paramsFile()` has `protocolVersion.major` 11.
- [ ] **Step 2: `cli.ts`, `wallet.ts`.** Tests: `requireTools` with a fake `PATH` throws naming `cardano-cli` (**Review Focus 4**); `mldsaKey()` creates the seed file with mode 0600 and returns the same key on the second call; `operator()` throws when the address does not start with `addr_test`.
- [ ] **Step 3: `tx.ts`.** Tests (offline, with fabricated `Utxo`s and a saved copy of the protocol parameters in `test/fixtures/`): a plain payment builds, and `cardano-cli debug transaction view` (or `transaction view`) of it shows the same inputs, outputs and fee as the `Plan`; a plan with a script input from a reference script, a zero withdrawal and a mint builds, its body lists the reference input, the collateral and three redeemers with the declared units; `toModel(plan)` has the inputs sorted and the reference inputs taken from the `ScriptUse`s; `minFee` rises by `15 × bytes` when a reference script of that size is added; `buildUnsigned` rejects a plan with a script and no collateral.
- [ ] **Step 4:** `tsc` clean, tests pass, commit.

### Task 5: Settling a transaction, the steps, the results file

**Files:** create `O/src/settle.ts`, `results.ts`, `steps/setup.ts`, `steps/smoke.ts`, `steps/publish.ts`, `steps/vault.ts`, `steps/account.ts`, `steps/mint.ts`, `O/demo.ts`, `O/test/settle.test.ts`, `results.test.ts`, `steps.test.ts`.

**Interfaces (consumes Tasks 1–4; produces):**

```ts
// settle.ts
export type Draft = (fee: bigint, units: Units[]) => Promise<Plan>;   // builds the plan and signs its ML-DSA message for that fee and those declared units
export type Settled = { plan: Plan; cborHex: string; txId: string; bytes: number; fee: bigint;
  scripts: { name: string; purpose: string; declared: Units; local: Units; ogmios: Units }[]; resigns: number; marginBips: number };
export function settle(draft: Draft, opts?: { marginBips?: number; maxResigns?: number; deps?: Deps }): Promise<Settled>;
export function localUnits(plan: Plan): { name: string; purpose: string; outcome: Outcome; units: Units }[]; // each script on scriptContext(toModel(plan), purpose)
// results.ts
export type StepRecord = { step: string; txHash: string; status: 'pending' | 'confirmed'; slot?: number; fee: string; bytes: number;
  scripts: Settled['scripts']; resigns: number; marginBips: number; explorer: string; note?: string };
export type Refusal = { contract: string; case: string; local: Outcome; ogmios: string };
export function load(): Results; export function recordPending(r: StepRecord): void; export function confirm(txHash: string, slot: number, declared: Evaluated[], fee: bigint): void;
export function recordRefusal(r: Refusal): void;
```

**`settle`** (defaults: `marginBips` 50, `maxResigns` 20):
1. Draft with a 2,000,000 fee and each script's units at the limits split evenly; `localUnits` must show every script succeeding.
2. Declared units: the tiny scripts' local units exactly; a script that contains the verifier gets its local units plus the margin, rounded up. If the total exceeds the transaction limits, fail with the numbers. Fee = `minFee` of the plan with those units.
3. Draft again with that fee and those units (the signature changes because the message does). If local units exceed the declared ones, draft again (fresh randomness) up to `maxResigns` times, counting; then throw (**Review Focus 3**).
4. Sign with the operator key, `koios.evaluate`: it must succeed, and Ogmios's units must equal the local units for every script, or throw an error that prints both (this is the check that the off-chain context equals the ledger's).
5. Return; the caller submits.

**Steps** (`node demo.ts <step> [--dry-run]`; `all` runs them in order; `status` prints the results file against the chain). Every step: `requireTools()`, refuse a non-preview tip, read state from `results/preview.json`, skip what is confirmed, `recordPending` **before** `submit`, then `awaitTx` and `confirm`; a `pending` record found at start is looked up on chain and either confirmed or, if absent after its validity has passed, cleared (**Review Focus 1**). `--dry-run` does everything up to and including evaluation and never submits.

- `setup`: split the operator's funds into a 10 tADA collateral output and working outputs.
- `smoke`: with `always-true`: register its stake credential, then one transaction with a zero withdrawal. Proves the withdrawal path and the tooling before the large scripts.
- `publish`: reference-script outputs for `vault` and `account-verify` (one transaction each) and `account-spend`; register `account-verify`'s stake credential.
- `vault`: lock 10 tADA twice with datum `B pk`; refusals on the first (evaluate only, never submitted): flipped signature bit, another key's signature, an output changed after signing, the first output's signature used on the second; then spend both, each with its own signature.
- `account`: pay three 5 tADA outputs to `account-spend` with datum `B keyHash`; refusals: flipped bit, another key (datum mismatch), an output changed after signing, no withdrawal in the transaction; then spend all three in one transaction with one signature.
- `mint`: refusal: a policy built for another key hash; then mint one token named `ML-DSA-44` under `buildMint(keyHash)` with one signature.

A refusal is recorded only if both the local evaluation and Ogmios refuse; if either accepts, the step stops.

- [ ] **Step 1: `settle`** with injected `deps` (`minFee`, `localUnits`, `evaluate`, `sign`). Tests: a draft whose local units come back under the declared ones settles with `resigns` 0 and declared = local + 50 bips for the verifier script and exactly local for a tiny one; a draft that is over on the first two tries and under on the third settles with `resigns` 2; always over throws after 20 mentioning "re-sign"; Ogmios units differing from local by one throws an error containing both numbers; a total over 16,500,000 memory throws before any evaluation call.
- [ ] **Step 2: `results.ts`.** Tests (temporary file via `PQ_DEMO_RESULTS`): `recordPending` then `confirm` round-trips; amounts are strings; a serialised file never contains the hex of the ML-DSA seed or secret key or the words `skey`/`seed` as keys (write a record, then search the text).
- [ ] **Step 3: the steps and `demo.ts`.** Tests with every chain call injected: a step whose record is `confirmed` submits nothing; a `pending` record found on chain is confirmed without a new submission; `--dry-run` never calls `submit`; a refusal case that the evaluator accepts stops the step with an error.
- [ ] **Step 4:** `node demo.ts status` and `node demo.ts setup --dry-run` run against live preview without submitting (the operator address and its UTxOs are public; the dry run needs no signing key). `tsc` clean, tests pass, commit.

### Task 6: Headroom study

**Files:** create `O/src/headroom.ts`, `O/test/headroom.test.ts`; writes `O/results/headroom.json`.

**Interface:** `node src/headroom.ts --n 1000 [--jobs N]` → `results/headroom.json`: `{ n, limits: {mem, cpu}, vault: Shape, account: Shape }` with `Shape = { mem: Stats; cpu: Stats; overLimit: number; worst: {key: number; mem: number; cpu: number}; samples: [mem, cpu][] }` and `Stats = { min, median, p99, max }`.

- Sample `i` uses the key from seed `sha256("headroom-key" ‖ i)`, a random-looking but fixed 32-byte `rnd` from `sha256("headroom-rnd" ‖ i)`, so the file is reproducible.
- `vault`: one vault input, one output, context from `scriptContext`, signature over `vaultMessage`. `account`: the demo's shape (three account inputs, one key input, two outputs, zero withdrawal), `account-verify` under the reward purpose plus the three `account-spend` runs, summed.
- Runs evaluations in parallel child processes (default: the machine's cores minus two).

- [ ] **Step 1:** test with `--n 4` into a temporary file: both shapes have four samples, every outcome was `unit`, `Stats` are ordered `min ≤ median ≤ p99 ≤ max`, and a second run gives the identical file.
- [ ] **Step 2:** implement; run `--n 1000`; commit the code and `results/headroom.json`.

### Task 7: The write-up (after the chain run)

**Files:** create `outcomes/README.md`, `O/README.md`, `O/src/report.ts`, `O/test/report.test.ts`.

- `report.ts` regenerates the tables in `O/README.md` between `<!-- results:begin -->` / `<!-- results:end -->` markers from `results/preview.json` and `results/headroom.json`: one row per step (explorer link, fee in ada, bytes, per script the judge's or local prediction, Ogmios's units and the declared units, re-signs), the refusals, the script hashes and sizes, and the headroom summary. Test: a fixture results file renders the expected table; a second run changes nothing; a step with status `pending` fails the render.
- `O/README.md` tells the story for someone new: what ML-DSA-44 is and why it matters, what the challenge did (114 ₳ to about 1.78 ₳), what runs on preview and where to look, the three kinds of number and why they differ, what the demo could not do (Ed25519 collateral, no signing of the transaction id), how to replay it, what each contract checks and does not, the warning that nothing here is audited or for real funds, and credit to maxalexweber1 and colll78 with links to pull requests 122 and 116.
- `outcomes/README.md`: one short page saying what the directory is for.
- [ ] `scripts/test/lint.sh` and `scripts/test/docs.test.sh` still pass; commit.

---

## After the tasks

The main session reviews the whole branch, runs every test, opens one pull request to `main`, and leaves the merge to Ryan.
