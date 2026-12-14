import '../src/entry.ts';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ENTRY } from '../src/entry.ts';
import { SEED_FILE, STATE_FILE } from '../src/signer.ts';
import { throwawayKeys } from '../../lib/test/keys.ts';

const scratch = mkdtempSync(join(tmpdir(), 'lms-demo-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

/** node demo.ts with a throwaway keys directory and results file; Koios is pointed nowhere, so nothing reaches the network. */
function demo(args: string[], keys: string, results: string) {
  return spawnSync(process.execPath, ['demo.ts', ...args], {
    cwd: ENTRY.root,
    encoding: 'utf8',
    env: { ...process.env, PQ_DEMO_KEYS: keys, PQ_DEMO_RESULTS: results, PQ_DEMO_KOIOS: 'http://127.0.0.1:9/none' },
  });
}

test('the demo refuses, before any chain call, to make an LMS key where the results file records leaves, and makes no seed', () => {
  const keys = join(scratch, 'k1');
  mkdirSync(keys);
  throwawayKeys(keys);
  const results = join(scratch, 'r1.json');
  writeFileSync(results, JSON.stringify({ network: 'preview', magic: 2, steps: [{ step: 'spend:1', leaf: 3 }], refusals: [] }));
  const r = demo(['status'], keys, results);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /results file records leaves \(up to 3\)/);
  assert.doesNotMatch(r.stderr, /    at /); // a message, not a stack
  assert.equal(existsSync(join(keys, SEED_FILE)), false);
  assert.equal(existsSync(join(keys, STATE_FILE)), false);
});

test('the demo refuses a seed without its state', () => {
  const keys = join(scratch, 'k2');
  mkdirSync(keys);
  throwawayKeys(keys);
  writeFileSync(join(keys, SEED_FILE), '11'.repeat(32) + '\n', { mode: 0o600 });
  const r = demo(['status'], keys, join(scratch, 'r2.json'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /lms\.state\.json is missing/);
});

test('the demo refuses an unknown step with exit code 2', () => {
  const r = demo(['mint'], join(scratch, 'nowhere'), join(scratch, 'r3.json'));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage: node demo\.ts <status\|setup\|publish\|lock\|spend\|ahead\|close\|all> \[--submit\]/);
});
