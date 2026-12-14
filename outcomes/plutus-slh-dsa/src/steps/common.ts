// What this entry's steps share beyond the library's steps/common.ts: the
// SLH-DSA key and the scripts in the environment, a second key for the
// refusals, the datums, how a transaction is settled, and the results
// header this entry writes.

import { B, type Data } from '../../../lib/src/data.ts';
import { toHex } from '../../../lib/src/hex.ts';
import { builtScripts } from '../../../lib/src/compose.ts';
import { blake2b256 } from '../../../lib/src/hash.ts';
import { load, setHeader, type JudgeVault } from '../../../lib/src/results.ts';
import type { Built } from '../../../lib/src/script.ts';
import { begin as beginStep, scriptEntry, type Env as BaseEnv } from '../../../lib/src/steps/common.ts';
import { keygen, SEED_BYTES } from '../slhdsa.ts';
import '../entry.ts';

export * from '../../../lib/src/steps/common.ts';

export type Env = BaseEnv & {
  pq: { pk: Uint8Array; sk: Uint8Array; keyHash: Uint8Array };
  scripts: { vault: Built; accountVerify: Built; accountSpend: Built };
  mintFor(keyHash: Uint8Array): Built;
  judgeVault(): JudgeVault;
};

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

/** A key that is not the demo's, for the refusals; its seed is public on purpose. */
export const OTHER_KEY = (() => {
  const { pk, sk } = keygen(new Uint8Array(SEED_BYTES).fill(0x5a));
  return { pk, sk, keyHash: blake2b256(pk) };
})();

/** The library's begin, with this entry's header written when submitting. */
export const begin = (env: Env, step: string): Promise<{ validToSlot: number }> => beginStep(env, step, refreshHeader);

/** Writes the results file's header: operator, SLH-DSA public key, scripts with their reference outputs, the judge's vault numbers. */
export async function refreshHeader(env: Env): Promise<void> {
  const utxos = await env.chain.utxosAt(env.operator);
  const { vault, accountVerify, accountSpend } = env.scripts;
  setHeader({
    operator: env.operator,
    key: { pk: toHex(env.pq.pk), keyHash: toHex(env.pq.keyHash) },
    scripts: [vault, accountVerify, accountSpend, env.mintFor(env.pq.keyHash)].map((b) => scriptEntry(utxos, b)),
    judgeVault: load().judgeVault ?? env.judgeVault(),
  });
}

/** The vault's and account's datums. */
export const pkDatum = (env: Pick<Env, 'pq'>): Data => B(env.pq.pk);
export const keyHashDatum = (env: Pick<Env, 'pq'>): Data => B(env.pq.keyHash);

/** The committed build of this entry: vault, account-verify, account-spend. */
export function entryScripts(): Env['scripts'] {
  const { vault, accountVerify, accountSpend } = builtScripts();
  return { vault, accountVerify, accountSpend };
}
