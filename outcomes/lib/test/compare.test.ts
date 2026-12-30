import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMPARE_BEGIN, COMPARE_END, COMPARED, compareMain, loadRow, loadRows, renderCompare, sigDataBytes, type CompareRow } from '../src/compare.ts';
import { PREPROD, PREVIEW } from '../src/network.ts';
import { int, pct, tada } from '../src/report.ts';
import { TX_LIMITS } from '../src/settle.ts';

const OUTCOMES = join(import.meta.dirname, '../..');
// ML-DSA's row is made up here, so that what is rendered can be tested whether or not its run is recorded.
const HASH = 'ab'.repeat(32);
const units = { mem: 15_900_000, cpu: 9_050_000_000 };
const mlDsa: CompareRow = {
  slug: 'plutus-ml-dsa-44',
  scheme: 'ML-DSA-44',
  kind: 'lattice',
  network: PREPROD,
  pkBytes: 1312,
  sigBytes: 2420,
  leaves: null,
  record: 'a-record',
  verifierBytes: 11_015,
  vaultBytes: 11_142,
  spend: { step: 'vault:spend-1', txHash: HASH, status: 'confirmed', slot: 1, validToSlot: 2, fee: '1990972', bytes: 2838, scripts: [], resigns: 0, marginBips: 50, explorer: '' },
  units,
};
const rows = [mlDsa, loadRow(COMPARED[1]), loadRow(COMPARED[2])];
const block = renderCompare(rows);
const bodyRows = (b: string): string[] => b.split('\n').filter((l) => l.startsWith('| [')); // each starts with a link to its entry
const tableRows = bodyRows(block);

test('the table has one row per entry, in order', () => {
  assert.equal(tableRows.length, 3);
  COMPARED.forEach((c, i) => assert.ok(tableRows[i].startsWith(`| [${c.scheme}](${c.slug}/) |`), tableRows[i]));
});

test('each row and the text name the network of the entry, and the links go to its explorer', () => {
  assert.deepEqual(tableRows.map((r) => r.split(' | ')[10]), ['preprod', 'preview', 'preview']);
  assert.ok(tableRows[0].endsWith(`(https://preprod.cardanoscan.io/transaction/${HASH}) |`));
  for (const r of tableRows.slice(1)) assert.match(r, /\(https:\/\/preview\.cardanoscan\.io\/transaction\/[0-9a-f]{64}\) \|$/);
  assert.ok(block.includes("vault spend as it ran on its test network: preprod for ML-DSA-44, preview for SLH-DSA-SHA2-128s and LMS (`vault:spend-1` for"), block);
  assert.ok(block.includes('the rest from its results file (`results/preprod.json` or `results/preview.json`)'));
  assert.ok(block.includes('The rows are from two networks, but these limits and the prices that make up a fee are the same on both.'));
  // Which is so of the parameters that preview and preprod gave.
  const [a, b] = [PREVIEW, PREPROD].map((n) => {
    const p = JSON.parse(readFileSync(join(import.meta.dirname, `fixtures/${n.name}-protocol-params.json`), 'utf8'));
    return [p.maxTxExecutionUnits, p.maxTxSize, p.executionUnitPrices, p.txFeePerByte, p.txFeeFixed, p.minFeeRefScriptCostPerByte];
  });
  assert.ok(a.every((x) => x !== undefined));
  assert.deepEqual(a, b);
  const same = renderCompare([{ ...mlDsa, network: PREVIEW }, rows[1], rows[2]]);
  assert.ok(same.includes('as it ran on preview (`vault:spend-1`') && same.includes('(`results/preview.json`)') && same.includes('the per-transaction limits of preview;') && !same.includes('two networks'));
  assert.doesNotMatch(same, /preprod/);
});

test('the ML-DSA-44 numbers in the text are for a 32-byte message', () => {
  assert.ok(block.includes('the spend, which checks a signature on a 32-byte message, uses 96.36% of the memory limit and 90.50% of the steps, leaving 3.64% of the memory'), block);
});

test('it does not say that the budget binds ML-DSA-44, memory first, when the numbers do not', () => {
  const render = (mem: number, cpu: number) => () => renderCompare([{ ...mlDsa, units: { mem: mem * TX_LIMITS.mem, cpu: cpu * TX_LIMITS.cpu } }, rows[1], rows[2]]);
  assert.doesNotThrow(render(0.52, 0.51));
  const wrong = /no longer bound by its execution budget, memory first/;
  assert.throws(render(0.49, 0.48), wrong); // below half of the limit, though more than its share of the size: a second verification could fit
  assert.throws(render(0.8, 0.85), wrong); // the steps are the tighter budget
});

test("each row's numbers are those of the entry's results file and build", () => {
  const rows = loadRows();
  const tableRows = bodyRows(renderCompare(rows));
  COMPARED.forEach((c, i) => {
    const raw = JSON.parse(readFileSync(join(OUTCOMES, c.slug, `results/${c.entry.network.name}.json`), 'utf8'));
    const spend = raw.steps.find((s: { step: string }) => s.step === c.spend);
    const [script] = spend.scripts;
    assert.equal(spend.scripts.length, 1);
    const key = Object.values(raw).find((v: any) => typeof v?.pk === 'string' && typeof v?.keyHash === 'string') as { pk: string };
    const vault = JSON.parse(readFileSync(join(OUTCOMES, c.slug, 'contracts/build/scripts.json'), 'utf8')).find((s: { name: string }) => s.name === 'vault');
    const flat = readFileSync(join(OUTCOMES, c.slug, 'verifier/program.flat.hex'), 'utf8').replace(/\s/g, '').length / 2;
    const cells = tableRows[i].split(' | ');
    assert.equal(cells[2], int(key.pk.length / 2));
    assert.match(cells[4], new RegExp(`, ${int(flat)}$`));
    assert.equal(cells[5], int(vault.bytes));
    assert.equal(cells[6], int(spend.bytes));
    assert.equal(cells[7], `${int(script.declared.mem)} (${pct(script.declared.mem / TX_LIMITS.mem)})`);
    assert.equal(cells[8], `${int(script.declared.cpu)} (${pct(script.declared.cpu / TX_LIMITS.cpu)})`);
    assert.equal(cells[9], tada(spend.fee));
    assert.ok(cells[11].includes(spend.txHash));
    assert.equal(rows[i].spend.txHash, spend.txHash);
  });
});

test('a signature in a redeemer is chunked as Plutus data: 7,856 bytes take 8,104', () => {
  assert.equal(sigDataBytes(64), 66);
  assert.equal(sigDataBytes(65), 1 + (2 + 64) + (1 + 1) + 1); // start, a full chunk, a 1-byte chunk, break
  assert.equal(sigDataBytes(7856), 8104);
});

test('--check finds a stale block, and a write makes it current', () => {
  const dir = mkdtempSync('/tmp/compare-test-');
  try {
    const readme = join(dir, 'README.md');
    writeFileSync(readme, `# x\n\n${COMPARE_BEGIN}\nold\n${COMPARE_END}\n\nafter\n`);
    assert.equal(compareMain(['--check'], readme, block), 1);
    assert.equal(compareMain([], readme, block), 0);
    assert.equal(compareMain(['--check'], readme, block), 0);
    const doc = readFileSync(readme, 'utf8');
    assert.ok(doc.startsWith('# x\n\n') && doc.endsWith('\n\nafter\n') && doc.includes(block));
    writeFileSync(readme, doc.replace(tada(rows[0].spend.fee), '9.999999'));
    assert.equal(compareMain(['--check'], readme, block), 1);
    writeFileSync(readme, '# no markers\n');
    assert.throws(() => compareMain(['--check'], readme, block), /needs one/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("outcomes/README.md's section is current", () => {
  assert.equal(compareMain(['--check'], join(OUTCOMES, 'README.md')), 0);
});
