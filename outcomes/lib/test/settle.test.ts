import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { B, I } from '../src/data.ts';
import { fromHex } from '../src/hex.ts';
import type { Units } from '../src/judge.ts';
import { ENTRY } from './entry.ts';
import { useFetch, type Utxo } from '../src/koios.ts';
import { built } from '../src/script.ts';
import { localUnits, planScripts, settle, withUnits, type Deps, type LocalRun } from '../src/settle.ts';
import { buildUnsigned, minFee, type Plan } from '../src/tx.ts';
import { addressFromBech32 } from '../src/wallet.ts';

const OPERATOR = 'addr_test1vq037qex5tvwqjpk2fr3tnhgr0ejhutnj0vm4jalt3p5zqcznlrj6';
const SCRIPT_ADDR = 'addr_test1wqvxuvh64q9zdqgrjt76d42eclk5wgdxtnsun4808cwg0dqxy2mj0';
const ALWAYS_TRUE = built('always-true', '0101002499');
// Named like the verifier scripts, so settle gives it a margin; evaluated only through fakes.
const VAULT = { ...ALWAYS_TRUE, name: 'vault' };
const utxo = (n: number, address = OPERATOR, lovelace = 10_000_000n): Utxo => ({
  ref: { txId: fromHex(String(n).padStart(2, '0').repeat(32)), index: 0 },
  out: { address: addressFromBech32(address), value: { lovelace, assets: [] }, ...(address === SCRIPT_ADDR ? { datum: B(fromHex('ab')) } : {}) },
  address,
});
const ZERO: Units = { mem: 0, cpu: 0 };

/** A vault spend (input 2 sorts after input 1) and a tiny zero withdrawal. */
function plan(fee: bigint): Plan {
  return {
    inputs: [{ utxo: utxo(2, SCRIPT_ADDR), script: { use: { script: VAULT }, redeemer: I(0), units: ZERO } }, { utxo: utxo(1) }],
    outputs: [{ address: addressFromBech32(OPERATOR), value: { lovelace: 20_000_000n - fee, assets: [] } }],
    fee,
    collateral: utxo(9),
    withdrawal: { use: { script: ALWAYS_TRUE }, redeemer: I(0), units: ZERO },
  };
}

const VAULT_LOCAL: Units = { mem: 15_900_000, cpu: 9_010_000_000 };
const TINY_LOCAL: Units = { mem: 500, cpu: 64_100 };

/** Fakes for settle; vaultUnits gives the vault's local units on each call (the last repeats). */
function fakes(vaultUnits: Units[], opts: { ogmiosDelta?: number } = {}) {
  const calls = { draft: [] as { fee: bigint; units: Units[] }[], evaluate: 0, local: 0, minFee: [] as Plan[] };
  const deps: Deps = {
    build: async () => ({ cborHex: '84a0', txId: new Uint8Array(32), bytes: 3000 }),
    minFee: async (p) => {
      calls.minFee.push(p);
      return 2_100_000n;
    },
    localUnits: (): LocalRun[] => {
      const units = vaultUnits[Math.min(calls.local++, vaultUnits.length - 1)];
      return [
        { name: 'vault', purpose: 'spend#1', outcome: 'unit', units },
        { name: 'always-true', purpose: 'withdraw#0', outcome: 'unit', units: TINY_LOCAL },
      ];
    },
    evaluate: async () => {
      calls.evaluate++;
      const units = vaultUnits[Math.min(calls.local - 1, vaultUnits.length - 1)];
      return {
        ok: true as const,
        scripts: [
          { purpose: 'withdraw' as const, index: 0, units: TINY_LOCAL },
          { purpose: 'spend' as const, index: 1, units: { mem: units.mem + (opts.ogmiosDelta ?? 0), cpu: units.cpu } },
        ],
      };
    },
  };
  const draft = async (fee: bigint, units: Units[]): Promise<Plan> => {
    calls.draft.push({ fee, units });
    return withUnits(plan(fee), units);
  };
  return { deps, draft, calls };
}

test('planScripts lists spends, mint, withdrawal and certificates with the index Ogmios gives them', () => {
  const p = planScripts(plan(0n));
  assert.deepEqual(
    p.map((s) => [s.script.name, s.label]),
    [
      ['vault', 'spend#1'],
      ['always-true', 'withdraw#0'],
    ],
  );
});

test('withUnits sets units in planScripts order, and splits the limits evenly when given none', () => {
  const p = withUnits(plan(0n), [VAULT_LOCAL, TINY_LOCAL]);
  assert.deepEqual(p.inputs[0].script!.units, VAULT_LOCAL);
  assert.deepEqual(p.withdrawal!.units, TINY_LOCAL);
  const even = withUnits(plan(0n), []);
  assert.deepEqual(even.withdrawal!.units, { mem: 8_250_000, cpu: 5_000_000_000 });
  assert.throws(() => withUnits(plan(0n), [TINY_LOCAL]), /2 scripts but 1/);
});

test('a draft under its declared units settles with no re-sign: the verifier script gets 50 bips, a tiny one its local units', async () => {
  const { deps, draft, calls } = fakes([VAULT_LOCAL]);
  const s = await settle(ENTRY, draft, { deps });
  assert.equal(s.resigns, 0);
  assert.equal(s.fee, 2_100_000n);
  assert.equal(s.marginBips, 50);
  assert.deepEqual(calls.draft[0], { fee: 2_000_000n, units: [] });
  const declaredVault = { mem: 15_979_500, cpu: 9_055_050_000 };
  assert.deepEqual(calls.draft[1], { fee: 2_100_000n, units: [declaredVault, TINY_LOCAL] });
  // The fee is computed on the plan with the declared units.
  assert.deepEqual(calls.minFee[0].inputs[0].script!.units, declaredVault);
  assert.deepEqual(s.scripts, [
    { name: 'vault', purpose: 'spend#1', declared: declaredVault, local: VAULT_LOCAL, ogmios: VAULT_LOCAL },
    { name: 'always-true', purpose: 'withdraw#0', declared: TINY_LOCAL, local: TINY_LOCAL, ogmios: TINY_LOCAL },
  ]);
  assert.equal(calls.evaluate, 1);
});

test('the margin rounds up', async () => {
  // 1001 × 1.005 = 1006.005 and 1 × 1.005 = 1.005.
  const { deps, draft, calls } = fakes([{ mem: 1001, cpu: 1 }]);
  await settle(ENTRY, draft, { deps });
  assert.deepEqual(calls.draft[1].units[0], { mem: 1007, cpu: 2 });
});

test('a draft over its declared units on two tries and under on the third settles with two re-signs', async () => {
  const over = { mem: 16_000_000, cpu: 9_010_000_000 };
  const { deps, draft, calls } = fakes([VAULT_LOCAL, over, over, VAULT_LOCAL]);
  const s = await settle(ENTRY, draft, { deps });
  assert.equal(s.resigns, 2);
  assert.equal(calls.draft.length, 4);
  assert.deepEqual(s.scripts[0].local, VAULT_LOCAL);
});

test('a draft that is always over throws after 20 re-signs, saying so', async () => {
  const { deps, draft, calls } = fakes([VAULT_LOCAL, { mem: 16_000_000, cpu: 1 }]);
  await assert.rejects(settle(ENTRY, draft, { deps }), /after 20 re-signs/);
  assert.equal(calls.draft.length, 22);
  assert.equal(calls.evaluate, 0);
});

test('Ogmios units one off the local ones throw with both numbers and the script', async () => {
  const { deps, draft } = fakes([VAULT_LOCAL], { ogmiosDelta: 1 });
  await assert.rejects(settle(ENTRY, draft, { deps }), (e: Error) => {
    assert.match(e.message, /vault \(spend#1\)/);
    assert.match(e.message, /15,900,000/);
    assert.match(e.message, /15,900,001/);
    return true;
  });
});

test('declared units over 16,500,000 memory in total throw before any evaluation', async () => {
  const { deps, draft, calls } = fakes([{ mem: 16_499_900, cpu: 1 }]);
  await assert.rejects(settle(ENTRY, draft, { deps }), /16,5\d\d,\d{3}.*over the transaction limits/);
  assert.equal(calls.evaluate, 0);
  assert.equal(calls.minFee.length, 0);
});

test('a script that fails in the first draft stops settle', async () => {
  const { deps, draft } = fakes([VAULT_LOCAL]);
  deps.localUnits = () => [{ name: 'vault', purpose: 'spend#1', outcome: 'error', units: VAULT_LOCAL }];
  await assert.rejects(settle(ENTRY, draft, { deps }), /vault \(spend#1\) gives error/);
});

test('Ogmios refusing what succeeds locally throws with its error', async () => {
  const { deps, draft } = fakes([VAULT_LOCAL]);
  deps.evaluate = async () => ({ ok: false, error: 'Ogmios 3010: boom' });
  await assert.rejects(settle(ENTRY, draft, { deps }), /3010: boom/);
});

/** A payment of 10 tADA from one output, the change to the operator. */
const payment = (funds: bigint) => async (fee: bigint): Promise<Plan> => ({
  inputs: [{ utxo: utxo(1, OPERATOR, funds) }],
  outputs: [10_000_000n, funds - 10_000_000n - fee].map((lovelace) => ({ address: addressFromBech32(OPERATOR), value: { lovelace, assets: [] } })),
  fee,
});
const STEP = 1n << 32n; // from here on the change takes 9 bytes in CBOR, not 5: 4 bytes at 44 lovelace
const sizedFee = async (p: Plan): Promise<bigint> => (p.outputs[1].value.lovelace >= STEP ? 169_021n : 168_845n);
const noScripts = (fee: Deps['minFee']): Deps => ({ ...fakes([VAULT_LOCAL]).deps, localUnits: () => [], minFee: fee });

test('a final draft larger than the first one gets the fee of its own size', async () => {
  // At the first draft's fee of 2 tADA the change is under 2^32 lovelace; at the fee that draft needs it is over.
  const s = await settle(ENTRY, payment(STEP + 11_000_000n), { deps: noScripts(sizedFee) });
  assert.equal(s.fee, 169_021n);
  assert.equal(s.plan.fee, 169_021n);
  assert.ok(s.plan.outputs[1].value.lovelace >= STEP);
  assert.equal(s.resigns, 0);
});

test('a fee whose raise makes the change smaller again is kept: it is above the minimum, by the few bytes of the step', async () => {
  const s = await settle(ENTRY, payment(STEP + 10_000_000n + 168_845n + 100n), { deps: noScripts(sizedFee) });
  assert.equal(s.fee, 169_021n);
  assert.ok(s.plan.outputs[1].value.lovelace < STEP);
});

test('a minimum fee that rises with every fee it is given ends settle with an error', async () => {
  let asked = 0;
  await assert.rejects(
    settle(ENTRY, payment(50_000_000n), {
      deps: noScripts(async (p) => {
        asked++;
        return p.fee + 1n;
      }),
    }),
    /the minimum fee is still over the fee after 5 raises: 2000007 > 2000006/,
  );
  assert.equal(asked, 7);
});

test('with cardano-cli: 4305.967296 tADA of funds settle at no less than the minimum fee of the transaction built', async () => {
  const params = readFileSync(join(import.meta.dirname, `fixtures/${ENTRY.network.name}-protocol-params.json`), 'utf8');
  after(() => useFetch(undefined));
  useFetch(async (input) => {
    if (new URL(String(input)).pathname.endsWith('/cli_protocol_params')) return new Response(params);
    throw new Error(`settle tests are offline, but asked for ${input}`);
  });
  const s = await settle(ENTRY, payment(4_305_967_296n), { deps: { ...noScripts((p) => minFee(ENTRY.network, p)), build: (p) => buildUnsigned(ENTRY.network, p) } });
  assert.ok(s.fee >= (await minFee(ENTRY.network, s.plan)), `fee ${s.fee}, minimum ${await minFee(ENTRY.network, s.plan)}`);
  // One Ed25519 key witness with its headers is 102 bytes or so; the ledger charges 44 lovelace a byte and 155,381.
  assert.ok(s.fee >= 155_381n + 44n * BigInt(s.bytes + 100), `fee ${s.fee}, ${s.bytes} bytes unsigned`);
});

test('localUnits evaluates each script on the context the model gives it', () => {
  const p = withUnits({ ...plan(200_000n), inputs: [plan(0n).inputs[0]] }, []);
  p.inputs[0] = { ...p.inputs[0], script: { ...p.inputs[0].script!, use: { script: ALWAYS_TRUE } } };
  const runs = localUnits(ENTRY, p);
  assert.deepEqual(
    runs.map((r) => [r.name, r.purpose, r.outcome]),
    [
      ['always-true', 'spend#0', 'unit'],
      ['always-true', 'withdraw#0', 'unit'],
    ],
  );
  assert.ok(runs.every((r) => r.units.mem > 0 && r.units.mem < 1000));
});
