# A post-quantum signature checked on Cardano

On 30 December 2026, [this transaction](https://preprod.cardanoscan.io/transaction/f54431fe5cf4623614091643fa44acbd39cebe5a8d02d0a7b6a6b0c640370530)
spent three outputs on Cardano's preprod testnet with one ML-DSA-44
signature. A Plutus V3 script checked the signature on chain, using the
final record of the
[plutus-ml-dsa-44 challenge](https://improve.blue/plutus-ml-dsa-44/)
on improve.blue: the cheapest ML-DSA-44 verifier written for it, byte for
byte as it won.

> **Warning.** Nothing here is audited. These contracts are demonstrations
> that ran on a test network with test ada (tADA). They are not safe for
> real funds: do not deploy them on mainnet or build a product on them.
> What each one checks, and what it does not, is listed under
> "The contracts" below.

## Where to look

- [`account:spend`](https://preprod.cardanoscan.io/transaction/f54431fe5cf4623614091643fa44acbd39cebe5a8d02d0a7b6a6b0c640370530):
  three outputs at an "ML-DSA address" spent in one transaction, with one
  signature over the whole transaction.
- [`vault:spend-1`](https://preprod.cardanoscan.io/transaction/67fee27f767b54fc0a7fb522b3cfe9542f9fcdc0fe1e7b87fd611d38909d7096)
  and [`vault:spend-2`](https://preprod.cardanoscan.io/transaction/c46eaebe22c2b6ba2391c7c725b255d00d02d8386edcb210b47f7a96ae52be3e):
  the challenge's own example contract, a vault that pays out to a valid
  signature, used for real. Each spend is one ML-DSA-44 verification in one
  transaction, and each cost about 1.87 tADA in fees.
- [`mint:token`](https://preprod.cardanoscan.io/transaction/77ec4d53d52ae6f9e8478343fe0be63be5a045d417fd6ba33ff797e0c3661363):
  one token named `ML-DSA-44`, minted under a policy that only this one
  ML-DSA key can use.
- Nine tampered transactions (a flipped bit, another key, a changed
  output, a signature replayed on another output, and others), each refused
  by the judge's evaluator and by the chain's own evaluator. None of them
  was submitted.

In all, the demo made eleven transactions on preprod, every one confirmed.
Every table under "Results" is generated from the recorded evidence in
[`results/`](results/) by [`src/report.ts`](src/report.ts).

## ML-DSA-44, and why it matters here

ML-DSA is the lattice-based, post-quantum signature scheme that NIST
standardised as FIPS 204; ML-DSA-44 is its smallest parameter set. Cardano
today signs with Ed25519, which a large enough quantum computer could
break. ML-DSA is designed to resist that.

Plutus has no builtin for ML-DSA, so a contract that wants to check such a
signature must do the whole verification in Plutus itself: unpack a
1,312-byte public key and a 2,420-byte signature, hash with SHAKE, and do
polynomial arithmetic, all inside a transaction's execution budget. That
budget is what made it hard.

## What the challenge did

The plutus-ml-dsa-44 challenge asked for the cheapest ML-DSA-44 verifier in
Plutus V3, priced at mainnet fees by a judge. Its baseline verifier costs
about 114 ₳ per verification (114,225,659
lovelace on the judge's seed-1000 workload, in
[`SCORING.md`](../../challenges/plutus-ml-dsa-44/SCORING.md)).

Between 10 and 18 December 2026, 11 people sent 32 submissions
([`results.jsonl`](../../challenges/plutus-ml-dsa-44/results.jsonl)). The
final record is
[`colll78-v8-20261218`](https://github.com/Ryun1/improve.blue/pull/175) by
colll78, which builds on
[`maxalexweber1-try15-20261215`](https://github.com/Ryun1/improve.blue/pull/162)
by maxalexweber1, and through it on earlier entries by both. It took the
record with a `fee_ratio` (the baseline's fee divided by the entry's) of
68.97; its two scoring runs measured 68.58 and 69.36. At that ratio a
verification costs about 1.66 ₳. "The record" below is this one.

The record's rows in `results.jsonl` say `fits_tx: false`. That flag is
about the scoring workload, whose messages run up to 1,024 bytes. They do
not all fit one transaction: the dearest used 17.6 million memory units,
and the limit is 16.5 million. A contract does not sign a long message: it
signs a 32-byte hash of what it protects. For a 32-byte message a
verification fits, with about 13% of the memory to spare ("Headroom"
below).

The verifier used here is the record's program unchanged, 11,015 bytes of
flat. [`verifier/PROVENANCE.md`](verifier/PROVENANCE.md) says where it
came from, and [`verifier/check.sh`](verifier/check.sh) rebuilds it from
the challenge's baseline and the record's patch and compares every byte.

## What happened on preprod

1. **Setup and smoke test.** One transaction made the 10 tADA output that
   serves as collateral. A zero withdrawal from an always-true script then
   checked the tooling end to end before anything large was published. That
   script's stake credential was registered on preprod already.
2. **Publish.** The two large contracts were put on chain once as
   reference scripts, so that later transactions can point at them instead
   of carrying 11 KB each, and the stake credential of `account-verify` was
   registered (a script must be registered before anything can withdraw
   from it).
3. **Vault.** One transaction locked 10 tADA twice at the vault, each
   output naming the ML-DSA public key in its datum. Two transactions then
   spent them, one each, each with its own signature.
4. **Account.** Three 5 tADA outputs were paid to the ML-DSA address, and
   one transaction spent all three with one signature.
5. **Mint.** One `ML-DSA-44` token was minted under the key's own policy.
6. **Refusals.** For each contract, transactions that must fail were built
   against the real outputs and evaluated, locally and by the chain's
   evaluator, and never submitted. All nine were refused by both.

Before each transaction that runs a script was paid for, it was evaluated
twice: locally, by the challenge judge's own evaluator on a model of the
script context that the demo derives from its transaction, and on the
chain's side, by Ogmios (the ledger's evaluator, reached through Koios's
public preprod API). The other five (`setup`, `publish:vault-ref`,
`publish:account-refs`, `vault:lock` and `account:fund`) run no script, so
there was nothing to evaluate. On every script of every transaction the
two gave exactly the same units. No signature needed re-signing to fit the
units declared for it. Fees for the eleven transactions came to about 10.5
tADA, and registering `account-verify` took a deposit of 2 tADA.

Not every submission was taken the first time. Koios's node turned
`publish:register` away once with `MempoolTxTooSlow`, its limit on the time
to check a transaction, and a few other submissions failed because Koios
could not reach its node. The demo built each of these transactions again,
and each went through when it was sent again. The results file lists only
the transactions that are on chain.

**Why preprod.** On 30 December 2026 the preview testnet had moved to
protocol version 12, and the Koios services this demo needs there were
down. Preprod was at version 11, as mainnet was.

An earlier version of this demo ran on preview on 14 December 2026, with
the record of the day before. Its write-up, results and transactions are
[in the repository's history](https://github.com/Ryun1/improve.blue/tree/6d416efe8c0450da75458e7bc4d36e206ddb66c8/outcomes/plutus-ml-dsa-44).

## The contracts

> **Warning, again.** These are demonstrations, not audited and not a
> recommended design. They ran on a testnet only. Read what they do not
> check before drawing any conclusion from them.

Each contract is a short wrapper written by hand in UPLC text
([`../lib/contracts/`](../lib/contracts/), shared with the other
entries), applied to the record's program and encoded
as one flat Plutus V3 script by [`contracts/build.ts`](contracts/build.ts);
the built scripts are in [`contracts/build/`](contracts/build/).

**Vault** (11,142 bytes). The challenge's own example contract,
[`judge/wrapper/wrapper.uplc`](../../challenges/plutus-ml-dsa-44/judge/wrapper/wrapper.uplc),
unchanged, applied to the record. An output locked here holds the public
key as its datum. To spend it, the redeemer carries a signature over the
hash of the spent output's reference and all the transaction's outputs.
It is exactly what the challenge's `fidelity_wrapper_fee` prices, which is
why it is here: its chain cost can be set beside the judge's number.

- Checks: the signature is valid for the datum's key, over this input's
  reference and every output. So a signature cannot move the funds
  anywhere else, or be used for another locked output.
- Does not check: the other inputs, the validity range or the value.

Each locked output needs its own full verification, and only one fits in a
transaction, so a vault spends one output per transaction.

**An ML-DSA address**: three small pieces around one verification, so that
one signature authorises a whole transaction.

- **`account-verify`** (11,164 bytes), a withdrawal script. A transaction
  withdraws zero ada from its stake credential, and that runs it. Its
  redeemer holds a public key and a signature, and it accepts only if the
  signature is valid for the hash of every field of the transaction that a
  script can see, except three: the redeemers (one of which holds the
  signature), the datums, and the transaction id. Because the spent
  inputs are in what is signed, a signature cannot be used twice: once
  spent, its inputs are gone.
  - It accepts **any** key's valid signature. Binding to one key is done
    by the next two scripts. Anyone can make a zero withdrawal from it with
    their own key; if its reward account ever held rewards (it should never
    be delegated), anyone could take them.
  - For registration it accepts a stake registration and refuses every
    other certificate, deregistration included. So the 2 tADA deposit paid
    to register it can never be recovered.
- **`account-spend`** (149 bytes), the payment script of the ML-DSA
  address. An output there holds the blake2b-256 hash of a public key as its
  datum. It does no cryptography: it accepts only if the transaction's
  redeemers include one for withdrawing from `account-verify` whose public
  key hashes to the datum. It relies on the ledger: a redeemer for a
  withdrawal can only be there if the withdrawal is, and then the ledger has
  run `account-verify` with it, and the transaction is valid only if that
  run succeeded. It does not read the withdrawals field itself.
- **`pq-mint`** (164 bytes), a minting policy with `account-verify`'s hash
  and one key hash built in. It accepts on the same condition, so only that
  key can mint under it. It does not restrict token names, quantities or
  burning: the key holder's signature, which covers the mint field, is the
  only control.

The hand-written wrappers check the tag of the script's purpose (spending,
minting, rewarding or certifying), and `account-spend` checks that the
datum is present. None checks the constructor tags of the `ScriptContext`
or the `TxInfo`, or how many fields they have beyond the ones it reads;
`account-spend` and `pq-mint` read only the first item of the redeemer they
look for. The ledger always supplies a well-formed context, so this
matters only if that assumption fails.

An output at the ML-DSA address whose datum is not a 32-byte byte string
can never be spent: it is locked for good. Nobody can take it, but nobody
can get it back either.

## Three kinds of number

A reader comparing this page with the challenge will meet three kinds of
cost, and they are not the same thing.

1. **What the judge predicts.** The challenge's judge runs the record
   inside the vault on mock transactions (`wrapper-cases`) and prices it.
   Its `fidelity_wrapper_fee` is the execution fee plus the fee for the
   verifier's and the wrapper's bytes as reference scripts; it leaves out
   the fee for the size of the transaction.
2. **What evaluation of the exact transaction used.** The units the
   scripts used, evaluated on the very transaction that was submitted:
   locally (the judge's evaluator, on the demo's model of the script
   context) and by Ogmios. They were equal on every script, which is the
   evidence that the model of the context is the ledger's.
3. **What the transaction declared and paid.** A transaction records only
   the units it *declares*, never the units used, and its fee is charged on
   the declared units. The demo declares the two verifier scripts' units
   with a 0.5% margin. The fee has to be fixed before the final signature
   is made, because the signature covers the fee; and the cost of a
   verification changes a little with each signature. So the units are
   measured on a first draft, 0.5% is added, and the final signature is
   then checked to fit inside what was declared (if it did not, it would be
   signed again; that never happened here). The final signature costs a
   little more or less than the first draft's, so what was declared exceeds
   what was used by somewhat more or less than 0.5%; the table "Every
   script run" shows by how much. The small scripts are declared
   at exactly what they use. The fee also pays for the transaction's size
   (44 lovelace a byte plus a fixed 155,381) and for the bytes of the
   reference scripts it uses (15 lovelace a byte).

For the vault, the judge's execution fee and the execution fee of the
units used on chain agree to within a few thousandths of a tADA. The whole
fee of a vault spend is larger, about 1.87 tADA, because it also pays for
the transaction's size (the 2,420-byte signature is in it; the public key
is not, as it sits in the datum of the output being spent) and for the
11 KB vault script it uses by reference. The table "The vault, three ways"
sets these side by side.

## Results

<!-- results:begin -->
<!-- Generated by `node src/report.ts` from results/preprod.json, results/headroom.json and the challenge's results.jsonl. Do not edit by hand. -->

### Transactions (11, all confirmed on preprod)

The fee is what the chain charged, taken apart: "Execution" is the declared units at 0.0577 lovelace a memory unit and 0.0000721 a step, rounded up; "Size" is 44 lovelace a byte plus 155,381; "Reference scripts" is the rest, which is 15 lovelace a byte of the reference scripts the transaction uses (`test/report.test.ts` checks that it is exactly that).

| Step | What it did | Transaction | Size (bytes) | Fee (tADA) | Execution | Size | Reference scripts | Re-signs |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `setup` | made the operator a 10 tADA collateral output | [`36b96950…5cf3`](https://preprod.cardanoscan.io/transaction/36b96950665e37378b6902688a041decda98b7b4f7a3c8f7e30a537656035cf3) | 243 | 0.166073 | 0.000000 | 0.166073 | 0.000000 | 0 |
| `smoke:withdraw` | a zero withdrawal from the always-true script, to test the tooling | [`f02562ac…9126`](https://preprod.cardanoscan.io/transaction/f02562acad14a6b72cbbd553a9737be81fc1a7bcfe1a60b5d6a7916ba25f9126) | 342 | 0.170463 | 0.000034 | 0.170429 | 0.000000 | 0 |
| `publish:register` | registered account-verify's stake credential (its certifying branch ran) | [`bddbaf48…37a9`](https://preprod.cardanoscan.io/transaction/bddbaf488bbfa1e14577844907415a40243d3bfbf68572051e7893bbca5837a9) | 11,519 | 0.717842 | 0.055625 | 0.662217 | 0.000000 | 0 |
| `publish:vault-ref` | published the vault as a reference script | [`4bd0297d…10e7`](https://preprod.cardanoscan.io/transaction/4bd0297dafb060dfcf495293e418fdda476266b42907246fa94f4444850710e7) | 11,401 | 0.657025 | 0.000000 | 0.657025 | 0.000000 | 0 |
| `publish:account-refs` | published account-verify and account-spend as reference scripts | [`0d377be5…572e`](https://preprod.cardanoscan.io/transaction/0d377be54e0b0ac8c1248f092c6a54b9b2909ec456806bfc0f27909f3e95572e) | 11,622 | 0.666749 | 0.000000 | 0.666749 | 0.000000 | 0 |
| `vault:lock` | locked 10 tADA twice at the vault, datum the ML-DSA public key | [`0684ee52…24fc`](https://preprod.cardanoscan.io/transaction/0684ee521c1a60cf2ff169bba488d97bec77f2cb2cfb350deed618a9e08f24fc) | 3,012 | 0.287909 | 0.000000 | 0.287909 | 0.000000 | 0 |
| `vault:spend-1` | spent the first locked output: one ML-DSA-44 verification | [`67fee27f…7096`](https://preprod.cardanoscan.io/transaction/67fee27f767b54fc0a7fb522b3cfe9542f9fcdc0fe1e7b87fd611d38909d7096) | 2,838 | 1.865759 | 1.418331 | 0.280253 | 0.167175 | 0 |
| `vault:spend-2` | spent the second locked output with its own signature | [`c46eaebe…be3e`](https://preprod.cardanoscan.io/transaction/c46eaebe22c2b6ba2391c7c725b255d00d02d8386edcb210b47f7a96ae52be3e) | 2,838 | 1.868558 | 1.421130 | 0.280253 | 0.167175 | 0 |
| `account:fund` | paid three 5 tADA outputs to the ML-DSA address | [`6c96f3db…ff57`](https://preprod.cardanoscan.io/transaction/6c96f3db437f9411f8582878edabc14597bb45603ae51fb9664d154fc876ff57) | 446 | 0.175005 | 0.000000 | 0.175005 | 0.000000 | 0 |
| `account:spend` | spent all three with one ML-DSA-44 signature | [`f54431fe…0530`](https://preprod.cardanoscan.io/transaction/f54431fe5cf4623614091643fa44acbd39cebe5a8d02d0a7b6a6b0c640370530) | 4,380 | 1.952843 | 1.434972 | 0.348101 | 0.169770 | 0 |
| `mint:token` | minted one `ML-DSA-44` token under the key's own policy | [`77ec4d53…1363`](https://preprod.cardanoscan.io/transaction/77ec4d53d52ae6f9e8478343fe0be63be5a045d417fd6ba33ff797e0c3661363) | 4,546 | 1.949998 | 1.427088 | 0.355405 | 0.167505 | 0 |

### Every script run

"Used" is what evaluation of the exact submitted transaction reported: the judge's evaluator on the demo's model of the script context ("local") and the ledger's evaluator through Ogmios. "Declared" is what the transaction carries and pays for.

| Step | Script (purpose) | Local vs Ogmios | Used memory | Used steps | Declared memory | Declared steps | Declared over used (memory / steps) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| `smoke:withdraw` | always-true (withdraw#0) | equal | 500 | 64,100 | 500 | 64,100 | 0 / 0 |
| `publish:register` | account-verify (publish#0) | equal | 704,213 | 204,080,350 | 707,735 | 205,100,752 | +0.50% / +0.50% |
| `vault:spend-1` | vault (spend#0) | equal | 14,200,626 | 8,264,731,545 | 14,235,954 | 8,278,994,358 | +0.25% / +0.17% |
| `vault:spend-2` | vault (spend#0) | equal | 14,182,777 | 8,258,139,745 | 14,254,891 | 8,302,673,874 | +0.51% / +0.54% |
| `account:spend` | account-spend (spend#0) | equal | 17,769 | 10,046,808 | 17,769 | 10,046,808 | 0 / 0 |
| `account:spend` | account-spend (spend#1) | equal | 17,769 | 10,046,808 | 17,769 | 10,046,808 | 0 / 0 |
| `account:spend` | account-spend (spend#2) | equal | 17,769 | 10,046,808 | 17,769 | 10,046,808 | 0 / 0 |
| `account:spend` | account-verify (withdraw#0) | equal | 14,163,092 | 8,349,663,399 | 14,268,071 | 8,411,302,311 | +0.74% / +0.74% |
| `mint:token` | pq-mint (mint#0) | equal | 11,503 | 6,231,738 | 11,503 | 6,231,738 | 0 / 0 |
| `mint:token` | account-verify (withdraw#0) | equal | 14,160,601 | 8,317,935,674 | 14,247,483 | 8,375,792,036 | +0.61% / +0.70% |

### The vault, three ways

| Source | Memory | Steps | Execution fee (tADA) | Whole fee (tADA) |
| --- | ---: | ---: | ---: | ---: |
| Judge: the record in the challenge's wrapper, `wrapper-cases` seed 1, case w0 | 14,200,027 | 8,250,007,880 | 1.414167 | – |
| Judge: the record in the challenge's wrapper, `wrapper-cases` seed 1, case w1 | 14,213,727 | 8,255,130,429 | 1.415327 | – |
| Judge: the record in the challenge's wrapper, `wrapper-cases` seed 1, case w2 | 14,227,124 | 8,280,383,646 | 1.417921 | – |
| Judge: the record in the challenge's wrapper, `wrapper-cases` seed 1, case w3 | 14,236,016 | 8,277,894,150 | 1.418254 | – |
| Judge: `fidelity_wrapper_fee` of `colll78-v8-20261218`, scoring run 1 (mean) | – | – | 1.415366 | 1.582616 (no size fee) |
| Judge: `fidelity_wrapper_fee` of `colll78-v8-20261218`, scoring run 2 (mean) | – | – | 1.413640 | 1.580890 (no size fee) |
| Chain: `vault:spend-1`, units used (local = Ogmios: yes) | 14,200,626 | 8,264,731,545 | 1.415264 | – |
| Chain: `vault:spend-1`, units declared and fee paid | 14,235,954 | 8,278,994,358 | 1.418331 | 1.865759 |
| Chain: `vault:spend-2`, units used (local = Ogmios: yes) | 14,182,777 | 8,258,139,745 | 1.413759 | – |
| Chain: `vault:spend-2`, units declared and fee paid | 14,254,891 | 8,302,673,874 | 1.421130 | 1.868558 |

### Refused, never submitted (9)

Each case was built as a real transaction against outputs on chain, evaluated by the judge's evaluator and by Ogmios, and refused by both. Ogmios error 3010 means a script failed.

| Contract | Case | What was changed | Local evaluation | Ogmios |
| --- | --- | --- | --- | --- |
| vault | `flipped-bit` | one bit of the signature flipped | error | 3010: spend#0 failed |
| vault | `other-key` | another key's valid signature | error | 3010: spend#0 failed |
| vault | `output-changed` | one lovelace moved from the signed output to the fee | error | 3010: spend#0 failed |
| vault | `other-output-signature` | the first output's signature used on the second | error | 3010: spend#0 failed |
| account-verify | `flipped-bit` | one bit of the signature flipped | error | 3010: withdraw#0 failed |
| account-spend | `other-key` | another key's valid signature; account-verify accepts it, account-spend refuses its key hash | error | 3010: spend#0, spend#1, … failed |
| account-verify | `output-changed` | one lovelace moved from the signed output to the fee | error | 3010: withdraw#0 failed |
| account-spend | `no-withdrawal` | the withdrawal that carries the signature left out | error | 3010: spend#0, spend#1, … failed |
| pq-mint | `other-key-hash` | a policy made for another key, signed by the demo key | error | 3010: mint#0 failed |

### Scripts

| Script | Hash | Size (bytes) | Reference-script output |
| --- | --- | ---: | --- |
| vault | `1698071566e89edd091cb85eeea59c65433ba26f92921ee98f325da7` | 11,142 | [`4bd0297d…10e7#0`](https://preprod.cardanoscan.io/transaction/4bd0297dafb060dfcf495293e418fdda476266b42907246fa94f4444850710e7) |
| account-verify | `9c86f59acf03ad97910e0a4816cd981292c942c15bd2ade302674e21` | 11,164 | [`0d377be5…572e#0`](https://preprod.cardanoscan.io/transaction/0d377be54e0b0ac8c1248f092c6a54b9b2909ec456806bfc0f27909f3e95572e) |
| account-spend | `9d9c61d6307ad83eaa0a39ad1ada45fc34f44ca54acf8e7b9b4d3e27` | 149 | [`0d377be5…572e#1`](https://preprod.cardanoscan.io/transaction/0d377be54e0b0ac8c1248f092c6a54b9b2909ec456806bfc0f27909f3e95572e) |
| always-true | `186e32faa80a26810392fda6d559c7ed4721a65ce1c9d4ef3e1c87b4` | 5 | carried in the transaction |
| pq-mint | `bfe5d4f2719c6ee8f80482a74e07d54011a4b25d05e53c63a99e8650` | 164 | carried in the transaction |

### Keys and addresses

|  |  |
| --- | --- |
| Operator (Ed25519 key: collateral, funding) | [`addr_test1vq037q…znlrj6`](https://preprod.cardanoscan.io/address/addr_test1vq037qex5tvwqjpk2fr3tnhgr0ejhutnj0vm4jalt3p5zqcznlrj6) |
| ML-DSA-44 public key | 1,312 bytes, blake2b-256 `de58ab8145ec796b9e674577f490a1cbf0fef76318cb78f27273f4b3c721a4de` (the key itself is in `results/preprod.json`) |
| Vault address | [`addr_test1wqtfsp…jcl2lz`](https://preprod.cardanoscan.io/address/addr_test1wqtfspc4vm5fahgfrju9am49n3j5xwazd7ffy8hf3ue9mfcjcl2lz) |
| ML-DSA address (account-spend; the datum names the key) | [`addr_test1wzwecc…vkpk8x`](https://preprod.cardanoscan.io/address/addr_test1wzweccwkxpads042pgu66xk6gh7rfazv549vlrnmndxnufcvkpk8x) |
| account-verify's stake address | `stake_test17zwgdav6eup6m9u3pc9ys9kdnqff9j2zc9da9t0rqfn5uggqh6ny0`, registered in [`bddbaf48…37a9`](https://preprod.cardanoscan.io/transaction/bddbaf488bbfa1e14577844907415a40243d3bfbf68572051e7893bbca5837a9) |
| Token policy (pq-mint for this key) | `bfe5d4f2719c6ee8f80482a74e07d54011a4b25d05e53c63a99e8650`, token minted in [`77ec4d53…1363`](https://preprod.cardanoscan.io/transaction/77ec4d53d52ae6f9e8478343fe0be63be5a045d417fd6ba33ff797e0c3661363) |

### Headroom: 1,000 keys and signatures

Over the limits: 0 of 1,000 vault transactions and 0 of 1,000 account transactions. Worst vault sample: key 17; worst account sample: key 681.

| Transaction | Units | Min | Median | 99th percentile | Max | Limit | Smallest spare |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| vault | memory | 14,124,296 | 14,184,943 | 14,250,252 | 14,276,939 | 16,500,000 | 2,223,061 (13.47%) |
| vault | steps | 8,222,611,522 | 8,260,090,353 | 8,295,341,008 | 8,307,654,322 | 10,000,000,000 | 1,692,345,678 (16.92%) |
| account (account-verify and three account-spend) | memory | 14,170,965 | 14,238,729 | 14,307,488 | 14,329,565 | 16,500,000 | 2,170,435 (13.15%) |
| account (account-verify and three account-spend) | steps | 8,350,752,270 | 8,388,300,172 | 8,423,848,946 | 8,440,284,733 | 10,000,000,000 | 1,559,715,267 (15.60%) |
<!-- results:end -->

## Headroom

A transaction may use at most 16,500,000 memory units and 10,000,000,000
steps. One verification of a 32-byte message uses most of that, so the
question is whether it fits for every key and signature, not just the ones
on chain. [`src/headroom.ts`](src/headroom.ts) answers it locally with the judge's
evaluator: 1,000 fresh keys, each signing a vault transaction and an
account transaction of the demo's shape. None of the 1,000 went over the
limits; the dearest account transaction left 13.15% of the memory limit
spare, and the dearest vault transaction 13.47%. Memory is the limit that
binds. The table at the end of "Results" has the distribution; the samples
are in [`results/headroom.json`](results/headroom.json).

So for a 32-byte message about 13% of the memory is spare; with the
verifier of the run of 14 December it was about 3%. This says nothing about
longer messages: of those the challenge scores, up to 1,024 bytes, not all
fit one transaction. And only one verification fits in a transaction, which
is why the ML-DSA address puts one verification in a withdrawal and lets
any number of cheap spending scripts lean on it.

## What this demo could not do

- **Every transaction still carries one Ed25519 signature.** A transaction
  that runs scripts must offer collateral, and collateral must be an output
  locked by a key, not by a script. So each transaction here is also signed
  by the operator's ordinary Ed25519 key. The operator also paid for
  everything that was not a script spend (publishing, locking, funding and
  the mint's fee); the vault and account spends paid their fees out of the
  funds they unlocked. The ML-DSA signature decides who may spend the
  script outputs; it does not make the transaction free of Ed25519.
- **The signature cannot cover the transaction id.** The id is the hash
  of the transaction body, and the body includes a hash of the redeemers.
  The signature sits in a redeemer, so a signature over the id would have
  to be known before it was made. The contracts sign a hash of
  transaction fields instead: the vault, the spent reference and the
  outputs; the account, every field a script can see except the redeemers,
  the datums and the id.
- **It is not cheap.** A transaction with one verification paid about 2
  tADA here, where an ordinary transfer, such as `account:fund`, paid
  0.175005 tADA.

## Check it yourself

From this directory, with the tools of "Replay" below installed:

- `node --test "test/*.test.ts"` runs this entry's tests, including every
  refusal case on built contexts and the check that these tables match the
  results files; `npm test` in `outcomes/` runs them together with the
  tests of the shared library, [`../lib/`](../lib/). One of them runs every
  script of the run again, the refused ones too, on the script contexts
  saved in [`results/contexts.json`](results/contexts.json), and compares
  the outcomes and units.
- `node src/report.ts --check` says whether the tables are current.
- `./verifier/check.sh` proves the verifier is the record, byte for byte.
- `node src/headroom.ts --n 1000 --out /tmp/headroom.json` reruns the
  headroom study (a few minutes on several cores), and
  `cmp /tmp/headroom.json results/headroom.json` shows it is the same file
  byte for byte.
- `node probe/context.ts` builds one transaction that is never signed or
  submitted, and asks Ogmios to run a probe script that accepts only if
  the context the ledger gives it is the one the demo's model predicts. It
  spends nothing, but reads the operator's address, so it needs the keys
  directory below.

The transactions themselves are on preprod: follow the links.

## Replay

The demo is a dry run unless told otherwise: `node demo.ts <step>` builds
the next transaction of the step, signs its ML-DSA message, evaluates it
locally and through Ogmios, prints it and stops, without signing with the
operator's key, submitting or recording anything. The only file it writes
is the ML-DSA key's seed, made on first use by any step, `status` included
(see below). `node demo.ts
<step> --submit` signs, submits and records it.

The recorded run was made at protocol version 11. No run at version 12 has
been made.

You need:

- Node 24, `cardano-cli` 11.0.0.0 and `aiken` 1.1.21 on your `PATH`;
- the judge's binaries: run `challenges/plutus-ml-dsa-44/setup.sh` from the
  repository root (it builds them with Rust);
- `npm ci --ignore-scripts` in `outcomes/`, the parent directory (one
  package for every entry and the shared library);
- a keys directory, `~/.config/improve-blue/preview-demo/` (or set
  `PQ_DEMO_KEYS`), holding `operator.skey`, `operator.vkey` and
  `operator.addr` for a testnet (`addr_test…`) address. The directory's
  name is older than this demo's move to preprod; the address is the same
  on both networks. The ML-DSA key's seed, `mldsa.seed`, is made there on
  first use. Keep this directory out of git;
- test ada on preprod at that address, in one payment of 200 tADA; 155 is
  enough;
- a new results file: set `PQ_DEMO_RESULTS` to a path outside the
  repository. The committed `results/preprod.json` is the record of the
  entry's own run. With other keys, the demo refuses to use it and says so
  before building anything. It also refuses a results file of another
  network.

Then, from this directory:

```sh
export PQ_DEMO_RESULTS=$HOME/pq-demo/plutus-ml-dsa-44/preprod.json
node demo.ts status
node demo.ts setup --submit
node demo.ts all
node demo.ts all --submit
```

`setup` gives the operator a 10 tADA output to use as collateral, if it has
none; every other step stops and says so until it exists. `all` runs
`setup`, `smoke`, `publish`, `vault`, `account` and `mint` in order and
skips what the results file lists as confirmed; a step that was interrupted
picks up where it stopped.

From nothing, the demo makes 12 transactions. They cost about 10.6 tADA in
fees and 4 tADA in deposits, for two stake credentials. They leave about
99.5 tADA in the three outputs that hold the reference scripts, which stay
the operator's, and about 1 tADA beside the token
(`test/funding.test.ts` makes this run on a simulated chain).

A stake credential is registered once on a network, whoever registers it.
So if that of the always-true script or of `account-verify` is registered
on preprod already, its registration is skipped, with its deposit. The
reference scripts are looked for only at the operator's own address, so
`publish` puts new copies there for every new operator key. And a new
ML-DSA key gives a new `pq-mint` policy.

The always-true script accepts anything, deregistration included, so
anyone can deregister its stake credential and take the 2 tADA deposit.
That is harmless on a testnet; if it has happened, `smoke` registers it
again.

## Files

| Path | What it is |
| --- | --- |
| [`verifier/`](verifier/) | the record's program, where it came from, and a check that it is unchanged |
| [`contracts/`](contracts/) | the build script, and the built scripts with their hashes (the wrappers' UPLC text is in [`../lib/contracts/`](../lib/contracts/)) |
| [`demo.ts`](demo.ts), [`src/steps/`](src/steps/) | the demo and its steps: `smoke` here, the others in [`../lib/src/steps/`](../lib/src/steps/) |
| [`src/`](src/) | ML-DSA-44 signing, the entry's description for the library, headroom and this report |
| [`../lib/`](../lib/) | shared with the other entries: the transaction model, script context, settling, chain access (Koios), results, and their tests |
| [`probe/`](probe/) | the free check of the script-context model against the ledger |
| [`results/preprod.json`](results/preprod.json) | the run on preprod: transactions, units, fees, refusals, scripts, the public key, the judge's numbers |
| [`results/contexts.json`](results/contexts.json) | the script context of every script run of those transactions and refusals, with its outcome and units |
| [`results/headroom.json`](results/headroom.json) | the headroom study |
| [`test/`](test/) | the tests |

## Credits and licence

The verifier is colll78's
[`colll78-v8-20261218`](https://github.com/Ryun1/improve.blue/pull/175).
It builds on three entries by maxalexweber1,
[`maxalexweber1-try15-20261215`](https://github.com/Ryun1/improve.blue/pull/162),
[`maxalexweber1-try14-20261214`](https://github.com/Ryun1/improve.blue/pull/141)
and
[`maxalexweber1-try13-20261213`](https://github.com/Ryun1/improve.blue/pull/122),
each on the next, and the last on colll78's
[`colll78-v7-20261212`](https://github.com/Ryun1/improve.blue/pull/116),
which builds on the challenge's baseline; the vault is the challenge
judge's example wrapper. Everything here, the verifier included, is under
the Apache-2.0 licence of the repository ([`LICENSE`](../../LICENSE)).
