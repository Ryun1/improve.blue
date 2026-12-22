import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Headroom, Shape } from '../src/headroom.ts';
import { LIB_ROOT, REPO_ROOT } from '../../lib/src/entry.ts';
import { BEGIN, END, FEE_FIXED, FEE_PER_BYTE, feeParts, replaceBlock, sizeFee } from '../../lib/src/report.ts';
import { parseResults, renderResultsFile, type Results, type ScriptEntry } from '../../lib/src/results.ts';
import { ENTRY } from '../src/entry.ts';
import { buildMint } from '../../lib/src/compose.ts';
import { EMPTY_RESULTS, loadInputs, readChallengeRecord, renderResults, type ChallengeRecord } from '../src/report.ts';

const O_ROOT = ENTRY.root;

const HASH = 'ab'.repeat(32);
const fixture: Results = {
  network: 'preview',
  magic: 2,
  operator: null,
  key: null,
  scripts: [{ name: 'vault', hash: 'cd'.repeat(28), bytes: 2498, refUtxo: `${'ef'.repeat(32)}#0` }],
  judgeVault: { from: 'fixture', cases: [{ id: 'w0', outcome: 'unit', units: { mem: 2_700_000, cpu: 2_000_000_000 }, feeLovelace: '300000.5' }] },
  steps: [
    {
      step: 'vault:spend-1',
      txHash: HASH,
      status: 'confirmed',
      slot: 5,
      validToSlot: 10,
      fee: '920000',
      bytes: 8440,
      scripts: [{ name: 'vault', purpose: 'spend#0', declared: { mem: 3_240_000, cpu: 2_400_000_000 }, local: { mem: 2_700_000, cpu: 2_000_000_000 }, ogmios: { mem: 2_700_000, cpu: 2_000_000_000 } }],
      resigns: 0,
      marginBips: 2000,
      explorer: `https://preview.cardanoscan.io/transaction/${HASH}`,
    },
  ],
  refusals: [{ contract: 'vault', case: 'flipped-bit', local: 'error', ogmios: 'Ogmios 3010: Some scripts … [{"validator":{"index":0,"purpose":"spend"},"error":{}}]' }],
};
const shape = (memMax: number, cpuMax: number, bytesMax: number): Shape => ({
  mem: { min: 1, median: 2, p99: 3, max: memMax },
  cpu: { min: 4, median: 5, p99: 6, max: cpuMax },
  bytes: { min: bytesMax, median: bytesMax, p99: bytesMax, max: bytesMax },
  fee: { min: 900_000, median: 910_000, p99: 920_000, max: 930_000 },
  drift: { min: -700, median: 0, p99: 600, max: 800 },
  overLimit: 0,
  worst: { key: 7, mem: memMax, cpu: cpuMax },
  samples: [],
});
const headroom: Headroom = {
  n: 200,
  limits: { mem: 16_500_000, cpu: 10_000_000_000 },
  maxTxBytes: 16_384,
  keyWitnessBytes: 110,
  marginBips: 2000,
  vault: shape(2_800_000, 2_100_000_000, 8334),
  account: shape(2_900_000, 2_200_000_000, 8554),
  mint: shape(2_850_000, 2_150_000_000, 8726),
};
const record: ChallengeRecord = {
  submission: 'sub',
  by: 'someone',
  pr: 1,
  buildsOn: 'prev',
  buildsOnBy: 'another',
  buildsOnPr: 0,
  value: 2,
  runs: [{ feeRatio: 2, wrapperFee: 335_389.6, wrapperExecFee: 297_799.6 }],
};
const built: ScriptEntry[] = [{ name: 'vault', hash: '12'.repeat(28), bytes: 2498, refUtxo: null }];

test('a fixture results file renders the expected tables', () => {
  const out = renderResults(fixture, headroom, record, built);
  assert.ok(out.startsWith(BEGIN) && out.endsWith(END));
  assert.ok(out.includes('The demo made one transaction on preview, every one confirmed, for 0.920000 tADA in fees.'), out);
  assert.ok(out.includes(`- [\`vault:spend-1\`](https://preview.cardanoscan.io/transaction/${HASH}): spent the first locked output: one SLH-DSA verification; 8,440 bytes, fee 0.920000 tADA.`), out);
  assert.ok(out.includes(`| \`vault:spend-1\` | spent the first locked output: one SLH-DSA verification | [\`abababab…abab\`](https://preview.cardanoscan.io/transaction/${HASH}) | 8,440 | 0.920000 |`), out);
  assert.ok(out.includes('| `vault:spend-1` | vault (spend#0) | equal | 2,700,000 | 2,000,000,000 | 3,240,000 | 2,400,000,000 | +20.00% / +20.00% |'), out);
  assert.ok(out.includes('| Judge: the record in the challenge\'s wrapper, `wrapper-cases` seed 1, case w0 | 2,700,000 | 2,000,000,000 | 0.300001 | – |'), out);
  assert.ok(out.includes('| Judge: `fidelity_wrapper_fee` of `sub`, scoring run 1 (mean) | – | – | 0.297800 | 0.335390 (no size fee) |'), out);
  assert.ok(out.includes('| vault | `flipped-bit` | one bit of the signature flipped | error | 3010: spend#0 failed |'));
  assert.ok(out.includes('| vault spend | memory | 1 | 2 | 3 | 2,800,000 | 16,500,000 | 13,700,000 (83.03%) |'), out);
  assert.ok(out.includes('| mint (pq-mint and account-verify) | 8,726 | 8,836 | 16,384 | 7,548 (46.07%) | 0.900000 / 0.910000 / 0.930000 |'), out);
  assert.ok(out.includes('moved by between −7.00% and +8.00%; the declared units are the first draft\'s plus 20%.'), out);
  assert.ok(out.includes('ef'.repeat(4) + '…'), 'the reference-script output of the recorded scripts');
  assert.ok(!out.includes('Not yet run on preview'));
});

test('before the run, an empty or missing results file renders a block that says so, with no transaction in it', () => {
  const out = renderResults(structuredClone(EMPTY_RESULTS), headroom, record, built);
  assert.ok(out.startsWith(BEGIN) && out.endsWith(END));
  assert.ok(out.includes('Not yet run on preview: `results/preview.json` records no transaction and no refusal.'));
  assert.ok(out.includes('### Transactions (0)'));
  assert.ok(out.includes('### Refused, never submitted (0)'));
  assert.doesNotMatch(out, /cardanoscan\.io\/transaction/);
  assert.ok(out.includes(`| vault | \`${'12'.repeat(28)}\` | 2,498 | – |`), 'the committed build stands in for the recorded scripts');
  assert.ok(out.includes('| Judge: `fidelity_wrapper_fee` of `sub`, scoring run 1 (mean)'), "the challenge's own numbers need no chain");
  // A results file with only a header (written by a first --submit before any confirmation) renders too.
  const header: Results = { ...structuredClone(EMPTY_RESULTS), operator: 'addr_test1vq037qex5tvwqjpk2fr3tnhgr0ejhutnj0vm4jalt3p5zqcznlrj6', key: { pk: '00'.repeat(32), keyHash: '11'.repeat(32) } };
  assert.ok(renderResults(header, headroom, record, built).includes('Not yet run on preview'));
});

test('a second run changes nothing, and the committed README is current', () => {
  const doc = `# Title\n\nprose\n\n${BEGIN}\nold\n${END}\n\nmore prose\n`;
  const block = renderResults(fixture, headroom, record, built);
  const once = replaceBlock(doc, block);
  assert.equal(replaceBlock(once, block), once);
  const readme = readFileSync(join(O_ROOT, 'README.md'), 'utf8');
  const { r, h, rec, built: b } = loadInputs();
  assert.equal(replaceBlock(readme, renderResults(r, h, rec, b)), readme, 'README.md is stale: run node src/report.ts');
});

test('a pending step fails the render, and so do missing or doubled markers', () => {
  const pending = structuredClone(fixture);
  pending.steps[0].status = 'pending';
  delete pending.steps[0].slot;
  assert.throws(() => renderResults(pending, headroom, record, built), /vault:spend-1 .* is pending/);
  assert.throws(() => replaceBlock('no markers', 'x'), /needs one/);
});

test('the fee of every recorded transaction is exactly execution, size and its reference scripts', () => {
  const params = JSON.parse(readFileSync(join(LIB_ROOT, 'test/fixtures/preview-protocol-params.json'), 'utf8'));
  assert.equal(BigInt(params.txFeePerByte), FEE_PER_BYTE);
  assert.equal(BigInt(params.txFeeFixed), FEE_FIXED);
  const { r } = loadInputs();
  const bytes = (name: string): number => r.scripts.find((s) => s.name === name)!.bytes;
  const charged = (name: string): bigint => BigInt(bytes(name) + (bytes(name) < 256 ? 2 : 3)) * BigInt(params.minFeeRefScriptCostPerByte);
  const uses: Record<string, string[]> = {
    'vault:spend-1': ['vault'],
    'vault:spend-2': ['vault'],
    'account:spend': ['account-verify', 'account-spend'],
    'mint:token': ['account-verify'],
  };
  for (const s of r.steps) assert.equal(feeParts(s).refScripts, (uses[s.step] ?? []).reduce((a, n) => a + charged(n), 0n), s.step);
});

test('the results file, once there, keeps its key under "slhdsa" and reads and writes back byte for byte', () => {
  const file = join(O_ROOT, 'results/preview.json');
  if (!existsSync(file)) return;
  const text = readFileSync(file, 'utf8');
  const r = parseResults(text, file, ENTRY.keyField);
  if (r.key !== null) assert.equal(r.key.pk, JSON.parse(text).slhdsa.pk);
  assert.equal(renderResultsFile(r, ENTRY.keyField), text);
});

// --- The prose: each number it quotes is checked against the evidence. ---

const readme = readFileSync(join(O_ROOT, 'README.md'), 'utf8');
const prose = readme.slice(0, readme.indexOf(BEGIN)) + readme.slice(readme.indexOf(END));
const flat = prose.replace(/\s+/g, ' ');
const SIG_IN_DATA = 8104;

test('the numbers in the prose match the headroom study, the scripts and the challenge', () => {
  const { h, built: b } = loadInputs();
  const rec = readChallengeRecord();
  const kinds = [h.vault, h.account, h.mint];
  const bytes = (name: string): number => b.find((s) => s.name === name)!.bytes;
  const most = Math.max(...kinds.map((s) => s.bytes.max)) + h.keyWitnessBytes;
  const pctOf = (x: number, of: number): string => ((100 * x) / of).toFixed(0);
  const feeTada = (l: number): string => (l / 1e6).toFixed(2);
  const minFee = Math.min(...kinds.map((s) => s.fee.min));
  const maxFee = Math.max(...kinds.map((s) => s.fee.max));
  const memMax = Math.max(...kinds.map((s) => s.mem.max));
  const cpuMax = Math.max(...kinds.map((s) => s.cpu.max));
  const drift = Math.max(...kinds.flatMap((s) => [Math.abs(s.drift.min), Math.abs(s.drift.max)]));
  const claims: [string, boolean][] = [
    [`**Vault** (${int(bytes('vault'))} bytes)`, true],
    [`**\`account-verify\`** (${int(bytes('account-verify'))} bytes)`, true],
    [`**\`account-spend\`** (${bytes('account-spend')} bytes)`, true],
    [`**\`pq-mint\`** (${buildMint(new Uint8Array(32), ENTRY).bytes} bytes)`, true],
    ['2,371 bytes of flat', readFileSync(join(O_ROOT, 'verifier/program.flat.hex'), 'utf8').trim().length === 2 * 2371],
    ['it is 7,856 bytes, against a 32-byte public key', true],
    ['its 7,856 bytes take 8,104 bytes on the wire, about 0.36 tADA of size fee', ((SIG_IN_DATA * 44) / 1e6).toFixed(2) === '0.36'],
    [`record is [\`${rec.submission}\`](https://github.com/Ryun1/improve.blue/pull/${rec.pr})`, true],
    [`by ${rec.by}, which builds on [\`${rec.buildsOn}\`](https://github.com/Ryun1/improve.blue/pull/${rec.buildsOnPr}) by ${rec.buildsOnBy}`, true],
    [`of ${rec.value.toFixed(2)}; its two scoring runs measured ${rec.runs.map((x) => x.feeRatio.toFixed(2)).join(' and ')}`, rec.runs.length === 2],
    [`about ${(7_646_339.42 / rec.value / 1e6).toFixed(2)} ₳`, true],
    ['Here the margin is 30%', h.marginBips === 3000],
    [`${int(h.n)} fresh keys`, true],
    [`None of the ${int(h.n)} went over a limit`, kinds.every((s) => s.overLimit === 0)],
    [`the largest, the mint, is at most ${int(most)} bytes with its key witness, ${pctOf(most, h.maxTxBytes)}% of the 16,384-byte limit`, h.mint.bytes.max === Math.max(...kinds.map((s) => s.bytes.max))],
    [
      `another ${int(SIG_IN_DATA)} bytes would take even the smallest of them over it`,
      Math.min(...kinds.map((s) => s.bytes.min)) + SIG_IN_DATA > h.maxTxBytes,
    ],
    [`at most ${pctOf(memMax, h.limits.mem)}% of the memory limit and ${pctOf(cpuMax, h.limits.cpu)}% of the steps`, true],
    [`by at most ${(drift / 100).toFixed(1)}%`, drift < h.marginBips],
    [`from ${feeTada(minFee)} to ${feeTada(maxFee)} tADA in fees`, true],
    ['most of it for their size', kinds.every((s) => 2n * sizeFee(s.bytes.max + h.keyWitnessBytes) > BigInt(s.fee.max))],
  ];
  for (const [phrase, holds] of claims) {
    assert.ok(flat.includes(phrase), `README.md no longer says: ${phrase}`);
    assert.ok(holds, `README.md says "${phrase}", which the evidence does not support`);
  }
});

test('the challenge facts in the prose match the challenge files', () => {
  const challengeReadme = readFileSync(join(REPO_ROOT, 'challenges/plutus-slh-dsa/README.md'), 'utf8').replace(/\s+/g, ' ');
  assert.ok(challengeReadme.includes("the reference's mean of 7,646,339.42 lovelace") && flat.includes('about 7.65 ₳ per verification (7,646,339.42 lovelace'));
  assert.ok(challengeReadme.includes('a 7,856-byte bytestring is 8,104 bytes on the wire'));
  const rows = readFileSync(join(REPO_ROOT, 'challenges/plutus-slh-dsa/results.jsonl'), 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l))
    .filter((x) => x.by !== 'baseline');
  const subs = new Set(rows.map((x) => x.submission));
  const people = new Set(rows.map((x) => x.by));
  const days = rows.map((x) => x.at.slice(0, 10)).sort();
  assert.equal(days[0], '2026-12-06');
  assert.equal(days.at(-1), '2026-12-18');
  assert.ok(flat.includes(`Between 6 and 18 December 2026, ${people.size} people sent ${subs.size} submissions`));
  const rec = readChallengeRecord();
  assert.equal(rec.submission, 'cardanochest-shared-prefix');
  assert.equal(rec.pr, 37);
  assert.ok(rows.filter((x) => x.submission === rec.submission).every((x) => x.runs.every((run: any) => run.metrics.fits_tx === true)));
  const base = rows.find((x) => x.submission === rec.buildsOn && x.status === 'promoted')!;
  assert.ok(flat.includes(`which builds on thenic95's [\`${base.builds_on}\`](https://github.com/Ryun1/improve.blue/pull/31)`));
  assert.ok(rows.some((x) => x.submission === base.builds_on && x.pr === 31 && x.by === 'thenic95'));
  assert.ok(flat.includes(`The verifier is ${rec.by}'s [\`${rec.submission}\`](https://github.com/Ryun1/improve.blue/pull/${rec.pr}), which builds on ${rec.buildsOnBy}'s`));
});

test('the prose links no transaction: every transaction it shows comes from the generated block', () => {
  assert.doesNotMatch(prose, /cardanoscan\.io\/transaction/);
});

test('the relative links of the README resolve, and it names no local path', () => {
  const file = join(O_ROOT, 'README.md');
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(/\]\(([^)]+)\)/g)) {
    const target = m[1];
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    assert.ok(existsSync(join(dirname(file), target.split('#')[0])), `${file} links to ${target}, which does not exist`);
  }
  assert.doesNotMatch(text, /\/Users\/|\/home\/|\/private\/tmp|operator\.skey[^`]/);
  const outcomes = readFileSync(resolve(O_ROOT, '../README.md'), 'utf8');
  assert.ok(outcomes.includes('[`plutus-slh-dsa/`](plutus-slh-dsa/)'));
});

function int(n: number): string {
  return n.toLocaleString('en');
}
