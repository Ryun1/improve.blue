// The committed comparison against the committed evidence. None of this needs
// the patched uplc: that is src/compare.ts, in the Evaluator workflow.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { LIB_ROOT } from '../../lib/src/entry.ts';
import { replaceBlock } from '../../lib/src/report.ts';
import { BENCH_FILE, RAN, REF_SCRIPT_BYTE, benchOf, loadBench, loadContextRows, renderBench, transactions } from '../src/bench.ts';
import { disagreements } from '../src/compare.ts';
import { PRICE, ROOT } from '../src/price.ts';
import { PAGES } from '../src/report.ts';

const bench = loadBench();

test('bench.json is what its cases, the demo and the timings make', () => {
  const { price, scripts, cases } = bench;
  const measured = { price, scripts: scripts.filter((s) => s.name !== 'account-spend').map(({ name, builtin }) => ({ name, builtin })), cases };
  assert.equal(renderBench(benchOf(measured)), readFileSync(BENCH_FILE, 'utf8'), 'run src/compare.ts --write with the patched uplc');
});

test('it was measured with the price of price.json', () => {
  const { cpu_constant, cpu_per_word, memory } = PRICE;
  assert.deepEqual(bench.price, { cpu_constant, cpu_per_word, memory }, 'build uplc again, then run src/compare.ts --write with it');
});

test('its on-chain side is every row of the demo, with the outcome and units recorded there, and both versions agree', () => {
  const word = (outcome: string): string => (outcome === 'refused' ? 'error' : outcome);
  assert.deepEqual(
    bench.cases.map((c) => ({ id: c.id, kind: c.kind, contract: c.contract, outcome: word(c.onchain.outcome), mem: c.onchain.mem, cpu: c.onchain.cpu })),
    loadContextRows().map(({ id, kind, contract, outcome, mem, cpu }) => ({ id, kind, contract, outcome, mem, cpu })),
  );
  assert.deepEqual(disagreements(bench.cases), []);
  for (const t of transactions(bench.cases)) assert.equal(t.onchain, !t.id.startsWith('refusal/'), t.id);
  assert.deepEqual(bench.agree, { accept: 5, refuse: 9 });
});

test('bench.json has what web/src/closing.ts asks of it', () => {
  assert.equal(bench.ran, RAN);
  const promoted = readFileSync(join(ROOT, '../../challenges/mldsa44-verify/results.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)).filter((r) => r.status === 'promoted');
  assert.ok(promoted.some((r) => r.submission === RAN));
  assert.ok(bench.rows.length <= 8);
  assert.equal(new Set(bench.rows.map((r) => r.label)).size, bench.rows.length);
  for (const r of bench.rows) {
    assert.ok(r.label.length <= 80 && ['bytes', 'mem', 'steps', 'lovelace'].includes(r.unit));
    for (const n of [r.onchain, r.builtin]) assert.ok(Number.isSafeInteger(n) && n > 0, r.label);
  }
  assert.match(bench.run, /^https:\/\/github\.com\/Ryun1\/improve\.blue\/actions\/runs\/\d+$/);
  assert.match(bench.commit, /^[0-9a-f]{40}$/);
  assert.ok(readFileSync(BENCH_FILE).length < 1024 * 1024);
});

test("a reference script's bytes cost what the demo's network charges", () => {
  const params = JSON.parse(readFileSync(join(LIB_ROOT, 'test/fixtures/preprod-protocol-params.json'), 'utf8'));
  assert.equal(params.minFeeRefScriptCostPerByte, REF_SCRIPT_BYTE);
});

for (const { file, render } of PAGES)
  test(`${file.slice(ROOT.length + 1)} is current`, () => {
    const doc = readFileSync(file, 'utf8');
    assert.equal(replaceBlock(doc, render(bench)), doc, 'run node mldsa44-verify/src/report.ts');
  });

const read = (name: string): string => readFileSync(join(ROOT, name), 'utf8');

test('every page with the price says that it is a projection and that no network has the builtin', () => {
  for (const name of ['README.md', 'results/README.md', 'plutus/README.md', '../README.md']) {
    const text = read(name).replace(/\s+/g, ' ');
    assert.match(text, /projection/, name);
    assert.match(text, /no Cardano network has (the|this) builtin/i, name);
    assert.doesNotMatch(text, /\/Users\/|\/home\//, name);
  }
});

test('the links between the pages resolve', () => {
  for (const name of ['README.md', 'results/README.md', 'plutus/README.md'])
    for (const [, target] of read(name).matchAll(/\]\(([^)]+)\)/g)) {
      if (/^(https?:|#)/.test(target)) continue;
      assert.ok(existsSync(join(ROOT, dirname(name), target.split('#')[0])), `${name} links to ${target}`);
    }
});
