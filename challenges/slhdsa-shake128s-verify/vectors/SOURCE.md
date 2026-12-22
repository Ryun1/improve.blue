# Published vectors

`acvp-sigver.json` holds 11 of NIST's own SLH-DSA-SHAKE-128s signature
verification cases (2 valid), trimmed from the ACVP server's
generator output.

- Source: `usnistgov/ACVP-Server`, commit
  `3adf0837732eab0f801b387692b2db2166687208`,
  `gen-val/json-files/SLH-DSA-sigVer-FIPS205/internalProjection.json`, sha256
  `fc63f0985992bad1e68d24a74b3eec2b82199b4a94b06ba7195b61c44ec092d0`.
- `acvp-sigver.json` sha256 `e4b8fc93f75ecb5d0cdf8eedf17871a0048caa8813f59a8f767c098137a2bd5e`.
- `python3 -I extract.py UPSTREAM` checks the upstream file's sha256 and
  writes `acvp-sigver.json`, byte-identically.
- Kept: the SLH-DSA-SHAKE-128s groups with the pure or the internal
  interface, and in them the cases whose signature has the right length and
  whose message is at most 4,096 bytes. Dropped: the pre-hash groups, wrong
  lengths (the C interface fixes the length) and longer messages.

## Use

They test the **judge**, not submissions. No published case has a 32-byte
message and an empty context, so none can be put to this challenge's
interface. `judge/harness/tests/vectors.rs` puts each to both of the judge's
oracles, RustCrypto's `slh-dsa` and the judge's own FIPS 205 (`slh.rs`), and
pins the file's sha256. What a submission is checked on is made fresh every
run ([SAFETY.md](../SAFETY.md)).
