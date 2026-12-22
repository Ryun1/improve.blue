// The preview demo: `node demo.ts <step> [--submit]`.
//
// Steps: status, setup, publish, vault, account, mint, and all (the five in
// that order). Without --submit a step is a dry run: it builds each
// transaction, signs its SLH-DSA message, evaluates it locally and through
// Ogmios, prints what it would submit, and stops at the first transaction
// it could not submit. Nothing is signed with the operator's key, submitted
// or recorded; the only file it writes is the SLH-DSA seed, on first use (by any
// step, status included).
// With --submit, each transaction is signed with the operator's key,
// recorded as pending in results/preview.json, submitted and awaited.

import './src/entry.ts';
import { buildMint } from '../lib/src/compose.ts';
import { baseEnv, judgeVault, runDemo } from '../lib/src/demo.ts';
import { settle } from '../lib/src/settle.ts';
import { slhdsaKey } from './src/slhdsa.ts';
import { SETTLE_OPTS, entryScripts, type Env } from './src/steps/common.ts';
import { account } from './src/steps/account.ts';
import { mint } from './src/steps/mint.ts';
import { publish } from './src/steps/publish.ts';
import { setup } from './src/steps/setup.ts';
import { status } from './src/steps/status.ts';
import { vault } from './src/steps/vault.ts';

const STEPS: Record<string, (env: Env) => Promise<void>> = { setup, publish, vault, account, mint };

process.exitCode = await runDemo(process.argv.slice(2), STEPS, status, (submitting): Env => {
  const pq = slhdsaKey();
  return {
    ...baseEnv(submitting, pq),
    pq,
    scripts: entryScripts(),
    mintFor: buildMint,
    judgeVault,
    settle: (draft) => settle(draft, SETTLE_OPTS),
  };
});
