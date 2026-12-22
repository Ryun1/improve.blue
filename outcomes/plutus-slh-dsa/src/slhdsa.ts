// SLH-DSA-SHA2-128s (FIPS 205) in pure mode with an empty context, the
// variant the record verifier checks (M' = 0x00 || 0x00 || msg), through
// @noble/post-quantum 0.7.1, whose calls take the message before the key:
// sign(msg, secretKey, opts) and verify(sig, msg, publicKey). Signing is
// deterministic: `extraEntropy: false` makes opt_rand PK.seed (FIPS 205
// Algorithm 19), so one key and one message give one signature.

import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';
import { blake2b256 } from '../../lib/src/hash.ts';
import { pqSeed } from '../../lib/src/wallet.ts';
import { ENTRY } from './entry.ts';

export const PK_BYTES = 32;
export const SIG_BYTES = 7856;
/** keygen's seed: SK.seed || SK.prf || PK.seed, 16 bytes each. */
export const SEED_BYTES = 48;

/** Deterministic keys from a 48-byte seed. */
export function keygen(seed: Uint8Array): { pk: Uint8Array; sk: Uint8Array } {
  if (seed.length !== SEED_BYTES) throw new Error(`SLH-DSA-SHA2-128s seed of ${seed.length} bytes, expected ${SEED_BYTES}`);
  const { publicKey, secretKey } = slh_dsa_sha2_128s.keygen(seed);
  return { pk: publicKey, sk: secretKey };
}

/** Signs msg deterministically (no added randomness), pure mode, empty context. */
export function sign(sk: Uint8Array, msg: Uint8Array): Uint8Array {
  return slh_dsa_sha2_128s.sign(msg, sk, { extraEntropy: false });
}

export function verify(pk: Uint8Array, msg: Uint8Array, sig: Uint8Array): boolean {
  return slh_dsa_sha2_128s.verify(sig, msg, pk);
}

/** The demo's SLH-DSA key, from slhdsa.seed in the keys directory (48 bytes, created mode 0600 on first use). keyHash is blake2b_256(pk). */
export function slhdsaKey(): { pk: Uint8Array; sk: Uint8Array; keyHash: Uint8Array } {
  const { pk, sk } = keygen(pqSeed(ENTRY, { bytes: SEED_BYTES }));
  return { pk, sk, keyHash: blake2b256(pk) };
}
