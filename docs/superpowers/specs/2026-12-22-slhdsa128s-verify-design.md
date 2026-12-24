# slhdsa128s-verify and slhdsa-shake128s-verify: design

2026-12-22. Issue #74, plus the sibling Ryan asked for. Approved approach: two sibling
challenges sharing one judge, SHA2 first, SHA-NI allowed through judge-supplied wrappers.

## Why

CIP-0206 proposes a `verifySlhDsaSignature` builtin for SLH-DSA-SHA2-128s. The C behind a
builtin sets its price. `plutus-slh-dsa` checks the same signatures in a script, so the two
records say what a builtin saves. The SHAKE-128s sibling (also FIPS 205, same sizes) says what
the other standard hash would cost; CIP-0206 has no identifier for it yet.

## Approaches considered

1. **Two siblings, one judge (chosen).** One clear record per hash. The judge's Rust and C are
   the same files but for a short list; a test holds them together.
2. One challenge, combined score: entrants must do both and the record prices neither.
3. SHA2 only, SHAKE later: quickest, but the judge might need rework.

## Contract

`int slhdsa_sha2_128s_verify(pk[32], msg[32], sig[7856])` and
`int slhdsa_shake_128s_verify(...)`: 1 for a signature FIPS 205 Algorithm 24 accepts (pure mode,
empty context: M' = 00 00 msg), else 0. Optional `<symbol>_x86_64` and `<symbol>_aarch64`.
Everything else (portable path required, instruction allowlist, constant-time option B, 64 KiB
stack, layout phases, 1% bar) is mldsa44-verify round 2's. WOTS+ chain lengths and the FORS and
tree indices come from hashes of public inputs: exemption (3).

## SHA-NI and Valgrind

Valgrind (3.22 on the runner, and its current source) cannot execute SHA-NI, and memcheck and
the constant-time check run the native path under it. So `pqverify.h`, frozen, gives
`src/x86_64/` three wrappers: `pqv_sha256rnds2`, `pqv_sha256msg1`, `pqv_sha256msg2`. They are the
instruction in every build but two (`gcc-soft`, a tenth output, for memcheck; `ct`), where they
are the same function in plain C. The tree's own tokens are identical in all builds. Direct use of
the instructions (intrinsic, builtin or `.S`) is refused, because it would escape the checks. The
kit is v2; mldsa44-verify keeps its v1 copy. aarch64's cryptographic extension stays refused
(aarch64 is not ranked).

Callgrind cannot count SHA-NI either: `instr` is the portable path's in the SHA2 challenge, the
native path's in the SHAKE one, and `instr_path` says which.

## Inputs

Signing 128s honestly takes about two million hashes. The judge does it for a few cases only.
For the rest it holds the key, builds one honest top XMSS tree, and signs with it the root of
arbitrary lower layers: random FORS values, WOTS+ values and paths. Algorithm 20 accepts these,
and they cost a verifier what honest ones cost. This gives:

- **Worst-case inputs that are accepted.** Changing a path node re-rolls the next layer's
  digest, so each layer is ground for long chains (2^14 tries a layer).
- **Partial-compare traps at every byte.** Declare pk.root with one bit changed, sign under that
  digest: the computed root differs from pk.root in that bit alone.

Scored workload: 256 cases, a key each, half random and half ground, a quarter of each invalid
(all cost a full verify). Ranked: `speedup`, the kit's paired CPU time over the whole workload,
so half the weight is on costly inputs. Reported: hash calls (mean, largest case, and FIPS 205's
bound) and `implied_cpu_units` at the workload's mean and at the bound.

Expected answers come from the judge's own FIPS 205 module, checked on every case by RustCrypto's
`slh-dsa`, then by the frozen reference C at run time. The module is checked against NIST ACVP,
and OpenSSL 3.5+ is a crosscheck by hand.

## Starting code

Derived from pq-code-package/slhdsa-c @ 4d41884, verify only, one parameter set, no function
pointers (indirect calls are refused). The native x86_64 paths start from the obvious hardware use
so the first entry cannot win by switching it on: SHA-NI one block at a time; for SHAKE,
mldsa-native's AVX2 Keccak x4 over WOTS+ chains and FORS trees. Left to entrants: interleaved
SHA-NI, AVX2 multi-buffer SHA-256, scheduling chains by length, padding templates.

## Launch

Draft first: one PR per challenge, SHA2 then SHAKE on top. Preflight and the baseline record run
after merge (MAINTAINING.md), then an activation PR sets `open`. Merging and opening are Ryan's.
