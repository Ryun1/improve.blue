# The vectors of CIP-0206

`cip-0206.json` is a byte-for-byte copy of `CIP-0206/test-vectors.json` from
[cardano-foundation/CIPs](https://github.com/cardano-foundation/CIPs), commit
`09adeffd14c0d57c9fd6ce0944e9f24be421e634` (8 December 2026, the merge of pull
request #1300, and the last commit that changed the file when this copy was
made on 30 December 2026):

<https://raw.githubusercontent.com/cardano-foundation/CIPs/09adeffd14c0d57c9fd6ce0944e9f24be421e634/CIP-0206/test-vectors.json>

- sha256 `3239cfef5469e1c8420dcaf8a2e383ae54215c02b776ed4ce4a3093999ce629d`
- Licence: [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/legalcode),
  as the CIP says. Author, as the CIP names it: Quantova Inc. Nothing was
  changed.

It has 32 vectors in three groups: `encoding` (8), `verification` (16) and
`rejection` (8). The C library takes raw keys and signatures of ML-DSA-44, so
its tests run the three verification vectors that are ML-DSA-44 and end in
true or false: a good signature, one with a changed message, one with a
changed signature. The other 29 need the CIP's four-byte headers, or are for
ML-DSA-65, ML-DSA-87 or SLH-DSA.
