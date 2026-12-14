import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENTRY } from '../src/entry.ts';

const O = join(import.meta.dirname, '..');
const digits = readFileSync(join(O, 'verifier/program.flat.hex'), 'utf8').replace(/[^0-9a-fA-F]/g, '');

test('check.sh rebuilds the same verifier from the challenge patch', () => {
  // execFileSync throws on a non-zero exit.
  execFileSync(join(O, 'verifier/check.sh'), { stdio: 'pipe' });
});

test('the verifier is the 1,193-byte record, by sha256 of its hex digits, as the entry registers it', () => {
  assert.equal(digits.length / 2, 1193);
  const sha = createHash('sha256').update(digits).digest('hex');
  assert.equal(sha, 'd810ee2e26d7c196a2246863bdf9029f509101c80d831428f4d19b292615346e');
  assert.equal(ENTRY.verifierSha256, sha);
});
