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

Every path that differs between entries comes from one `Entry` (its type is
in [`src/entry.ts`](src/entry.ts)), which the entry's own `src/entry.ts`
exports as `ENTRY`. A function that needs it takes it as its first argument;
the steps find it in their environment, as `env.entry`. `parseResults`
takes it last, and so does `buildMint`; `renderResultsFile` takes only the
`keyField`. A function that needs only the network takes `entry.network` as
its first argument.

| Field | For plutus-ml-dsa-44 | Used for |
| --- | --- | --- |
| `slug` | `plutus-ml-dsa-44` | messages |
| `root` | the entry's directory | `results/`, `contracts/build/` |
| `network` | `PREPROD` | the test network it runs on (see "The network") |
| `challenge` | `challenges/plutus-ml-dsa-44` | `judge/bin/` (the judge binaries), `judge/wrapper/` (the vault) |
| `verifierHex` | `<root>/verifier/program.flat.hex` | the record, applied to each wrapper |
| `verifierSha256` | sha256 of its hex digits | a different verifier is refused when contracts are built |
| `keyFile` | `mldsa.seed` | the post-quantum key's seed in the keys directory |
| `keyField` | `mldsa` | the field of the results file that holds the key's public half (in memory: `Results.key`) |
| `scheme` | `ML-DSA` | messages, such as the refusal of another run's results file |

## The network

An entry runs on one test network, named in its code: `PREVIEW` or
`PREPROD` of [`src/network.ts`](src/network.ts). `plutus-ml-dsa-44` is on
preprod, `aiken-lms` and `plutus-slh-dsa` are on preview. The network gives
the magic of a signature, the time of a slot (which a script context holds,
and an account's signature covers), the Koios that is asked, the explorer in
the links, and the name of the results file, `results/<name>.json`.

A run cannot go to the other network by mistake. Every step first asks Koios
for its tip and stops if the tip's time and slot are not those of the entry's
network, whatever `PQ_DEMO_KOIOS` says. A results file names its network and
magic, and one of the other network is refused. Addresses do not tell the two
apart: the same key has the same address on both.

On 30 December 2026 preprod was at protocol version 11, as mainnet was, and
preview at version 12. The recorded runs of `aiken-lms` and `plutus-slh-dsa`
are from before preview moved. No run at version 12 is recorded here.

## Environment variables

| Variable | Default | What it changes |
| --- | --- | --- |
| `PQ_DEMO_KEYS` | `~/.config/improve-blue/preview-demo` | the keys directory: `operator.addr`, `operator.vkey`, `operator.skey` and the entry's seed. Point it at a throwaway directory for tests and trial runs: [`test/keys.ts`](test/keys.ts) `throwawayKeys(dir)` writes a new operator key there with `cardano-cli`, and the entry's seed is made there on first use; the real directory is then not read at all. |
| `PQ_DEMO_RESULTS` | `<root>/results/<network>.json` | the results file, and beside it `contexts.json` (see "The contexts file"). A file of another network is refused. A file that records another operator or key is refused, so a run with other keys needs its own; so does a run with other scripts, where the entry gives `runScripts`. Give each run a directory of its own: two results files in one directory would share one `contexts.json`. |
| `PQ_DEMO_JUDGE_BIN` | `<challenge>/judge/bin` | where `uplc-judge` and `wrapper-cases` are |
| `PQ_DEMO_KOIOS` | `https://<network>.koios.rest/api/v1` | the Koios base URL |
| `PQ_DEMO_OFFLINE` | unset | `1` skips the two tests that call Koios |

## The contexts file

With `--submit`, the steps also write `contexts.json` beside the results
file: the full script context of every script run of each transaction and
each refusal, as the local evaluator was given it. It lets another verifier
be run on the same cases later. They could not be made again: a refused
transaction never reaches the chain, and signing is randomised. Each row is

```text
{ id, kind, contract, purpose, context, outcome, mem, cpu }
```

`id` is `<step>/<purpose>` (`vault:spend-1/spend#0`) or
`refusal/<contract>/<case>/<purpose>`. `kind` is `accept` for a transaction
and `refuse` for a refusal; `outcome` is what this one script gave, so in a
refusal the scripts beside the refused one can still have `unit`. `context`
is the CBOR of the `ScriptContext`, in lower-case hex. A step's rows are
written before it is submitted, and replaced if it has to be run again. The
file holds public keys and signatures, never a signing key.

The refusal `pq-mint/other-key-hash` runs a `pq-mint` built for another key,
so its script is not the one in the results file's header: `buildMint` makes
it from that key's hash (`Scheme.otherKey`).

`checkContexts` sets a contexts file beside its results file. It names each
script of a recorded step and each recorded refusal without a row
(`missing`), each row of nothing recorded (`extra`), each id used twice
(`duplicate`), and each row that is not what is recorded, such as one of
another run (`wrong`). The results file does not name a refused transaction,
so a refusal is tied to its run by its reference scripts only: they must be
the outputs that the header lists (`headerRefs`). An entry whose `Env` sets
`requireContexts` stops at the start of a step if a row is missing or wrong.
Its `status` shows the whole check. A difference in `headerRefs` alone does
not stop a step, because the header can be at fault: it is written from
Koios's list of the operator's outputs, and the next step with `--submit`
writes it again.

A script over the transaction limits stops a refusal with an error, and
nothing is recorded: it would not be the contract that refuses.

## Modules (`src/`)

| Module | Exports |
| --- | --- |
| `entry.ts` | `Entry`, `challengePath`, `REPO_ROOT`, `LIB_ROOT` |
| `hex.ts` | `toHex`, `fromHex` |
| `hash.ts` | `blake2b256`, `blake2b224` |
| `data.ts` | Plutus `Data` and its builders `C`, `B`, `I`, `L`, `M`; `serialiseData`, `decodeData`, `dataEquals` |
| `ctx.ts` | the transaction model (`TxModel`, `TxIn`, `TxOut`, `Address`, `Credential`, `Value`, `Asset`, `OutRef`, `Purpose`, `Cert`), the V3 `scriptContext` and `txInfoFields`, `outRefData`, `txOutData`, `rewardingPurposeData`, and the bool-verifier messages `vaultMessage`, `accountMessage`, `accountRedeemer` |
| `contexts.ts` | `ContextRecord`, `contextsFile`, `loadContexts`, `recordContexts` (replaces rows of the same id), `contextRows` (the rows of one transaction from its local runs), `checkContexts` (a contexts file set beside a results file), `ContextCheck`, `contextFaults` |
| `script.ts` | `Built` (name, flat hex, hash, bytes), `built`, `scriptHash`, `textEnvelope` |
| `judge.ts` | `judgeBin`, `check`, `importUplc`, `evalCases` (an integer result is in `CaseResult.int`), `wrapperCases`; `Units`, `Outcome`, `CaseResult` |
| `compose.ts` | `programTerm`, `applyToVerifier`, `withConstants`, `importText`, `buildContracts` (vault, account-verify, account-spend, and always-true if asked), `builtScript`, `builtScripts`, `buildMint`, `buildDir`, `wrapperUplc`, `contract`, `CONTRACTS_DIR`, `readBuilt`, `writeScriptsJson`, `hexDigits`, `writeText`, `inTempDir` |
| `cli.ts` | `cli` (runs `cardano-cli`), `requireTools` |
| `network.ts` | `Network`, `PREVIEW`, `PREPROD` |
| `koios.ts` | `KoiosError`, `tip`, `utxosAt`, `isRegistered`, `paramsFile`, `evaluate` (Ogmios), `submit`, `txOnChain`, `awaitTx`, `awaitUtxo`, `useFetch` (a fake fetch for tests); `Utxo`, `Evaluated`, `Evaluation`, `OnChain` |
| `tx.ts` | `Plan`, `PlanOutput`, `ScriptUse`; `toModel`, `buildUnsigned`, `minFee`, `minLovelace`, `signWithOperator`, `slotToMs`, `STAKE_DEPOSIT` |
| `settle.ts` | `settle` (fee, units, re-signs, local units against Ogmios), `planScripts`, `scriptContexts` (what each script run is given), `withUnits`, `localUnits`, `withinTxLimits`; `Draft`, `Settled`, `ScriptRun`, `LocalRun`, `Deps`, `PlanScript`, `TX_LIMITS`, `MAX_TX_BYTES`, `KEY_WITNESS_BYTES` |
| `wallet.ts` | `keysDir`, `operator`, `pqSeed`, `addressToBech32`, `addressFromBech32`, `scriptAddress`, `rewardAddress` |
| `results.ts` | `load`, `resultsFile`, `committedResults` (the entry's own, whatever `PQ_DEMO_RESULTS` says), `emptyResults`, `parseResults`, `renderResultsFile`, `checkHeader`, `checkScripts`, `setHeader`, `recordPending`, `confirm`, `clearPending`, `recordRefusal`, `explorerLink`; `Results`, `PqKey`, `StepRecord`, `Refusal`, `ScriptEntry`, `JudgeVault` |
| `steps/common.ts` | `Env` (with `runScripts`, if the entry gives it, `begin` refuses a results file of a run with other scripts; with `requireContexts`, one whose contexts are missing), `Chain`, `Stop`, `begin`, `runTx`, `submitAndConfirm` (sign, record, submit, await, confirm: `runTx` ends with it), `Submission`, `refuse`, `isRefused`, `isConfirmed`, `payTo`, `change`, `fundingInput`, `findCollateral`, `requireCollateral`, `findRef`, `refText`, `scriptEntry`, `VALIDITY_SLOTS`, `COLLATERAL_LOVELACE`, `ZERO_UNITS` |
| `steps/bool.ts` | what the steps below share, for an entry whose verifier is `λpk. λmsg. λsig. bool`: `BoolEnv` (with the entry's `Scheme`: `sign`, `otherKey`, `tokenName`), `KeyPair`, `headerScripts`, `refreshHeader`, `pkDatum`, `keyHashDatum` |
| `steps/setup.ts` | `setup`: the operator's collateral |
| `steps/publish.ts` | `publish`: the stake credential of account-verify and the reference scripts |
| `steps/vault.ts` | `vault`, and `vaultSpendPlan`, `vaultSig`, `VaultSetting`, `LOCK_LOVELACE` |
| `steps/account.ts` | `account`, and `accountSpendPlan`, `signAccount`, `AccountSetting`, `ACCOUNT_LOVELACE` |
| `steps/mint.ts` | `mint`, and `mintDraft`, `MintSetting` |
| `steps/status.ts` | `status`: the results file set beside the chain, and with `requireContexts` the contexts file beside the results file |
| `demo.ts` | `runDemo` (the command line of `demo.ts`), `baseEnv`, `koiosChain`, `judgeVault`, `dryRunRefusal` |
| `compare.ts` | the section of [`outcomes/README.md`](../README.md) that sets the entries' first vault spends side by side (`node lib/src/compare.ts [--check]`): `COMPARED`, `CompareRow`, `loadRow`, `loadRows` `sigDataBytes`, `renderCompare`, `replaceCompare`, `compareMain`, `COMPARE_BEGIN`, `COMPARE_END` |
| `report.ts` | `sizeFee`, `feeParts`, `execFee`, `FEE_PER_BYTE`, `FEE_FIXED`; `int`, `tada`, `tadaOf`, `pct`, `short`, `txLink`, `addressLink`, `table`, `ogmiosBrief`; `BEGIN`, `END`, `replaceBlock`, `writeOrCheck`, `reencodedNote` |

`contracts/` holds the UPLC sources shared by entries whose verifier is
`λpk. λmsg. λsig. bool`: `account-verify.uplc`, `account-spend.uplc`,
`pq-mint.uplc` and `always-true.uplc`. `buildContracts` applies them, and
the challenge's own wrapper, to the entry's record.

## What a new entry provides

```text
outcomes/<slug>/
  src/entry.ts        ENTRY: { slug, root, network, challenge,
                        verifierHex, verifierSha256, keyFile, keyField, scheme }
  src/<scheme>.ts     keygen, sign, verify; the key from pqSeed(ENTRY)
  verifier/           program.flat.hex, PROVENANCE.md, check.sh
  contracts/build.ts  buildContracts(ENTRY, buildDir(ENTRY)) or its own
                        build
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
  demo.ts             runDemo(ENTRY, argv, steps, status, (submitting) =>
                        ({ ...baseEnv(ENTRY, submitting, pq), pq,
                        scripts, ... }))
  src/report.ts       its tables from results/*.json, with the helpers of
                        report.ts; writeOrCheck(readme, block, args)
  results/            <network>.json and contexts.json (written by the
                        steps), headroom.json
  test/               its tests
  README.md           with one <!-- results:begin --> … end block
```

Then add the entry to the table in [`outcomes/README.md`](../README.md).
`tsconfig.json` and `npm test` pick up its files by their place.
