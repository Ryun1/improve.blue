import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const O = join(import.meta.dirname, '..');
const digits = readFileSync(join(O, 'verifier/program.flat.hex'), 'utf8').replace(/[^0-9a-fA-F]/g, '');

test('check.sh rebuilds the same verifier from the challenge patch', () => {
  // execFileSync throws on a non-zero exit.
  execFileSync(join(O, 'verifier/check.sh'), { stdio: 'pipe' });
});

test('the verifier is the 8,931-byte record, by sha256 of its hex digits', () => {
  assert.equal(digits.length / 2, 8931);
  assert.equal(
    createHash('sha256').update(digits).digest('hex'),
    'af024d52a1196cbf19ce8f2b0d2b58617aef2b447679e3e463db166384d6a616',
  );
});
