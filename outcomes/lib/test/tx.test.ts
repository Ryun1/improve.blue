import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cli } from '../src/cli.ts';
import { scriptContext, type TxOut } from '../src/ctx.ts';
import { B, C, I, serialiseData } from '../src/data.ts';
import { fromHex, toHex } from '../src/hex.ts';
import { evalCases } from '../src/judge.ts';
import { ENTRY } from './entry.ts';

const VERIFIER_HEX = ENTRY.verifierHex;
import { useFetch, type Utxo } from '../src/koios.ts';
import { built } from '../src/script.ts';
import { buildUnsigned, minFee, minLovelace, signWithOperator, slotToMs, toModel, type Plan } from '../src/tx.ts';
import { addressFromBech32, operator } from '../src/wallet.ts';
import { throwawayKeys } from './keys.ts';

const scratch = mkdtempSync(join(tmpdir(), 'tx-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
// Never the real keys directory: a throwaway operator key made for this run.
process.env.PQ_DEMO_KEYS = throwawayKeys(scratch);
let dirs = 0;
const freshDir = (): string => {
  const dir = join(scratch, `d${dirs++}`);
  mkdirSync(dir);
  return dir;
};

const NETWORK = ENTRY.network;
const PARAMS = readFileSync(join(import.meta.dirname, `fixtures/${NETWORK.name}-protocol-params.json`), 'utf8');
before(() => {
  useFetch(async (input) => {
    if (new URL(String(input)).pathname.endsWith('/cli_protocol_params')) return new Response(PARAMS);
    throw new Error(`tx tests are offline, but asked for ${input}`);
  });
});

const OPERATOR = 'addr_test1vq037qex5tvwqjpk2fr3tnhgr0ejhutnj0vm4jalt3p5zqcznlrj6';
const ALWAYS_TRUE = built('always-true', '0101002499');
const VERIFIER = built('verifier', readFileSync(VERIFIER_HEX, 'utf8').trim());

const txId = (n: number): Uint8Array => fromHex(n.toString(16).padStart(2, '0').repeat(32));
const operatorOut = (lovelace: bigint): TxOut => ({ address: addressFromBech32(OPERATOR), value: { lovelace, assets: [] } });
const operatorUtxo = (n: number, index: number, lovelace: bigint): Utxo => ({ ref: { txId: txId(n), index }, out: operatorOut(lovelace), address: OPERATOR });
/** An output at the operator's address that holds a script as a reference script. */
const refUtxo = (n: number, script = ALWAYS_TRUE): Utxo => ({
  ref: { txId: txId(n), index: 0 },
  out: { ...operatorOut(20_000_000n), refScript: script.hash },
  address: OPERATOR,
});
const scriptUtxo = (n: number, index: number): Utxo => {
  const address = 'addr_test1wqvxuvh64q9zdqgrjt76d42eclk5wgdxtnsun4808cwg0dqxy2mj0';
  return { ref: { txId: txId(n), index }, out: { address: addressFromBech32(address), value: { lovelace: 5_000_000n, assets: [] }, datum: B(fromHex('abcd')) }, address };
};
const UNITS = { mem: 500, cpu: 64100 };

function view(cborHex: string): any {
  const dir = freshDir();
  const file = join(dir, 'tx.json');
  writeFileSync(file, JSON.stringify({ type: 'Tx ConwayEra', description: '', cborHex }));
  return JSON.parse(cli(['debug', 'transaction', 'view', '--tx-file', file]));
}

const ref = (u: Utxo): string => `${toHex(u.ref.txId)}#${u.ref.index}`;

const payment = (): Plan => ({
  inputs: [{ utxo: operatorUtxo(0x11, 2, 100_000_000n) }, { utxo: operatorUtxo(0x0a, 1, 3_000_000n) }],
  outputs: [operatorOut(5_000_000n), operatorOut(97_800_000n)],
  fee: 200_000n,
});

test('a plain payment builds with the inputs, outputs and fee of its plan', async () => {
  const plan = payment();
  const built = await buildUnsigned(NETWORK, plan);
  const v = view(built.cborHex);
  assert.deepEqual(v.inputs, plan.inputs.map((i) => ref(i.utxo)).sort());
  assert.deepEqual(v.outputs.map((o: any) => [o.address, o.amount.lovelace]), [[OPERATOR, 5_000_000], [OPERATOR, 97_800_000]]);
  assert.equal(v.fee, '200000 Lovelace');
  assert.deepEqual(v.redeemers, []);
  assert.equal(built.bytes, built.cborHex.length / 2 - 1);
  assert.equal(toHex(built.txId), cli(['conway', 'transaction', 'txid', '--tx-file', writeTx(built.cborHex), '--output-text']).trim());
});

function writeTx(cborHex: string): string {
  const file = join(freshDir(), 'tx.json');
  writeFileSync(file, JSON.stringify({ type: 'Tx ConwayEra', description: '', cborHex }));
  return file;
}

/** A spend through a reference script, a zero withdrawal and a mint, each with its own units. */
function scripted(): Plan {
  const spendRef = refUtxo(0x22);
  const withdrawRef = refUtxo(0x33);
  return {
    inputs: [
      { utxo: operatorUtxo(0x11, 2, 100_000_000n) },
      { utxo: scriptUtxo(0x44, 0), script: { use: { script: ALWAYS_TRUE, ref: spendRef }, redeemer: I(1), units: { mem: 1001, cpu: 200001 } } },
    ],
    outputs: [{ ...operatorOut(2_000_000n), value: { lovelace: 2_000_000n, assets: [{ policy: ALWAYS_TRUE.hash, name: fromHex('7071'), qty: 1n }] } }, operatorOut(102_600_000n)],
    fee: 400_000n,
    collateral: operatorUtxo(0x55, 0, 10_000_000n),
    mint: { use: { script: ALWAYS_TRUE }, assets: [{ name: fromHex('7071'), qty: 1n }], redeemer: C(0, B(fromHex('01'))), units: { mem: 1002, cpu: 200002 } },
    withdrawal: { use: { script: ALWAYS_TRUE, ref: withdrawRef }, redeemer: I(3), units: { mem: 1003, cpu: 200003 } },
    validToSlot: 130_600_000,
  };
}

test('a reference-script spend, a zero withdrawal and a mint build with the reference inputs, the collateral and three redeemers', async () => {
  const plan = scripted();
  const v = view((await buildUnsigned(NETWORK, plan)).cborHex);
  assert.deepEqual(v['reference inputs'], [ref(refUtxo(0x22)), ref(refUtxo(0x33))]);
  assert.deepEqual(v['collateral inputs'], [ref(plan.collateral!)]);
  assert.deepEqual(v.inputs, [ref(plan.inputs[0].utxo), ref(plan.inputs[1].utxo)]);
  assert.deepEqual(v['validity range'], { 'lower bound': null, 'upper bound': 130_600_000 });
  assert.deepEqual(v.withdrawals.map((w: any) => [w.address, w.amount, w['stake credential script hash']]), [
    ['stake_test17qvxuvh64q9zdqgrjt76d42eclk5wgdxtnsun4808cwg0dqxv5r99', '0 Lovelace', toHex(ALWAYS_TRUE.hash)],
  ]);
  const units = v.redeemers.map((r: any) => [Object.keys(r.purpose)[0], r.redeemer['execution units']]);
  assert.deepEqual(units, [
    ['spending script witnessed input', { memory: 1001, steps: 200001 }],
    ['minting currency with policy id', { memory: 1002, steps: 200002 }],
    ['withdrawing reward from script address', { memory: 1003, steps: 200003 }],
  ]);
  // The mint's script goes in the witness set; the others are referenced.
  assert.deepEqual(v.scripts.map((s: any) => s['script hash']), [toHex(ALWAYS_TRUE.hash)]);
  assert.deepEqual(v.outputs[0].amount, { lovelace: 2_000_000, [`policy ${toHex(ALWAYS_TRUE.hash)}`]: { 'asset 7071 (pq)': 1 } });
});

test('a registration certificate carries the deposit and its redeemer', async () => {
  const plan: Plan = {
    inputs: [{ utxo: operatorUtxo(0x11, 2, 100_000_000n) }],
    outputs: [operatorOut(97_800_000n)],
    fee: 200_000n,
    collateral: operatorUtxo(0x55, 0, 10_000_000n),
    certs: [{ kind: 'regStake', use: { script: ALWAYS_TRUE }, redeemer: I(0), units: UNITS }],
  };
  const v = view((await buildUnsigned(NETWORK, plan)).cborHex);
  assert.equal(v.certificates.length, 1);
  assert.match(JSON.stringify(v.certificates[0]), /2000000/);
  assert.match(JSON.stringify(v.certificates[0]), new RegExp(toHex(ALWAYS_TRUE.hash)));
  assert.deepEqual(v.redeemers.map((r: any) => r.redeemer['execution units']), [{ memory: 500, steps: 64100 }]);
  const model = toModel(NETWORK, plan);
  assert.deepEqual(model.certs, [{ kind: 'regStake', cred: { kind: 'script', hash: ALWAYS_TRUE.hash }, deposit: 2_000_000n }]);
  assert.deepEqual(model.redeemers, [{ purpose: { kind: 'cert', index: 0 }, data: I(0) }]);
});

test('an output can publish a reference script with an inline datum', async () => {
  const plan: Plan = {
    inputs: [{ utxo: operatorUtxo(0x11, 2, 100_000_000n) }],
    outputs: [{ ...operatorOut(40_000_000n), datum: I(7), refScriptFlatHex: VERIFIER.flatHex }, operatorOut(59_600_000n)],
    fee: 400_000n,
  };
  const v = view((await buildUnsigned(NETWORK, plan)).cborHex);
  // The script is carried in its serialised form: the flat bytes in a CBOR byte string (11,015 = 0x2b07).
  assert.equal(v.outputs[0]['reference script'].referenceScript.script.cborHex, `592b07${VERIFIER.flatHex}`);
  assert.deepEqual(v.outputs[0].datum, { int: 7 });
  const model = toModel(NETWORK, plan);
  assert.deepEqual(model.outputs[0], { ...operatorOut(40_000_000n), datum: I(7), refScript: VERIFIER.hash });
  assert.ok(!('refScriptFlatHex' in model.outputs[0]));
});

test('toModel sorts the inputs, takes the reference inputs from the ScriptUses, and describes the rest as built', () => {
  const plan = scripted();
  const id = txId(0x99);
  const m = toModel(NETWORK, plan, id);
  assert.deepEqual(m.inputs.map((i) => toHex(i.ref.txId)), [toHex(txId(0x11)), toHex(txId(0x44))]);
  assert.deepEqual(m.inputs[1].resolved, plan.inputs[1].utxo.out);
  assert.deepEqual(m.refInputs, [refUtxo(0x22), refUtxo(0x33)].map((u) => ({ ref: u.ref, resolved: u.out })));
  assert.deepEqual(m.outputs, plan.outputs);
  assert.equal(m.fee, 400_000n);
  assert.deepEqual(m.mint, [{ policy: ALWAYS_TRUE.hash, name: fromHex('7071'), qty: 1n }]);
  assert.deepEqual(m.withdrawals, [{ cred: { kind: 'script', hash: ALWAYS_TRUE.hash }, amount: 0n }]);
  assert.deepEqual(m.certs, []);
  assert.equal(m.validFromMs, undefined);
  assert.equal(m.validToMs, slotToMs(NETWORK, 130_600_000));
  assert.deepEqual(m.signatories, []);
  assert.deepEqual(m.redeemers, [
    { purpose: { kind: 'spend', ref: plan.inputs[1].utxo.ref }, data: I(1) },
    { purpose: { kind: 'mint', policy: ALWAYS_TRUE.hash }, data: C(0, B(fromHex('01'))) },
    { purpose: { kind: 'reward', cred: { kind: 'script', hash: ALWAYS_TRUE.hash } }, data: I(3) },
  ]);
  assert.deepEqual(m.txId, id);
  assert.deepEqual(toModel(NETWORK, payment()).txId, new Uint8Array(32));
  // The model is one the context code accepts for each purpose.
  scriptContext(m, { kind: 'reward', cred: { kind: 'script', hash: ALWAYS_TRUE.hash } });
});

test('the always-true script accepts the context of the built model', () => {
  const m = toModel(NETWORK, scripted());
  const file = join(freshDir(), 'at.hex');
  writeFileSync(file, ALWAYS_TRUE.flatHex);
  const out = evalCases(ENTRY, file, [{ id: 'spend', args: [scriptContext(m, { kind: 'spend', ref: m.inputs[1].ref })] }]);
  assert.equal(out[0].outcome, 'unit');
});

test('minFee rises by 15 lovelace per byte of reference script', async () => {
  const withScript = (script: typeof VERIFIER): Plan => ({
    inputs: [{ utxo: operatorUtxo(0x11, 2, 100_000_000n) }],
    outputs: [operatorOut(99_000_000n)],
    fee: 1_000_000n,
    collateral: operatorUtxo(0x55, 0, 10_000_000n),
    withdrawal: { use: { script, ref: refUtxo(0x33, script) }, redeemer: I(0), units: UNITS },
  });
  const small = await minFee(NETWORK, withScript(ALWAYS_TRUE));
  const big = await minFee(NETWORK, withScript(VERIFIER));
  // Charged on the serialised script: flat plus its CBOR byte-string header (1 byte for 5, 3 for 11,015).
  const charged = (VERIFIER.bytes + 3) - (ALWAYS_TRUE.bytes + 1);
  assert.equal(big - small, 15n * BigInt(charged));
});

test('minFee is what calculate-min-fee gives, and counts the declared units', async () => {
  const plan = payment();
  const fee = await minFee(NETWORK, plan);
  assert.ok(fee > 155_381n && fee < 200_000n, `fee ${fee}`);
  const scriptedPlan = scripted();
  const base = await minFee(NETWORK, scriptedPlan);
  // 60,000 more memory units at 0.0577 lovelace each (the units' encoding keeps its size).
  scriptedPlan.withdrawal!.units = { mem: 1003 + 60_000, cpu: 200003 };
  assert.equal(await minFee(NETWORK, scriptedPlan), base + 3462n);
});

test('minLovelace grows with a reference script', async () => {
  const plain = await minLovelace(NETWORK, operatorOut(0n));
  const withScript = await minLovelace(NETWORK, { ...operatorOut(0n), refScriptFlatHex: VERIFIER.flatHex });
  assert.ok(plain > 800_000n && plain < 1_000_000n, `plain ${plain}`);
  // 4,310 lovelace per byte of output: the serialised script and a few bytes of framing.
  const extra = Number((withScript - plain) / 4310n) - (VERIFIER.bytes + 3);
  assert.ok(extra > 0 && extra < 16, `extra ${extra}`);
});

test('buildUnsigned rejects a plan with a script and no collateral', async () => {
  const plan = scripted();
  delete plan.collateral;
  await assert.rejects(buildUnsigned(NETWORK, plan), /collateral/);
});

test('buildUnsigned rejects a reference input that does not hold the script', async () => {
  const plan = scripted();
  plan.withdrawal!.use.ref = refUtxo(0x33, VERIFIER);
  await assert.rejects(buildUnsigned(NETWORK, plan), /does not hold/);
});

test('signWithOperator signs with the throwaway key and leaves the body unchanged', async () => {
  const built = await buildUnsigned(NETWORK, payment());
  const signed = signWithOperator(NETWORK, built.cborHex);
  const v = view(signed);
  assert.equal(v.witnesses.length, 1);
  assert.equal(toHex(built.txId), cli(['conway', 'transaction', 'txid', '--tx-file', writeTx(signed), '--output-text']).trim());
  assert.match(JSON.stringify(v.witnesses[0]), new RegExp(readFileSync(operator().vkeyFile, 'utf8').match(/"cborHex": "5820([0-9a-f]{64})"/)![1]));
});

test('redeemers go to cardano-cli as the CBOR serialiseData gives', async () => {
  const v = view((await buildUnsigned(NETWORK, scripted())).cborHex);
  assert.deepEqual(v.redeemers.map((r: any) => r.redeemer.data), ['I 1', 'Constr 0 [B "\\SOH"]', 'I 3']);
  assert.equal(toHex(serialiseData(C(0, B(fromHex('01'))))), 'd8799f4101ff');
});

test('buildUnsigned rejects an output that names a reference script only by its hash', async () => {
  const plan = payment();
  plan.outputs[0] = { ...plan.outputs[0], refScript: VERIFIER.hash };
  await assert.rejects(buildUnsigned(NETWORK, plan), /refScriptFlatHex/);
});
