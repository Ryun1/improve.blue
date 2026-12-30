// The preview demo: `node demo.ts <step> [--submit]`.
//
// Steps: status, setup, publish, lock, spend, ahead, close, and all (the
// six in that order). Without --submit a step is a dry run: it builds each
// transaction, evaluates it locally and through Ogmios, prints what it
// would submit, and stops at the first transaction it could not submit.
// Nothing is signed with the operator's key, submitted or recorded. A dry
// run does sign LMS messages, and the signer records each leaf it binds in
// lms.state.json: asking again for the same spend gives the same leaf back,
// but a dry run whose spend differs from every one signed before uses a leaf.
// On first use, by any step, status included, the LMS seed and state are
// made in the keys directory.
// With --submit, each transaction is signed with the operator's key,
// recorded as pending in results/preview.json, submitted and awaited.

import { ENTRY } from './src/entry.ts';
import { builtScript } from '../lib/src/compose.ts';
import { baseEnv, judgeVault, runDemo } from '../lib/src/demo.ts';
import { minFee } from '../lib/src/tx.ts';
import { keysDir } from '../lib/src/wallet.ts';
import { openSigner } from './src/signer.ts';
import { declaredFromHeadroom, recordedLeaves, type Env } from './src/steps/common.ts';
import { ahead } from './src/steps/ahead.ts';
import { close } from './src/steps/close.ts';
import { lock } from './src/steps/lock.ts';
import { publish } from './src/steps/publish.ts';
import { setup } from './src/steps/setup.ts';
import { spend } from './src/steps/spend.ts';
import { status } from './src/steps/status.ts';

const STEPS: Record<string, (env: Env) => Promise<void>> = { setup, publish, lock, spend, ahead, close };

try {
  process.exitCode = await runDemo(ENTRY, process.argv.slice(2), STEPS, status, (submitting): Env => {
    const signer = openSigner({ dir: keysDir(), resultsLeaves: recordedLeaves });
    const pq = { pk: signer.pk, keyHash: signer.keyHash };
    return { ...baseEnv(ENTRY, submitting, pq), pq, signer, scripts: { vault: builtScript(ENTRY, 'vault') }, declared: declaredFromHeadroom(), minFee: (plan) => minFee(ENTRY.network, plan), judgeVault: () => judgeVault(ENTRY) };
  });
} catch (e) {
  // A refusal of the signer (a missing state, a state behind the results) or any other error: its message, no stack.
  console.error((e as Error).message);
  process.exitCode = 1;
}
