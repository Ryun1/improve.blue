# Outcomes for aiken-lms and plutus-slh-dsa: design

Status: written 2026-12-14 on Ryan's request ("can you also do the same for the other challenges
that make onchain code"). It extends the approved design
`2026-12-14-plutus-ml-dsa-44-outcomes-design.md`; everything there still binds (preview only, keys
outside git, dry run by default, only the main session submits, the verifier is the record byte
for byte, no transaction expected to fail its script is submitted).

## Intent

Show the other two on-chain records working in real contracts on the preview testnet, the way
`outcomes/plutus-ml-dsa-44/` does, so the three can be read side by side.

`mldsa44-verify` is out of scope: it is C for a node builtin, not a contract.

## What was measured first (2026-12-14, judge kits, wrapper cases, seeds 1 to 3)

| Challenge | Record | Flat bytes | Worst mem | Worst steps | Signature |
|---|---|---|---|---|---|
| aiken-lms | `cardanochest-marker-byte` (PR 42) | 1,193 | 856,612 | 477,526,170 | 2,512 bytes |
| plutus-slh-dsa | `cardanochest-shared-prefix` (PR 37) | 2,371 | 2,803,789 | 2,109,751,430 | 7,856 bytes |

Both are far inside one transaction's 16,500,000 memory and 10,000,000,000 steps. For SLH-DSA the
binding limit is the transaction's 16,384 bytes: one signature per transaction.

## Approaches

1. **Copy the ML-DSA entry twice.** Fast, but three copies of about 2,000 lines of chain code.
2. **Import the ML-DSA entry's modules from the new entries.** No move, but its modules hard-code
   its own paths, and the new entries would depend on a sibling entry.
3. **Move the generic modules to `outcomes/lib/` and make `outcomes/` one package.** Chosen: one
   copy, each entry holds only what is its own. Cost: the ML-DSA entry's imports and its README's
   commands change; its evidence, verifier and built contracts must stay byte-identical.

## plutus-slh-dsa

Same interface as ML-DSA (`λpk. λmsg. λsig. bool`), so the same three demonstrations with the same
contract sources, applied to the SLH-DSA record: the judge's vault, the one-signature account
(withdraw-zero), and a mint. Signing: `@noble/post-quantum` `slh_dsa_sha2_128s`, deterministic,
pure mode, empty context. Token name `SLH-DSA-128s`.

## aiken-lms

LMS is stateful: a leaf signs once. The record returns the leaf index, and the judge's wrapper is
a lock whose datum carries a counter. So the demonstration is that lock, used as a chain:

- lock, then several spends, each continuing the lock with the counter past the leaf used;
- a second lock whose counter starts ahead of the signer, to show a leaf behind the counter refused
  and, afterwards, the signer skipping leaves to reach it;
- refusals: one flipped bit; outputs changed after signing; a continuing datum that does not
  advance the counter; a published signature replayed against the next lock; a leaf behind the
  counter.

No account or mint for LMS: a stateless script cannot stop a leaf being accepted twice, and the
write-up says so, together with the judge's own caveat that the counter is per UTxO, not per key.

**The signer is the part that must be right.** It lives in TypeScript (RFC 8554, SHA-256, checked
against Appendix F and against the judge's reference), keeps its state outside git beside the seed,
writes the state before it returns a signature, and binds each leaf to one message: asking again
for the same message returns the same signature, any other message takes the next leaf. Because the
signed message covers the outputs and the fee is taken from the lock, the fee is fixed before
signing: units are declared from a measured bound, the fee follows from the size and those units,
and the signature is made once.

## Evidence and write-up

Each entry: `results/preview.json`, `results/headroom.json`, a README with generated tables, and
`verifier/` with provenance and a rebuild check. `outcomes/README.md` gains a generated table that
puts the three vault spends side by side (signature bytes, transaction bytes, units, fee).

## Anti-goals

A reused LMS leaf, even in a dry run or a refusal case. A changed ML-DSA evidence file. Anything
on mainnet.
