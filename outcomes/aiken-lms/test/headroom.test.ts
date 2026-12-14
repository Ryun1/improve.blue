import '../src/entry.ts';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CaseResult } from '../../lib/src/judge.ts';
import { ENTRY } from '../src/entry.ts';
import { LIMITS, MARGIN_BIPS, declaredBound, leafOf, stats, unitsOf, type Headroom } from '../src/headroom.ts';
import { LEAVES } from '../src/lms.ts';

const scratch = mkdtempSync(join(tmpdir(), 'lms-headroom-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

function study(out: string, jobs: number): void {
  const r = spawnSync(process.execPath, ['src/headroom.ts', '--keys', '3', '--leaves', '2', '--jobs', String(jobs), '--out', out], { cwd: ENTRY.root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

test('stats are nearest-rank and ordered; unitsOf refuses any outcome that is not unit', () => {
  assert.deepEqual(stats([5, 1, 4, 2, 3]), { min: 1, median: 3, p99: 5, max: 5 });
  const result = (outcome: CaseResult['outcome']): CaseResult => ({ id: 'x', outcome, units: { mem: 1, cpu: 2 }, raw: {} });
  assert.throws(() => unitsOf([result('unit'), result('error')]), /x.*error/);
});

test("each key's sample leaves are distinct and inside the tree", () => {
  for (const k of [0, 1, 49]) {
    const leaves = Array.from({ length: 20 }, (_, j) => leafOf(k, j));
    assert.equal(new Set(leaves).size, 20);
    assert.ok(leaves.every((q) => q >= 0 && q < LEAVES));
  }
});

test('a study of six spends is complete, and the same file whatever the number of workers', () => {
  const first = join(scratch, 'a.json');
  const second = join(scratch, 'b.json');
  study(first, 1);
  study(second, 3);
  const text = readFileSync(first, 'utf8');
  assert.equal(readFileSync(second, 'utf8'), text);
  const r: Headroom = JSON.parse(text);
  assert.deepEqual(Object.keys(r), ['keys', 'leavesPerKey', 'n', 'limits', 'chain', 'final', 'marginBips', 'declared']);
  assert.deepEqual([r.keys, r.leavesPerKey, r.n], [3, 2, 6]);
  for (const s of [r.chain, r.final]) {
    assert.equal(s.samples.length, 6);
    assert.equal(s.overLimit, 0);
    assert.deepEqual([s.worst.mem, s.worst.cpu], s.samples[s.worst.sample]);
  }
  assert.deepEqual(r.declared, declaredBound([r.chain, r.final], MARGIN_BIPS));
});

test('the committed study: 1,000 spends over 50 keys, none over the limits, and its declared bound is its maximum plus the margin', () => {
  const r: Headroom = JSON.parse(readFileSync(join(ENTRY.root, 'results/headroom.json'), 'utf8'));
  assert.deepEqual([r.keys, r.leavesPerKey, r.n, r.marginBips], [50, 20, 1000, MARGIN_BIPS]);
  assert.deepEqual(r.limits, LIMITS);
  assert.equal(r.chain.samples.length + r.final.samples.length, 2000);
  assert.equal(r.chain.overLimit + r.final.overLimit, 0);
  assert.deepEqual(r.declared, declaredBound([r.chain, r.final], r.marginBips));
  assert.ok(r.declared.mem >= Math.max(r.chain.mem.max, r.final.mem.max) && r.declared.cpu >= Math.max(r.chain.cpu.max, r.final.cpu.max));
});
