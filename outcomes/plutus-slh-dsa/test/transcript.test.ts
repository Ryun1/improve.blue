import { after, test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMint } from '../../lib/src/compose.ts';
import { blake2b256 } from '../../lib/src/hash.ts';
import { useFetch } from '../../lib/src/koios.ts';
import { simulateChain } from '../../lib/test/sim.ts';
import { assertTranscript, transcript } from '../../lib/test/transcript.ts';
import { ENTRY } from '../src/entry.ts';
import { keygen } from '../src/slhdsa.ts';
import type { BoolEnv } from '../../lib/src/steps/bool.ts';
import { SCHEME, SETTLE_OPTS, entryScripts } from '../src/steps/common.ts';
import { account } from '../../lib/src/steps/account.ts';
import { mint } from '../../lib/src/steps/mint.ts';
import { publish } from '../../lib/src/steps/publish.ts';
import { setup } from '../../lib/src/steps/setup.ts';
import { status } from '../../lib/src/steps/status.ts';
import { vault } from '../../lib/src/steps/vault.ts';

const scratch = mkdtempSync(join(tmpdir(), 'slhdsa-transcript-test-'));
after(() => {
  rmSync(scratch, { recursive: true, force: true });
  useFetch(undefined);
});

test('the demo builds the transactions and prints the lines of test/fixtures/transcript.json', async () => {
  process.env.PQ_DEMO_RESULTS = join(scratch, 'preview.json');
  const { pk, sk } = keygen(new Uint8Array(48).fill(3));
  const pq = { pk, sk, keyHash: blake2b256(pk) };
  const own = { pq, scheme: SCHEME, scripts: entryScripts(), mintFor: (keyHash: Uint8Array) => buildMint(keyHash, ENTRY), judgeVault: () => ({ from: 'fake', cases: [] }) };
  const steps: [string, (env: BoolEnv) => Promise<void>][] = Object.entries({ setup: (env: BoolEnv) => setup(env, 'publish'), publish, vault, account, mint });
  const got = await transcript(steps, status, ['setup'], (opts) => simulateChain<BoolEnv>({ ...opts, entry: ENTRY, pq, settleOpts: SETTLE_OPTS }, (base) => ({ ...base, ...own })));
  assertTranscript(got, join(import.meta.dirname, 'fixtures/transcript.json'));
});
