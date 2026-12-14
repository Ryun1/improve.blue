// The two blake2b sizes Cardano uses: 256 bits for key hashes in datums
// and messages, 224 bits for script and credential hashes.

import { blake2b } from '@noble/hashes/blake2.js';

export function blake2b256(b: Uint8Array): Uint8Array {
  return blake2b(b, { dkLen: 32 });
}

export function blake2b224(b: Uint8Array): Uint8Array {
  return blake2b(b, { dkLen: 28 });
}
