import '../src/entry.ts';
import { after, test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useFetch } from '../../lib/src/koios.ts';
import { assertTranscript, transcript } from '../../lib/test/transcript.ts';
import type { Env } from '../src/steps/common.ts';
import { ahead } from '../src/steps/ahead.ts';
import { close } from '../src/steps/close.ts';
import { lock } from '../src/steps/lock.ts';
import { publish } from '../src/steps/publish.ts';
import { setup } from '../src/steps/setup.ts';
import { spend } from '../src/steps/spend.ts';
import { status } from '../src/steps/status.ts';
import { keysWithSeed, simulate } from './sim.ts';

const scratch = mkdtempSync(join(tmpdir(), 'lms-transcript-test-'));
after(() => {
  rmSync(scratch, { recursive: true, force: true });
  useFetch(undefined);
});

test('the demo builds the transactions and prints the lines of test/fixtures/transcript.json', async () => {
  process.env.PQ_DEMO_RESULTS = join(scratch, 'preview.json');
  const keys = keysWithSeed(join(scratch, 'keys'));
  const steps: [string, (env: Env) => Promise<void>][] = Object.entries({ setup, publish, lock, spend, ahead, close });
  const got = await transcript(steps, status, ['setup', 'spend'], (opts) => simulate(keys, opts));
  assertTranscript(got, join(import.meta.dirname, 'fixtures/transcript.json'));
});
