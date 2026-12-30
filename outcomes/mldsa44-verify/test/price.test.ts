import { test } from 'node:test';
import assert from 'node:assert/strict';
import { K_ED25519, PRICE, equivalent, loadRuns, projection, readings, scoringRuns, type Reading } from '../src/price.ts';

const reading = (over: Partial<Reading>): Reading => ({ run: 'https://example.org/1', commit: 'ab'.repeat(20), at: '2026-12-30T00:00:00Z', arch: 'x86_64', cpu: 'c', source: 'make bench', portable: { 32: 60, 1024: 63, 16384: 100 }, native: { 32: 12 }, ed25519: 40, ...over });

test('the constant is the highest ratio of any reading, rounded up to a million, and the slope that of make bench, rounded up to a thousand', () => {
  const judge = reading({ source: 'judge, the record', portable: { 32: 66 }, run: 'https://example.org/2' });
  const got = projection([reading({}), judge]);
  assert.equal(got.setBy, judge);
  assert.equal(got.exactConstant, (K_ED25519 * 66) / 40);
  assert.equal(got.price.cpu_constant, 89_000_000); // 88.08 million
  assert.equal(got.exactPerWord, (K_ED25519 * 40) / 40 / ((16384 - 32) / 8));
  assert.equal(got.price.cpu_per_word, 27_000); // 26,117
  assert.equal(got.price.memory, 10);
});

test('a native path never sets the price, and a judge reading never sets the slope', () => {
  const slowNative = reading({ native: { 32: 4000 } });
  assert.equal(projection([slowNative]).price.cpu_constant, 81_000_000);
  assert.throws(() => projection([reading({ source: 'judge, the record', portable: { 32: 66 } })]), /no make bench/);
});

test('every file of results/timings is one GitHub run, named after it, each with a reading on every path', () => {
  const runs = loadRuns();
  assert.ok(runs.length >= 4);
  for (const { file, data } of runs) {
    assert.equal(data.run, `https://github.com/Ryun1/improve.blue/actions/runs/${file.replace('.json', '')}`);
    assert.match(data.commit, /^[0-9a-f]{40}$/);
  }
  for (const r of readings(runs)) assert.ok(r.portable[32] > r.native[32] && r.ed25519 > 0, r.run);
});

test("the challenge's own scoring runs give what its results file says of their native path", () => {
  const scored = scoringRuns();
  assert.equal(scored.length, 76);
  for (const r of scored) assert.ok(Math.abs(equivalent(r.us, r.ed25519) / r.implied - 1) < 1e-3);
});

test('price.json is what the rule makes of results/timings', () => {
  const { cpu_constant, cpu_per_word, memory } = PRICE;
  assert.deepEqual({ cpu_constant, cpu_per_word, memory }, projection(readings(loadRuns())).price, 'run node mldsa44-verify/src/price.ts --write, then build the tool again and run src/compare.ts --write with it');
});
