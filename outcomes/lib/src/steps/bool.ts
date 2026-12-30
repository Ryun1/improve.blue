// What the steps of an entry whose verifier is `λpk. λmsg. λsig. bool`
// share beyond common.ts: vault.ts, account.ts and mint.ts sign with the
// entry's scheme and run its contracts (lib/contracts/ and the challenge's
// wrapper, each applied to the record). The entry gives the scheme, its key
// and its built scripts in the environment.

import { B, type Data } from '../data.ts';
import { toHex } from '../hex.ts';
import { load, setHeader, type JudgeVault } from '../results.ts';
import type { Built } from '../script.ts';
import { scriptEntry, type Env } from './common.ts';

export type KeyPair = { pk: Uint8Array; sk: Uint8Array; keyHash: Uint8Array };
export type Scheme = {
  sign(sk: Uint8Array, msg: Uint8Array): Uint8Array;
  /** A key that is not the demo's, for the refusals. */
  otherKey: KeyPair;
  /** The name of the token that mint makes, e.g. "ML-DSA-44". */
  tokenName: string;
};

export type BoolEnv = Env & {
  pq: KeyPair;
  scheme: Scheme;
  /** alwaysTrue only for an entry that built it, for a smoke test of its tooling. */
  scripts: { vault: Built; accountVerify: Built; accountSpend: Built; alwaysTrue?: Built };
  mintFor(keyHash: Uint8Array): Built;
  judgeVault(): JudgeVault;
};

/** Every script of a run, as the results file's header lists them; pq-mint is the one for the entry's key. */
export function headerScripts(env: Pick<BoolEnv, 'pq' | 'scripts' | 'mintFor'>): Built[] {
  const { vault, accountVerify, accountSpend, alwaysTrue } = env.scripts;
  return [vault, accountVerify, accountSpend, ...(alwaysTrue ? [alwaysTrue] : []), env.mintFor(env.pq.keyHash)];
}

/** Writes the results file's header: operator, public key, scripts with their reference outputs, the judge's vault numbers. */
export async function refreshHeader(env: BoolEnv): Promise<void> {
  const utxos = await env.chain.utxosAt(env.operator);
  setHeader(env.entry, {
    operator: env.operator,
    key: { pk: toHex(env.pq.pk), keyHash: toHex(env.pq.keyHash) },
    scripts: headerScripts(env).map((b) => scriptEntry(utxos, b)),
    judgeVault: load(env.entry).judgeVault ?? env.judgeVault(),
  });
}

/** The vault's and account's datums. */
export const pkDatum = (env: Pick<BoolEnv, 'pq'>): Data => B(env.pq.pk);
export const keyHashDatum = (env: Pick<BoolEnv, 'pq'>): Data => B(env.pq.keyHash);
