// What this entry's steps run with beyond the library's steps/bool.ts: the
// ML-DSA scheme, with a second key for the refusals, and the built scripts,
// always-true among them for smoke.ts, this entry's own step.

import { buildMint, builtScripts } from '../../../lib/src/compose.ts';
import { judgeVault } from '../../../lib/src/demo.ts';
import { blake2b256 } from '../../../lib/src/hash.ts';
import type { Built } from '../../../lib/src/script.ts';
import { headerScripts, type BoolEnv, type KeyPair, type Scheme } from '../../../lib/src/steps/bool.ts';
import type { Env as BaseEnv } from '../../../lib/src/steps/common.ts';
import { ENTRY } from '../entry.ts';
import { keygen, sign } from '../mldsa.ts';

export type Env = BoolEnv & { scripts: { alwaysTrue: Built } };

export const SCHEME: Scheme = {
  sign,
  // Its seed is public on purpose.
  otherKey: (() => {
    const { pk, sk } = keygen(new Uint8Array(32).fill(0x5a));
    return { pk, sk, keyHash: blake2b256(pk) };
  })(),
  tokenName: 'ML-DSA-44',
};

/** The committed build of this entry, always-true included (it is built here for the smoke step). */
export function entryScripts(): Env['scripts'] {
  const { alwaysTrue, ...rest } = builtScripts(ENTRY);
  if (alwaysTrue === undefined) throw new Error('contracts/build/scripts.json lists no always-true: run node contracts/build.ts');
  return { ...rest, alwaysTrue };
}

/** The Env demo.ts runs the steps in: the library's, with this entry's key, scheme and scripts. A results file of a run with other scripts, or without its contexts, is refused. */
export function demoEnv(base: BaseEnv, pq: KeyPair): Env {
  const own = { pq, scheme: SCHEME, scripts: entryScripts(), mintFor: (keyHash: Uint8Array) => buildMint(keyHash, ENTRY), judgeVault: () => judgeVault(ENTRY) };
  return { ...base, ...own, runScripts: () => headerScripts(own), requireContexts: true };
}
