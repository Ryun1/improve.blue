// The committed comparison against the committed evidence. None of this needs
// the patched uplc: that is src/compare.ts, in the Evaluator workflow.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { LIB_ROOT } from '../../lib/src/entry.ts';
import { replaceBlock } from '../../lib/src/report.ts';
import { BENCH_FILE, RAN, REF_SCRIPT_BYTE, benchOf, loadBench, loadContextRows, renderBench, transactions, uncharged } from '../src/bench.ts';
import { disagreements } from '../src/compare.ts';
import { PRICE, ROOT } from '../src/price.ts';
import { PAGES, renderEvidence, renderResult } from '../src/report.ts';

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

test("the verifier ran in 12 of the 14 cases, its false refused 6, and what refused the other 3 is the same script on both sides", () => {
  const txs = transactions(bench.cases);
  assert.equal(txs.filter((t) => t.verifies).length, 12);
  const refused = txs.filter((t) => !t.onchain);
  assert.equal(refused.filter((t) => t.saidFalse).length, 6);
  const others = refused.filter((t) => !t.saidFalse);
  assert.deepEqual(others.map((t) => t.id).sort(), ['refusal/account-spend/no-withdrawal', 'refusal/account-spend/other-key', 'refusal/pq-mint/other-key-hash']);
  for (const t of others) for (const r of t.rows.filter((r) => r.onchain.outcome !== 'unit')) assert.deepEqual(r.builtin, r.onchain, r.id);
  assert.match(renderResult(bench), /The verifier ran in 12 of them\. In 6 it said false/);
});

test('a refused vault spend lacks the machine steps that the tool had not charged yet, as many in steps as in memory', () => {
  assert.equal(uncharged(bench.cases), 178);
  const other = structuredClone(bench.cases);
  other.find((c) => c.id === 'vault:spend-1/spend#0')!.builtin.cpu += 1;
  assert.throws(() => uncharged(other), /machine steps/);
});

test('only a reading on the EPYC 9V45 is called a noisy one', () => {
  assert.match(renderEvidence(bench), /noisy/);
  assert.match(readFileSync(join(ROOT, '../../MAINTAINING.md'), 'utf8'), /## Noisy CPUs[^#]*AMD EPYC 9V45/);
  const other = structuredClone(bench);
  for (const r of other.timings) if (r.cpu.includes('9V45')) r.cpu = 'AMD EPYC 9V74 80-Core Processor';
  assert.doesNotMatch(renderEvidence(other), /noisy/i);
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
