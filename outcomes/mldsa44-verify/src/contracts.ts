// The demo's contracts (../../plutus-ml-dsa-44) around the verifier that calls
// the builtin (contracts/native-verifier.uplc), as UPLC text. The wrappers are
// the demo's own sources. account-spend and pq-mint hold the hash of
// account-verify, and the saved contexts name the on-chain one, so those two
// stay as they are: only the verifier inside vault and account-verify changes.
// That gives the same answers at another price, not scripts to deploy.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { builtScripts, contract, programTerm, withConstants, wrapperUplc } from '../../lib/src/compose.ts';
import { ENTRY } from '../../plutus-ml-dsa-44/src/entry.ts';
import { ROOT } from './price.ts';

export const NATIVE_VERIFIER: string = join(ROOT, 'contracts/native-verifier.uplc');
export const program = (term: string): string => `(program 1.1.0 ${term})`;

/** The verifier's term, without comments. */
export const nativeVerifier = (): string => programTerm(readFileSync(NATIVE_VERIFIER, 'utf8'), NATIVE_VERIFIER);

/** The scripts that hold a verifier. */
export const HOLDERS = ['vault', 'account-verify'] as const;
export type Holder = (typeof HOLDERS)[number];

/** The term of a contract around this verifier. */
export function around(name: Holder, verifier: string): string {
  const file = name === 'vault' ? wrapperUplc(ENTRY) : contract(name);
  return `[ ${programTerm(readFileSync(file, 'utf8'), file)} ${verifier} ]`;
}

/** The minting policy of the demo for one key hash: buildMint's text, for a tool other than the judge. */
export const mintTerm = (keyHash: Uint8Array): string =>
  programTerm(withConstants(contract('pq-mint'), { VERIFY_HASH: builtScripts(ENTRY).accountVerify.hash, KEY_HASH: keyHash }), 'pq-mint');

/** Verifiers that are wrong on purpose. The comparison must find fault with each, or it could not fail. */
export function wrongVerifiers(): Record<string, string> {
  const right = nativeVerifier();
  const swapped = right.replace(/#010001(01|02)/g, (_, kind) => `#010001${kind === '01' ? '02' : '01'}`);
  if (swapped === right) throw new Error('the verifier has no headers to swap');
  const always = (b: string): string => `(lam pk (lam msg (lam sig (con bool ${b}))))`;
  return { 'always true': always('True'), 'always false': always('False'), 'the two headers swapped': swapped };
}
