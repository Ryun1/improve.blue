import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { builtScripts } from '../src/compose.ts';
import { B } from '../src/data.ts';
import { fromHex, toHex } from '../src/hex.ts';
import type { OnChain, Utxo } from '../src/koios.ts';
import { blake2b256, keygen } from '../src/mldsa.ts';
import { explorerLink, load, recordPending, confirm, type StepRecord } from '../src/results.ts';
import { built } from '../src/script.ts';
import type { Draft, LocalRun, Settled } from '../src/settle.ts';
import { Stop, type Env } from '../src/steps/common.ts';
import { account } from '../src/steps/account.ts';
import { setup } from '../src/steps/setup.ts';
import { smoke } from '../src/steps/smoke.ts';
import { vault } from '../src/steps/vault.ts';
import { addressFromBech32, scriptAddress } from '../src/wallet.ts';

const scratch = mkdtempSync(join(tmpdir(), 'steps-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
let n = 0;
beforeEach(() => {
  process.env.PQ_DEMO_RESULTS = join(scratch, `r${n++}`, 'preview.json');
});

const OPERATOR = 'addr_test1vq037qex5tvwqjpk2fr3tnhgr0ejhutnj0vm4jalt3p5zqcznlrj6';
const SCRIPTS = builtScripts();
const KEY = (() => {
  const { pk, sk } = keygen(new Uint8Array(32).fill(3));
  return { pk, sk, keyHash: blake2b256(pk) };
})();
const TX = (k: number): string => k.toString(16).padStart(2, '0').repeat(32);
const utxo = (tx: string, index: number, lovelace: bigint, extra: Partial<Utxo['out']> = {}, address = OPERATOR): Utxo => ({
  ref: { txId: fromHex(tx), index },
  out: { address: addressFromBech32(address), value: { lovelace, assets: [] }, ...extra },
  address,
});
const COLLATERAL = utxo(TX(1), 0, 10_000_000n);
const FUNDING = utxo(TX(1), 1, 9_000_000_000n);
const SMALL = utxo(TX(1), 2, 400_000_000n);
const SETTLED_HASH = TX(0xee);
const SIGNED = '84' + 'ab'.repeat(400);
const TIP = 1_000_000;

type Spies = { settle: number; submit: string[]; sign: number; evaluate: number; awaitSpent: string[][]; submitSawPending: boolean[] };

/** An Env whose every chain call and signature is a fake, recording what was called. */
function fakeEnv(opts: {
  submit: boolean;
  utxos?: Record<string, Utxo[]>;
  registered?: boolean;
  onChain?: Record<string, OnChain>;
  local?: (plan: unknown) => LocalRun[];
  evaluateOk?: boolean;
}): { env: Env; spies: Spies; logs: string[] } {
  const spies: Spies = { settle: 0, submit: [], sign: 0, evaluate: 0, awaitSpent: [], submitSawPending: [] };
  const logs: string[] = [];
  const settled = async (draft: Draft): Promise<Settled> => {
    spies.settle++;
    const plan = await draft(200_000n, []);
    return { plan, cborHex: '84a0', txId: SETTLED_HASH, bytes: 300, fee: 200_000n, scripts: [], resigns: 0, marginBips: 50 };
  };
  const env: Env = {
    submit: opts.submit,
    chain: {
      tip: async () => ({ slot: TIP }),
      utxosAt: async (address) => opts.utxos?.[address] ?? [],
      isRegistered: async () => opts.registered ?? true,
      txOnChain: async (hash) => opts.onChain?.[hash] ?? null,
      awaitTx: async (hash) => {
        const found = opts.onChain?.[hash];
        if (!found) throw new Error(`awaitTx ${hash}: not in the fake chain`);
        return found;
      },
      evaluate: async () => {
        spies.evaluate++;
        return opts.evaluateOk ? { ok: true, scripts: [] } : { ok: false, error: 'Ogmios 3010: Some scripts of the transactions terminated with error(s).' };
      },
      submit: async (cbor) => {
        spies.submit.push(cbor);
        spies.submitSawPending.push(load().steps.some((s) => s.txHash === SETTLED_HASH && s.status === 'pending'));
        return SETTLED_HASH;
      },
      awaitSpent: async (_address, refs) => {
        spies.awaitSpent.push(refs);
      },
    },
    signWithOperator: () => {
      spies.sign++;
      return SIGNED;
    },
    settle: settled,
    build: async () => ({ cborHex: '84a0', txId: new Uint8Array(32), bytes: 300 }),
    localUnits: (plan) => (opts.local ? opts.local(plan) : []),
    minLovelace: async () => 1_500_000n,
    operator: OPERATOR,
    mldsa: KEY,
    scripts: SCRIPTS,
    mintFor: () => built('pq-mint', '0101002499'),
    judgeVault: () => ({ from: 'fake', cases: [] }),
    log: (line) => logs.push(line),
  };
  return { env, spies, logs };
}

const record = (step: string, txHash: string, extra: Partial<StepRecord> = {}): StepRecord => ({
  step,
  txHash,
  status: 'pending',
  validToSlot: TIP + 100,
  fee: '200000',
  bytes: 400,
  scripts: [],
  resigns: 0,
  marginBips: 50,
  explorer: explorerLink(txHash),
  ...extra,
});
const ON_CHAIN: OnChain = { slot: TIP - 5, fee: 200_000n, bytes: 400, declared: [] };
const operatorUtxos = { [OPERATOR]: [COLLATERAL, FUNDING, SMALL] };

test('a step whose transactions are confirmed builds and submits nothing', async () => {
  recordPending(record('smoke:withdraw', TX(0x10)));
  confirm(TX(0x10), 5, [], 200_000n);
  const { env, spies, logs } = fakeEnv({ submit: true, utxos: operatorUtxos, registered: true });
  await smoke(env);
  assert.deepEqual([spies.settle, spies.sign, spies.submit.length], [0, 0, 0]);
  assert.ok(logs.some((l) => /smoke:withdraw: confirmed earlier/.test(l)));
});

test('a pending record found on chain is confirmed without a new submission', async () => {
  recordPending(record('smoke:withdraw', TX(0x11)));
  const { env, spies } = fakeEnv({ submit: true, utxos: operatorUtxos, registered: true, onChain: { [TX(0x11)]: ON_CHAIN } });
  await smoke(env);
  assert.deepEqual([spies.settle, spies.sign, spies.submit.length], [0, 0, 0]);
  const [s] = load().steps;
  assert.equal(s.status, 'confirmed');
  assert.equal(s.slot, TIP - 5);
});

test('a pending record not on chain and still valid stops the step with a non-zero exit, submitting nothing', async () => {
  recordPending(record('smoke:withdraw', TX(0x12)));
  const { env, spies } = fakeEnv({ submit: true, utxos: operatorUtxos });
  await assert.rejects(smoke(env), (e: Error) => e instanceof Stop && e.exitCode === 1 && /may still be included until slot/.test(e.message));
  assert.deepEqual([spies.settle, spies.submit.length], [0, 0]);
});

test('a pending record long expired and not on chain is cleared, and the step goes on', async () => {
  recordPending(record('smoke:withdraw', TX(0x13), { validToSlot: TIP - 1000 }));
  const { env, spies } = fakeEnv({ submit: true, utxos: operatorUtxos, onChain: { [SETTLED_HASH]: ON_CHAIN } });
  await smoke(env);
  assert.equal(spies.submit.length, 1);
  assert.deepEqual(
    load().steps.map((s) => [s.txHash, s.status]),
    [[SETTLED_HASH, 'confirmed']],
  );
});

test('a dry run settles but never signs with the operator key, submits or writes the results file', async () => {
  const { env, spies } = fakeEnv({ submit: false, utxos: operatorUtxos, registered: false });
  await assert.rejects(smoke(env), (e: Error) => e instanceof Stop && e.exitCode === 0 && /dry run: smoke:register .*Next: smoke:withdraw/.test(e.message));
  assert.deepEqual([spies.settle, spies.sign, spies.submit.length], [1, 0, 0]);
  assert.equal(existsSync(process.env.PQ_DEMO_RESULTS!), false);
});

test('submitting records the transaction as pending before it is submitted, then confirms it', async () => {
  const { env, spies } = fakeEnv({ submit: true, utxos: operatorUtxos, registered: true, onChain: { [SETTLED_HASH]: ON_CHAIN } });
  await smoke(env);
  assert.deepEqual(spies.submit, [SIGNED]);
  assert.deepEqual(spies.submitSawPending, [true]);
  assert.deepEqual(spies.awaitSpent, [[`${TX(1)}#1`]]);
  const r = load();
  assert.deepEqual(
    r.steps.map((s) => [s.step, s.status, s.bytes, s.explorer]),
    [['smoke:withdraw', 'confirmed', SIGNED.length / 2 - 1, `https://preview.cardanoscan.io/transaction/${SETTLED_HASH}`]],
  );
  assert.equal(r.mldsa?.pk, toHex(KEY.pk));
  assert.equal(r.operator, OPERATOR);
});

test('the smoke withdrawal pays with the largest pure-ada output, never the collateral, and returns the change to the operator', async () => {
  let plan: any;
  const { env } = fakeEnv({ submit: false, utxos: operatorUtxos, registered: true });
  env.settle = async (draft) => {
    plan = await draft(200_000n, []);
    throw new Stop('enough', 0);
  };
  await assert.rejects(smoke(env));
  assert.deepEqual(plan.inputs.map((i: any) => i.utxo), [FUNDING]);
  assert.equal(plan.collateral, COLLATERAL);
  assert.equal(plan.outputs[0].value.lovelace, 9_000_000_000n - 200_000n);
  assert.equal(plan.validToSlot, TIP + 3600);
});

test('setup does nothing when a 10 tADA collateral output exists', async () => {
  const { env, spies, logs } = fakeEnv({ submit: true, utxos: operatorUtxos });
  await setup(env);
  assert.equal(spies.settle, 0);
  assert.ok(logs.some((l) => /nothing to do/.test(l)));
});

test('a step whose inputs are not on chain stops plainly with a non-zero exit', async () => {
  const { env } = fakeEnv({ submit: false, utxos: operatorUtxos });
  await assert.rejects(account(env), (e: Error) => e instanceof Stop && e.exitCode === 1 && /not on chain: run `node demo.ts publish --submit`/.test(e.message));
});

/** The chain after vault:lock: the vault reference script held by the operator, two locked outputs. */
function afterLock(): Record<string, Utxo[]> {
  recordPending(record('vault:lock', TX(0x20)));
  confirm(TX(0x20), 5, [], 200_000n);
  const ref = utxo(TX(2), 0, 40_000_000n, { refScript: SCRIPTS.vault.hash });
  const vaultAddress = scriptAddress(SCRIPTS.vault.hash);
  const locked = [0, 1].map((i) => utxo(TX(0x20), i, 10_000_000n, { datum: B(KEY.pk) }, vaultAddress));
  return { [OPERATOR]: [COLLATERAL, FUNDING, ref], [vaultAddress]: locked };
}
const vaultRefuses = (): LocalRun[] => [{ name: 'vault', purpose: 'spend#0', outcome: 'error', units: { mem: 1, cpu: 1 } }];

test('a refusal that Ogmios accepts stops the step with an error', async () => {
  const { env, spies } = fakeEnv({ submit: true, utxos: afterLock(), local: vaultRefuses, evaluateOk: true });
  await assert.rejects(vault(env), /refusal vault\/flipped-bit: Ogmios accepts it/);
  assert.deepEqual([spies.settle, spies.submit.length], [0, 0]);
  assert.deepEqual(load().refusals, []);
});

test('a refusal that the local evaluation accepts stops the step before asking Ogmios', async () => {
  const accepts = (): LocalRun[] => [{ name: 'vault', purpose: 'spend#0', outcome: 'unit', units: { mem: 1, cpu: 1 } }];
  const { env, spies } = fakeEnv({ submit: true, utxos: afterLock(), local: accepts });
  await assert.rejects(vault(env), /refusal vault\/flipped-bit: the local evaluation accepts it/);
  assert.equal(spies.evaluate, 0);
});

test('the vault refusals are recorded when both refuse, and the spend comes next', async () => {
  const { env } = fakeEnv({ submit: false, utxos: afterLock(), local: vaultRefuses });
  env.submit = true; // records the refusals; the settle below stops before anything is signed
  env.settle = async () => {
    throw new Stop('stop before spend-1', 0);
  };
  await assert.rejects(vault(env), /stop before spend-1/);
  assert.deepEqual(
    load().refusals.map((r) => [r.contract, r.case, r.local]),
    [
      ['vault', 'flipped-bit', 'error'],
      ['vault', 'other-key', 'error'],
      ['vault', 'output-changed', 'error'],
      ['vault', 'other-output-signature', 'error'],
    ],
  );
});
