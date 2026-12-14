import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ENTRY } from '../src/entry.ts';
import { LIMITS, seedOf, stats } from '../src/headroom.ts';

const O_ROOT = ENTRY.root;
const scratch = mkdtempSync(join(tmpdir(), 'slh-headroom-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

function study(out: string, n: number, jobs: number): void {
  const r = spawnSync(process.execPath, ['src/headroom.ts', '--n', String(n), '--jobs', String(jobs), '--out', out], { cwd: O_ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

test('stats are nearest-rank and ordered; seeds are 48 bytes and differ', () => {
  assert.deepEqual(stats([5, 1, 4, 2, 3]), { min: 1, median: 3, p99: 5, max: 5 });
  assert.deepEqual(stats([2, 1]), { min: 1, median: 1, p99: 2, max: 2 });
  assert.equal(seedOf(0).length, 48);
  assert.notDeepEqual(seedOf(0), seedOf(1));
});

test('a study of two samples is the same file whatever the number of workers, and its samples are the committed study\'s first two', () => {
  const first = join(scratch, 'a.json');
  const second = join(scratch, 'b.json');
  study(first, 2, 1);
  study(second, 2, 2);
  const text = readFileSync(first, 'utf8');
  assert.equal(readFileSync(second, 'utf8'), text);
  const r = JSON.parse(text);
  assert.deepEqual(Object.keys(r), ['n', 'limits', 'maxTxBytes', 'keyWitnessBytes', 'marginBips', 'vault', 'account', 'mint']);
  assert.deepEqual(r.limits, LIMITS);
  assert.deepEqual([r.maxTxBytes, r.keyWitnessBytes, r.marginBips], [16_384, 110, 3000]);
  const committed = JSON.parse(readFileSync(join(O_ROOT, 'results/headroom.json'), 'utf8'));
  for (const name of ['vault', 'account', 'mint']) {
    const shape = r[name];
    assert.deepEqual(Object.keys(shape), ['mem', 'cpu', 'bytes', 'fee', 'drift', 'overLimit', 'worst', 'samples'], name);
    assert.equal(shape.samples.length, 2, name);
    assert.equal(shape.overLimit, 0, name);
    assert.deepEqual(shape.samples, committed[name].samples.slice(0, 2), name);
  }
});

test('the committed study: at least 200 keys, none over a limit, every drift inside the margin', () => {
  const h = JSON.parse(readFileSync(join(O_ROOT, 'results/headroom.json'), 'utf8'));
  assert.ok(h.n >= 200);
  for (const name of ['vault', 'account', 'mint']) {
    const s = h[name];
    assert.equal(s.samples.length, h.n, name);
    assert.equal(s.overLimit, 0, name);
    assert.ok(s.bytes.max + h.keyWitnessBytes <= h.maxTxBytes, name);
    assert.ok(Math.max(Math.abs(s.drift.min), Math.abs(s.drift.max)) < h.marginBips, name);
  }
});
