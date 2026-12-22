import '../src/entry.ts';
import { after, test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMint } from '../../lib/src/compose.ts';
import { blake2b256 } from '../../lib/src/hash.ts';
import { useFetch } from '../../lib/src/koios.ts';
import { simulateChain } from '../../lib/test/sim.ts';
import { assertTranscript, transcript } from '../../lib/test/transcript.ts';
import { keygen } from '../src/slhdsa.ts';
import { SETTLE_OPTS, entryScripts, type Env } from '../src/steps/common.ts';
import { account } from '../src/steps/account.ts';
import { mint } from '../src/steps/mint.ts';
import { publish } from '../src/steps/publish.ts';
import { setup } from '../src/steps/setup.ts';
import { status } from '../src/steps/status.ts';
import { vault } from '../src/steps/vault.ts';

const scratch = mkdtempSync(join(tmpdir(), 'slhdsa-transcript-test-'));
after(() => {
  rmSync(scratch, { recursive: true, force: true });
  useFetch(undefined);
});

test('the demo builds the transactions and prints the lines of test/fixtures/transcript.json', async () => {
  process.env.PQ_DEMO_RESULTS = join(scratch, 'preview.json');
  const { pk, sk } = keygen(new Uint8Array(48).fill(3));
  const pq = { pk, sk, keyHash: blake2b256(pk) };
  const own = { pq, scripts: entryScripts(), mintFor: buildMint, judgeVault: () => ({ from: 'fake', cases: [] }) };
  const steps: [string, (env: Env) => Promise<void>][] = Object.entries({ setup, publish, vault, account, mint });
  const got = await transcript(steps, status, ['setup'], (opts) => simulateChain<Env>({ ...opts, pq, settleOpts: SETTLE_OPTS }, (base) => ({ ...base, ...own })));
  assertTranscript(got, join(import.meta.dirname, 'fixtures/transcript.json'));
});
