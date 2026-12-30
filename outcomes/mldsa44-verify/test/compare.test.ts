import { test } from 'node:test';
import assert from 'node:assert/strict';
import { B, C, I, L, M } from '../../lib/src/data.ts';
import type { Case, Ran } from '../src/bench.ts';
import { dataText, disagreements, ranOf } from '../src/compare.ts';

// What uplc printed, for one script each.
const BUDGET = 'CPU budget:    8271203067\nMemory budget: 14172337\n';
const DIED = 'An error has occurred:\n';
const BY = `${DIED}The machine terminated because of an error, either from a built-in function or from an explicit use of 'error'.\nCaused by: `;
const units = { mem: 14172337, cpu: 8271203067 };

test('an answer, a refusal by the script and a builtin that failed are told apart', () => {
  assert.deepEqual(ranOf({ status: 0, stdout: `(con unit ())\n${BUDGET}""\n`, stderr: '' }), { outcome: 'unit', why: '', ...units });
  assert.deepEqual(ranOf({ status: 0, stdout: `(con bool True)\n${BUDGET}""\n`, stderr: '' }).outcome, 'other');
  assert.deepEqual(ranOf({ status: 1, stdout: `${BUDGET}""\n`, stderr: `${BY}error\n` }), { outcome: 'refused', why: 'error', ...units });
  assert.deepEqual(
    ranOf({ status: 1, stdout: `${BUDGET}""\n`, stderr: `${DIED}'case' over a value of a built-in type failed with\nExpected non-empty list, got empty list for casing list\nCaused by: []\n` }),
    { outcome: 'refused', why: 'case: Expected non-empty list, got empty list for casing list', ...units },
  );
  assert.deepEqual(ranOf({ status: 1, stdout: `${BUDGET}"ML-DSA-44 signature verification: WrongKind"\n`, stderr: `${BY}verifyMlDsaSignature\n` }), {
    outcome: 'failed',
    why: 'verifyMlDsaSignature: ML-DSA-44 signature verification: WrongKind',
    ...units,
  });
});

test('a tool that crashes, or says anything else, is no outcome at all', () => {
  for (const exit of [
    { status: 139, stdout: '', stderr: '' },
    { status: null, stdout: '', stderr: '' },
    { status: 139, stdout: `(con unit ())\n${BUDGET}""\n`, stderr: '' },
    { status: 0, stdout: `(con unit ())\n${BUDGET}""\n`, stderr: 'a warning' },
    { status: 1, stdout: '', stderr: 'uplc: Prelude.undefined\n' },
    { status: 1, stdout: '', stderr: `${BY}error\n` },
    { status: 1, stdout: `${BUDGET}""\n`, stderr: `${DIED}Something new\nCaused by: error\n` },
  ])
    assert.throws(() => ranOf(exit), /uplc exited/, JSON.stringify(exit));
});

test('a refusal counts only if the script itself refused, for the reason it has on chain', () => {
  const ran = (outcome: Ran['outcome'], why = ''): Ran => ({ outcome, why, mem: 1, cpu: 1 });
  const one = (onchain: Ran, builtin: Ran): string[] => disagreements([{ id: 'x', kind: 'refuse', contract: 'vault', onchain, builtin } satisfies Case]);
  assert.deepEqual(one(ran('unit'), ran('unit')), []);
  assert.deepEqual(one(ran('refused', 'error'), ran('refused', 'error')), []);
  assert.equal(one(ran('refused', 'error'), ran('unit')).length, 1);
  assert.equal(one(ran('unit'), ran('refused', 'error')).length, 1);
  assert.equal(one(ran('refused', 'error'), ran('failed', 'verifyMlDsaSignature: WrongKind')).length, 1);
  assert.equal(one(ran('refused', 'error'), ran('refused', 'case: no branch')).length, 1);
  // Not even if both do it.
  assert.equal(one(ran('failed', 'unBData: '), ran('failed', 'unBData: ')).length, 1);
});

test('Data is written as uplc reads it', () => {
  assert.equal(dataText(C(1, B(Uint8Array.of(0xab)), I(-3), L(), M([I(1), L(I(2), I(3))]))), 'Constr 1 [B #ab, I -3, List [], Map [(I 1, List [I 2, I 3])]]');
});
