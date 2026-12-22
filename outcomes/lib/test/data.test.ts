import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { B, C, I, L, M, dataEquals, decodeData, serialiseData, type Data } from '../src/data.ts';
import { fromHex, toHex } from '../src/hex.ts';
import { evalCases, importUplc, wrapperCases } from '../src/judge.ts';
import { ENTRY } from './entry.ts';

const bytes = (n: number): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) & 0xff);

const samples: [string, Data][] = [
  ['int-0', I(0)],
  ['int-23', I(23)],
  ['int-24', I(24)],
  ['int-minus-1', I(-1)],
  ['int-2e64-minus-1', I((1n << 64n) - 1n)],
  ['int-2e64', I(1n << 64n)],
  ['int-minus-2e64', I(-(1n << 64n))],
  ['int-minus-2e64-minus-1', I(-(1n << 64n) - 1n)],
  ['int-2e600', I(1n << 600n)],
  ['bytes-0', B(bytes(0))],
  ['bytes-64', B(bytes(64))],
  ['bytes-65', B(bytes(65))],
  ['bytes-1312', B(bytes(1312))],
  ['bytes-2420', B(bytes(2420))],
  ['empty-list', L()],
  ['nested-list', L(I(1), L(B(bytes(3)), L()), L(I(-5)))],
  ['empty-map', M()],
  ['two-entry-map', M([I(1), B(bytes(2))], [B(bytes(4)), L(I(0))])],
  ['constr-0', C(0, I(1), B(bytes(2)))],
  ['constr-6', C(6, I(1))],
  ['constr-7', C(7, L(I(2)))],
  ['constr-127', C(127, I(3))],
  ['constr-128', C(128, I(4), I(5))],
  ['constr-with-no-fields', C(0)],
];

const scratch = mkdtempSync(join(tmpdir(), 'data-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

test('serialiseData matches the Plutus builtin on every sample', () => {
  writeFileSync(
    join(scratch, 'serialise.uplc'),
    '(program 1.1.0 (lam d (lam e [(builtin equalsByteString) [(builtin serialiseData) d] [(builtin unBData) e]])))',
  );
  importUplc(ENTRY, join(scratch, 'serialise.uplc'), join(scratch, 'serialise.hex'));
  const results = evalCases(ENTRY, 
    join(scratch, 'serialise.hex'),
    samples.map(([id, d]) => ({ id, args: [d, B(serialiseData(d))] })),
  );
  assert.deepEqual(
    results.map((r) => [r.id, r.outcome]),
    samples.map(([id]) => [id, 'true']),
  );
});

test('the builtin check can fail: a wrong encoding evaluates false', () => {
  const results = evalCases(ENTRY, join(scratch, 'serialise.hex'), [{ id: 'wrong', args: [I(24), B(fromHex('17'))] }]);
  assert.equal(results[0].outcome, 'false');
});

test('decodeData inverts serialiseData on every sample', () => {
  for (const [id, d] of samples) assert.ok(dataEquals(decodeData(serialiseData(d)), d), id);
});

test('known encodings', () => {
  assert.equal(toHex(serialiseData(I(24))), '1818');
  assert.equal(toHex(serialiseData(I(1n << 64n))), 'c249010000000000000000');
  assert.equal(toHex(serialiseData(C(0))), 'd87980');
  assert.equal(toHex(serialiseData(C(128, I(4)))), 'd8668218809f04ff');
  assert.equal(toHex(serialiseData(L(I(1)))), '9f01ff');
});

test("the judge's wrapper cases decode and re-encode to the same bytes", () => {
  for (const c of wrapperCases(ENTRY, 1)) {
    for (const a of c.args) {
      const cbor = serialiseData(a);
      assert.deepEqual(serialiseData(decodeData(cbor)), cbor);
    }
  }
});

test('dataEquals tells kinds and values apart', () => {
  assert.ok(!dataEquals(I(1), B(bytes(1))));
  assert.ok(!dataEquals(L(I(1)), C(0, I(1))));
  assert.ok(!dataEquals(C(0, I(1)), C(1, I(1))));
  assert.ok(!dataEquals(B(bytes(3)), B(bytes(4))));
});

test('fromHex refuses odd length and non-hex digits', () => {
  assert.throws(() => fromHex('abc'), /odd/);
  assert.throws(() => fromHex('zz'), /non-hex/);
  assert.deepEqual(fromHex('00ff'), Uint8Array.of(0, 255));
});
