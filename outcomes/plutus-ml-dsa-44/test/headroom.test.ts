import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ENTRY } from '../src/entry.ts';
import type { CaseResult } from '../../lib/src/judge.ts';

const O_ROOT = ENTRY.root;
import { LIMITS, stats, unitsOf } from '../src/headroom.ts';

const scratch = mkdtempSync(join(tmpdir(), 'headroom-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

function study(out: string, jobs: number): void {
  const r = spawnSync(process.execPath, ['src/headroom.ts', '--n', '4', '--jobs', String(jobs), '--out', out], { cwd: O_ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

test('stats are nearest-rank and ordered', () => {
  assert.deepEqual(stats([5, 1, 4, 2, 3]), { min: 1, median: 3, p99: 5, max: 5 });
  assert.deepEqual(stats([2, 1]), { min: 1, median: 1, p99: 2, max: 2 });
});

test('unitsOf refuses any outcome that is not unit', () => {
  const result = (outcome: CaseResult['outcome']): CaseResult => ({ id: 'x', outcome, units: { mem: 1, cpu: 2 }, raw: {} });
  assert.deepEqual(unitsOf([result('unit')]), [{ mem: 1, cpu: 2 }]);
  assert.throws(() => unitsOf([result('unit'), result('error')]), /x.*error/);
});

test('a study of four samples is complete, ordered, and the same file whatever the number of workers', () => {
  const first = join(scratch, 'a.json');
  const second = join(scratch, 'b.json');
  study(first, 2);
  study(second, 3);
  const text = readFileSync(first, 'utf8');
  assert.equal(readFileSync(second, 'utf8'), text);
  const r = JSON.parse(text);
  assert.deepEqual(Object.keys(r), ['n', 'limits', 'vault', 'account']);
  assert.equal(r.n, 4);
  assert.deepEqual(r.limits, LIMITS);
  for (const name of ['vault', 'account']) {
    const shape = r[name];
    assert.deepEqual(Object.keys(shape), ['mem', 'cpu', 'overLimit', 'worst', 'samples'], name);
    assert.equal(shape.samples.length, 4, name);
    for (const s of [shape.mem, shape.cpu]) assert.ok(s.min <= s.median && s.median <= s.p99 && s.p99 <= s.max, `${name}: ${JSON.stringify(s)}`);
    assert.equal(shape.overLimit, 0, name);
    assert.deepEqual([shape.worst.mem, shape.worst.cpu], shape.samples[shape.worst.key], name);
  }
  // The account transaction carries three account-spend runs on top of the same verifier.
  assert.ok(r.account.mem.min > r.vault.mem.min);
});
