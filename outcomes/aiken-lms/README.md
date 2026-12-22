# A one-time signature, used one leaf at a time, on Cardano

This entry puts the cheapest LMS verifier written for the
[aiken-lms challenge](https://improve.blue/aiken-lms/index.html) on
improve.blue, byte for byte as it won, into a contract on Cardano's
preview testnet: a lock whose datum carries a counter, spent again and
again, each spend signed at a fresh leaf of a hash-based, post-quantum key.
"Results" below is generated from the recorded evidence: it says whether
the demo has run on preview yet and, once it has, links every transaction.

> **Warning.** Nothing here is audited. The contract is a demonstration on
> a test network with test ada (tADA), and the challenge's own README says
> of it: "Do not deploy it." It is not safe for real funds: do not use it
> on mainnet or build a product on it. What it checks, and what it does
> not, is listed under "The contract" below.

## Where to look

Under "Results":

- **Transactions**: lock A, three spends of it in a chain, lock B (whose
  counter starts ahead of the key), the spend of B, and the spend that
  closes A, each with the leaf it was signed at, its size and its fee
  taken apart.
- **Leaves of the key**: every leaf that signed, what it signed for, and
  the leaves skipped. Each leaf signed one message.
- **Refused, never submitted**: five tampered spends (a flipped bit, outputs
  changed after signing, a published signature replayed, a counter that
  does not advance, and a leaf behind the counter), each refused by the
  judge's evaluator and by the chain's own evaluator.

Every table under "Results" is generated from [`results/`](results/) by
[`src/report.ts`](src/report.ts).

## LMS, and what "one-time" means for a signer

LMS (Leighton-Micali signatures, [RFC 8554](https://www.rfc-editor.org/rfc/rfc8554))
is a signature scheme built from a hash function alone, SHA-256 here. Its
security rests on the hash, not on factoring or discrete logarithms, so a
quantum computer does not break it the way it would break Ed25519.

An LMS key is a Merkle tree. Each of its leaves is a one-time key (an
LM-OTS key): a signature at a leaf gives away part of that leaf's secret,
chosen by the message. One signature at a leaf is safe. Two signatures of
two different messages at the same leaf give away enough that anyone can
forge a third. The public key is the root of the tree, and a signature
carries its leaf's index, the one-time signature and the path to the root.

The parameters here are those of the challenge: HSS with one level,
`LMS_SHA256_M32_H10` (a tree of height 10, so 1,024 leaves) and
`LMOTS_SHA256_N32_W4`. That gives a 60-byte public key and a 2,512-byte
signature. The key signs at most 1,024 times, ever.

So the signer has state, and the state is the part that must be right. It
is [`src/signer.ts`](src/signer.ts), and it keeps, beside the key's seed
(`lms.seed`) in the keys directory, a state file (`lms.state.json`): the
first leaf not yet used, and for every leaf used, the message it is bound
to. Its rules, each pinned by a test in [`test/signer.test.ts`](test/signer.test.ts):

1. The state is written to a temporary file, flushed, renamed over the old
   one, and the directory flushed, before a signature is returned. The
   flushes are Node's `fsync`, which on macOS Node makes an `F_FULLFSYNC`,
   so the drive's write cache is emptied too. The signer's state in memory
   changes only once that write has returned. A crash between the write and
   the signature leaves the leaf bound to its message, never free.
   Before each write it checks that it still holds the lock (rule 6) and
   that the state on disk is the one it last read or wrote, and refuses
   otherwise.
2. Asked to sign a message a leaf is already bound to, it returns that
   same signature again (signing is deterministic: the randomizer of each
   signature is derived from the seed and the leaf, as RFC 8554 Appendix A
   derives the private keys). Asked to sign any other message, it binds the
   next leaf to it, writes the state, and only then signs.
3. It never signs a new message at a leaf earlier than its state, never
   signs two messages at one leaf, and refuses when the 1,024 leaves are
   used. It
   refuses a seed whose state file is missing, a state older than what the
   results file records, and a new key where the results file records
   leaves.
4. It can skip forward to a later leaf (see "The counter"), never back.
5. Neither the seed nor the state is printed, logged, written to the
   results or put in git. The results file records which leaf each
   transaction and each refusal used, which is public anyway: every
   signature carries its leaf.
6. One process at a time: while a run uses the signer it holds a lock file,
   `lms.lock`, in the keys directory, so two runs cannot both sign at the
   same next leaf. A run removes its lock when it ends, also on Ctrl-C. A
   lock left by a run that was killed is not taken over, because two runs
   doing that at once could both go on: the signer refuses and names the
   file. After a crash its process id may belong to another program; the
   refusal says how to tell. Delete the file only when no other run uses
   this keys directory, on this machine or another, and run again.

The LMS code, [`src/lms.ts`](src/lms.ts), is checked against both test
cases of RFC 8554 Appendix F (one of whose trees uses exactly this
parameter set: the tree generated from its published seed has the published
root and signs byte for byte as published), against the challenge judge's
217 verify cases, and against the record itself, which returns the right
leaf for its signatures.

## What the challenge did

The aiken-lms challenge asked for the cheapest LMS verifier in Plutus V3,
written in Aiken and priced at mainnet fees by a judge. Its baseline costs
643,118 lovelace (about 0.643 ₳) per verification on the judge's workload
([`README.md`](../../challenges/aiken-lms/README.md) of the challenge).

Between 5 and 7 December 2026, 3 people sent 10 submissions
([`results.jsonl`](../../challenges/aiken-lms/results.jsonl)). As of
22 December 2026, the
record is [`cardanochest-marker-byte`](https://github.com/Ryun1/improve.blue/pull/42) by cardanochest,
which builds on cardanochest's
[`cardanochest-one-stride`](https://github.com/Ryun1/improve.blue/pull/38),
[`cardanochest-mask-helper`](https://github.com/Ryun1/improve.blue/pull/36)
and [`cardanochest-try-20261206`](https://github.com/Ryun1/improve.blue/pull/34),
which build in turn on thenic95's
[`thenic95-try-20261206`](https://github.com/Ryun1/improve.blue/pull/30),
which builds on the baseline. It holds the record with a `fee_ratio`
(the baseline's fee divided by the entry's) of 6.88; its two scoring runs
measured 6.88 and 6.88. At that ratio a verification costs about 0.093 ₳.

The verifier used here is the record's program unchanged, 1,193 bytes of
flat. [`verifier/PROVENANCE.md`](verifier/PROVENANCE.md) says where it
came from, and [`verifier/check.sh`](verifier/check.sh) rebuilds it from
the challenge's baseline and the record's patch and compares every byte.

## The counter, and what the chain of spends shows

The record does not answer yes or no: given a key, a message and a
signature, it returns the signature's leaf index, or −1 if the signature
is not valid. The challenge's example contract uses that index as a
counter. An output locked there carries the datum `Constr 0 [B pk, I next]`:
the key, and the first leaf the lock will still accept. A spend is valid
only if the signature is valid, at a leaf `q` with `q ≥ next`, and the
transaction's first output carries the datum `Constr 0 [B pk, I (q + 1)]`.

So a lock is a chain: each spend continues it with the counter past the
leaf just used, and a leaf that has spent it once can never spend it again.
This is the chain shown under "Results": lock A starts at counter 0, and
each spend pays 1 tADA to the operator, pays its fee out of the lock, and
continues the lock with the rest.

**Skipping leaves is allowed; going back is not.** A spend may use any leaf
at or past the counter, so a signer whose next leaf is behind a lock's
counter skips forward to it, and the leaves in between are never used.
Lock B shows this: it is made with its counter 8 past the signer's next
leaf, as if those leaves had been used elsewhere. A fresh leaf behind that
counter signs a spend of B, and the contract refuses it; only then does the
signer skip to B's counter and spend B there.

## The order of leaves

On a run in which every step is first tried as a dry run and then
submitted, the leaves go:

| Leaf | Used for |
| ---: | --- |
| 0 | `spend:1`; the `flipped-bit` and `outputs-changed` refusals present this same signature, tampered; the `replay` refusal presents it again, after it is on chain, against the lock `spend:1` made |
| 1 | the `wrong-counter` refusal (a fresh leaf: its outputs are not `spend:2`'s) |
| 2 | `spend:2` |
| 3 | `spend:3` |
| 4 | the `leaf-behind-counter` refusal against lock B, whose counter is 12 |
| 5 to 11 | skipped, never used |
| 12 | `ahead:spend`, the spend of lock B |
| 13 | `close`, the last spend of lock A |

The table "Leaves of the key" under "Results" shows the leaves the run
actually used. The rules above make the order safe however a step is
interrupted or re-run:

- A dry run signs. Its spend is then built the same way when the step is
  run with `--submit` (same outputs, same fee), so the signer gives back
  the same leaf and signature. A dry run whose spend differs from every
  one signed before (outputs, fee) takes a new leaf; that leaf is lost,
  never reused for another message.
- A refusal recorded with `--submit` is not built or signed again.
- `flipped-bit` and `outputs-changed` reuse the signature of the spend
  about to be made; no other leaf signs for them.
- `wrong-counter` and `leaf-behind-counter` each bind one fresh leaf to
  their own outputs; a re-run before they are recorded asks for the same
  message, and gets the same leaf back, whatever was signed since.
- The signer skips to lock B's counter only after the `leaf-behind-counter`
  refusal is recorded, so a dry run never skips.
- A step stopped after its leaf is bound and before its transaction is
  submitted (an evaluation that fails, a network error) gets the same leaf
  back when run again. A transaction refused on submission keeps its leaf
  bound to its message, and the re-run signs the same message at it again.
  A transaction that may have reached the chain stays recorded as pending,
  with its leaf, until the next run finds it on chain or sees it expire.

[`test/steps.test.ts`](test/steps.test.ts) runs the whole demo on an
offline copy of preview (real transactions, real evaluation, the real
signer; only the chain is faked), and these interruptions, and checks
after each that no leaf is bound to two messages.

## The contract

> **Warning, again.** This is a demonstration, not audited and not a
> recommended design. It ran on a testnet only.

**Vault** (1,400 bytes). The challenge's own example contract,
[`judge/wrapper/wrapper.uplc`](../../challenges/aiken-lms/judge/wrapper/wrapper.uplc),
unchanged, applied to the record by
[`contracts/build.ts`](contracts/build.ts); the built script is in
[`contracts/build/`](contracts/build/). It is exactly what the challenge's
`fidelity_wrapper_fee` prices, so its cost on chain can be set beside the
judge's number. It computes the message itself: the blake2b-256 hash of
the spent output's reference and all the transaction's outputs.

- Checks: the signature is valid for the datum's key over that message, at
  a leaf at or past the counter (never on the verifier's −1), and the first
  output's inline datum is the key with the counter past that leaf.
- Does not check: the first output's address or value, the other outputs,
  the other inputs, or the validity range.

**The first output's datum, not where it goes.** The contract asks only
that the first output carry the right datum. In the chain spends that
output goes back to the vault and continues the lock, because the signed
outputs say so. The spends of lock B and the last spend of lock A send
everything to the operator's own address instead, in one output that
carries the datum `Constr 0 [B pk, I (q + 1)]`: the contract accepts it,
and the lock ends there. That output is an ordinary output of the
operator's key, datum and all. Nobody else can do this: the signature
covers every output, and only the key's holder can sign.

**The counter is per output, not per key.** This is the judge's own
caveat. Nothing ties two locks under one key together: each accepts any
leaf at or past its own counter. A spend of one lock and a spend of another
need two signatures, at two leaves or at one. At one leaf they are two
messages (each signature covers its own output's reference), which is
exactly what an LMS leaf must never do: after that, anyone can forge at
that leaf against any lock whose counter is at most that leaf. And one
transaction can spend two locks with one leaf and one continuing output
(the contract does not check values). The challenge's advice is to keep
one lock per key, or to bind the lock with a thread token.

This demo has two locks under one key, A and B, on purpose. That is safe
here only because the signer never signs two messages at one leaf, whatever
lock the message is for: every leaf, on either lock, is used once, and the
results show which. The safety comes from the signer, not from the
contract.

**`LMS_SHA256_M32_H10` has 1,024 leaves.** A lock whose counter reaches
1,024 can never be spent again.

## Why there is no account or mint here

The ML-DSA entry also signs a whole transaction from a withdrawal script,
and mints a token under a policy only its key can use
([`../plutus-ml-dsa-44/`](../plutus-ml-dsa-44/)). Both are stateless: they
accept any valid signature by the key. For a one-time scheme that is not
enough. A stateless script cannot remember which leaves were used, so it
would accept a signature at any leaf, used or not; if a leaf were ever used
twice, a forgery at that leaf would be accepted too. The lock's counter is
the chain remembering, and it is why the challenge's contract is a lock. A
mint or an account for LMS would need such state of its own (a counter
kept in an output the script also checks), which is another contract, not
this record's wrapper.

## Fee first

The signed message covers the outputs, and every spend pays its fee out of
the lock, so the fee is in the signed outputs. The fee depends on the
transaction's size and its declared execution units, so both must be fixed
before the one signature is made:

1. **Declared units** come from [`results/headroom.json`](results/headroom.json):
   the largest units any of its spends used, plus 5%. Every vault spend
   declares that same bound, whatever its signature will cost.
2. **The fee**: a draft of the spend with a signature-sized placeholder and
   the longest counter datum gives the size, and the ledger's minimum fee
   for that size and those units is the fee.
3. **The signature**: with the fee fixed, the outputs are fixed, and the
   signer signs them once.
4. **The checks**: the signed transaction must succeed locally within its
   declared units, its minimum fee must not be more than its fee, and
   Ogmios (the ledger's evaluator) must give exactly the local units. Only
   then, and only with `--submit`, is it signed with the operator's key and
   submitted.

If a spend's units were ever over what it declared, the step would stop
before submitting it; the leaf would stay used. The study's margin makes
that very unlikely. The results record, for each spend, the fee paid, the
minimum fee of the transaction as signed, the units declared and the units
used.

## Results

<!-- results:begin -->
<!-- Generated by `node src/report.ts` from results/preview.json, results/headroom.json and the challenge's results.jsonl. Do not edit by hand. -->

### Transactions (8, all confirmed on preview)

The fee is what the chain charged, taken apart: "Execution" is the declared units at 0.0577 lovelace a memory unit and 0.0000721 a step, rounded up; "Size" is 44 lovelace a byte (of the copy that was signed) plus 155,381; "Reference scripts" is 15 lovelace a byte of the reference script the transaction uses, which for a vault spend is its minimum fee less those two, and for any other step the rest of the fee. "Minimum fee" is the ledger's minimum for the signed vault spend as submitted. The fee paid was fixed before signing, from a draft with the longest counter datum, so it can be a few bytes' worth above that minimum: "Above the minimum" is the difference.

| Step | What it did | Leaf | Transaction | Size (bytes) | Fee (tADA) | Minimum fee | Execution | Size | Reference scripts | Above the minimum |
| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `publish` | published the vault as a reference script | – | [`2788de25…d214`](https://preview.cardanoscan.io/transaction/2788de258f78101e66da7a7354a0b11690dc7ef67321b00e89a6c05ec4a3d214) | 1,659 | 0.228377 | – | 0.000000 | 0.228377 | 0.000000 | – |
| `lock` | locked 10 tADA at the vault as lock A, counter 0 | – | [`2ea7040f…1f53`](https://preview.cardanoscan.io/transaction/2ea7040f12757bdcd952829214990ed480fa4f7d95789dfadff23b684c2c1f53) | 319 | 0.169417 | – | 0.000000 | 0.169417 | 0.000000 | – |
| `spend:1` | spent lock A: 1 tADA to the operator, the rest continues | 0 | [`679a5786…2eae`](https://preview.cardanoscan.io/transaction/679a578645dc71eb3037e4ccf8e9033c7365e10f83e8ce363c7e55e8fa092eae) | 3,042 | 0.404284 | 0.404196 | 0.093922 | 0.289229 | 0.021045 | 0.000088 |
| `spend:2` | spent lock A again, from the output spend:1 made | 2 | [`deab77ec…2e47`](https://preview.cardanoscan.io/transaction/deab77eca679aba853bc0a6302235cbf12820008a285aebb3e8dbed36eac2e47) | 3,042 | 0.404284 | 0.404196 | 0.093922 | 0.289229 | 0.021045 | 0.000088 |
| `spend:3` | spent lock A a third time | 3 | [`408d46ad…3522`](https://preview.cardanoscan.io/transaction/408d46adfdc383f98728d7dbd8ddfa7b11e7cf858995751eef9030c725a83522) | 3,039 | 0.404284 | 0.404196 | 0.093922 | 0.289229 | 0.021045 | 0.000088 |
| `ahead:lock` | locked 5 tADA as lock B, its counter 8 past the signer's next leaf | – | [`046fd4e0…3931`](https://preview.cardanoscan.io/transaction/046fd4e0a2081ad386ca5cd7b0c2a1cf4a0a3923790b9117e5332ce918893931) | 319 | 0.169417 | – | 0.000000 | 0.169417 | 0.000000 | – |
| `ahead:spend` | spent lock B at its counter's leaf, after the skip, to the operator | 12 | [`e8a55917…f026`](https://preview.cardanoscan.io/transaction/e8a55917cccbc4006618f51ccdecec6214a21aaa5f802581d3a3a3657368f026) | 3,002 | 0.402656 | 0.402568 | 0.093922 | 0.287601 | 0.021045 | 0.000088 |
| `close` | spent lock A's last output to the operator | 13 | [`5c63e2e8…41ca`](https://preview.cardanoscan.io/transaction/5c63e2e8521e60dbd12b9299fcf90db6f4d637a587b59599ff220631320b41ca) | 3,005 | 0.402656 | 0.402568 | 0.093922 | 0.287601 | 0.021045 | 0.000088 |

Sizes are those of the chain's copies. 2 transactions differ in size, by a few bytes, from the copy the demo signed and submitted: `spend:3` (signed 3,042 bytes, on chain 3,039), `ahead:spend` (signed 3,005 bytes, on chain 3,002). The transaction hash is the same, so the body is the same. In the three cases seen so far, the chain's witness set lacks set tags (CBOR tag 258) that the signed copy had; where on the way it was re-encoded was not determined. The fee, computed for the signed copy, was accepted.

### Every vault spend

"Used" is what evaluation of the exact submitted transaction reported: the judge's evaluator on the demo's model of the script context ("local") and the ledger's evaluator through Ogmios. "Declared" is what the transaction carries and pays for: the bound in `results/headroom.json`, the same for every spend, fixed before the fee and the signature.

| Step | Leaf | Local vs Ogmios | Used memory | Used steps | Declared memory | Declared steps | Declared over used (memory / steps) |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| `spend:1` | 0 | equal | 797,974 | 429,032,664 | 949,823 | 542,537,181 | +19.03% / +26.46% |
| `spend:2` | 2 | equal | 815,168 | 444,507,614 | 949,823 | 542,537,181 | +16.52% / +22.05% |
| `spend:3` | 3 | equal | 827,747 | 453,252,465 | 949,823 | 542,537,181 | +14.75% / +19.70% |
| `ahead:spend` | 12 | equal | 788,809 | 409,409,882 | 949,823 | 542,537,181 | +20.41% / +32.52% |
| `close` | 13 | equal | 824,621 | 440,935,839 | 949,823 | 542,537,181 | +15.18% / +23.04% |

### Leaves of the key (1,024 in all)

Every leaf the results file records, and what for: the leaf of each submitted transaction and of each refusal. Dry runs sign with the LMS key too and record nothing in the results file, so a leaf "not used by any recorded transaction or refusal" may still have been bound by a dry run; the signer's state, kept with the seed and not published, holds every leaf it bound.

| Leaf | Signed for |
| ---: | --- |
| 0 | `spend:1` (submitted); refusal `flipped-bit`; refusal `outputs-changed`; refusal `replay` |
| 1 | refusal `wrong-counter` |
| 2 | `spend:2` (submitted) |
| 3 | `spend:3` (submitted) |
| 4 | refusal `leaf-behind-counter` |
| 5 to 11 | not used by any recorded transaction or refusal |
| 12 | `ahead:spend` (submitted) |
| 13 | `close` (submitted) |

### The vault, three ways

| Source | Memory | Steps | Execution fee (tADA) | Whole fee (tADA) |
| --- | ---: | ---: | ---: | ---: |
| Judge: the record in the challenge's wrapper, `wrapper-cases` seed 1, case w0 | 824,939 | 452,648,100 | 0.080235 | – |
| Judge: the record in the challenge's wrapper, `wrapper-cases` seed 1, case w1 | 787,603 | 421,025,485 | 0.075801 | – |
| Judge: the record in the challenge's wrapper, `wrapper-cases` seed 1, case w2 | 856,612 | 477,526,170 | 0.083856 | – |
| Judge: the record in the challenge's wrapper, `wrapper-cases` seed 1, case w3 | 828,155 | 453,489,662 | 0.080481 | – |
| Judge: `fidelity_wrapper_fee` of `cardanochest-marker-byte`, scoring run 1 (mean) | – | – | 0.078893 | 0.100013 (no size fee) |
| Judge: `fidelity_wrapper_fee` of `cardanochest-marker-byte`, scoring run 2 (mean) | – | – | 0.076026 | 0.097146 (no size fee) |
| Chain: `spend:1`, units used (local = Ogmios: yes) | 797,974 | 429,032,664 | 0.076977 | – |
| Chain: `spend:1`, units declared and fee paid | 949,823 | 542,537,181 | 0.093922 | 0.404284 |
| Chain: `spend:2`, units used (local = Ogmios: yes) | 815,168 | 444,507,614 | 0.079085 | – |
| Chain: `spend:2`, units declared and fee paid | 949,823 | 542,537,181 | 0.093922 | 0.404284 |
| Chain: `spend:3`, units used (local = Ogmios: yes) | 827,747 | 453,252,465 | 0.080441 | – |
| Chain: `spend:3`, units declared and fee paid | 949,823 | 542,537,181 | 0.093922 | 0.404284 |
| Chain: `ahead:spend`, units used (local = Ogmios: yes) | 788,809 | 409,409,882 | 0.075033 | – |
| Chain: `ahead:spend`, units declared and fee paid | 949,823 | 542,537,181 | 0.093922 | 0.402656 |
| Chain: `close`, units used (local = Ogmios: yes) | 824,621 | 440,935,839 | 0.079373 | – |
| Chain: `close`, units declared and fee paid | 949,823 | 542,537,181 | 0.093922 | 0.402656 |

### Refused, never submitted (5)

Each case was built as a real transaction against an output on chain, evaluated by the judge's evaluator and by Ogmios, and refused by both. Ogmios error 3010 means a script failed.

| Case | What was presented | Leaf of the signature | Local evaluation | Ogmios |
| --- | --- | ---: | --- | --- |
| `flipped-bit` | the spend's own signature with one bit flipped | 0 | error | 3010: spend#0 failed |
| `outputs-changed` | the spend's own signature, one lovelace moved between the signed outputs | 0 | error | 3010: spend#0 failed |
| `replay` | the previous spend's published signature, against the lock it made | 0 | error | 3010: spend#0 failed |
| `wrong-counter` | a fresh leaf over outputs whose continuing datum keeps the counter at that leaf | 1 | error | 3010: spend#0 failed |
| `leaf-behind-counter` | a fresh leaf, below lock B's counter | 4 | error | 3010: spend#0 failed |

### Scripts

| Script | Hash | Size (bytes) | Reference-script output |
| --- | --- | ---: | --- |
| vault | `d19076cc33f13a2dd79fa7f4edce88d622928ebc101ae587cd529522` | 1,400 | [`2788de25…d214#0`](https://preview.cardanoscan.io/transaction/2788de258f78101e66da7a7354a0b11690dc7ef67321b00e89a6c05ec4a3d214) |

### Keys and addresses

|  |  |
| --- | --- |
| Operator (Ed25519 key: collateral, funding, the payments) | [`addr_test1vq037q…znlrj6`](https://preview.cardanoscan.io/address/addr_test1vq037qex5tvwqjpk2fr3tnhgr0ejhutnj0vm4jalt3p5zqcznlrj6) |
| LMS public key | 60 bytes, `000000010000000600000003786055d27063cbc24f3146f4404efe17a8cf299be6f342c246dfaf8e9b77c0ad9480586425f93c826f828f2c5395dac6` |
| Vault address (locks A and B) | [`addr_test1wrgeqa…lvl7hl`](https://preview.cardanoscan.io/address/addr_test1wrgeqakvx0cn5twhn7nlfmww3rtz9y5whsgp4ev8e4ff2gslvl7hl) |

### Headroom: 1,000 spends, 50 keys × 20 leaves

Over the limits: 0 of 2,000 evaluations. Every vault spend declares the larger maximum of the two shapes plus 5.00%: 949,823 memory and 542,537,181 steps.

| Transaction | Units | Min | Median | 99th percentile | Max | Declared by every spend | Limit | Max of limit |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| chain spend (lock continues, operator paid) | memory | 745,051 | 822,507 | 883,269 | 900,971 | 949,823 | 16,500,000 | 5.46% |
| chain spend (lock continues, operator paid) | steps | 387,957,924 | 452,162,463 | 501,013,455 | 516,702,077 | 542,537,181 | 10,000,000,000 | 5.17% |
| last spend (one output, to the operator) | memory | 754,096 | 823,613 | 884,275 | 904,593 | 949,823 | 16,500,000 | 5.48% |
| last spend (one output, to the operator) | steps | 384,148,976 | 440,617,671 | 489,265,845 | 505,737,235 | 542,537,181 | 10,000,000,000 | 5.06% |
<!-- results:end -->

## Headroom

A transaction may use at most 16,500,000 memory units and 10,000,000,000
steps. The record's verification uses a small part of that, but its cost
changes with every signature, and the demo must declare its units before
it signs. [`src/headroom.ts`](src/headroom.ts) measures it locally with the
judge's evaluator over 1,000 spends: 50 keys, 20 leaves each,
each spend evaluated in both of the demo's shapes (a chain spend, and a
last spend to the operator). The bound every spend declares is the larger
maximum of the two, plus 5%. The table at the end of "Results" has the
distribution; the samples are in
[`results/headroom.json`](results/headroom.json).

## What this demo could not do

- **Every transaction still carries one Ed25519 signature.** A transaction
  that runs scripts must offer collateral, and collateral must be an output
  locked by a key, not by a script. So each transaction here is also signed
  by the operator's ordinary Ed25519 key. The operator also paid for the
  transactions that run no script (publishing and the two locks; the
  collateral output was made before this run);
  the vault spends paid their fees out of the locks. The LMS signature
  decides who may spend the locks; it does not make the transaction free of
  Ed25519.
- **The signature cannot cover the transaction id.** The id is the hash of
  the transaction body, which includes a hash of the redeemers, and the
  signature sits in a redeemer. The contract signs the spent reference and
  the outputs instead.
- **The key wears out.** 1,024 signatures, then a new key is needed, and a
  lock under the old key whose counter has reached 1,024 is stuck.
- **The state is the key's safety.** Losing `lms.state.json`, or restoring
  an old copy, is the one way this signer could be made to reuse a leaf. It
  refuses to start without its state, and refuses a state older than the
  results file, but a backup restored over a newer state with no results
  recorded since would not be caught. Keep it with the seed, and never
  roll it back. `node demo.ts status` prints the signer's next leaf (public:
  every signature carries its leaf), so it can be noted after each run.

## Check it yourself

From this directory, with the tools of "Replay" below installed:

- `node --test "test/*.test.ts"` runs this entry's tests (the LMS code
  against RFC 8554 and the judge, the signer's rules, the whole demo on an
  offline copy of preview, and the check that these tables match the
  results files); `npm test` in `outcomes/` runs them together with the
  tests of the shared library, [`../lib/`](../lib/).
- `node src/report.ts --check` says whether the tables are current.
- `./verifier/check.sh` proves the verifier is the record, byte for byte.
- `node src/headroom.ts --keys 50 --leaves 20 --out /tmp/headroom.json`
  reruns the headroom study (a minute or two on several cores), and
  `cmp /tmp/headroom.json results/headroom.json` shows it is the same file
  byte for byte.

## Replay

The demo is a dry run unless told otherwise: `node demo.ts <step>` builds
the next transaction of the step, evaluates it locally and through Ogmios,
prints it and stops, without signing with the operator's key, submitting or
recording anything. **A dry run does sign with the LMS key**, and its leaf
is recorded in the state (see "The order of leaves"). `node demo.ts <step>
--submit` signs with the operator's key, submits and records.

You need:

- Node 24, `cardano-cli` 11.0.0.0 and `aiken` 1.1.21 on your `PATH`;
- the judge's binaries: run `challenges/aiken-lms/setup.sh` from the
  repository root (it builds them with Rust);
- `npm ci --ignore-scripts` in `outcomes/`, the parent directory (one
  package for every entry and the shared library);
- a keys directory, `~/.config/improve-blue/preview-demo/` (or set
  `PQ_DEMO_KEYS`), holding `operator.skey`, `operator.vkey` and
  `operator.addr` for a preview (`addr_test…`) address funded from the
  preview faucet, about 50 tADA. The LMS seed, `lms.seed`, and its state,
  `lms.state.json`, are made there together on first use, by any step,
  `status` included. Keep this directory out of git, and never delete or
  roll back the state.
- a new results file: set `PQ_DEMO_RESULTS` to a path outside the
  repository. The committed `results/preview.json`, once there is one, is
  the record of the run on preview; with other keys the demo refuses to use
  it and says so before building anything.

Then, from this directory, each step first as a dry run and then for real:

```sh
export PQ_DEMO_RESULTS=$HOME/preview-demo-lms-results.json
node demo.ts status
node demo.ts setup --submit
node demo.ts publish && node demo.ts publish --submit
node demo.ts lock && node demo.ts lock --submit
node demo.ts spend && node demo.ts spend --submit
node demo.ts ahead && node demo.ts ahead --submit
node demo.ts close && node demo.ts close --submit
```

`setup` gives the operator a 10 tADA output to use as collateral, if it has
none; every other step stops and says so until it exists. `all` runs the
six steps in order and skips what the results file lists as confirmed; a
step that was interrupted picks up where it stopped, with the leaves it had
already bound.

## Files

| Path | What it is |
| --- | --- |
| [`verifier/`](verifier/) | the record's program, where it came from, and a check that it is unchanged |
| [`contracts/`](contracts/) | the build script, and the built vault with its hash |
| [`demo.ts`](demo.ts), [`src/steps/`](src/steps/) | the demo and its steps, and the fee-first settling of a vault spend (`src/steps/common.ts`) |
| [`src/lms.ts`](src/lms.ts), [`src/signer.ts`](src/signer.ts) | LMS (RFC 8554) with SHA-256, and the stateful signer |
| [`src/`](src/) | also the vault's transaction shapes, the entry's description for the library, headroom and this report |
| [`../lib/`](../lib/) | shared with the other entries: the transaction model, script context, chain access (Koios), results, and their tests |
| [`results/headroom.json`](results/headroom.json) | the headroom study, and the units every spend declares |
| `results/preview.json` | the run on preview, once made: transactions with their leaves, units, fees, refusals, the script, the public key, the judge's numbers |
| [`test/`](test/) | the tests |

## Credits and licence

The verifier is cardanochest's
[`cardanochest-marker-byte`](https://github.com/Ryun1/improve.blue/pull/42),
which builds on cardanochest's `cardanochest-one-stride`,
`cardanochest-mask-helper` and `cardanochest-try-20261206`, and on
thenic95's `thenic95-try-20261206`, which builds on the challenge's
baseline; the vault is the challenge judge's example wrapper. Everything
here, the verifier included, is under the Apache-2.0 licence of the
repository ([`LICENSE`](../../LICENSE)).
