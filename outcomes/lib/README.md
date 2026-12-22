# outcomes/lib

The code the entries under [`outcomes/`](../) share: the transaction
model and script context, building and settling transactions with
`cardano-cli`, chain access through Koios, the challenge judge's binaries,
keys and addresses, the results file, the steps' common machinery, the steps
of an entry whose verifier returns a bool, and the arithmetic and tables of a
report. An entry keeps only what is its own: its signer, its contracts, its
own steps, its report and its README.

`outcomes/` is one npm package. From `outcomes/`: `npm ci --ignore-scripts`
installs it, `npm test` runs every `*/test/*.test.ts` (this library's
and each entry's), `npm run typecheck` checks all of it. The library's
tests use the `plutus-ml-dsa-44` entry (its record, judge and built
contracts) as their fixture: see [`test/entry.ts`](test/entry.ts).

## The entry description

Every path that differs between entries comes from one `Entry`, which the
entry registers once with `useEntry` (in [`src/entry.ts`](src/entry.ts)).
Nothing in the library reads it at import time, so an entry's programs and
tests only need to import the entry's own `src/entry.ts` before calling
anything.

| Field | For plutus-ml-dsa-44 | Used for |
| --- | --- | --- |
| `slug` | `plutus-ml-dsa-44` | messages; a second, different entry in one process is refused |
| `root` | the entry's directory | `results/preview.json`, `contracts/build/` |
| `challenge` | `challenges/plutus-ml-dsa-44` | `judge/bin/` (the judge binaries), `judge/wrapper/` (the vault) |
| `verifierHex` | `<root>/verifier/program.flat.hex` | the record, applied to each wrapper |
| `verifierSha256` | sha256 of its hex digits | a different verifier is refused when contracts are built |
| `keyFile` | `mldsa.seed` | the post-quantum key's seed in the keys directory |
| `keyField` | `mldsa` | the field of the results file that holds the key's public half (in memory: `Results.key`) |
| `scheme` | `ML-DSA` | messages, such as the refusal of another run's results file |

## Environment variables

| Variable | Default | What it changes |
| --- | --- | --- |
| `PQ_DEMO_KEYS` | `~/.config/improve-blue/preview-demo` | the keys directory: `operator.addr`, `operator.vkey`, `operator.skey` and the entry's seed. Point it at a throwaway directory for tests and trial runs: [`test/keys.ts`](test/keys.ts) `throwawayKeys(dir)` writes a new preview operator key there with `cardano-cli`, and the entry's seed is made there on first use; the real directory is then not read at all. |
| `PQ_DEMO_RESULTS` | `<root>/results/preview.json` | the results file. A file that records another operator or key is refused, so a run with other keys needs its own. |
| `PQ_DEMO_JUDGE_BIN` | `<challenge>/judge/bin` | where `uplc-judge` and `wrapper-cases` are |
| `PQ_DEMO_KOIOS` | `https://preview.koios.rest/api/v1` | the Koios base URL |
| `PQ_DEMO_OFFLINE` | unset | `1` skips the one test that calls Koios |

## Modules (`src/`)

| Module | Exports |
| --- | --- |
| `entry.ts` | `Entry`, `useEntry`, `entry`, `challengePath`, `REPO_ROOT`, `LIB_ROOT` |
| `hex.ts` | `toHex`, `fromHex` |
| `hash.ts` | `blake2b256`, `blake2b224` |
| `data.ts` | Plutus `Data` and its builders `C`, `B`, `I`, `L`, `M`; `serialiseData`, `decodeData`, `dataEquals` |
| `ctx.ts` | the transaction model (`TxModel`, `TxIn`, `TxOut`, `Address`, `Credential`, `Value`, `Asset`, `OutRef`, `Purpose`, `Cert`), the V3 `scriptContext` and `txInfoFields`, `outRefData`, `txOutData`, `rewardingPurposeData`, and the bool-verifier messages `vaultMessage`, `accountMessage`, `accountRedeemer` |
| `script.ts` | `Built` (name, flat hex, hash, bytes), `built`, `scriptHash`, `textEnvelope` |
| `judge.ts` | `judgeBin`, `check`, `importUplc`, `evalCases` (an integer result is in `CaseResult.int`), `wrapperCases`; `Units`, `Outcome`, `CaseResult` |
| `compose.ts` | `applyToVerifier`, `withConstants`, `importText`, `buildContracts` (vault, account-verify, account-spend, and always-true if asked), `builtScript`, `builtScripts`, `buildMint`, `buildDir`, `wrapperUplc`, `contract`, `CONTRACTS_DIR`, `readBuilt`, `writeScriptsJson`, `hexDigits`, `writeText`, `inTempDir` |
| `cli.ts` | `cli` (runs `cardano-cli`), `requireTools` |
| `koios.ts` | `KoiosError`, `tip`, `utxosAt`, `isRegistered`, `paramsFile`, `evaluate` (Ogmios), `submit`, `txOnChain`, `awaitTx`, `awaitUtxo`, `useFetch` (a fake fetch for tests); `Utxo`, `Evaluated`, `OnChain`, `PREVIEW_SYSTEM_START` |
| `tx.ts` | `Plan`, `PlanOutput`, `ScriptUse`; `toModel`, `buildUnsigned`, `minFee`, `minLovelace`, `signWithOperator`, `slotToMs`, `PREVIEW_MAGIC`, `STAKE_DEPOSIT` |
| `settle.ts` | `settle` (fee, units, re-signs, local units against Ogmios), `planScripts`, `withUnits`, `localUnits`; `Draft`, `Settled`, `ScriptRun`, `LocalRun`, `Deps`, `PlanScript`, `TX_LIMITS`, `MAX_TX_BYTES`, `KEY_WITNESS_BYTES` |
| `wallet.ts` | `keysDir`, `operator`, `pqSeed`, `addressToBech32`, `addressFromBech32`, `scriptAddress`, `rewardAddress` |
| `results.ts` | `load`, `resultsFile`, `parseResults`, `renderResultsFile`, `checkHeader`, `setHeader`, `recordPending`, `confirm`, `clearPending`, `recordRefusal`, `explorerLink`; `Results`, `PqKey`, `StepRecord`, `Refusal`, `ScriptEntry`, `JudgeVault` |
| `steps/common.ts` | `Env`, `Chain`, `Stop`, `begin`, `runTx`, `submitAndConfirm` (sign, record, submit, await, confirm: `runTx` ends with it), `Submission`, `refuse`, `isRefused`, `isConfirmed`, `payTo`, `change`, `fundingInput`, `findCollateral`, `requireCollateral`, `findRef`, `refText`, `scriptEntry`, `VALIDITY_SLOTS`, `COLLATERAL_LOVELACE`, `ZERO_UNITS` |
| `steps/bool.ts` | what the steps below share, for an entry whose verifier is `λpk. λmsg. λsig. bool`: `BoolEnv` (with the entry's `Scheme`: `sign`, `otherKey`, `tokenName`), `KeyPair`, `refreshHeader`, `pkDatum`, `keyHashDatum` |
| `steps/setup.ts` | `setup`: the operator's collateral |
| `steps/publish.ts` | `publish`: the stake credential of account-verify and the reference scripts |
| `steps/vault.ts` | `vault`, and `vaultSpendPlan`, `vaultSig`, `VaultSetting`, `LOCK_LOVELACE` |
| `steps/account.ts` | `account`, and `accountSpendPlan`, `signAccount`, `AccountSetting`, `ACCOUNT_LOVELACE` |
| `steps/mint.ts` | `mint`, and `mintDraft`, `MintSetting` |
| `steps/status.ts` | `status`: the results file set beside the chain |
| `demo.ts` | `runDemo` (the command line of `demo.ts`), `baseEnv`, `koiosChain`, `judgeVault`, `dryRunRefusal` |
| `compare.ts` | the section of [`outcomes/README.md`](../README.md) that sets the entries' first vault spends side by side (`node lib/src/compare.ts [--check]`): `COMPARED`, `CompareRow`, `loadRow`, `loadRows` (each entry described by a child process that imports its `src/entry.ts` and scheme module, so this process registers no entry), `sigDataBytes`, `renderCompare`, `replaceCompare`, `compareMain`, `COMPARE_BEGIN`, `COMPARE_END` |
| `report.ts` | `sizeFee`, `feeParts`, `execFee`, `FEE_PER_BYTE`, `FEE_FIXED`; `int`, `tada`, `tadaOf`, `pct`, `short`, `txLink`, `addressLink`, `table`, `ogmiosBrief`; `BEGIN`, `END`, `replaceBlock`, `writeOrCheck`, `reencodedNote` |

`contracts/` holds the UPLC sources shared by entries whose verifier is
`λpk. λmsg. λsig. bool`: `account-verify.uplc`, `account-spend.uplc`,
`pq-mint.uplc` and `always-true.uplc`. `buildContracts` applies them, and
the challenge's own wrapper, to the entry's record.

## What a new entry provides

```text
outcomes/<slug>/
  src/entry.ts        useEntry({ slug, root, challenge, verifierHex,
                        verifierSha256, keyFile, keyField, scheme })
  src/<scheme>.ts     keygen, sign, verify; the key from pqSeed()
  verifier/           program.flat.hex, PROVENANCE.md, check.sh
  contracts/build.ts  import '../src/entry.ts';
                      buildContracts(buildDir()) or its own build
  contracts/build/    the built scripts and scripts.json
  src/steps/common.ts its Env: the library's Env & { pq: { pk, keyHash,
                        and its signing half }, scripts, ... }; its begin,
                        which passes the refreshHeader that calls setHeader
                        with { operator, key: { pk, keyHash }, scripts }
  src/steps/*.ts      the steps the library does not have (for a bool
                        verifier, steps/{setup,publish,vault,account,
                        mint,status}.ts there take a BoolEnv): one
                        function (env) => Promise<void> per step, each
                        begin, then runTx per transaction and refuse per
                        refusal case
  demo.ts             import './src/entry.ts'; runDemo(argv, steps,
                        status, (submitting) => ({ ...baseEnv(submitting,
                        pq), pq, scripts, ... }))
  src/report.ts       its tables from results/*.json, with the helpers of
                        report.ts; writeOrCheck(readme, block, args)
  results/            preview.json (written by the steps), headroom.json
  test/               its tests; each imports ../src/entry.ts first
  README.md           with one <!-- results:begin --> … end block
```

Then add the entry to the table in [`outcomes/README.md`](../README.md).
`tsconfig.json` and `npm test` pick up its files by their place.
