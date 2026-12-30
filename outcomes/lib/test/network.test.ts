import { after, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ENTRY as LMS } from '../../aiken-lms/src/entry.ts';
import { ENTRY as ML_DSA } from '../../plutus-ml-dsa-44/src/entry.ts';
import { ENTRY as SLH_DSA } from '../../plutus-slh-dsa/src/entry.ts';
import { koiosChain } from '../src/demo.ts';
import { tip, useFetch } from '../src/koios.ts';
import { PREPROD, PREVIEW, type Network } from '../src/network.ts';
import { FEE_FIXED, FEE_PER_BYTE, addressLink, txLink } from '../src/report.ts';
import { checkHeader, explorerLink, load, recordRefusal, resultsFile, setHeader } from '../src/results.ts';
import { MAX_TX_BYTES, TX_LIMITS } from '../src/settle.ts';
import { Stop, begin, type Env } from '../src/steps/common.ts';
import { STAKE_DEPOSIT, signWithOperator, slotToMs } from '../src/tx.ts';
import { throwawayKeys } from './keys.ts';

const scratch = mkdtempSync(join(tmpdir(), 'network-test-'));
const PATH = process.env.PATH;
after(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(() => {
  useFetch(undefined);
  process.env.PATH = PATH;
  delete process.env.PQ_DEMO_RESULTS;
});
const fixture = (name: string): any => JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8'));
const both: [Network, Network][] = [[PREVIEW, PREPROD], [PREPROD, PREVIEW]];
const PQ = { pk: Uint8Array.of(1), keyHash: Uint8Array.of(2) };

test('each entry names its network in its code: ML-DSA on preprod, the other two on preview', () => {
  assert.deepEqual([ML_DSA.network, SLH_DSA.network, LMS.network], [PREPROD, PREVIEW, PREVIEW]);
  assert.deepEqual([PREVIEW.magic, PREPROD.magic], [2, 1]);
  delete process.env.PQ_DEMO_RESULTS;
  assert.deepEqual([ML_DSA, SLH_DSA].map((e) => resultsFile(e)), [join(ML_DSA.root, 'results/preprod.json'), join(SLH_DSA.root, 'results/preview.json')]);
});

test('a slot is at the time of its block, for real blocks of both networks', () => {
  const blocks: [Network, number, number][] = [
    // From Koios's /blocks on 30 December 2026 (hashes 57899eac…83b5 and 98d45a9e…58ec), and the /tip fixtures.
    [PREVIEW, 132_003_790, 1_798_659_790],
    [PREPROD, 142_976_475, 1_798_659_675],
    ...[PREVIEW, PREPROD].map((n): [Network, number, number] => {
      const [t] = fixture(`koios-tip-${n.name}.json`);
      return [n, t.abs_slot, t.block_time];
    }),
  ];
  for (const [n, slot, time] of blocks) assert.equal(slotToMs(n, slot), time * 1000, `${n.name} ${slot}`);
  assert.equal(slotToMs(PREVIEW, 0), 1_666_656_000_000);
  // Preprod began (1654041600 in its Shelley and Byron genesis files) with four Byron epochs of 21,600 slots of 20 seconds.
  assert.equal(slotToMs(PREPROD, 4 * 21_600), (1_654_041_600 + 4 * 21_600 * 20) * 1000);
});

test("a tip of the other network, or of mainnet, is refused, whatever Koios is asked", async (t) => {
  // Each network's own Koios, even where PQ_DEMO_KOIOS is set, as CI has it. No call leaves: the fetch is a fake.
  const set = process.env.PQ_DEMO_KOIOS;
  delete process.env.PQ_DEMO_KOIOS;
  t.after(() => void (set !== undefined && (process.env.PQ_DEMO_KOIOS = set)));
  for (const [ours, other] of both) {
    const asked: string[] = [];
    const answer = (rows: unknown): void =>
      useFetch(async (input) => {
        asked.push(String(input));
        return Response.json(rows);
      });
    answer(fixture(`koios-tip-${ours.name}.json`));
    assert.equal((await tip(ours)).slot, fixture(`koios-tip-${ours.name}.json`)[0].abs_slot);
    assert.deepEqual(asked.splice(0), [`https://${ours.name}.koios.rest/api/v1/tip`]);
    answer(fixture(`koios-tip-${other.name}.json`));
    await assert.rejects(tip(ours), new RegExp(`is not ${ours.name}: its tip is slot`));
    answer([{ abs_slot: 1_797_245_676 - 1_591_566_291, block_time: 1_797_245_676, epoch_no: 600, block_height: 1 }]);
    await assert.rejects(tip(ours), new RegExp(`is not ${ours.name}`));
  }
});

test('a step stops before it writes, builds or signs anything when Koios is of the other network', async () => {
  for (const [ours, other] of both) {
    const entry = { ...ML_DSA, network: ours };
    process.env.PQ_DEMO_RESULTS = join(scratch, `begin-${ours.name}`, 'r.json');
    const asked: string[] = [];
    useFetch(async (input) => {
      asked.push(new URL(String(input)).pathname);
      return Response.json(fixture(`koios-tip-${other.name}.json`));
    });
    const never = (): never => assert.fail('went on');
    const env = { entry, submit: true, chain: koiosChain(ours, true), operator: 'o', pq: PQ, log: never, settle: never, build: never, signWithOperator: never } as unknown as Env;
    await assert.rejects(begin(env, 'step', async () => never()), new RegExp(`is not ${ours.name}`));
    assert.deepEqual(asked, ['/api/v1/tip']);
    assert.equal(existsSync(process.env.PQ_DEMO_RESULTS), false);
  }
});

test('a results file records its network and magic, and one of the other network is refused and left as it was', async () => {
  for (const [ours, other] of both) {
    const [a, b] = [ours, other].map((network) => ({ ...ML_DSA, network }));
    process.env.PQ_DEMO_RESULTS = join(scratch, `file-${ours.name}.json`);
    assert.deepEqual([load(a).network, load(a).magic], [ours.name, ours.magic]);
    setHeader(b, { operator: 'o', key: { pk: '01', keyHash: '02' }, scripts: [] });
    const text = readFileSync(process.env.PQ_DEMO_RESULTS, 'utf8');
    assert.deepEqual([JSON.parse(text).network, JSON.parse(text).magic], [other.name, other.magic]);
    const refused = new RegExp(`is a results file of ${other.name}, not of ${ours.name}`);
    assert.throws(() => load(a), refused);
    assert.throws(() => checkHeader(a, 'o', '01'), refused);
    assert.throws(() => recordRefusal(a, { contract: 'c', case: 'd', local: 'error', ogmios: '' }), refused);
    // A step stops there, with exit code 1, before it asks the chain.
    const env = { entry: a, submit: true, operator: 'o', pq: PQ, log: () => {}, chain: { tip: () => assert.fail('asked the chain') } } as unknown as Env;
    await assert.rejects(begin(env, 'step'), (e: Error) => e instanceof Stop && e.exitCode === 1 && refused.test(e.message));
    assert.equal(readFileSync(process.env.PQ_DEMO_RESULTS, 'utf8'), text);
    // The name of one network with the magic of the other is of neither.
    writeFileSync(process.env.PQ_DEMO_RESULTS, JSON.stringify({ network: ours.name, magic: other.magic }));
    assert.throws(() => load(a), /is not a results file of/);
  }
});

test('the operator signs with the magic of the network', () => {
  const bin = join(scratch, 'bin');
  mkdirSync(bin);
  process.env.PQ_DEMO_KEYS = throwawayKeys(scratch);
  // A cardano-cli that records how it is asked to sign, and answers with an empty transaction; anything else goes to the real one.
  const real = (PATH ?? '').split(':').map((d) => join(d, 'cardano-cli')).find((f) => existsSync(f));
  writeFileSync(
    join(bin, 'cardano-cli'),
    `#!/bin/sh\nif [ "$3" != sign ]; then exec "${real}" "$@"; fi\necho "$*" >>"${scratch}/asked"\nwhile [ "$1" != --out-file ]; do shift; done\necho '{"cborHex":"84a0"}' >"$2"\n`,
  );
  chmodSync(join(bin, 'cardano-cli'), 0o755);
  process.env.PATH = `${bin}:${PATH}`;
  for (const n of [PREVIEW, PREPROD]) assert.equal(signWithOperator(n, '84a0'), '84a0');
  const magics = readFileSync(join(scratch, 'asked'), 'utf8').trim().split('\n').map((l) => / --testnet-magic (\d+) /.exec(l)?.[1]);
  assert.deepEqual(magics, ['2', '1']);
});

test('links go to the explorer of the network', () => {
  const hash = 'ab'.repeat(32);
  for (const n of [PREVIEW, PREPROD]) {
    assert.equal(explorerLink(n, hash), `https://${n.name}.cardanoscan.io/transaction/${hash}`);
    assert.equal(txLink(n, hash), `[\`abababab…abab\`](https://${n.name}.cardanoscan.io/transaction/${hash})`);
    assert.ok(addressLink(n, 'addr_test1vq037qex5tvwqjpk2fr3tnhgr0ejhutnj0vm4jalt3p5zqcznlrj6').endsWith(`](https://${n.name}.cardanoscan.io/address/addr_test1vq037qex5tvwqjpk2fr3tnhgr0ejhutnj0vm4jalt3p5zqcznlrj6)`));
  }
});

test('both networks have the limits, prices, deposit and Plutus cost models that the library works with', () => {
  const [a, b] = [PREVIEW, PREPROD].map((n) => fixture(`${n.name}-protocol-params.json`));
  assert.deepEqual(a.costModels, b.costModels);
  for (const p of [a, b]) {
    assert.deepEqual(p.maxTxExecutionUnits, { memory: TX_LIMITS.mem, steps: TX_LIMITS.cpu });
    assert.deepEqual(p.executionUnitPrices, { priceMemory: 0.0577, priceSteps: 0.0000721 });
    assert.deepEqual([p.maxTxSize, p.stakeAddressDeposit, p.txFeePerByte, p.txFeeFixed].map(BigInt), [BigInt(MAX_TX_BYTES), STAKE_DEPOSIT, FEE_PER_BYTE, FEE_FIXED]);
    assert.deepEqual([p.minFeeRefScriptCostPerByte, p.utxoCostPerByte, p.collateralPercentage, p.protocolVersion.major], [15, 4310, 150, 11]);
  }
});
