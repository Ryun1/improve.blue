import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Headroom, Shape } from '../src/headroom.ts';
import { checkContexts } from '../../lib/src/contexts.ts';
import { LIB_ROOT, REPO_ROOT } from '../../lib/src/entry.ts';
import { BEGIN, END, FEE_FIXED, FEE_PER_BYTE, execFee, feeParts, replaceBlock, tada } from '../../lib/src/report.ts';
import { committedResults, parseResults, renderResultsFile, type Results } from '../../lib/src/results.ts';
import { ENTRY } from '../src/entry.ts';
import { RAN, loadInputs, readChallengeRecord, renderResults, type ChallengeRecord } from '../src/report.ts';

const O_ROOT = ENTRY.root;

const scratch = mkdtempSync(join(tmpdir(), 'report-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const HASH = 'ab'.repeat(32);
const fixture: Results = {
  network: 'preprod',
  magic: 1,
  operator: null,
  key: null,
  scripts: [{ name: 'vault', hash: 'cd'.repeat(28), bytes: 9057, refUtxo: `${'ef'.repeat(32)}#0` }],
  judgeVault: { from: 'fixture', cases: [{ id: 'w0', outcome: 'unit', units: { mem: 15_897_460, cpu: 9_008_086_269 }, feeLovelace: '1566766.4619949' }] },
  steps: [
    {
      step: 'vault:spend-1',
      txHash: HASH,
      status: 'confirmed',
      slot: 5,
      validToSlot: 10,
      fee: '1990972',
      bytes: 2838,
      scripts: [
        { name: 'vault', purpose: 'spend#0', declared: { mem: 15_971_253, cpu: 9_060_713_997 }, local: { mem: 15_916_585, cpu: 9_029_189_895 }, ogmios: { mem: 15_916_585, cpu: 9_029_189_895 } },
      ],
      resigns: 0,
      marginBips: 50,
      explorer: `https://preprod.cardanoscan.io/transaction/${HASH}`,
    },
  ],
  refusals: [{ contract: 'vault', case: 'flipped-bit', local: 'error', ogmios: 'Ogmios 3010: Some scripts … [{"validator":{"index":0,"purpose":"spend"},"error":{}}]' }],
};
const shape = (memMax: number, cpuMax: number): Shape => ({
  mem: { min: 1, median: 2, p99: 3, max: memMax },
  cpu: { min: 4, median: 5, p99: 6, max: cpuMax },
  overLimit: 0,
  worst: { key: 7, mem: memMax, cpu: cpuMax },
  samples: [],
});
const headroom: Headroom = { n: 1000, limits: { mem: 16_500_000, cpu: 10_000_000_000 }, vault: shape(15_978_842, 9_050_661_100), account: shape(16_028_966, 9_181_563_381) };
const record: ChallengeRecord = { submission: 'sub', by: 'someone', pr: 1, buildsOn: 'prev', value: 2, runs: [{ feeRatio: 2, memMax: 3, wrapperFee: 1_703_564.3, wrapperExecFee: 1_567_574.3 }] };

/** The fixture as a results file, read back as the report reads one. */
function fixtureFile(r: Results): Results {
  const file = join(scratch, `preprod-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(file, JSON.stringify(r, null, 2));
  return JSON.parse(readFileSync(file, 'utf8'));
}

test('a fixture results file renders the expected tables', () => {
  const out = renderResults(fixtureFile(fixture), headroom, record);
  assert.ok(out.startsWith(BEGIN) && out.endsWith(END));
  const expectedSteps = [
    '| Step | What it did | Transaction | Size (bytes) | Fee (tADA) | Execution | Size | Reference scripts | Re-signs |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |',
    `| \`vault:spend-1\` | spent the first locked output: one ML-DSA-44 verification | [\`abababab…abab\`](https://preprod.cardanoscan.io/transaction/${HASH}) | 2,838 | 1.990972 | 1.574819 | 0.280253 | 0.135900 | 0 |`,
  ].join('\n');
  assert.ok(out.includes(expectedSteps), out);
  assert.ok(out.includes('| `vault:spend-1` | vault (spend#0) | equal | 15,916,585 | 9,029,189,895 | 15,971,253 | 9,060,713,997 | +0.34% / +0.35% |'));
  assert.ok(out.includes('| Chain: `vault:spend-1`, units declared and fee paid | 15,971,253 | 9,060,713,997 | 1.574819 | 1.990972 |'));
  assert.ok(out.includes('| Judge: the record in the challenge\'s wrapper, `wrapper-cases` seed 1, case w0 | 15,897,460 | 9,008,086,269 | 1.566766 | – |'));
  assert.ok(out.includes('| vault | `flipped-bit` | one bit of the signature flipped | error | 3010: spend#0 failed |'));
  assert.ok(out.includes('| vault | memory | 1 | 2 | 3 | 15,978,842 | 16,500,000 | 521,158 (3.16%) |'));
  assert.ok(out.includes('| account (account-verify and three account-spend) | memory | 1 | 2 | 3 | 16,028,966 | 16,500,000 | 471,034 (2.85%) |'));
  assert.ok(out.includes('Over the limits: 0 of 1,000 vault transactions and 0 of 1,000 account transactions.'));
});

test('a second run changes nothing, and the committed README is current', () => {
  const doc = `# Title\n\nprose\n\n${BEGIN}\nold\n${END}\n\nmore prose\n`;
  const block = renderResults(fixture, headroom, record);
  const once = replaceBlock(doc, block);
  assert.equal(replaceBlock(once, block), once);
  assert.ok(once.startsWith('# Title\n\nprose\n\n') && once.endsWith('\n\nmore prose\n'));
  const readme = readFileSync(join(O_ROOT, 'README.md'), 'utf8');
  const { r, h, rec } = loadInputs();
  assert.equal(replaceBlock(readme, renderResults(r, h, rec)), readme, 'README.md is stale: run node src/report.ts');
});

test('the report reads the record this demo ran, that of verifier/PROVENANCE.md, whatever is promoted later', () => {
  const provenance = readFileSync(join(O_ROOT, 'verifier/PROVENANCE.md'), 'utf8');
  assert.ok(provenance.includes(`| Submission | \`${RAN}\` |`));
  const rows = readFileSync(join(REPO_ROOT, 'challenges/plutus-ml-dsa-44/results.jsonl'), 'utf8');
  const ran = readChallengeRecord();
  assert.equal(ran.submission, RAN);
  const later = join(scratch, 'results.jsonl');
  const promoted = rows.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)).findLast((x) => x.status === 'promoted');
  writeFileSync(later, `${rows.trimEnd()}\n${JSON.stringify({ ...promoted, submission: 'a-later-record', builds_on: promoted.submission, value: 999 })}\n`);
  assert.deepEqual(readChallengeRecord(later), ran);
  assert.throws(() => readChallengeRecord(later, 'nobody'), /no promoted line for nobody/);
});

test('a pending step fails the render, and so do missing or doubled markers', () => {
  const pending = structuredClone(fixture);
  pending.steps[0].status = 'pending';
  delete pending.steps[0].slot;
  assert.throws(() => renderResults(pending, headroom, record), /vault:spend-1 .* is pending/);
  assert.throws(() => replaceBlock('no markers', 'x'), /needs one/);
  assert.throws(() => replaceBlock(`${BEGIN}${END}${BEGIN}${END}`, 'x'), /needs one/);
});

test('the fee of every recorded transaction is exactly execution, size and its reference scripts', () => {
  const params = JSON.parse(readFileSync(join(LIB_ROOT, 'test/fixtures/preprod-protocol-params.json'), 'utf8'));
  assert.equal(BigInt(params.txFeePerByte), FEE_PER_BYTE);
  assert.equal(BigInt(params.txFeeFixed), FEE_FIXED);
  assert.deepEqual(params.executionUnitPrices, { priceMemory: 0.0577, priceSteps: 0.0000721 });
  const { r } = loadInputs();
  const bytes = (name: string): number => r.scripts.find((s) => s.name === name)!.bytes;
  // A reference script is charged with its CBOR bytestring header: 2 bytes below 256, 3 below 65,536.
  const charged = (name: string): bigint => BigInt(bytes(name) + (bytes(name) < 256 ? 2 : 3)) * BigInt(params.minFeeRefScriptCostPerByte);
  const uses: Record<string, string[]> = {
    'vault:spend-1': ['vault'],
    'vault:spend-2': ['vault'],
    'account:spend': ['account-verify', 'account-spend'],
    'mint:token': ['account-verify'],
  };
  for (const s of r.steps) {
    const parts = feeParts(s);
    assert.equal(parts.refScripts, (uses[s.step] ?? []).reduce((a, n) => a + charged(n), 0n), s.step);
  }
});

test('the committed results file keeps its key under "mldsa", and reads and writes back byte for byte', () => {
  const file = committedResults(ENTRY);
  const text = readFileSync(file, 'utf8');
  const r = parseResults(text, file, ENTRY);
  assert.equal(r.key?.pk, JSON.parse(text).mldsa.pk);
  assert.equal(renderResultsFile(r, ENTRY.keyField), text);
});

test('the contexts file holds every script run of the committed results file, and nothing else', () => {
  const file = join(O_ROOT, 'results/contexts.json');
  assert.ok(existsSync(file), 'results/contexts.json is not there: commit it with the results/preprod.json of the same run');
  assert.deepEqual(checkContexts(ENTRY, committedResults(ENTRY), file), { missing: [], extra: [], duplicate: [], wrong: [], headerRefs: [] });
});

// --- The prose: each headline number it quotes is checked against the evidence. ---

const readme = readFileSync(join(O_ROOT, 'README.md'), 'utf8');
const prose = readme.slice(0, readme.indexOf(BEGIN)) + readme.slice(readme.indexOf(END));
const flat = prose.replace(/\s+/g, ' ');
const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

test('the headline numbers in the prose match the results files and the challenge', () => {
  const { r, h } = loadInputs();
  const rec = readChallengeRecord();
  const step = (name: string) => r.steps.find((s) => s.step === name)!;
  const tadaRound = (fee: string, places: number): string => (Number(fee) / 1e6).toFixed(places);
  const spareMem = (s: Shape): number => Math.round((1 - s.mem.max / h.limits.mem) * 100);
  const claims: [string, boolean][] = [
    [`the demo made ${WORDS[r.steps.length]} transactions on preprod, every one confirmed`, r.steps.every((s) => s.status === 'confirmed')],
    [`${WORDS[r.refusals.length][0].toUpperCase()}${WORDS[r.refusals.length].slice(1)} tampered transactions`, true],
    [`All ${WORDS[r.refusals.length]} were refused by both`, r.refusals.every((f) => f.local === 'error' && f.ogmios.startsWith('Ogmios 3010'))],
    ['each cost about 1.87 tADA in fees', tadaRound(step('vault:spend-1').fee, 2) === '1.87' && tadaRound(step('vault:spend-2').fee, 2) === '1.87'],
    ['a vault spend is larger, about 1.87 tADA', tadaRound(step('vault:spend-1').fee, 2) === '1.87'],
    [
      'On every script of every transaction the two gave exactly the same units',
      r.steps.every((s) => s.scripts.every((x) => x.local.mem === x.ogmios.mem && x.local.cpu === x.ogmios.cpu)),
    ],
    ['No signature needed re-signing', r.steps.every((s) => s.resigns === 0)],
    [
      'The other five (`setup`, `publish:vault-ref`, `publish:account-refs`, `vault:lock` and `account:fund`) run no script',
      r.steps.filter((s) => s.scripts.length === 0).map((s) => s.step).join() === 'setup,publish:vault-ref,publish:account-refs,vault:lock,account:fund',
    ],
    ['stake credential was registered on preprod already', step('smoke:register') === undefined],
    [`the ${WORDS[r.steps.length]} transactions came to about ${(r.steps.reduce((a, s) => a + Number(s.fee), 0) / 1e6).toFixed(1)} tADA`, true],
    ['with a 0.5% margin', r.steps.every((s) => s.marginBips === 50)],
    ['paid about 2 tADA here', ['vault:spend-1', 'vault:spend-2', 'account:spend', 'mint:token'].every((n) => tadaRound(step(n).fee, 0) === '2')],
    [`such as \`account:fund\`, paid ${tada(step('account:fund').fee)} tADA`, step('account:fund').scripts.length === 0],
    [
      'agree to within a few thousandths of a tADA',
      r.judgeVault!.cases.every((c) =>
        r.steps.filter((s) => s.step.startsWith('vault:spend')).every((s) => Math.abs(Number(c.feeLovelace) - Number(execFee([s.scripts[0].ogmios]))) < 5000),
      ),
    ],
    [`None of the ${h.n.toLocaleString('en')} went over the limits`, h.vault.overLimit === 0 && h.account.overLimit === 0],
    [`account transaction left ${(((h.limits.mem - h.account.mem.max) / h.limits.mem) * 100).toFixed(2)}% of the memory limit`, true],
    [`vault transaction ${(((h.limits.mem - h.vault.mem.max) / h.limits.mem) * 100).toFixed(2)}%`, true],
    // Always for a 32-byte message; the dearest message of the challenge's workload does not fit.
    ['For a 32-byte message a verification fits, with about 13% of the memory to spare', spareMem(h.vault) === 13 && spareMem(h.account) === 13],
    ['for a 32-byte message about 13% of the memory is spare', true],
    ['the dearest used 17.6 million memory units, and the limit is 16.5 million', h.limits.mem === 16_500_000 && rec.runs.every((x) => (x.memMax / 1e6).toFixed(1) === '17.6')],
    ['Memory is the limit that binds', h.vault.mem.max / h.limits.mem > h.vault.cpu.max / h.limits.cpu && h.account.mem.max / h.limits.mem > h.account.cpu.max / h.limits.cpu],
    [`**Vault** (${r.scripts.find((s) => s.name === 'vault')!.bytes.toLocaleString('en')} bytes)`, true],
    [`**\`account-verify\`** (${r.scripts.find((s) => s.name === 'account-verify')!.bytes.toLocaleString('en')} bytes)`, true],
    [`**\`account-spend\`** (${r.scripts.find((s) => s.name === 'account-spend')!.bytes} bytes)`, true],
    [`**\`pq-mint\`** (${r.scripts.find((s) => s.name === 'pq-mint')!.bytes} bytes)`, true],
    [`${(r.key!.pk.length / 2).toLocaleString("en")}-byte public key`, true],
    // The challenge, from its results.jsonl and SCORING.md.
    [`The final record is [\`${rec.submission}\`](https://github.com/Ryun1/improve.blue/pull/${rec.pr}) by ${rec.by}, which builds on [\`${rec.buildsOn}\`](https://github.com/Ryun1/improve.blue/pull/162) by maxalexweber1`, true],
    [`of ${rec.value.toFixed(2)}; its two scoring runs measured ${rec.runs.map((x) => x.feeRatio.toFixed(2)).join(' and ')}`, rec.runs.length === 2],
    [`about ${(114_225_659 / rec.value / 1e6).toFixed(2)} ₳`, true],
    ['11,015 bytes of flat', readFileSync(join(O_ROOT, 'verifier/program.flat.hex'), 'utf8').trim().length === 2 * 11_015],
  ];
  for (const [phrase, holds] of claims) {
    assert.ok(flat.includes(phrase), `README.md no longer says: ${phrase}`);
    assert.ok(holds, `README.md says "${phrase}", which the evidence does not support`);
  }
});

test('the challenge facts in the prose match the challenge files', () => {
  const scoring = readFileSync(join(REPO_ROOT, 'challenges/plutus-ml-dsa-44/SCORING.md'), 'utf8');
  assert.ok(scoring.includes('114,225,658.83 lovelace') && flat.includes('about 114 ₳ per verification (114,225,659 lovelace'));
  const rows = readFileSync(join(REPO_ROOT, 'challenges/plutus-ml-dsa-44/results.jsonl'), 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l))
    .filter((x) => x.by !== 'baseline' && x.at.slice(0, 10) <= '2026-12-30'); // the day of the run: later rows change nothing the README says
  const subs = new Set(rows.map((x) => x.submission));
  const people = new Set(rows.map((x) => x.by));
  const days = rows.map((x) => x.at.slice(0, 10)).sort();
  assert.equal(days[0], '2026-12-10');
  assert.equal(days.at(-1), '2026-12-18');
  assert.ok(flat.includes(`Between 10 and 18 December 2026, ${people.size} people sent ${subs.size} submissions`));
  const rec = readChallengeRecord();
  assert.equal(rows.filter((x) => x.status === 'promoted').at(-1).submission, rec.submission);
  assert.equal(rec.submission, RAN);
  assert.equal(rec.pr, 175);
  assert.ok(rows.some((x) => x.submission === rec.buildsOn && x.pr === 162 && x.by === 'maxalexweber1'));
  // "and through it on earlier entries by both"
  const line: any[] = [];
  for (let s = rec.buildsOn; s !== 'baseline'; s = line.at(-1).builds_on) line.push(rows.find((x) => x.submission === s));
  // The credits name every entry the record builds on, in order.
  const credits = flat.slice(flat.indexOf('## Credits and licence'));
  assert.deepEqual(
    [...credits.matchAll(/\[`([^`]+)`\]\(https:\/\/github\.com\/Ryun1\/improve\.blue\/pull\/(\d+)\)/g)].map((m) => `${m[1]} ${m[2]}`),
    [`${rec.submission} ${rec.pr}`, ...line.map((x) => `${x.submission} ${x.pr}`)],
  );
  assert.deepEqual([...new Set(line.slice(1).map((x) => x.by))].sort(), ['colll78', 'maxalexweber1']);
  assert.ok(rows.filter((x) => x.submission === rec.submission).every((x) => x.runs.every((run: any) => run.metrics.fits_tx === false)));
});

test('every transaction linked in the prose is a confirmed step on preprod, and preview is named only for the older run', () => {
  const { r } = loadInputs();
  const confirmed = new Set(r.steps.filter((s) => s.status === 'confirmed').map((s) => s.txHash));
  const linked = [...prose.matchAll(/https:\/\/preprod\.cardanoscan\.io\/transaction\/([0-9a-f]{64})/g)].map((m) => m[1]);
  assert.ok(linked.length > 0);
  // The run is on the entry's network, and the text says so.
  assert.doesNotMatch(flat, /preview\.cardanoscan|public preview API/);
  const why = 'On 30 December 2026 the preview testnet had moved to protocol version 12';
  const older = 'An earlier version of this demo ran on preview on 14 December 2026, with the record of the day before. Its write-up, results and transactions are [in the repository\'s history](https://github.com/Ryun1/improve.blue/tree/6d416efe8c0450da75458e7bc4d36e206ddb66c8/outcomes/plutus-ml-dsa-44)';
  for (const said of [why, older]) assert.ok(flat.includes(said), `README.md no longer says: ${said}`);
  assert.doesNotMatch(flat.replace(why, '').replace(older, ''), /\bpreview\b(?!-demo)/);
  for (const h of linked) assert.ok(confirmed.has(h), `README.md links ${h}, which is not a confirmed step`);
  // The named links point at the right steps.
  for (const name of ['account:spend', 'vault:spend-1', 'vault:spend-2', 'mint:token'])
    assert.ok(prose.includes(`[\`${name}\`](https://preprod.cardanoscan.io/transaction/${r.steps.find((s) => s.step === name)!.txHash})`), name);
  assert.ok(prose.includes(`On 30 December 2026, [this transaction](https://preprod.cardanoscan.io/transaction/${r.steps.find((s) => s.step === 'account:spend')!.txHash})`));
});

test('the relative links of both READMEs resolve, and neither names a local path', () => {
  for (const file of [join(O_ROOT, 'README.md'), resolve(O_ROOT, '../README.md')]) {
    assert.ok(existsSync(file), file);
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/\]\(([^)]+)\)/g)) {
      const target = m[1];
      if (/^(https?:|mailto:|#)/.test(target)) continue;
      assert.ok(existsSync(join(dirname(file), target.split('#')[0])), `${file} links to ${target}, which does not exist`);
    }
    assert.doesNotMatch(text, /\/Users\/|\/home\/|\/private\/tmp|operator\.skey[^`]/);
  }
  const { r } = loadInputs();
  const outcomes = readFileSync(resolve(O_ROOT, '../README.md'), 'utf8').replace(/\s+/g, ' ');
  const own = outcomes.slice(outcomes.indexOf('| [`plutus-ml-dsa-44/`]'), outcomes.indexOf('| [`aiken-lms/`]'));
  assert.ok(own.includes("Cardano's preprod testnet") && !own.includes('preview'), own);
  assert.ok(outcomes.includes(`and ${WORDS[r.refusals.length]} tampered transactions refused`));
});
