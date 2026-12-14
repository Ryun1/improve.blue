# Official Falcon-512 vectors

`official.json` holds known-answer vectors 0 and 1 of the round-3 Falcon-512 file, re-wrapped to the 666-byte padded signature, as `{"vectors": [{"name", "source", "pk", "msg", "sig", "valid"}, ...]}`, lowercase hex, in this order: `kat0`, `kat1`, both with `valid` `true`. Keys are 897 B (`0x09 ‖ 512 × 14 bits`), signatures 666 B (`0x39 ‖ r (40 B) ‖ compressed s2, zero padded to 625 B`), messages 33 and 66 B. Nothing else from the file is in the repository.

- `official.json` sha256 `20025c8c08737cd0850cbc581f3b62d74cf3fa04c975eaaa00710d4db9974719`.
- `python3 -I extract.py <falcon512-KAT.rsp>` checks the file's sha256 (below), re-wraps vectors 0 and 1 and rewrites `official.json`, byte-identically.

## Source

The Falcon round-3 submission package, `https://falcon-sign.info/falcon-round3.zip` (Last-Modified 2020-10-25), sha256 `d625407dbda9e5835f610aaeba1147e029988a6610e0107dfd292033138e1d47`. Its `Supporting_Documentation/falcon.pdf` is the specification v1.2 (2020-10-01), byte-identical to `https://falcon-sign.info/falcon.pdf` (sha256 `f887f3f9f367c664fb36639a830bf24390f19b3505abeac2e2c076fd1ad6c6f3`).

- `KAT/falcon512-KAT.rsp` in that package, sha256 `dd75c946fdedef4ec46a2bee7e10c65c9126f1a839b9ced6921fd45f7354b5cd`: 100 vectors, `count = 0` to `99`, message lengths 33 × (count + 1) bytes.

## The wrapping and the re-wrapping rule

The known-answer file gives each signature as the NIST API's signed message `sm` (specification 3.11.6):

`sm = siglen (2 B, big-endian) ‖ r (40 B) ‖ msg ‖ 0x29 ‖ comp(s2)`, where `siglen = 1 + len(comp(s2))` counts the inner header and the compressed s2 but not the nonce, and `comp(s2)` is not padded.

This challenge takes the padded form (3.11.3, the reference code's `FALCON_SIG_PADDED`):

`sig = 0x39 ‖ r ‖ comp(s2) ‖ 0x00 …` to 666 bytes.

`extract.py` checks that the key is 897 bytes with header `0x09`, that `msg` sits in `sm` right after r, that what follows it is `siglen` bytes starting `0x29`, and that `comp(s2)` fits 625 bytes, then writes `0x39 ‖ r ‖ comp(s2)` and zero bytes. All 100 vectors of the file fit (comp(s2) is 609 to 619 bytes); the two used here are the first two.

## Use

These two are the `official` verify class (`judge/harness/src/iface.rs`), the same in every run, with a message bit flip and a signature bit flip of `kat0` expecting `False`, and also self-tests of the judge: the crate's verifier, the from-spec module and the Python reference are checked against them by `cargo test` (`judge/harness/tests/falcon_gen.rs`). As verify cases they catch only a misread of the specification, since a fixed input adds nothing against a program that can memorise it; the salted classes carry the weight.
