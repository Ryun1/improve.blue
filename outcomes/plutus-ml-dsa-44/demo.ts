// The preview demo: `node demo.ts <step> [--submit]`.
//
// Steps: status, setup, smoke, publish, vault, account, mint, and all (the
// six in that order). Without --submit a step is a dry run: it builds each
// transaction, signs its ML-DSA message, evaluates it locally and through
// Ogmios, prints what it would submit, and stops at the first transaction
// it could not submit. Nothing is signed with the operator's key, submitted
// or recorded; the only file it writes is the ML-DSA seed, on first use (by any
// step, status included).
// With --submit, each transaction is signed with the operator's key,
// recorded as pending in results/preview.json, submitted and awaited.

import { ENTRY } from './src/entry.ts';
import { buildMint } from '../lib/src/compose.ts';
import { baseEnv, judgeVault, runDemo } from '../lib/src/demo.ts';
import { mldsaKey } from './src/mldsa.ts';
import { SCHEME, entryScripts, type Env } from './src/steps/common.ts';
import { account } from '../lib/src/steps/account.ts';
import { mint } from '../lib/src/steps/mint.ts';
import { publish } from '../lib/src/steps/publish.ts';
import { setup } from '../lib/src/steps/setup.ts';
import { smoke } from './src/steps/smoke.ts';
import { status } from '../lib/src/steps/status.ts';
import { vault } from '../lib/src/steps/vault.ts';

const STEPS: Record<string, (env: Env) => Promise<void>> = { setup: (env) => setup(env, 'smoke'), smoke, publish, vault, account, mint };

process.exitCode = await runDemo(ENTRY, process.argv.slice(2), STEPS, status, (submitting): Env => {
  const pq = mldsaKey();
  return { ...baseEnv(ENTRY, submitting, pq), pq, scheme: SCHEME, scripts: entryScripts(), mintFor: (keyHash) => buildMint(keyHash, ENTRY), judgeVault: () => judgeVault(ENTRY) };
});
