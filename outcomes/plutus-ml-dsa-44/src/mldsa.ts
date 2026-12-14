// ML-DSA-44 (FIPS 204) in pure mode with an empty context, the variant the
// record verifier checks (M' = 0x00 || 0x00 || msg), through
// @noble/post-quantum 0.7.1, whose calls take the message before the key:
// sign(msg, secretKey, opts) and verify(sig, msg, publicKey).

import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { blake2b } from '@noble/hashes/blake2.js';

export const PK_BYTES = 1312;
export const SIG_BYTES = 2420;

/** Deterministic keys from a 32-byte seed. */
export function keygen(seed: Uint8Array): { pk: Uint8Array; sk: Uint8Array } {
  if (seed.length !== 32) throw new Error(`ML-DSA-44 seed of ${seed.length} bytes, expected 32`);
  const { publicKey, secretKey } = ml_dsa44.keygen(seed);
  return { pk: publicKey, sk: secretKey };
}

/** Signs msg; rnd is the 32-byte signing randomness, fresh when omitted. */
export function sign(sk: Uint8Array, msg: Uint8Array, rnd?: Uint8Array): Uint8Array {
  return ml_dsa44.sign(msg, sk, rnd === undefined ? {} : { extraEntropy: rnd });
}

export function verify(pk: Uint8Array, msg: Uint8Array, sig: Uint8Array): boolean {
  return ml_dsa44.verify(sig, msg, pk);
}

export function blake2b256(b: Uint8Array): Uint8Array {
  return blake2b(b, { dkLen: 32 });
}

export function blake2b224(b: Uint8Array): Uint8Array {
  return blake2b(b, { dkLen: 28 });
}
