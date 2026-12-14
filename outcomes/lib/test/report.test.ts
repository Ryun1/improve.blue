import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFee, ogmiosBrief, reencodedNote, tada } from '../src/report.ts';

test('execFee rounds the priced total up, as the ledger does', () => {
  assert.equal(execFee([]), 0n);
  assert.equal(execFee([{ mem: 500, cpu: 64_100 }]), 34n); // 28.85 + 4.62161
  assert.equal(execFee([{ mem: 10_000, cpu: 0 }]), 577n);
  assert.equal(tada(1_990_972n), '1.990972');
  assert.equal(tada('170463'), '0.170463');
  assert.equal(ogmiosBrief('Ogmios 3010: x'.padEnd(1000, ' ') + '{"validator":{"index":1,"purpose":"spend"}}'), '3010: spend#1, … failed');
});

test('reencodedNote names each transaction whose chain copy differs in size from the signed one, in either direction, and is empty otherwise', () => {
  assert.equal(reencodedNote([{ step: 'a', bytes: 300 }, { step: 'b', bytes: 300, signedBytes: 300 }]), '');
  const one = reencodedNote([{ step: 'a', bytes: 297, signedBytes: 300 }]);
  assert.ok(one.includes('One transaction differs in size, by a few bytes, from the copy the demo signed and submitted: `a` (signed 300 bytes, on chain 297).'), one);
  assert.ok(one.includes('was not determined'));
  const two = reencodedNote([{ step: 'a', bytes: 297, signedBytes: 300 }, { step: 'b', bytes: 303, signedBytes: 300 }]);
  assert.ok(two.includes('2 transactions differ in size') && two.includes('`b` (signed 300 bytes, on chain 303)'), two);
});
