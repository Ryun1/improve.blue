// Plutus V3 scripts as the ledger and cardano-cli see them. A script's
// serialised form is its flat bytes wrapped once in a CBOR byte string; its
// hash is blake2b_224 of the language tag 0x03 followed by that form; a
// text envelope's cborHex wraps the serialised form in a second byte string.

import { blake2b224 } from './mldsa.ts';
import { fromHex, toHex } from './hex.ts';

/** A named script: its flat hex, its hash and its size in flat bytes (the judge's `script_bytes`). */
export type Built = { name: string; flatHex: string; hash: Uint8Array; bytes: number };

const PLUTUS_V3_TAG = 0x03;

/** A definite-length CBOR byte string (the ledger's form, never chunked). */
function cborBytes(b: Uint8Array): Uint8Array {
  const n = b.length;
  let head: number[];
  if (n < 24) head = [0x40 | n];
  else if (n < 0x100) head = [0x58, n];
  else if (n < 0x10000) head = [0x59, n >> 8, n & 0xff];
  else head = [0x5a, n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
  return Uint8Array.from([...head, ...b]);
}

export function scriptHash(flatHex: string): Uint8Array {
  return blake2b224(Uint8Array.from([PLUTUS_V3_TAG, ...cborBytes(fromHex(flatHex))]));
}

export function textEnvelope(flatHex: string): { type: 'PlutusScriptV3'; description: string; cborHex: string } {
  return { type: 'PlutusScriptV3', description: '', cborHex: toHex(cborBytes(cborBytes(fromHex(flatHex)))) };
}

export function built(name: string, flatHex: string): Built {
  return { name, flatHex, hash: scriptHash(flatHex), bytes: fromHex(flatHex).length };
}
