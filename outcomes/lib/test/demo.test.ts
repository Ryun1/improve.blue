import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { baseEnv, runDemo } from '../src/demo.ts';
import { Stop, type Env } from '../src/steps/common.ts';
import { pqSeed } from '../src/wallet.ts';
import { ENTRY } from './entry.ts';
import { throwawayKeys } from './keys.ts';

const scratch = mkdtempSync(join(tmpdir(), 'demo-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
// Never the real keys directory.
process.env.PQ_DEMO_KEYS = throwawayKeys(scratch);

const PQ = { pk: new Uint8Array(32).fill(1), keyHash: new Uint8Array(32).fill(2) };

test('runDemo refuses an unknown step or flag with exit code 2, before making the Env', async () => {
  const makeEnv = (): Env => assert.fail('makeEnv was called');
  const steps = { one: async () => {} };
  for (const argv of [[], ['two'], ['one', 'two'], ['one', '--submitt']]) assert.equal(await runDemo(ENTRY, argv, steps, async () => {}, makeEnv), 2, argv.join(' '));
});

test('runDemo runs status, one step or all in order, and ends on a Stop with its exit code', async () => {
  const ran: string[] = [];
  const env = baseEnv(ENTRY, false, PQ);
  const steps = {
    a: async () => void ran.push('a'),
    b: async () => {
      ran.push('b');
      throw new Stop('stopped in b', 0);
    },
    c: async () => void ran.push('c'),
  };
  const run = (argv: string[]) => runDemo(ENTRY, argv, steps, async () => void ran.push('status'), () => env);
  assert.equal(await run(['status']), 0);
  assert.equal(await run(['a']), 0);
  assert.equal(await run(['all']), 0);
  assert.deepEqual(ran, ['status', 'a', 'a', 'b']);
  steps.b = async () => {
    throw new Stop('cannot go on', 1);
  };
  assert.equal(await run(['b', '--submit']), 1);
});

test('status, like every step, says when it made the post-quantum key, and the usage says that it can', async (t) => {
  const seed = join(scratch, ENTRY.keyFile);
  assert.equal(existsSync(seed), false);
  const env = baseEnv(ENTRY, false, PQ);
  const makeEnv = (): Env => (pqSeed(ENTRY), env);
  const said: string[] = [];
  t.mock.method(console, 'log', (line: string) => void said.push(line));
  t.mock.method(console, 'error', (line: string) => void said.push(line));
  const run = (argv: string[]) => runDemo(ENTRY, argv, {}, async () => {}, makeEnv);
  assert.equal(await run(['status']), 0);
  assert.deepEqual(said.splice(0), [`made a new ML-DSA key: its seed is ${seed}`]);
  assert.equal(await run(['status']), 0);
  assert.deepEqual(said.splice(0), []);
  assert.equal(await run([]), 2);
  assert.match(said.join('\n'), /^usage: .*\nEvery step, status included, first makes the entry's ML-DSA key if the keys directory has none\.$/s);
});

test('a dry-run Env refuses to sign with the operator key or to submit', async () => {
  const env = baseEnv(ENTRY, false, PQ);
  assert.equal(env.submit, false);
  assert.match(env.operator, /^addr_test1/);
  assert.throws(() => env.signWithOperator('84a0'), /dry run: refusing to sign with the operator key/);
  await assert.rejects(async () => env.chain.submit('84a0'), /dry run: refusing to submit/);
});
