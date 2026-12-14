import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMPARE_BEGIN, COMPARE_END, COMPARED, compareMain, loadRows, renderCompare, sigDataBytes } from '../src/compare.ts';
import { int, pct, tada } from '../src/report.ts';
import { TX_LIMITS } from '../src/settle.ts';

const OUTCOMES = join(import.meta.dirname, '../..');
const rows = loadRows();
const block = renderCompare(rows);
const tableRows = block.split('\n').filter((l) => l.startsWith('| [')); // the body rows; each starts with a link to its entry

test('the table has one row per entry, in order', () => {
  assert.equal(tableRows.length, 3);
  COMPARED.forEach((c, i) => assert.ok(tableRows[i].startsWith(`| [${c.scheme}](${c.slug}/) |`), tableRows[i]));
});

test("each row's numbers are those of the entry's results file and build", () => {
  COMPARED.forEach((c, i) => {
    const raw = JSON.parse(readFileSync(join(OUTCOMES, c.slug, 'results/preview.json'), 'utf8'));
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
    assert.ok(cells[10].includes(spend.txHash));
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
  assert.equal(compareMain(['--check'], join(OUTCOMES, 'README.md'), block), 0);
});
