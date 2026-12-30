import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toHex } from '../src/hex.ts';
import { REPO_ROOT } from '../src/entry.ts';
import { ENTRY } from './entry.ts';

const VERIFIER_HEX = ENTRY.verifierHex;
import { built, scriptHash, textEnvelope } from '../src/script.ts';

const scratch = mkdtempSync(join(tmpdir(), 'script-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const WRAPPER_HEX = join(REPO_ROOT, 'challenges/plutus-ml-dsa-44/judge/wrapper/wrapper.flat.hex');
// The judge's hex files may break lines (wrapper.flat.hex does); flat hex has none.
const flatHexOf = (file: string): string => readFileSync(file, 'utf8').replace(/\s+/g, '');

function cardanoCliHash(name: string, flatHex: string): string {
  const file = join(scratch, `${name}.plutus`);
  writeFileSync(file, JSON.stringify(textEnvelope(flatHex)));
  const r = spawnSync('cardano-cli', ['hash', 'script', '--script-file', file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

for (const [name, file] of [['wrapper', WRAPPER_HEX], ['verifier', VERIFIER_HEX]]) {
  test(`scriptHash of the ${name} equals cardano-cli's hash of its text envelope`, () => {
    const flatHex = flatHexOf(file);
    const hash = scriptHash(flatHex);
    assert.equal(hash.length, 28);
    assert.equal(toHex(hash), cardanoCliHash(name, flatHex));
  });
}

test('textEnvelope wraps the flat bytes in two CBOR byte strings', () => {
  // 3 bytes of flat: 0x43 abcdef, then 0x44 43abcdef.
  assert.deepEqual(textEnvelope('abcdef'), { type: 'PlutusScriptV3', description: '', cborHex: '4443abcdef' });
  // The verifier's 11,015 bytes take a two-byte length: 0x59 2b07, then 0x59 2b0a.
  assert.equal(textEnvelope(flatHexOf(VERIFIER_HEX)).cborHex.slice(0, 12), '592b0a592b07');
});

test('built names a script with its hash and its size in flat bytes', () => {
  const flatHex = flatHexOf(VERIFIER_HEX);
  const b = built('verifier', flatHex);
  assert.equal(b.name, 'verifier');
  assert.equal(b.flatHex, flatHex);
  assert.deepEqual(b.hash, scriptHash(flatHex));
  assert.equal(b.bytes, 11015);
});
