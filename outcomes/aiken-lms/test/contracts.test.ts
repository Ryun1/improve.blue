import '../src/entry.ts';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyToVerifier, buildDir, builtScript, hexDigits, wrapperUplc } from '../../lib/src/compose.ts';
import { challengePath, entry } from '../../lib/src/entry.ts';
import { toHex } from '../../lib/src/hex.ts';
import { evalCases, wrapperCases } from '../../lib/src/judge.ts';

const scratch = mkdtempSync(join(tmpdir(), 'lms-contracts-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

test('the committed vault is the wrapper applied to the record, rebuilt the same, and matches scripts.json', () => {
  const vault = builtScript('vault');
  assert.equal(vault.bytes, 1400);
  assert.equal(toHex(vault.hash), 'd19076cc33f13a2dd79fa7f4edce88d622928ebc101ae587cd529522');
  const again = join(scratch, 'vault.flat.hex');
  applyToVerifier(wrapperUplc(), again);
  assert.equal(hexDigits(again), hexDigits(join(buildDir(), 'vault.flat.hex')));
});

test("on the judge's wrapper cases (seeds 1 to 3) the vault accepts every spend with the judge's own units", () => {
  for (const seed of [1, 2, 3]) {
    const cases = wrapperCases(seed);
    const ours = evalCases(join(buildDir(), 'vault.flat.hex'), cases);
    const judge = evalCases(entry().verifierHex, cases, { wrapperHexFile: challengePath('judge/wrapper/wrapper.flat.hex') });
    assert.deepEqual(
      ours.map((r) => [r.outcome, r.units]),
      judge.map((r) => ['unit', r.units]),
      `seed ${seed}`,
    );
  }
});
