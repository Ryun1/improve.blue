import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toHex } from '../src/hex.ts';
import { blake2b256 } from '../src/hash.ts';
import { keygen } from '../../plutus-ml-dsa-44/src/mldsa.ts';
import { ENTRY } from './entry.ts';
import { clearPending, confirm, explorerLink, load, recordPending, recordRefusal, setHeader, type StepRecord } from '../src/results.ts';

const scratch = mkdtempSync(join(tmpdir(), 'results-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
let n = 0;
beforeEach(() => {
  process.env.PQ_DEMO_RESULTS = join(scratch, `r${n++}`, 'preprod.json');
});

const HASH = 'ab'.repeat(32);
const record = (extra: Partial<StepRecord> = {}): StepRecord => ({
  step: 'vault:spend-1',
  txHash: HASH,
  status: 'pending',
  validToSlot: 1000,
  fee: '2100000',
  bytes: 2800,
  scripts: [{ name: 'vault', purpose: 'spend#0', declared: { mem: 15_979_500, cpu: 9_055_050_000 }, local: { mem: 15_900_000, cpu: 9_010_000_000 }, ogmios: { mem: 15_900_000, cpu: 9_010_000_000 } }],
  resigns: 1,
  marginBips: 50,
  explorer: explorerLink(ENTRY.network, HASH),
  ...extra,
});

test("a missing file loads as an empty record of the entry's network", () => {
  const r = load(ENTRY);
  assert.equal(r.network, 'preprod');
  assert.equal(r.magic, 1);
  assert.deepEqual(r.steps, []);
  assert.equal(existsSync(process.env.PQ_DEMO_RESULTS!), false);
});

test('recordPending then confirm round-trips, with the fee as a string', () => {
  recordPending(ENTRY, record());
  assert.equal(load(ENTRY).steps[0].status, 'pending');
  confirm(ENTRY, HASH, 4242, [{ purpose: 'spend', index: 0, units: { mem: 15_979_500, cpu: 9_055_050_000 } }], 2_100_000n);
  const [s] = load(ENTRY).steps;
  assert.equal(s.status, 'confirmed');
  assert.equal(s.slot, 4242);
  assert.equal(s.fee, '2100000');
  assert.equal(s.explorer, `https://preprod.cardanoscan.io/transaction/${HASH}`);
  assert.match(readFileSync(process.env.PQ_DEMO_RESULTS!, 'utf8'), /"fee": "2100000"/);
});

test('confirm refuses a fee or declared units that differ from the record', () => {
  recordPending(ENTRY, record());
  assert.throws(() => confirm(ENTRY, HASH, 1, [{ purpose: 'spend', index: 0, units: { mem: 15_979_500, cpu: 9_055_050_000 } }], 2_100_001n), /fee 2100001 on chain/);
  assert.throws(() => confirm(ENTRY, HASH, 1, [{ purpose: 'spend', index: 0, units: { mem: 15_979_501, cpu: 9_055_050_000 } }], 2_100_000n), /declares/);
  assert.equal(load(ENTRY).steps[0].status, 'pending');
});

test('a step is recorded once; clearPending removes a pending record', () => {
  recordPending(ENTRY, record());
  assert.throws(() => recordPending(ENTRY, record({ txHash: 'cd'.repeat(32) })), /already recorded/);
  clearPending(ENTRY, HASH);
  assert.deepEqual(load(ENTRY).steps, []);
});

test('a refusal replaces an earlier one of the same contract and case', () => {
  recordRefusal(ENTRY, { contract: 'vault', case: 'flipped-bit', local: 'error', ogmios: 'Ogmios 3010: a' });
  recordRefusal(ENTRY, { contract: 'vault', case: 'other-key', local: 'error', ogmios: 'Ogmios 3010: b' });
  recordRefusal(ENTRY, { contract: 'vault', case: 'flipped-bit', local: 'error', ogmios: 'Ogmios 3010: c' });
  assert.deepEqual(
    load(ENTRY).refusals.map((r) => [r.case, r.ogmios]),
    [
      ['other-key', 'Ogmios 3010: b'],
      ['flipped-bit', 'Ogmios 3010: c'],
    ],
  );
});

test('the file holds the public key and never the seed, the secret key, or a key named skey or seed', () => {
  const seed = new Uint8Array(32).fill(7);
  const { pk, sk } = keygen(seed);
  setHeader(ENTRY, {
    operator: 'addr_test1vq037qex5tvwqjpk2fr3tnhgr0ejhutnj0vm4jalt3p5zqcznlrj6',
    key: { pk: toHex(pk), keyHash: toHex(blake2b256(pk)) },
    scripts: [{ name: 'vault', hash: 'e0'.repeat(28), bytes: 9057, refUtxo: null }],
  });
  recordPending(ENTRY, record());
  recordRefusal(ENTRY, { contract: 'vault', case: 'flipped-bit', local: 'error', ogmios: 'Ogmios 3010' });
  const text = readFileSync(process.env.PQ_DEMO_RESULTS!, 'utf8');
  assert.ok(text.includes(toHex(pk)));
  assert.ok(!text.includes(toHex(seed)));
  assert.ok(!text.includes(toHex(sk)));
  assert.ok(!text.includes(toHex(sk.subarray(0, 64))));
  assert.doesNotMatch(text, /"[^"]*(skey|seed)[^"]*"\s*:/i);
});

test('setHeader keeps the reference output of a script now listed without one, if a recorded transaction of this run made it', () => {
  const made = `${HASH}#0`;
  const scripts = (refUtxo: string | null, hash = 'e0'): Parameters<typeof setHeader>[1] => ({ operator: 'o', key: { pk: '0a', keyHash: '0a' }, scripts: [{ name: 'vault', hash: hash.repeat(28), bytes: 1, refUtxo }] });
  const now = (): string | null => load(ENTRY).scripts[0].refUtxo;
  setHeader(ENTRY, scripts(made));
  setHeader(ENTRY, scripts(null));
  assert.equal(now(), null); // no transaction of this run
  recordPending(ENTRY, record());
  setHeader(ENTRY, scripts(made));
  setHeader(ENTRY, scripts(null));
  assert.equal(now(), made);
  const other = `${'9f'.repeat(32)}#1`;
  setHeader(ENTRY, scripts(other));
  assert.equal(now(), other); // a value is taken as it is
  setHeader(ENTRY, scripts(made));
  setHeader(ENTRY, scripts(null, 'e1'));
  assert.equal(now(), null); // another script
});

test('setHeader refuses to rewrite a header of another operator or another ML-DSA key, and keeps one of the same keys', () => {
  const a = keygen(new Uint8Array(32).fill(1)).pk;
  const b = keygen(new Uint8Array(32).fill(2)).pk;
  const op = 'addr_test1vq037qex5tvwqjpk2fr3tnhgr0ejhutnj0vm4jalt3p5zqcznlrj6';
  const header = (operator: string, pk: Uint8Array) => ({ operator, key: { pk: toHex(pk), keyHash: toHex(blake2b256(pk)) }, scripts: [] });
  setHeader(ENTRY, header(op, a));
  setHeader(ENTRY, header(op, a));
  const before = readFileSync(process.env.PQ_DEMO_RESULTS!, 'utf8');
  assert.throws(() => setHeader(ENTRY, header(op, b)), /record of another run .*ML-DSA key hash.*set PQ_DEMO_RESULTS to a new path/);
  assert.throws(() => setHeader(ENTRY, header('addr_test1wrsdfl30h7whgl3hupl9s2z5vedy3v3mx9ge9r6fserlz9sn945yz', a)), /record of another run \(operator addr_test1vq037q/);
  assert.equal(readFileSync(process.env.PQ_DEMO_RESULTS!, 'utf8'), before);
});

test("confirm records the size of the chain's copy, and keeps the signed size only when they differ", () => {
  recordPending(ENTRY, record());
  const signed = load(ENTRY).steps[0].bytes;
  const units = [{ purpose: 'spend' as const, index: 0, units: { mem: 15_979_500, cpu: 9_055_050_000 } }];
  confirm(ENTRY, HASH, 4242, units, 2_100_000n, signed);
  assert.equal(load(ENTRY).steps[0].bytes, signed);
  assert.equal(load(ENTRY).steps[0].signedBytes, undefined);
  confirm(ENTRY, HASH, 4242, units, 2_100_000n, signed - 3);
  assert.equal(load(ENTRY).steps[0].bytes, signed - 3);
  assert.equal(load(ENTRY).steps[0].signedBytes, signed);
  confirm(ENTRY, HASH, 4242, units, 2_100_000n, signed - 3);
  assert.equal(load(ENTRY).steps[0].bytes, signed - 3);
  assert.equal(load(ENTRY).steps[0].signedBytes, signed);
});

test('two entries in one process keep their own results files and key fields', () => {
  delete process.env.PQ_DEMO_RESULTS;
  const [a, b] = ['one', 'two'].map((slug) => ({ ...ENTRY, slug, root: join(scratch, slug), keyField: slug }));
  const op = 'addr_test1vq037qex5tvwqjpk2fr3tnhgr0ejhutnj0vm4jalt3p5zqcznlrj6';
  const header = (pk: string) => ({ operator: op, key: { pk, keyHash: '00' }, scripts: [] });
  setHeader(a, header('0a'));
  setHeader(b, header('0b'));
  recordPending(b, record());
  assert.deepEqual([load(a).key?.pk, load(a).steps.length, load(b).key?.pk, load(b).steps.length], ['0a', 0, '0b', 1]);
  assert.equal(JSON.parse(readFileSync(join(scratch, 'two/results/preprod.json'), 'utf8')).two.pk, '0b');
});
