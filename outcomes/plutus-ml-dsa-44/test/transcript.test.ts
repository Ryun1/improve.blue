import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMint } from '../../lib/src/compose.ts';
import { blake2b256 } from '../../lib/src/hash.ts';
import { useFetch } from '../../lib/src/koios.ts';
import { simulateChain } from '../../lib/test/sim.ts';
import { assertTranscript, transcript } from '../../lib/test/transcript.ts';
import { ENTRY } from '../src/entry.ts';
import { keygen } from '../src/mldsa.ts';
import { SCHEME, entryScripts, type Env } from '../src/steps/common.ts';
import { account } from '../../lib/src/steps/account.ts';
import { mint } from '../../lib/src/steps/mint.ts';
import { publish } from '../../lib/src/steps/publish.ts';
import { setup } from '../../lib/src/steps/setup.ts';
import { smoke } from '../src/steps/smoke.ts';
import { status } from '../../lib/src/steps/status.ts';
import { vault } from '../../lib/src/steps/vault.ts';

const scratch = mkdtempSync(join(tmpdir(), 'mldsa-transcript-test-'));
after(() => {
  rmSync(scratch, { recursive: true, force: true });
  useFetch(undefined);
});

test('the demo builds the transactions and prints the lines of test/fixtures/transcript.json', async (t) => {
  process.env.PQ_DEMO_RESULTS = join(scratch, 'preview.json');
  // Each ML-DSA signature takes 32 random bytes: here the same ones on every run.
  let drawn = 0;
  t.mock.method(globalThis.crypto, 'getRandomValues', (a: Uint8Array) => a.fill(++drawn & 0xff));
  const { pk, sk } = keygen(new Uint8Array(32).fill(3));
  const pq = { pk, sk, keyHash: blake2b256(pk) };
  const own = { pq, scheme: SCHEME, scripts: entryScripts(), mintFor: (keyHash: Uint8Array) => buildMint(keyHash, ENTRY), judgeVault: () => ({ from: 'fake', cases: [] }) };
  const steps: [string, (env: Env) => Promise<void>][] = Object.entries({ setup: (env: Env) => setup(env, 'smoke'), smoke, publish, vault, account, mint });
  const got = await transcript(steps, status, ['setup'], (opts) => simulateChain<Env>({ ...opts, entry: ENTRY, pq }, (base) => ({ ...base, ...own })));
  assert.ok(drawn > 0);
  assertTranscript(got, join(import.meta.dirname, 'fixtures/transcript.json'));
});
