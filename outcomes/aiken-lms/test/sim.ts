// The LMS steps on the library's offline preview (lib/test/sim.ts): with the
// real LMS signer on a throwaway keys directory.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { builtScript } from '../../lib/src/compose.ts';
import { toHex } from '../../lib/src/hex.ts';
import { minFee } from '../../lib/src/tx.ts';
import { simulateChain, type Sim as ChainSim, type World } from '../../lib/test/sim.ts';
import { identifier } from '../src/lms.ts';
import { openSigner, SEED_FILE, STATE_FILE } from '../src/signer.ts';
import { ENTRY } from '../src/entry.ts';
import { declaredFromHeadroom, recordedLeaves, type Env } from '../src/steps/common.ts';

export type Sim = ChainSim<Env>;

/** A keys directory with a fixed LMS seed and a new state (key generation is cached per seed within a process). */
export function keysWithSeed(dir: string, seedByte = 0x42): string {
  mkdirSync(dir, { recursive: true });
  const seed = new Uint8Array(32).fill(seedByte);
  writeFileSync(join(dir, SEED_FILE), toHex(seed) + '\n', { mode: 0o600 });
  writeFileSync(join(dir, STATE_FILE), JSON.stringify({ version: 1, keyId: toHex(identifier(seed)), next: 0, used: [] }) + '\n', { mode: 0o600 });
  return dir;
}

/** A fresh offline preview (see simulateChain), or the given one; a new Env on the keys directory. */
export function simulate(keysDir: string, opts: { submit: boolean; world?: World }): Sim {
  const signer = openSigner({ dir: keysDir, resultsLeaves: recordedLeaves });
  const pq = { pk: signer.pk, keyHash: signer.keyHash };
  return simulateChain({ ...opts, entry: ENTRY, pq }, (base) => ({
    ...base,
    pq,
    signer,
    scripts: { vault: builtScript(ENTRY, 'vault') },
    declared: declaredFromHeadroom(),
    minFee: (plan) => minFee(ENTRY.network, plan),
    judgeVault: () => ({ from: 'fake', cases: [] }),
  }));
}
