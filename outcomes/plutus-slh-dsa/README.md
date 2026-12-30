# A hash-based post-quantum signature checked on Cardano

This entry puts the cheapest SLH-DSA-SHA2-128s verifier written for the
[plutus-slh-dsa challenge](https://improve.blue/plutus-slh-dsa/)
on improve.blue, byte for byte as it won, into Plutus V3 contracts on
Cardano's preview testnet: the challenge's own vault, an "SLH-DSA address"
whose outputs are spent with one signature over the whole transaction, and
a token minted under a policy that only one SLH-DSA key can use. It is the
same demonstration as [`../plutus-ml-dsa-44/`](../plutus-ml-dsa-44/), with
the same contract sources, applied to another scheme's record.

> **Warning.** Nothing here is audited. These contracts are demonstrations
> for a test network with test ada (tADA). They are not safe for real
> funds: do not deploy them on mainnet or build a product on them. What
> each one checks, and what it does not, is listed under "The contracts"
> below.

What happened on preview, with a link to every transaction, is in
"Results" below. That section is generated from the recorded evidence in
[`results/`](results/) by [`src/report.ts`](src/report.ts); until the demo
has run on preview it says so, and holds only what needs no chain: the
headroom study, the scripts and the challenge's own numbers.

## SLH-DSA, and why its signature is large

SLH-DSA is the hash-based, post-quantum signature scheme that NIST
standardised as FIPS 205; SLH-DSA-SHA2-128s is its smallest-signature set
at the lowest security level, built on SHA-256. Its security rests only on
the hash function, and it is stateless: the signer keeps nothing between
signatures, so a key can sign any number of messages. The price is size: a
signature is a few-time signature on the message plus a path through seven
layers of one-time signatures and Merkle trees, all of it hash values, so
it is 7,856 bytes, against a 32-byte public key.

Cardano today signs with Ed25519, which a large enough quantum computer
could break. Plutus has a `sha2_256` builtin but nothing for SLH-DSA, so a
contract that wants to check such a signature must do the whole
verification in Plutus: 2,132 SHA-256 calls on average by the challenge's
count ([`README.md`](../../challenges/plutus-slh-dsa/README.md)), and the
bookkeeping around them, inside a transaction's execution budget.

## What the challenge did

The plutus-slh-dsa challenge asked for the cheapest SLH-DSA-SHA2-128s
verifier in Plutus V3, priced at mainnet fees by a judge. Its baseline
verifier costs about 7.65 ₳ per verification (7,646,339.42 lovelace, the
mean over the judge's seed-1000 workload, in the challenge's
[`README.md`](../../challenges/plutus-slh-dsa/README.md)), and does not fit
one transaction.

Between 6 and 18 December 2026, 7 people sent 9 submissions
([`results.jsonl`](../../challenges/plutus-slh-dsa/results.jsonl)). This demo's
record is [`cardanochest-shared-prefix`](https://github.com/Ryun1/improve.blue/pull/37)
by cardanochest, which builds on
[`ryun1-try-20261206`](https://github.com/Ryun1/improve.blue/pull/33) by
Ryun1, which builds on
[`thenic95-uplc-simd-bitpack`](https://github.com/Ryun1/improve.blue/pull/31)
by thenic95. It held the record with a `fee_ratio` (the baseline's fee divided
by the entry's) of 22.92; its two scoring runs measured 22.95 and 22.88.
At that ratio a verification costs about 0.33 ₳, and its rows say
`fits_tx: true`: the dearest signature of the scoring workload fits one
transaction's budget.

The challenge closed on 21 December 2026 with a later record,
[`ramosn-spark-slh-dsa`](https://github.com/Ryun1/improve.blue/pull/176) by
ramosn (`fee_ratio` 23.48, about 0.326 ₳). This demo has not been run with
it: "the record" below is `cardanochest-shared-prefix`.

The verifier used here is the record's program unchanged, 2,371 bytes of
flat. [`verifier/PROVENANCE.md`](verifier/PROVENANCE.md) says where it
came from, and [`verifier/check.sh`](verifier/check.sh) rebuilds it from
the challenge's baseline and the record's patch and compares every byte.

## What the demo does on preview

1. **Publish.** The three contracts that later transactions use are put on
   chain once as reference scripts, and the stake credential of
   `account-verify` is registered (a script must be registered before
   anything can withdraw from it; the deposit is 2 tADA).
2. **Vault.** One transaction locks 10 tADA twice at the vault, each output
   naming the SLH-DSA public key in its datum. Two transactions then spend
   them, one each, each with its own signature.
3. **Account.** Three 5 tADA outputs are paid to the SLH-DSA address, and
   one transaction spends all three with one signature.
4. **Mint.** One `SLH-DSA-128s` token is minted under the key's own policy.
5. **Refusals.** For each contract, transactions that must fail are built
   against the real outputs and evaluated, locally and by the chain's
   evaluator, and never submitted: nine in all, the same cases as in the
   ML-DSA entry.

Before a transaction that runs a script is paid for, it is evaluated
twice: locally, by the challenge judge's own evaluator on a model of the
script context that the demo derives from its transaction, and on the
chain's side, by Ogmios (the ledger's evaluator, reached through Koios's
public preview API). The demo stops if the two give different units. The
ML-DSA entry's always-true smoke test is not repeated here: it already
showed, on the same network, that a registered script can withdraw zero.

## The contracts

> **Warning, again.** These are demonstrations, not audited and not a
> recommended design. Read what they do not check before drawing any
> conclusion from them.

Each contract is a short wrapper written by hand in UPLC text
([`../lib/contracts/`](../lib/contracts/), shared with the other
entries), applied to the record's program and encoded as one flat Plutus V3
script by [`contracts/build.ts`](contracts/build.ts); the built scripts
are in [`contracts/build/`](contracts/build/). The record takes the same
arguments as the ML-DSA record (`λpk. λmsg. λsig. bool`) and the
challenge's wrapper computes the same message, so nothing in the wrappers
changes.

**Vault** (2,498 bytes). The challenge's own example contract,
[`judge/wrapper/wrapper.uplc`](../../challenges/plutus-slh-dsa/judge/wrapper/wrapper.uplc),
unchanged, applied to the record. An output locked here holds the public
key as its datum. To spend it, the redeemer carries a signature over the
hash of the spent output's reference and all the transaction's outputs.
It is exactly what the challenge's `fidelity_wrapper_fee` prices, which is
why it is here: its chain cost can be set beside the judge's number.

- Checks: the signature is valid for the datum's key, over this input's
  reference and every output. So a signature cannot move the funds
  anywhere else, or be used for another locked output.
- Does not check: the other inputs, the validity range or the value.

Each locked output needs its own signature, and a second 7,856-byte
signature does not fit in the same transaction ("Headroom" below), so a
vault spends one output per transaction.

**An SLH-DSA address**: three small pieces around one verification, so
that one signature authorises a whole transaction.

- **`account-verify`** (2,520 bytes), a withdrawal script. A transaction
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
- **`account-spend`** (149 bytes), the payment script of the SLH-DSA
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

An output at the SLH-DSA address whose datum is not a 32-byte byte string
can never be spent: it is locked for good. Nobody can take it, but nobody
can get it back either.

## Three kinds of number

A reader comparing this page with the challenge will meet three kinds of
cost, and they are not the same thing.

1. **What the judge predicts.** The challenge's judge runs the record
   inside the vault on mock transactions (`wrapper-cases`) and prices it.
   Its `fidelity_wrapper_fee` is the execution fee plus the fee for the
   verifier's and the wrapper's bytes as reference scripts; it leaves out
   the fee for the size of the transaction, which here is the larger part.
2. **What evaluation of the exact transaction used.** The units the
   scripts used, evaluated on the very transaction that is submitted:
   locally (the judge's evaluator, on the demo's model of the script
   context) and by Ogmios.
3. **What the transaction declared and paid.** A transaction records only
   the units it *declares*, never the units used, and its fee is charged on
   the declared units. The fee has to be fixed before the final signature
   is made, because the signature covers the fee, and the cost of an
   SLH-DSA verification changes with the signature: the number of hash
   calls depends on the message digest. So the units are measured on a
   first draft, a margin is added, and the final signature is then checked
   to fit inside what was declared. Here the margin is 30%, not the ML-DSA
   entry's 0.5%: the units of one verification move by more than a tenth
   from one signature to the next ("Headroom" below), and signing is deterministic, so signing the
   same transaction again gives the same signature and cannot help. A final
   signature that did not fit would stop the demo before anything is
   submitted. For the account and the mint, a later run has a new validity
   bound, which they sign, so it signs a new message. The vault signs only
   its input and outputs, so its message would not change: a vault spend
   that did not fit would need different outputs. None of the 200 vault
   spends of the headroom study came close: the largest drift there was
   11.32%, against the 30% margin. The small scripts are declared at
   exactly what they use. The fee also pays for the transaction's size (44
   lovelace a byte plus a fixed 155,381) and for the bytes of the reference
   scripts it uses (15 lovelace a byte).

The signature is in the transaction itself, in a redeemer: inside Data,
its 7,856 bytes take 8,104 bytes on the wire, about 0.36 tADA of size fee.
That is why a transaction that checks one SLH-DSA signature costs more in
size than in execution. The tables "The vault, three ways" and "Headroom"
in "Results" set these side by side.

## Results

<!-- results:begin -->
<!-- Generated by `node src/report.ts` from results/preview.json, results/headroom.json, contracts/build/scripts.json and the challenge's results.jsonl. Do not edit by hand. -->

### On preview

The demo made nine transactions on preview, every one confirmed, for 5.061327 tADA in fees.
On every script run the local evaluation and Ogmios gave the same units; no transaction needed a second signature.
Nine tampered transactions were refused by both evaluators and never submitted.

- [`vault:spend-1`](https://preview.cardanoscan.io/transaction/b8948d8391b8d6303b470b4866374a3449e4d9fd215aaf65ab21095055fe634c): spent the first locked output: one SLH-DSA verification; 8,440 bytes, fee 0.937741 tADA.
- [`vault:spend-2`](https://preview.cardanoscan.io/transaction/d4bed574899e143b4b760fd911c6a47f385276309dfce420c520ec48254a5976): spent the second locked output with its own signature; 8,440 bytes, fee 0.956437 tADA.
- [`account:spend`](https://preview.cardanoscan.io/transaction/504a9eda8373f86382db5c8c3be7ffeef2c8cc7897dd67d52423c98f963d53a6): spent all three with one SLH-DSA signature; 8,660 bytes, fee 0.989264 tADA.
- [`mint:token`](https://preview.cardanoscan.io/transaction/8c92c14f4b91866299ccc80f97587a8259b4cb801f928652a475258fceea445a): minted one `SLH-DSA-128s` token under the key's own policy; 8,832 bytes, fee 0.977861 tADA.

### Transactions (9, all confirmed on preview)

The fee is what the chain charged, taken apart: "Execution" is the declared units at 0.0577 lovelace a memory unit and 0.0000721 a step, rounded up; "Size" is 44 lovelace a byte plus 155,381; "Reference scripts" is the rest, which is 15 lovelace a byte of the reference scripts the transaction uses.

| Step | What it did | Transaction | Size (bytes) | Fee (tADA) | Execution | Size | Reference scripts | Re-signs |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `publish:register` | registered account-verify's stake credential (its certifying branch ran) | [`c700d5ec…9e75`](https://preview.cardanoscan.io/transaction/c700d5eca463bd6c008875e9264d23d1c000909eaa3a77a0b0761be9607b9e75) | 2,869 | 0.290432 | 0.008551 | 0.281881 | 0.000000 | 0 |
| `publish:vault-ref` | published the vault as a reference script | [`ebab6785…832c`](https://preview.cardanoscan.io/transaction/ebab6785658b1e98a189880c966b2556be6c2304d161ea374467a1f24645832c) | 2,757 | 0.276689 | 0.000000 | 0.276689 | 0.000000 | 0 |
| `publish:account-refs` | published account-verify and account-spend as reference scripts | [`9d32ff6a…d2e3`](https://preview.cardanoscan.io/transaction/9d32ff6adead968857fec2f382c415a980b2b6aff3892fbfbcd8fa806317d2e3) | 2,978 | 0.286413 | 0.000000 | 0.286413 | 0.000000 | 0 |
| `vault:lock` | locked 10 tADA twice at the vault, datum the SLH-DSA public key | [`6518c963…c84e`](https://preview.cardanoscan.io/transaction/6518c9636b996fe024e2a47b6617018c9ddaf442dfbb93796d9de0fd0fcbc84e) | 366 | 0.171485 | 0.000000 | 0.171485 | 0.000000 | 0 |
| `account:fund` | paid three 5 tADA outputs to the SLH-DSA address | [`628f44c6…90f8`](https://preview.cardanoscan.io/transaction/628f44c65bccf42595a34a8576eaa2907d31933d607c423d40b82560ecd690f8) | 446 | 0.175005 | 0.000000 | 0.175005 | 0.000000 | 0 |
| `vault:spend-1` | spent the first locked output: one SLH-DSA verification | [`b8948d83…634c`](https://preview.cardanoscan.io/transaction/b8948d8391b8d6303b470b4866374a3449e4d9fd215aaf65ab21095055fe634c) | 8,440 | 0.937741 | 0.373485 | 0.526741 | 0.037515 | 0 |
| `vault:spend-2` | spent the second locked output with its own signature | [`d4bed574…5976`](https://preview.cardanoscan.io/transaction/d4bed574899e143b4b760fd911c6a47f385276309dfce420c520ec48254a5976) | 8,440 | 0.956437 | 0.392181 | 0.526741 | 0.037515 | 0 |
| `account:spend` | spent all three with one SLH-DSA signature | [`504a9eda…53a6`](https://preview.cardanoscan.io/transaction/504a9eda8373f86382db5c8c3be7ffeef2c8cc7897dd67d52423c98f963d53a6) | 8,660 | 0.989264 | 0.412733 | 0.536421 | 0.040110 | 0 |
| `mint:token` | minted one `SLH-DSA-128s` token under the key's own policy | [`8c92c14f…445a`](https://preview.cardanoscan.io/transaction/8c92c14f4b91866299ccc80f97587a8259b4cb801f928652a475258fceea445a) | 8,832 | 0.977861 | 0.396027 | 0.543989 | 0.037845 | 0 |

Sizes are those of the chain's copies. One transaction differs in size, by a few bytes, from the copy the demo signed and submitted: `publish:register` (signed 2,875 bytes, on chain 2,869). The transaction hash is the same, so the body is the same. In the three cases seen so far, the chain's witness set lacks set tags (CBOR tag 258) that the signed copy had; where on the way it was re-encoded was not determined. The fee, computed for the signed copy, was accepted.

### Every script run

"Used" is what evaluation of the exact submitted transaction reported: the judge's evaluator on the demo's model of the script context ("local") and the ledger's evaluator through Ogmios. "Declared" is what the transaction carries and pays for.

| Step | Script (purpose) | Local vs Ogmios | Used memory | Used steps | Declared memory | Declared steps | Declared over used (memory / steps) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| `publish:register` | account-verify (publish#0) | equal | 92,144 | 17,479,464 | 119,788 | 22,723,304 | +30.00% / +30.00% |
| `vault:spend-1` | vault (spend#0) | equal | 2,687,589 | 1,988,749,867 | 3,395,352 | 2,462,868,570 | +26.33% / +23.84% |
| `vault:spend-2` | vault (spend#0) | equal | 2,672,969 | 1,965,775,521 | 3,526,522 | 2,617,206,839 | +31.93% / +33.14% |
| `account:spend` | account-spend (spend#0) | equal | 17,769 | 8,709,848 | 17,769 | 8,709,848 | 0 / 0 |
| `account:spend` | account-spend (spend#1) | equal | 17,769 | 8,709,848 | 17,769 | 8,709,848 | 0 / 0 |
| `account:spend` | account-spend (spend#2) | equal | 17,769 | 8,709,848 | 17,769 | 8,709,848 | 0 / 0 |
| `account:spend` | account-verify (withdraw#0) | equal | 2,759,960 | 2,166,985,659 | 3,567,655 | 2,800,543,098 | +29.26% / +29.24% |
| `mint:token` | pq-mint (mint#0) | equal | 11,503 | 4,894,778 | 11,503 | 4,894,778 | 0 / 0 |
| `mint:token` | account-verify (withdraw#0) | equal | 2,699,592 | 2,071,927,423 | 3,498,927 | 2,678,527,391 | +29.61% / +29.28% |

### The vault, three ways

| Source | Memory | Steps | Execution fee (tADA) | Whole fee (tADA) |
| --- | ---: | ---: | ---: | ---: |
| Judge: the record in the challenge's wrapper, `wrapper-cases` seed 1, case w0 | 2,643,239 | 1,930,346,307 | 0.291693 | – |
| Judge: the record in the challenge's wrapper, `wrapper-cases` seed 1, case w1 | 2,624,919 | 1,906,910,770 | 0.288946 | – |
| Judge: the record in the challenge's wrapper, `wrapper-cases` seed 1, case w2 | 2,797,589 | 2,108,628,621 | 0.313453 | – |
| Judge: the record in the challenge's wrapper, `wrapper-cases` seed 1, case w3 | 2,590,789 | 1,870,702,808 | 0.284366 | – |
| Judge: `fidelity_wrapper_fee` of `cardanochest-shared-prefix`, scoring run 1 (mean) | – | – | 0.297800 | 0.335390 (no size fee) |
| Judge: `fidelity_wrapper_fee` of `cardanochest-shared-prefix`, scoring run 2 (mean) | – | – | 0.299193 | 0.336783 (no size fee) |
| Chain: `vault:spend-1`, units used (local = Ogmios: yes) | 2,687,589 | 1,988,749,867 | 0.298463 | – |
| Chain: `vault:spend-1`, units declared and fee paid | 3,395,352 | 2,462,868,570 | 0.373485 | 0.937741 |
| Chain: `vault:spend-2`, units used (local = Ogmios: yes) | 2,672,969 | 1,965,775,521 | 0.295963 | – |
| Chain: `vault:spend-2`, units declared and fee paid | 3,526,522 | 2,617,206,839 | 0.392181 | 0.956437 |

### Refused, never submitted (9)

Each case was built as a real transaction against outputs on chain, evaluated by the judge's evaluator and by Ogmios, and refused by both. Ogmios error 3010 means a script failed.

| Contract | Case | What was changed | Local evaluation | Ogmios |
| --- | --- | --- | --- | --- |
| vault | `flipped-bit` | one bit of the signature flipped | error | 3010: spend#0 failed |
| vault | `other-key` | another key's valid signature | error | 3010: spend#0 failed |
| account-verify | `flipped-bit` | one bit of the signature flipped | error | 3010: withdraw#0 failed |
| account-spend | `other-key` | another key's valid signature; account-verify accepts it, account-spend refuses its key hash | error | 3010: spend#0, spend#1, … failed |
| vault | `output-changed` | one lovelace moved from the signed output to the fee | error | 3010: spend#0 failed |
| vault | `other-output-signature` | the first output's signature used on the second | error | 3010: spend#0 failed |
| account-verify | `output-changed` | one lovelace moved from the signed output to the fee | error | 3010: withdraw#0 failed |
| account-spend | `no-withdrawal` | the withdrawal that carries the signature left out | error | 3010: spend#0, spend#1, … failed |
| pq-mint | `other-key-hash` | a policy made for another key, signed by the demo key | error | 3010: mint#0 failed |

### Scripts

| Script | Hash | Size (bytes) | Reference-script output |
| --- | --- | ---: | --- |
| vault | `94579ca02ce60a5cd2a49d9b7ee68de05f8144a09c6bfdf2e8f22cc2` | 2,498 | [`ebab6785…832c#0`](https://preview.cardanoscan.io/transaction/ebab6785658b1e98a189880c966b2556be6c2304d161ea374467a1f24645832c) |
| account-verify | `ac2689532c6d0acf71fe875849884880b736e78da2b88ffa4b02d72f` | 2,520 | [`9d32ff6a…d2e3#0`](https://preview.cardanoscan.io/transaction/9d32ff6adead968857fec2f382c415a980b2b6aff3892fbfbcd8fa806317d2e3) |
| account-spend | `5360ff85ba2107f8a3cf1787e74efd835d9a3920bfab716b41d3ade7` | 149 | [`9d32ff6a…d2e3#1`](https://preview.cardanoscan.io/transaction/9d32ff6adead968857fec2f382c415a980b2b6aff3892fbfbcd8fa806317d2e3) |
| pq-mint | `041fdcae43a27094f3cad9f654549aa556ec07957da6e53c2031f5bf` | 164 | carried in the transaction |

### Keys and addresses

|  |  |
| --- | --- |
| Operator (Ed25519 key: collateral, funding) | [`addr_test1vq037q…znlrj6`](https://preview.cardanoscan.io/address/addr_test1vq037qex5tvwqjpk2fr3tnhgr0ejhutnj0vm4jalt3p5zqcznlrj6) |
| SLH-DSA-SHA2-128s public key | `14f67c014bf844ea2ae600ba33ee6cdcb3ed5de2762ebdbeff7ed069168332dd` (32 bytes), blake2b-256 `1d910add22e71afdcb4ff50b60f5adadc6f804e3afc02c6a007d612c8dd6c9bf` |
| Vault address | [`addr_test1wz2908…plj34q`](https://preview.cardanoscan.io/address/addr_test1wz29089q9nnq5hxj5jweklhx3hs9lq2y5zwxhl0jarezessplj34q) |
| SLH-DSA address (account-spend; the datum names the key) | [`addr_test1wpfkpl…yqnc50`](https://preview.cardanoscan.io/address/addr_test1wpfkplu9hgss079reutc0e6wlkp4mx3eyzl6kuttg8f6mecyqnc50) |
| account-verify's stake address | `stake_test17zkzdz2n93ks4nm3l6r4sjvgfzqtwdh83k3t3rl6fvpdwtcgd9r5u`, registered in [`c700d5ec…9e75`](https://preview.cardanoscan.io/transaction/c700d5eca463bd6c008875e9264d23d1c000909eaa3a77a0b0761be9607b9e75) |
| Token policy (pq-mint for this key) | `041fdcae43a27094f3cad9f654549aa556ec07957da6e53c2031f5bf`, token minted in [`8c92c14f…445a`](https://preview.cardanoscan.io/transaction/8c92c14f4b91866299ccc80f97587a8259b4cb801f928652a475258fceea445a) |

### Headroom: 200 keys

Each of 200 fresh keys signed the demo's three kinds of signed transaction, each settled offline as the demo settles it (`src/headroom.ts`). Over a limit: 0 vault spends, 0 account spends and 0 mints of 200. From the first draft to the signed transaction the verifier's units moved by between −10.56% and +14.13%; the declared units are the first draft's plus 30%.

| Transaction | Units | Min | Median | 99th percentile | Max | Limit | Smallest spare |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| vault spend | memory | 2,542,839 | 2,686,679 | 2,830,119 | 2,838,329 | 16,500,000 | 13,661,671 (82.80%) |
| vault spend | steps | 1,811,891,431 | 1,978,324,068 | 2,144,711,392 | 2,156,118,321 | 10,000,000,000 | 7,843,881,679 (78.44%) |
| account spend (account-verify and three account-spend) | memory | 2,604,467 | 2,757,317 | 2,873,327 | 2,916,767 | 16,500,000 | 13,583,233 (82.32%) |
| account spend (account-verify and three account-spend) | steps | 1,954,794,642 | 2,132,895,704 | 2,264,181,753 | 2,312,215,575 | 10,000,000,000 | 7,687,784,425 (76.88%) |
| mint (pq-mint and account-verify) | memory | 2,573,655 | 2,712,295 | 2,815,185 | 2,841,715 | 16,500,000 | 13,658,285 (82.78%) |
| mint (pq-mint and account-verify) | steps | 1,911,450,938 | 2,077,011,514 | 2,185,568,591 | 2,220,747,423 | 10,000,000,000 | 7,779,252,577 (77.79%) |

Size: the operator's key witness adds at most 110 bytes. The fee is what preview's protocol parameters charge for that transaction.

| Transaction | Size without the key witness (bytes) | With it, at most | Limit | Smallest spare | Fee (tADA), min / median / max |
| --- | ---: | ---: | ---: | ---: | ---: |
| vault spend | 8,334 | 8,444 | 16,384 | 7,940 (48.46%) | 0.926074 / 0.953158 / 0.979413 |
| account spend (account-verify and three account-spend) | 8,554 | 8,664 | 16,384 | 7,720 (47.12%) | 0.955800 / 0.981501 / 1.006225 |
| mint (pq-mint and account-verify) | 8,726 | 8,836 | 16,384 | 7,548 (46.07%) | 0.942021 / 0.978313 / 1.005021 |
<!-- results:end -->

## Headroom

A transaction may be at most 16,384 bytes and use at most 16,500,000
memory units and 10,000,000,000 steps. For SLH-DSA the size is what
binds. [`src/headroom.ts`](src/headroom.ts) settles the demo's three
kinds of signed transaction (a vault spend, the account spend and the
mint) for each of 200 fresh keys, offline, exactly as the demo settles
them: the same plans, the judge's evaluator, `cardano-cli` and preview's
protocol parameters. None of the 200 went over a limit. The
transactions' sizes do not depend on the key: the largest, the mint, is at
most 8,836 bytes with its key witness, 54% of the 16,384-byte limit,
and another 8,104 bytes would take even the smallest of them over it. So
each transaction carries one signature. The budget is far from binding:
the dearest transaction used at most 18% of the memory limit and
23% of the steps, and the verifier's units moved from a first draft to
the signed transaction by at most 14.1%, inside the 30% margin. The
study's transactions cost from 0.93 to 1.01 tADA in fees, most of
it for their size. The tables at the end of "Results" have the
distribution; the samples are in
[`results/headroom.json`](results/headroom.json).

## What this demo cannot do

- **Every transaction still carries one Ed25519 signature.** A transaction
  that runs scripts must offer collateral, and collateral must be an output
  locked by a key, not by a script. So each transaction here is also signed
  by the operator's ordinary Ed25519 key. The operator also pays for
  everything that is not a script spend (publishing, locking, funding and
  the mint's fee); the vault and account spends pay their fees out of the
  funds they unlock. The SLH-DSA signature decides who may spend the
  script outputs; it does not make the transaction free of Ed25519.
- **The signature cannot cover the transaction id.** The id is the hash
  of the transaction body, and the body includes a hash of the redeemers.
  The signature sits in a redeemer, so a signature over the id would have
  to be known before it was made. The contracts sign a hash of
  transaction fields instead: the vault, the spent reference and the
  outputs; the account, every field a script can see except the redeemers,
  the datums and the id.
- **One signature per transaction.** The limit is the transaction's size,
  not its budget (see "Headroom").

## Check it yourself

From this directory, with the tools of "Replay" below installed:

- `node --test "test/*.test.ts"` runs this entry's tests, including every
  refusal case on built contexts, each step's transactions settled offline
  with the real judge and `cardano-cli`, and the check that the generated
  part of this page matches the results files; `npm test` in `outcomes/`
  runs them together with the tests of the shared library,
  [`../lib/`](../lib/).
- `node src/report.ts --check` says whether the generated part is current.
- `./verifier/check.sh` proves the verifier is the record, byte for byte.
- `node src/headroom.ts --n 200 --out /tmp/headroom.json` reruns the
  headroom study (several minutes on several cores: each signature takes
  over a second to make), and `cmp /tmp/headroom.json results/headroom.json`
  shows it is the same file byte for byte.

## Replay

The demo is a dry run unless told otherwise: `node demo.ts <step>` builds
the next transaction of the step, signs its SLH-DSA message, evaluates it
locally and through Ogmios, prints it and stops, without signing with the
operator's key, submitting or recording anything. The only file it writes
is the SLH-DSA key's seed, made on first use (see below). `node demo.ts
<step> --submit` signs, submits and records it.

You need:

- Node 24, `cardano-cli` 11.0.0.0 and `aiken` 1.1.21 on your `PATH`;
- the judge's binaries: run `challenges/plutus-slh-dsa/setup.sh` from the
  repository root (it builds them with Rust);
- `npm ci --ignore-scripts` in `outcomes/`, the parent directory (one
  package for every entry and the shared library);
- a keys directory, `~/.config/improve-blue/preview-demo/` (or set
  `PQ_DEMO_KEYS`), holding `operator.skey`, `operator.vkey` and
  `operator.addr` for a preview (`addr_test…`) address funded from the
  preview faucet, about 100 tADA. The SLH-DSA key's seed, `slhdsa.seed`
  (48 bytes), is made there on first use. Keep this directory out of git.
- once this entry's run is recorded, a new results file: set
  `PQ_DEMO_RESULTS` to a path outside the repository. With other keys, the
  demo refuses to use the committed record and says so before building
  anything.

Then, from this directory:

```sh
export PQ_DEMO_RESULTS=$HOME/preview-demo/plutus-slh-dsa/preview.json
node demo.ts status
node demo.ts setup --submit
node demo.ts all
node demo.ts all --submit
```

`setup` gives the operator a 10 tADA output to use as collateral, if it has
none; every other step stops and says so until it exists. `all` runs
`setup`, `publish`, `vault`, `account` and `mint` in order and skips what
the results file lists as confirmed; a step that was interrupted picks up
where it stopped. A dry run stops at the first transaction it cannot
submit, so a step that needs an earlier step's outputs on chain can only be
dry-run once that step is confirmed.

With another operator key, a replay differs from the recorded run in three
ways. The stake credential of `account-verify` is registered on preview
once, whoever registered it, so the registration is skipped. The reference
scripts are looked for only at the operator's own address, so `publish`
puts new copies there, which locks about 12 tADA in each of the two larger
ones (they stay the operator's). And a new SLH-DSA key gives a new
`pq-mint` policy.

## Files

| Path | What it is |
| --- | --- |
| [`verifier/`](verifier/) | the record's program, where it came from, and a check that it is unchanged |
| [`contracts/`](contracts/) | the build script, and the built scripts with their hashes (the wrappers' UPLC text is in [`../lib/contracts/`](../lib/contracts/)) |
| [`demo.ts`](demo.ts), [`src/steps/`](src/steps/) | the demo and what its steps run with; the steps are in [`../lib/src/steps/`](../lib/src/steps/) |
| [`src/`](src/) | SLH-DSA signing, the entry's description for the library, headroom and this report |
| [`../lib/`](../lib/) | shared with the other entries: the transaction model, script context, settling, chain access (Koios), results, and their tests |
| [`results/`](results/) | `headroom.json`, the headroom study; `preview.json`, written by the run on preview: transactions, units, fees, refusals, scripts, the public key, the judge's numbers |
| [`test/`](test/) | the tests |

## Credits and licence

The verifier is cardanochest's
[`cardanochest-shared-prefix`](https://github.com/Ryun1/improve.blue/pull/37),
which builds on Ryun1's
[`ryun1-try-20261206`](https://github.com/Ryun1/improve.blue/pull/33),
which builds on thenic95's
[`thenic95-uplc-simd-bitpack`](https://github.com/Ryun1/improve.blue/pull/31),
which builds on the challenge's baseline; the vault is the challenge
judge's example wrapper. Everything here, the verifier included, is under
the Apache-2.0 licence of the repository ([`LICENSE`](../../LICENSE)).
