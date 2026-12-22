// What this entry's steps run with beyond the library's steps/bool.ts: the
// SLH-DSA scheme, with a second key for the refusals, the built scripts, and
// how a transaction is settled.

import { builtScripts } from '../../../lib/src/compose.ts';
import { blake2b256 } from '../../../lib/src/hash.ts';
import type { BoolEnv, Scheme } from '../../../lib/src/steps/bool.ts';
import { ENTRY } from '../entry.ts';
import { keygen, SEED_BYTES, sign } from '../slhdsa.ts';

/**
 * How settle treats this entry's transactions. The units of one SLH-DSA
 * verification change with the signature (the number of hash calls
 * varies: by up to 14.13% from a first draft to its final one, the largest
 * drift in results/headroom.json, 200 keys for each kind of transaction),
 * and the signature changes with the fee, so the
 * verifier scripts are declared at the first draft's units plus 30%. Signing
 * is deterministic, so signing the same transaction again gives the same
 * signature: no re-signs, a final draft over its declared units is an error.
 */
export const MARGIN_BIPS = 3000;
export const SETTLE_OPTS = { marginBips: MARGIN_BIPS, maxResigns: 0 } as const;

export const SCHEME: Scheme = {
  sign,
  // Its seed is public on purpose.
  otherKey: (() => {
    const { pk, sk } = keygen(new Uint8Array(SEED_BYTES).fill(0x5a));
    return { pk, sk, keyHash: blake2b256(pk) };
  })(),
  tokenName: 'SLH-DSA-128s',
};

/** The committed build of this entry: vault, account-verify, account-spend. */
export function entryScripts(): BoolEnv['scripts'] {
  const { vault, accountVerify, accountSpend } = builtScripts(ENTRY);
  return { vault, accountVerify, accountSpend };
}
