// The committed contexts file against the judge: each script run of the
// recorded transactions and refusals, evaluated again on its saved context,
// gives the outcome and units that were recorded.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMint } from '../../lib/src/compose.ts';
import type { ContextRecord } from '../../lib/src/contexts.ts';
import { decodeData } from '../../lib/src/data.ts';
import { fromHex, toHex } from '../../lib/src/hex.ts';
import { evalCases } from '../../lib/src/judge.ts';
import { committedResults, parseResults } from '../../lib/src/results.ts';
import type { Built } from '../../lib/src/script.ts';
import { ENTRY } from '../src/entry.ts';
import { SCHEME, entryScripts } from '../src/steps/common.ts';

const rows: ContextRecord[] = JSON.parse(readFileSync(join(ENTRY.root, 'results/contexts.json'), 'utf8'));
const file = committedResults(ENTRY);
const results = parseResults(readFileSync(file, 'utf8'), file, ENTRY);

/** What one row gives now, in the row's own terms. One call of the judge a row: a call has a time limit, and a verification takes seconds. */
function rerun(script: Built, row: ContextRecord): Pick<ContextRecord, 'outcome' | 'mem' | 'cpu'> {
  const dir = mkdtempSync(join(tmpdir(), 'mldsa-contexts-test-'));
  try {
    const flat = join(dir, 'script.flat.hex');
    writeFileSync(flat, script.flatHex);
    const [got] = evalCases(ENTRY, flat, [{ id: 'row', args: [decodeData(fromHex(row.context))] }]);
    return { outcome: got.outcome as ContextRecord['outcome'], ...got.units };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const { vault, accountVerify, accountSpend, alwaysTrue } = entryScripts();
const mint = buildMint(fromHex(results.key!.keyHash), ENTRY);
const scripts = [vault, accountVerify, accountSpend, alwaysTrue, mint];

test('the scripts evaluated here are the ones the run used', () => {
  assert.deepEqual(
    scripts.map((b) => [b.name, toHex(b.hash), b.bytes]).sort(),
    results.scripts.map((b) => [b.name, b.hash, b.bytes]).sort(),
  );
});

test('the contexts cover the eleven transactions and the nine refusals', () => {
  const of = (kind: ContextRecord['kind']): string[] => [...new Set(rows.filter((r) => r.kind === kind).map((r) => r.id.slice(0, r.id.lastIndexOf('/'))))].sort();
  assert.equal(results.steps.length, 11);
  assert.deepEqual(of('accept'), results.steps.filter((s) => s.scripts.length > 0).map((s) => s.step).sort());
  assert.equal(results.refusals.length, 9);
  assert.deepEqual(of('refuse'), results.refusals.map((r) => `refusal/${r.contract}/${r.case}`).sort());
});

for (const contract of new Set(rows.map((r) => r.contract)))
  test(`${contract}: every recorded run gives its recorded outcome and units again`, () => {
    for (const row of rows.filter((r) => r.contract === contract)) {
      // The refused mint ran a policy made for the demo's second key.
      const script = row.id.startsWith('refusal/pq-mint/other-key-hash/mint') ? buildMint(SCHEME.otherKey.keyHash, ENTRY) : scripts.find((b) => b.name === contract)!;
      assert.deepEqual(rerun(script, row), { outcome: row.outcome, mem: row.mem, cpu: row.cpu }, row.id);
    }
  });
