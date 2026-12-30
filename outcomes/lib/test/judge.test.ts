import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO_ROOT } from '../src/entry.ts';
import { check, evalCases, importUplc, judgeBin, wrapperCases } from '../src/judge.ts';
import { ENTRY } from './entry.ts';

const VERIFIER_HEX = ENTRY.verifierHex;
import { I } from '../src/data.ts';

const scratch = mkdtempSync(join(tmpdir(), 'judge-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
let dirs = 0;
const freshDir = (): string => {
  const dir = join(scratch, String(dirs++));
  mkdirSync(dir);
  return dir;
};

const WRAPPER_HEX = join(REPO_ROOT, 'challenges/plutus-ml-dsa-44/judge/wrapper/wrapper.flat.hex');

test('the record in the judge wrapper spends all four wrapper cases of seed 1', () => {
  const results = evalCases(ENTRY, VERIFIER_HEX, wrapperCases(ENTRY, 1), { wrapperHexFile: WRAPPER_HEX });
  assert.deepEqual(results.map((r) => [r.id, r.outcome]), [['w0', 'unit'], ['w1', 'unit'], ['w2', 'unit'], ['w3', 'unit']]);
  assert.deepEqual(results[0].units, { cpu: 8250007880, mem: 14200027 });
});

test('check reports the size of the record', () => {
  assert.deepEqual(check(ENTRY, VERIFIER_HEX).ok, true);
  assert.equal(check(ENTRY, VERIFIER_HEX).scriptBytes, 11015);
});

test('check refuses a file that is not flat hex', () => {
  const dir = freshDir();
  writeFileSync(join(dir, 'bad.hex'), 'zz');
  const r = check(ENTRY, join(dir, 'bad.hex'));
  assert.equal(r.ok, false);
  assert.match(r.detail, /hex/);
});

test('importUplc encodes text UPLC, and evalCases reads each kind of result', () => {
  const dir = freshDir();
  const programs: Record<string, string> = {
    isZero: '(lam d [(builtin equalsInteger) (con integer 0) [(builtin unIData) d]])',
    fails: '(lam d (error))',
    unit: '(lam d (con unit ()))',
    five: '(lam d (con integer 5))',
  };
  const outcomes: Record<string, string[]> = {};
  for (const [name, body] of Object.entries(programs)) {
    writeFileSync(join(dir, `${name}.uplc`), `(program 1.1.0 ${body})`);
    const { scriptBytes } = importUplc(ENTRY, join(dir, `${name}.uplc`), join(dir, `${name}.hex`));
    assert.ok(scriptBytes > 0);
    outcomes[name] = evalCases(ENTRY, join(dir, `${name}.hex`), [{ id: 'a', args: [I(0)] }, { id: 'b', args: [I(1)] }]).map((r) => r.outcome);
  }
  assert.deepEqual(outcomes, {
    isZero: ['true', 'false'],
    fails: ['error', 'error'],
    unit: ['unit', 'unit'],
    five: ['other', 'other'],
  });
  assert.equal(evalCases(ENTRY, join(dir, 'five.hex'), [{ id: 'a', args: [I(0)] }])[0].int, 5n);
});

test('importUplc throws on text that does not parse', () => {
  const dir = freshDir();
  writeFileSync(join(dir, 'bad.uplc'), '(program 1.1.0 (lam d');
  assert.throws(() => importUplc(ENTRY, join(dir, 'bad.uplc'), join(dir, 'bad.hex')), /parse/);
});

test('judgeBin names setup.sh when the binaries are missing', () => {
  const saved = process.env.PQ_DEMO_JUDGE_BIN;
  process.env.PQ_DEMO_JUDGE_BIN = freshDir();
  try {
    assert.throws(() => judgeBin(ENTRY, 'uplc-judge'), /challenges\/plutus-ml-dsa-44\/setup\.sh/);
  } finally {
    if (saved === undefined) delete process.env.PQ_DEMO_JUDGE_BIN;
    else process.env.PQ_DEMO_JUDGE_BIN = saved;
  }
});
