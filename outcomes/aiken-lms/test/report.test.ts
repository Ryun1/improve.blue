import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { REPO_ROOT } from '../../lib/src/entry.ts';
import { BEGIN, END, replaceBlock } from '../../lib/src/report.ts';
import { parseResults, type Results } from '../../lib/src/results.ts';
import { ENTRY } from '../src/entry.ts';
import type { Headroom } from '../src/headroom.ts';
import { RAN, loadInputs, readChallengeRecord, renderResults, stepFeeParts } from '../src/report.ts';

const scratch = mkdtempSync(join(tmpdir(), 'lms-report-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const HASH = (k: number): string => k.toString(16).padStart(2, '0').repeat(32);
const VAULT = { name: 'vault', purpose: 'spend#0', declared: { mem: 949_823, cpu: 542_537_181 }, local: { mem: 830_000, cpu: 450_000_000 }, ogmios: { mem: 830_000, cpu: 450_000_000 } };
const step = (name: string, k: number, extra: object = {}) => ({
  step: name,
  txHash: HASH(k),
  status: 'confirmed' as const,
  slot: 5,
  validToSlot: 10,
  fee: '200000',
  bytes: 300,
  scripts: [],
  resigns: 0,
  marginBips: 0,
  explorer: `https://preview.cardanoscan.io/transaction/${HASH(k)}`,
  ...extra,
});
const fixture: Results = parseResults(
  JSON.stringify({
    network: 'preview',
    magic: 2,
    operator: null,
    lms: null,
    scripts: [{ name: 'vault', hash: 'cd'.repeat(28), bytes: 1400, refUtxo: `${'ef'.repeat(32)}#0` }],
    judgeVault: { from: 'fixture', cases: [{ id: 'w0', outcome: 'unit', units: { mem: 824_939, cpu: 452_648_100 }, feeLovelace: '80234.90831' }] },
    steps: [
      step('lock', 1),
      step('spend:1', 2, { fee: '420000', bytes: 2900, scripts: [VAULT], marginBips: 500, leaf: 0, message: 'aa'.repeat(32), minFee: '419912' }),
      step('ahead:spend', 3, { fee: '410000', bytes: 2850, scripts: [VAULT], marginBips: 500, leaf: 12, message: 'bb'.repeat(32), minFee: '409912' }),
    ],
    refusals: [
      { contract: 'vault', case: 'flipped-bit', local: 'error', ogmios: 'Ogmios 3010: x [{"validator":{"index":0,"purpose":"spend"},"error":{}}]', leaf: 0 },
      { contract: 'vault', case: 'leaf-behind-counter', local: 'error', ogmios: 'Ogmios 3010: x [{"validator":{"index":0,"purpose":"spend"},"error":{}}]', leaf: 4 },
    ],
  }),
  'fixture',
  ENTRY.keyField,
);
const headroom = JSON.parse(readFileSync(join(ENTRY.root, 'results/headroom.json'), 'utf8')) as Headroom;
const rec = readChallengeRecord();

test('a fixture results file renders the transactions with their leaves, the spends, the leaves recorded and the gaps between them, and the refusals', () => {
  const out = renderResults(fixture, headroom, rec);
  assert.ok(out.startsWith(BEGIN) && out.endsWith(END));
  assert.ok(out.includes('### Transactions (3, all confirmed on preview)'));
  assert.ok(out.includes(`| \`spend:1\` | spent lock A: 1 tADA to the operator, the rest continues | 0 | [\`02020202…0202\`](https://preview.cardanoscan.io/transaction/${HASH(2)}) | 2,900 | 0.420000 | 0.419912 |`), out);
  assert.ok(out.includes('| `lock` | locked 10 tADA at the vault as lock A, counter 0 | – |'));
  assert.ok(out.includes('| `spend:1` | 0 | equal | 830,000 | 450,000,000 | 949,823 | 542,537,181 | +14.44% / +20.56% |'));
  assert.ok(out.includes('| 0 | `spend:1` (submitted); refusal `flipped-bit` |'));
  assert.ok(out.includes('| 1 to 3 | not used by any recorded transaction or refusal |'));
  assert.ok(out.includes('| 4 | refusal `leaf-behind-counter` |'));
  assert.ok(out.includes('| 5 to 11 | not used by any recorded transaction or refusal |'));
  assert.ok(out.includes('| 12 | `ahead:spend` (submitted) |'));
  assert.ok(out.includes('| `leaf-behind-counter` | a fresh leaf, below lock B\'s counter | 4 | error | 3010: spend#0 failed |'));
  assert.ok(out.includes('| Chain: `spend:1`, units declared and fee paid | 949,823 | 542,537,181 |'));
  assert.ok(!out.includes('Not yet run on preview'));
});

test('a vault spend\'s reference-script fee is taken from its minimum fee, 15 lovelace a byte of the 1,403-byte script on chain, and the fee paid above the minimum is shown apart', () => {
  const { r } = loadInputs();
  const vault = r.scripts.find((s) => s.name === 'vault')!;
  // On chain the reference script is its flat bytes in a CBOR byte string, whose header for 256 to 65,535 bytes is 3 bytes (Koios's plutus_contracts size: 1,403).
  const onChain = vault.bytes + 3;
  assert.equal(onChain, 1403);
  const spends = r.steps.filter((s) => (s as { minFee?: string }).minFee !== undefined);
  assert.equal(spends.length, 5);
  for (const s of spends) {
    const f = stepFeeParts(s as Parameters<typeof stepFeeParts>[0]);
    assert.equal(f.refScripts, 15n * BigInt(onChain), s.step);
    assert.equal(f.exec + f.size + f.refScripts + f.above!, BigInt(s.fee), s.step);
    assert.ok(f.above! >= 0n && f.above! <= 44n * 4n, s.step);
  }
  const out = renderResults(r, headroom, rec);
  assert.ok(out.includes('| 0.404284 | 0.404196 | 0.093922 | 0.289229 | 0.021045 | 0.000088 |'), out);
});

test('an empty or missing results file renders "not yet run on preview" and the headroom, and fails nothing', () => {
  const empty = parseResults('{"network":"preview","magic":2}', 'empty', ENTRY.keyField);
  const out = renderResults(empty, headroom, rec);
  assert.ok(out.includes('Not yet run on preview: `results/preview.json` records no transaction and no refusal.'));
  assert.ok(!out.includes('### Transactions'));
  assert.ok(out.includes(`### Headroom: 1,000 spends, 50 keys × 20 leaves`));
  assert.ok(out.includes('| chain spend (lock continues, operator paid) | memory |'));
});

test('the report reads the record this demo ran, that of verifier/PROVENANCE.md, whatever is promoted later', () => {
  const provenance = readFileSync(join(ENTRY.root, 'verifier/PROVENANCE.md'), 'utf8');
  assert.ok(provenance.includes(`| Submission | \`${RAN}\` |`));
  const rows = readFileSync(join(REPO_ROOT, 'challenges/aiken-lms/results.jsonl'), 'utf8');
  const ran = readChallengeRecord();
  assert.equal(ran.submission, RAN);
  const later = join(scratch, 'results.jsonl');
  const promoted = rows.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)).findLast((x) => x.status === 'promoted');
  writeFileSync(later, `${rows.trimEnd()}\n${JSON.stringify({ ...promoted, submission: 'a-later-record', builds_on: promoted.submission, value: 999 })}\n`);
  assert.deepEqual(readChallengeRecord(later), ran);
  assert.throws(() => readChallengeRecord(later, 'nobody'), /no promoted line for nobody/);
});

test('a pending step fails the render', () => {
  const pending = structuredClone(fixture);
  pending.steps[1].status = 'pending';
  delete pending.steps[1].slot;
  assert.throws(() => renderResults(pending, headroom, rec), /spend:1 .* is pending/);
});

test('the committed README is current, and a second render changes nothing', () => {
  const readme = readFileSync(join(ENTRY.root, 'README.md'), 'utf8');
  const { r, h, rec } = loadInputs();
  const block = renderResults(r, h, rec);
  assert.equal(replaceBlock(readme, block), readme, 'README.md is stale: run node src/report.ts');
  assert.equal(replaceBlock(replaceBlock(readme, block), block), readme);
});

// --- The prose: each number it quotes is checked against the evidence. ---

const readme = readFileSync(join(ENTRY.root, 'README.md'), 'utf8');
const prose = readme.slice(0, readme.indexOf(BEGIN)) + readme.slice(readme.indexOf(END));
const flat = prose.replace(/\s+/g, ' ');

test('the numbers in the prose match the challenge, the verifier, the contract and the headroom study', () => {
  const h = headroom;
  const rows = readFileSync(join(REPO_ROOT, 'challenges/aiken-lms/results.jsonl'), 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l))
    .filter((x) => x.by !== 'baseline' && x.at.slice(0, 10) <= '2026-12-22'); // the README's "as of": later rows change nothing it says
  const people = new Set(rows.map((x) => x.by));
  const subs = new Set(rows.map((x) => x.submission));
  const days = rows.map((x) => x.at.slice(0, 10)).sort();
  assert.deepEqual([days[0], days.at(-1)], ['2026-12-05', '2026-12-07']);
  const scripts = JSON.parse(readFileSync(join(ENTRY.root, 'contracts/build/scripts.json'), 'utf8'));
  const prPath = (pr: number): string => `https://github.com/Ryun1/improve.blue/pull/${pr}`;
  const chain = (sub: string): { by: string; pr: number; builds_on: string } => rows.find((x) => x.submission === sub && x.status === 'promoted');
  const claims: string[] = [
    `Between 5 and 7 December 2026, ${people.size} people sent ${subs.size} submissions`,
    `As of 22 December 2026, the record is [\`${rec.submission}\`](${prPath(rec.pr)}) by ${rec.by}`,
    `[\`${rec.buildsOn}\`](${prPath(chain(rec.buildsOn).pr)})`,
    `a \`fee_ratio\` (the baseline's fee divided by the entry's) of ${rec.value.toFixed(2)}; its two scoring runs measured ${rec.runs.map((x) => x.feeRatio.toFixed(2)).join(' and ')}`,
    `about ${(0.643118 / rec.value).toFixed(3)} ₳`,
    '1,193 bytes of flat',
    `**Vault** (${scripts[0].bytes.toLocaleString('en')} bytes)`,
    'a 60-byte public key and a 2,512-byte signature',
    `${h.n.toLocaleString('en')} spends: ${h.keys} keys, ${h.leavesPerKey} leaves each`,
    `plus ${h.marginBips / 100}%`,
  ];
  assert.equal(rows.filter((x) => x.status === 'promoted').at(-1).submission, rec.submission);
  assert.equal(rec.runs.length, 2);
  assert.equal(readFileSync(join(ENTRY.root, 'verifier/program.flat.hex'), 'utf8').trim().length, 2 * 1193);
  assert.ok(readFileSync(join(REPO_ROOT, 'challenges/aiken-lms/README.md'), 'utf8').includes('643,118 lovelace per run'));
  assert.equal(h.chain.overLimit + h.final.overLimit, 0);
  for (const phrase of claims) assert.ok(flat.includes(phrase), `README.md no longer says: ${phrase}`);
  // Every submission the record builds on is credited by its author's handle.
  for (let sub = rec.buildsOn; sub !== 'baseline'; sub = chain(sub).builds_on) assert.ok(flat.includes(`\`${sub}\``) && flat.includes(chain(sub).by), sub);
});

test('the relative links of the README resolve, it names no local path, and it links no transaction outside the generated block', () => {
  for (const file of [join(ENTRY.root, 'README.md'), resolve(ENTRY.root, '../README.md')]) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/\]\(([^)]+)\)/g)) {
      const target = m[1];
      if (/^(https?:|mailto:|#)/.test(target)) continue;
      assert.ok(existsSync(join(dirname(file), target.split('#')[0])), `${file} links to ${target}, which does not exist`);
    }
    assert.doesNotMatch(text, /\/Users\/|\/home\/|\/private\/tmp|operator\.skey[^`]/);
  }
  assert.doesNotMatch(prose, /cardanoscan\.io\/transaction\//);
});
