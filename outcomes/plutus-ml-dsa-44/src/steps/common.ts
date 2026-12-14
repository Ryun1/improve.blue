// What this entry's steps share beyond the library's steps/common.ts: the
// ML-DSA key and the scripts in the environment, a second key for the
// refusals, the datums, and the results header this entry writes.

import { B, type Data } from '../../../lib/src/data.ts';
import { toHex } from '../../../lib/src/hex.ts';
import { builtScripts } from '../../../lib/src/compose.ts';
import { blake2b256 } from '../../../lib/src/hash.ts';
import { load, setHeader, type JudgeVault } from '../../../lib/src/results.ts';
import type { Built } from '../../../lib/src/script.ts';
import { begin as beginStep, scriptEntry, type Env as BaseEnv } from '../../../lib/src/steps/common.ts';
import { keygen } from '../mldsa.ts';
import '../entry.ts';

export * from '../../../lib/src/steps/common.ts';

export type Env = BaseEnv & {
  pq: { pk: Uint8Array; sk: Uint8Array; keyHash: Uint8Array };
  scripts: { vault: Built; accountVerify: Built; accountSpend: Built; alwaysTrue: Built };
  mintFor(keyHash: Uint8Array): Built;
  judgeVault(): JudgeVault;
};

/** A key that is not the demo's, for the refusals; its seed is public on purpose. */
export const OTHER_KEY = (() => {
  const { pk, sk } = keygen(new Uint8Array(32).fill(0x5a));
  return { pk, sk, keyHash: blake2b256(pk) };
})();

/** The library's begin, with this entry's header written when submitting. */
export const begin = (env: Env, step: string): Promise<{ validToSlot: number }> => beginStep(env, step, refreshHeader);

/** Writes the results file's header: operator, ML-DSA public key, scripts with their reference outputs, the judge's vault numbers. */
export async function refreshHeader(env: Env): Promise<void> {
  const utxos = await env.chain.utxosAt(env.operator);
  const { vault, accountVerify, accountSpend, alwaysTrue } = env.scripts;
  setHeader({
    operator: env.operator,
    key: { pk: toHex(env.pq.pk), keyHash: toHex(env.pq.keyHash) },
    scripts: [vault, accountVerify, accountSpend, alwaysTrue, env.mintFor(env.pq.keyHash)].map((b) => scriptEntry(utxos, b)),
    judgeVault: load().judgeVault ?? env.judgeVault(),
  });
}

/** The vault's and account's datums. */
export const pkDatum = (env: Env): Data => B(env.pq.pk);
export const keyHashDatum = (env: Env): Data => B(env.pq.keyHash);

/** The committed build of this entry, always-true included (it is built here for the smoke step). */
export function entryScripts(): Env['scripts'] {
  const { alwaysTrue, ...rest } = builtScripts();
  if (alwaysTrue === undefined) throw new Error('contracts/build/scripts.json lists no always-true: run node contracts/build.ts');
  return { ...rest, alwaysTrue };
}
