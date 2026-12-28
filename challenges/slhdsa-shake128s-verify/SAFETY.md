# Why slhdsa-shake128s-verify is safe

Two promises: **a wrong verifier can't take the record**, and **nothing from
your pull request runs in a job that holds a secret or can push.** This page
is the plain-language front of [THREAT_MODEL.md](THREAT_MODEL.md), which has
the detail, and of [SECURITY.md](../../SECURITY.md), which has the trust
model.

## Can a wrong verifier win?

Not by being right only on cases it has seen. Every run draws a fresh seed
and fresh keys; there is no fixed test set. Each of the 257 cases belongs to
a class that exists to catch one kind of shortcut:

| Class | Cases | Expects | Catches |
|---|---|---|---|
| `honest` | 4 | 1 | anything that works only on the judge's own cheap signatures: these are made the ordinary, slow way, two deterministic and two hedged |
| `valid` | 12 | 1 | wrong hashing, addresses, digests or constants |
| `costly` | 8 | 1 | an error that shows only on long chains or short ones: six signatures ground for long chains in every layer, two for short |
| `index` | 8 | 1 | truncated or misplaced indices: the first and last leaf at the bottom and top, the first and last FORS index, the high bits of the 54-bit tree index all 0 and all 1 |
| `root` | 128 | 0 | comparing only part of PK.root: for each of its 128 bits, a signature whose computed root is wrong in that bit alone |
| `foreign` | 9 | 0 | a wrong M′ or a confused input: another key, another message, a context, the internal interface, pre-hash mode, the other hash family, PK.seed and PK.root exchanged, all zeros, all ones |
| `mutation` | 84 | 0 | skipping any part of the check: one bit flipped in R, in every FORS tree's secret and path, in message and checksum chains and in the path of every layer, in PK.seed, PK.root and every 8 bytes of the message |
| `chain` | 4 | 0 | a chain value moved one step along its chain, which anyone can do without the key: the checksum chains must refuse it |

Then the **differential set**: 2,078 more cases of the same seed: 256 valid,
64 costly, 64 cheap, a flip in each half of each of the 491 16-byte values of
a signature, every bit of the key and of the message flipped, every bit of the
root again, and 72 foreign ones. They run on both paths, whose answers must be
identical and right, at every code placement of the scored build. On x86_64
the aarch64 build answers the 257 cases and every fifth differential case
under an emulator.

There are two oracles on every run. RustCrypto's `slh-dsa` crate checks each
case as it is made, and the frozen reference C must give every expected answer
on both of its paths, or the run stops as an infrastructure failure before your
code is judged. The crate and the judge's own FIPS 205 agree with NIST's
published vectors ([vectors/SOURCE.md](vectors/SOURCE.md)). OpenSSL 4.1.0
agrees with every case of all three kinds for ten seeds, 25,910 cases
(`judge/crosscheck/`, 2026-12-22).

### Signatures no signer would make

An honest signature takes over two million hashes, so a run cannot have
thousands. The judge signs honestly only in the top tree and fills the lower
layers with random values, which verify all the same: a verifier recomputes
one path and cannot tell a leaf that has a tree behind it from one that has
not. That gives it a fresh valid signature in about a two-hundredth of the
time, and control over what is rare in ordinary ones: long chains, extreme
indices, a root wrong in one chosen bit. A verify that told these signatures
from ordinary ones would have to do it from data that is random in both; the
four `honest` cases stand against a mistake there.

### Broken verifiers it must refuse

`cb preflight` puts twelve wrong verifiers in `preflight/broken/` to the judge,
and each must be refused: a constant 1; the root compared in its first 8 bytes,
in 15, and in all but one bit; a tree index cut to 32 bits; a leaf index cut to
8; no M′ prefix; a checksum digit read as 0; chains that start one step late; a
stack frame over the limit; a native path that differs from the portable one;
and one that caches its answers in the caller's buffers. The 38 patches in
`preflight/policy/` try what a hostile or careless tree might: inline assembly,
a timer read, a system call, AVX-512, an indirect call, the SHA instructions
outside the header's functions, code that tells one build from another, a
branch on the key, and so on. All are refused: 36 at the build, the branch on
the key by the constant-time check, and a system call reached through a `ret`
to a computed address by the emulated run's filter.

## Can a submission underprice the builtin?

This is the risk particular to SLH-DSA: **a verify's cost depends on the
signature by design**, and the signer picks the signature. A builtin priced
on random signatures would be too cheap for a ground one. So:

- half of the scored workload is ground for long chains, about
  2,900 hash calls a verify against 2,140 at random;
- `hash_calls_max` (3,854) and `implied_cpu_units_max` say what the
  worst input there can be would cost;
- the constant-time check refuses every other dependence on the data: no
  branch or memory index on an input but the chain lengths and the verdict,
  on both paths, assembly included.

A verify faster on random signatures but slower on ground ones is worth less
here, and one that is slower on all but some inputs has to declare the branch
that picks them.

## Can a pull request attack CI?

The gate reads your pull request only as stored files and runs nothing from
it. Your code is compiled only by the build step, after the source policy,
by the judge from `main`, in a sandbox: no network, no `sudo`, the home
directory and the checkout read-only, only the ten output files writable.
Before anything runs, every object and every linked runner is disassembled
and checked against an instruction allowlist. Verify and score then run it as
an unprivileged user with no network, in jobs that hold no secret; natively
in a fresh child process that holds nothing of the judge's and may make no
system call but reading its next token, writing its answer, and exit; under
Valgrind, the sanitizers and the emulator inside the judge's launcher, which
forbids new processes, sockets, executing files and writing any file but the
tool's own scratch. Only two jobs can push to `main`, and neither runs your
code.

## Known open issues

- **No human review before promotion.** The maintainer reads every promotion
  afterwards; [RULES.md](RULES.md), "What review checks", lists what for.
- **The constant-time check sees only the cases' paths**, and it runs on
  builds that have the SHA instructions' values computed in plain C. The code
  around them is the scored code; the three instructions themselves take no
  data-dependent time on the CPUs they exist on.
- **The aarch64 path is the least tested.** The baseline has no backend
  there, and the judge has not been run on an aarch64 machine.
- **CPU time depends on the machine.** Records are compared on one machine at
  a time; machines too noisy to judge are retried, never ranked.
- **The machine-code check reads code linearly**, plain loads can read the
  process's own memory, and the stack is not cleared between cases. These are
  the kit's limits, the same as in
  [mldsa44-verify](../mldsa44-verify/SAFETY.md#known-open-issues).
- **The judge's own failures can count against you**: a build that fails
  because of the judge's tools is recorded as your build failure. Run it
  again and report it.

## Before you use a result

Records are not audited: the judge checks a verify's answers on its cases and
the rules above, not its design. A record verifies SLH-DSA-SHAKE-128s in pure
mode with an empty context, of 32-byte messages, and nothing else. Treat it as
a fast starting point for a proper review before it goes into
`cardano-crypto-class`.

## Report a problem

If you find a wrong verifier that passes, or a judge bug that could change a
verdict, report it privately ([SECURITY.md](../../SECURITY.md)). For anything
else, open an issue.
