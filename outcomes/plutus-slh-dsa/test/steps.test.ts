import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMint } from '../../lib/src/compose.ts';
import { B } from '../../lib/src/data.ts';
import { fromHex, toHex } from '../../lib/src/hex.ts';
import { KoiosError, useFetch, type Evaluated, type OnChain, type Utxo } from '../../lib/src/koios.ts';
import { blake2b256 } from '../../lib/src/hash.ts';
import { keygen } from '../src/slhdsa.ts';
import { explorerLink, load, recordPending, confirm, setHeader, type StepRecord } from '../../lib/src/results.ts';
import { built } from '../../lib/src/script.ts';
import { localUnits, settle, MAX_TX_BYTES, KEY_WITNESS_BYTES, type Draft, type LocalRun, type Settled } from '../../lib/src/settle.ts';
import { STAKE_DEPOSIT, buildUnsigned, minFee, minLovelace, type Plan } from '../../lib/src/tx.ts';
import { Stop } from '../../lib/src/steps/common.ts';
import type { BoolEnv as Env } from '../../lib/src/steps/bool.ts';
import { MARGIN_BIPS, SCHEME, SETTLE_OPTS, entryScripts } from '../src/steps/common.ts';
import { account } from '../../lib/src/steps/account.ts';
import { mint } from '../../lib/src/steps/mint.ts';
import { publish } from '../../lib/src/steps/publish.ts';
import { setup } from '../../lib/src/steps/setup.ts';
import { vault } from '../../lib/src/steps/vault.ts';
import { ENTRY } from '../src/entry.ts';
import { addressFromBech32, scriptAddress } from '../../lib/src/wallet.ts';

const scratch = mkdtempSync(join(tmpdir(), 'slh-steps-test-'));
after(() => {
  rmSync(scratch, { recursive: true, force: true });
  useFetch(undefined);
});
let n = 0;
beforeEach(() => {
  process.env.PQ_DEMO_RESULTS = join(scratch, `r${n++}`, 'preview.json');
});

const OPERATOR = 'addr_test1vq037qex5tvwqjpk2fr3tnhgr0ejhutnj0vm4jalt3p5zqcznlrj6';
const SCRIPTS = entryScripts();
const KEY = (() => {
  const { pk, sk } = keygen(new Uint8Array(48).fill(3));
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
    return { plan, cborHex: '84a0', txId: SETTLED_HASH, bytes: 300, fee: 200_000n, scripts: [], resigns: 0, marginBips: MARGIN_BIPS };
  };
  const env: Env = {
    entry: ENTRY,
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
        spies.submitSawPending.push(load(ENTRY).steps.some((s) => s.txHash === SETTLED_HASH && s.status === 'pending'));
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
    pq: KEY,
    scheme: SCHEME,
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
  marginBips: MARGIN_BIPS,
  explorer: explorerLink(ENTRY.network, txHash),
  ...extra,
});
const ON_CHAIN: OnChain = { slot: TIP - 5, fee: 200_000n, bytes: 400, declared: [] };
const operatorUtxos = { [OPERATOR]: [COLLATERAL, FUNDING, SMALL] };
// Without a collateral output, setup has one transaction to make: the generic tests below use it.
const noCollateral = { [OPERATOR]: [FUNDING, SMALL] };

test('the settle options declare the verifier with a 30% margin and never re-sign', () => {
  assert.deepEqual(SETTLE_OPTS, { marginBips: 3000, maxResigns: 0 });
});

test('a step whose transactions are confirmed builds and submits nothing', async () => {
  recordPending(ENTRY, record('setup', TX(0x10)));
  confirm(ENTRY, TX(0x10), 5, [], 200_000n);
  const { env, spies, logs } = fakeEnv({ submit: true, utxos: noCollateral });
  await setup(env, 'publish');
  assert.deepEqual([spies.settle, spies.sign, spies.submit.length], [0, 0, 0]);
  assert.ok(logs.some((l) => /setup: confirmed earlier/.test(l)));
});

test('a pending record found on chain is confirmed without a new submission', async () => {
  recordPending(ENTRY, record('setup', TX(0x11)));
  const { env, spies } = fakeEnv({ submit: true, utxos: noCollateral, onChain: { [TX(0x11)]: ON_CHAIN } });
  await setup(env, 'publish');
  assert.deepEqual([spies.settle, spies.sign, spies.submit.length], [0, 0, 0]);
  const [s] = load(ENTRY).steps;
  assert.equal(s.status, 'confirmed');
  assert.equal(s.slot, TIP - 5);
});

test('a pending record not on chain and still valid stops the step with a non-zero exit, submitting nothing', async () => {
  recordPending(ENTRY, record('setup', TX(0x12)));
  const { env, spies } = fakeEnv({ submit: true, utxos: noCollateral });
  await assert.rejects(setup(env, 'publish'), (e: Error) => e instanceof Stop && e.exitCode === 1 && /may still be included until slot/.test(e.message));
  assert.deepEqual([spies.settle, spies.submit.length], [0, 0]);
});

test('a pending record long expired and not on chain is cleared, and the step goes on', async () => {
  recordPending(ENTRY, record('setup', TX(0x13), { validToSlot: TIP - 1000 }));
  const { env, spies } = fakeEnv({ submit: true, utxos: noCollateral, onChain: { [SETTLED_HASH]: ON_CHAIN } });
  await setup(env, 'publish');
  assert.equal(spies.submit.length, 1);
  assert.deepEqual(
    load(ENTRY).steps.map((s) => [s.txHash, s.status]),
    [[SETTLED_HASH, 'confirmed']],
  );
});

test('a results file recording another operator or another SLH-DSA key stops the step before anything is built, and is left unchanged', async () => {
  const OTHER_OPERATOR = 'addr_test1wrsdfl30h7whgl3hupl9s2z5vedy3v3mx9ge9r6fserlz9sn945yz';
  const other = keygen(new Uint8Array(48).fill(9)).pk;
  const headers = [
    { operator: OTHER_OPERATOR, pk: KEY.pk },
    { operator: OPERATOR, pk: other },
  ];
  for (const [i, h] of headers.entries()) {
    process.env.PQ_DEMO_RESULTS = join(scratch, `other-${i}`, 'preview.json');
    setHeader(ENTRY, { operator: h.operator, key: { pk: toHex(h.pk), keyHash: toHex(blake2b256(h.pk)) }, scripts: [] });
    recordPending(ENTRY, record('setup', TX(0x14)));
    confirm(ENTRY, TX(0x14), 5, [], 200_000n);
    const before = readFileSync(process.env.PQ_DEMO_RESULTS, 'utf8');
    for (const submit of [true, false]) {
      const { env, spies } = fakeEnv({ submit, utxos: noCollateral });
      await assert.rejects(setup(env, 'publish'), (e: Error) => e instanceof Stop && e.exitCode === 1 && /record of another run.*set PQ_DEMO_RESULTS to a new path/.test(e.message));
      assert.deepEqual([spies.settle, spies.sign, spies.submit.length], [0, 0, 0]);
    }
    assert.equal(readFileSync(process.env.PQ_DEMO_RESULTS, 'utf8'), before);
    assert.match(before, /"slhdsa": \{/);
  }
});

test('a dry run settles but never signs with the operator key, submits or writes the results file', async () => {
  const { env, spies } = fakeEnv({ submit: false, utxos: noCollateral });
  await assert.rejects(setup(env, 'publish'), (e: Error) => e instanceof Stop && e.exitCode === 0 && /dry run: setup .*Next: publish/.test(e.message));
  assert.deepEqual([spies.settle, spies.sign, spies.submit.length], [1, 0, 0]);
  assert.equal(existsSync(process.env.PQ_DEMO_RESULTS!), false);
});

test('submitting records the transaction as pending before it is submitted, then confirms it with this entry\'s header', async () => {
  const { env, spies } = fakeEnv({ submit: true, utxos: noCollateral, onChain: { [SETTLED_HASH]: ON_CHAIN } });
  await setup(env, 'publish');
  assert.deepEqual(spies.submit, [SIGNED]);
  assert.deepEqual(spies.submitSawPending, [true]);
  assert.deepEqual(spies.awaitSpent, [[`${TX(1)}#1`]]);
  const r = load(ENTRY);
  assert.deepEqual(
    r.steps.map((s) => [s.step, s.status, s.bytes, s.explorer]),
    [['setup', 'confirmed', SIGNED.length / 2 - 1, `https://preview.cardanoscan.io/transaction/${SETTLED_HASH}`]],
  );
  assert.equal(r.key?.pk, toHex(KEY.pk));
  assert.equal(r.operator, OPERATOR);
  assert.deepEqual(
    r.scripts.map((s) => s.name),
    ['vault', 'account-verify', 'account-spend', 'pq-mint'],
  );
  const text = readFileSync(process.env.PQ_DEMO_RESULTS!, 'utf8');
  assert.equal(JSON.parse(text).slhdsa.pk, toHex(KEY.pk));
  // SK.seed || SK.prf, the secret half of the key, is not in the file.
  assert.ok(!text.includes(toHex(KEY.sk.slice(0, 32))));
});

test('a submission the node refuses (4xx) clears its pending record; one that may have reached it keeps it', async () => {
  const { env } = fakeEnv({ submit: true, utxos: noCollateral });
  env.chain.submit = async () => {
    throw new KoiosError('/submittx', 400, '{"error":"FeeTooSmallUTxO"}');
  };
  await assert.rejects(setup(env, 'publish'), /refused on submission and its pending record cleared.*FeeTooSmallUTxO/);
  assert.deepEqual(load(ENTRY).steps, []);
  env.chain.submit = async () => {
    throw new KoiosError('/submittx', 503, 'gateway');
  };
  await assert.rejects(setup(env, 'publish'), /answered 503/);
  assert.deepEqual(
    load(ENTRY).steps.map((s) => s.status),
    ['pending'],
  );
});

test('setup does nothing when a 10 tADA collateral output exists', async () => {
  const { env, spies, logs } = fakeEnv({ submit: true, utxos: operatorUtxos });
  await setup(env, 'publish');
  assert.equal(spies.settle, 0);
  assert.ok(logs.some((l) => /nothing to do/.test(l)));
});

test('publish registers account-verify with its deposit, paid from the largest pure-ada output, never the collateral', async () => {
  let plan: any;
  const { env } = fakeEnv({ submit: false, utxos: operatorUtxos, registered: false });
  env.settle = async (draft) => {
    plan = await draft(200_000n, []);
    throw new Stop('enough', 0);
  };
  await assert.rejects(publish(env));
  assert.deepEqual(plan.inputs.map((i: any) => i.utxo), [FUNDING]);
  assert.equal(plan.collateral, COLLATERAL);
  assert.equal(plan.outputs[0].value.lovelace, 9_000_000_000n - 200_000n - STAKE_DEPOSIT);
  assert.deepEqual(plan.certs.map((c: any) => [c.kind, c.use.script.name]), [['regStake', 'account-verify']]);
  assert.equal(plan.validToSlot, TIP + 3600);
});

test('publish skips the registration when the credential is registered, and publishes the vault first', async () => {
  let plan: any;
  const { env, logs } = fakeEnv({ submit: false, utxos: operatorUtxos, registered: true });
  env.settle = async (draft) => {
    plan = await draft(200_000n, []);
    throw new Stop('enough', 0);
  };
  await assert.rejects(publish(env));
  assert.ok(logs.some((l) => /publish:register: .* is registered on chain; skipped/.test(l)));
  assert.deepEqual(
    plan.outputs.filter((o: any) => o.refScriptFlatHex).map((o: any) => o.refScriptFlatHex),
    [SCRIPTS.vault.flatHex],
  );
});

test('a step whose inputs are not on chain stops plainly with a non-zero exit', async () => {
  for (const step of [vault, account, mint]) {
    const { env } = fakeEnv({ submit: false, utxos: operatorUtxos });
    await assert.rejects(step(env), (e: Error) => e instanceof Stop && e.exitCode === 1 && /not on chain: run `node demo.ts publish --submit`/.test(e.message));
  }
});

/** The chain after vault:lock: the vault reference script held by the operator, two locked outputs. */
function afterLock(): Record<string, Utxo[]> {
  recordPending(ENTRY, record('vault:lock', TX(0x20)));
  confirm(ENTRY, TX(0x20), 5, [], 200_000n);
  const ref = utxo(TX(2), 0, 20_000_000n, { refScript: SCRIPTS.vault.hash });
  const vaultAddress = scriptAddress(SCRIPTS.vault.hash);
  const locked = [0, 1].map((i) => utxo(TX(0x20), i, 10_000_000n, { datum: B(KEY.pk) }, vaultAddress));
  return { [OPERATOR]: [COLLATERAL, FUNDING, ref], [vaultAddress]: locked };
}
const vaultRefuses = (): LocalRun[] => [{ name: 'vault', purpose: 'spend#0', outcome: 'error', units: { mem: 1, cpu: 1 } }];

test('a refusal that Ogmios accepts stops the step with an error', async () => {
  const { env, spies } = fakeEnv({ submit: true, utxos: afterLock(), local: vaultRefuses, evaluateOk: true });
  await assert.rejects(vault(env), /refusal vault\/flipped-bit: Ogmios accepts it/);
  assert.deepEqual([spies.settle, spies.submit.length], [0, 0]);
  assert.deepEqual(load(ENTRY).refusals, []);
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
    load(ENTRY).refusals.map((r) => [r.contract, r.case, r.local]),
    [
      ['vault', 'flipped-bit', 'error'],
      ['vault', 'other-key', 'error'],
      ['vault', 'output-changed', 'error'],
      ['vault', 'other-output-signature', 'error'],
    ],
  );
});

// ---- offline, with the real settle, cardano-cli and the judge -------------
// Only Ogmios is faked: it refuses every refusal and, for a transaction being
// settled, gives back the units the local evaluation found. This checks that
// each step's transactions succeed locally within their declared units, fit
// the transaction size limit, and that each refusal fails locally, before
// any of it can be tried on chain.

const PARAMS = readFileSync(join(import.meta.dirname, '../../lib/test/fixtures/preview-protocol-params.json'), 'utf8');

function realEnv(utxos: Record<string, Utxo[]>): { env: Env; refusals: string[]; settled: Settled[] } {
  useFetch(async (input) => {
    if (new URL(String(input)).pathname.endsWith('/cli_protocol_params')) return new Response(PARAMS);
    throw new Error(`offline, but asked for ${input}`);
  });
  const { env, logs } = fakeEnv({ submit: false, utxos });
  let last: LocalRun[] = [];
  const recordingLocal = (plan: Plan, txId?: Uint8Array): LocalRun[] => (last = localUnits(ENTRY, plan, txId));
  const settled: Settled[] = [];
  env.build = (plan) => buildUnsigned(ENTRY.network, plan);
  env.localUnits = (plan, txId) => localUnits(ENTRY, plan, txId);
  env.minLovelace = (out) => minLovelace(ENTRY.network, out);
  env.mintFor = (keyHash) => buildMint(keyHash, ENTRY);
  env.settle = async (draft) => {
    const s = await settle(ENTRY, draft, {
      ...SETTLE_OPTS,
      deps: {
        build: (plan) => buildUnsigned(ENTRY.network, plan),
        minFee: (plan) => minFee(ENTRY.network, plan),
        localUnits: recordingLocal,
        evaluate: async () => ({
          ok: true,
          scripts: last.map((r) => {
            const [purpose, index] = r.purpose.split('#');
            return { purpose: purpose as Evaluated['purpose'], index: Number(index), units: r.units };
          }),
        }),
      },
    });
    settled.push(s);
    return s;
  };
  return { env, refusals: logs, settled };
}

const settledShape = (s: Settled) => s.scripts.map((r) => [r.name, r.purpose, r.local.mem <= r.declared.mem && r.local.cpu <= r.declared.cpu]);
const fits = (s: Settled): boolean => s.bytes + KEY_WITNESS_BYTES <= MAX_TX_BYTES;
const show = (name: string, s: Settled): void => console.log(`${name}: ${s.bytes} bytes before the key witness, fee ${s.fee} lovelace`);

test('offline: the vault spend settles with the real judge, fits the size limit, and its four refusals fail locally', async () => {
  const { env, refusals, settled } = realEnv(afterLock());
  await assert.rejects(vault(env), (e: Error) => e instanceof Stop && e.exitCode === 0 && /vault:spend-1 settled/.test(e.message));
  assert.equal(refusals.filter((l) => /^refusal vault\/.*: local error/.test(l)).length, 4);
  assert.deepEqual(settledShape(settled[0]), [['vault', 'spend#0', true]]);
  assert.equal(settled[0].resigns, 0);
  assert.ok(fits(settled[0]));
  show('vault:spend-1', settled[0]);
});

test('offline: the account spend settles with one signature for three inputs, fits the size limit, and its four refusals fail locally', async () => {
  const ref = (k: number, b: { hash: Uint8Array }) => utxo(TX(k), 0, 20_000_000n, { refScript: b.hash });
  recordPending(ENTRY, record('account:fund', TX(0x30)));
  confirm(ENTRY, TX(0x30), 5, [], 200_000n);
  const address = scriptAddress(SCRIPTS.accountSpend.hash);
  const funded = [0, 1, 2].map((i) => utxo(TX(0x30), i, 5_000_000n, { datum: B(KEY.keyHash) }, address));
  const { env, refusals, settled } = realEnv({ [OPERATOR]: [COLLATERAL, FUNDING, ref(3, SCRIPTS.accountVerify), ref(4, SCRIPTS.accountSpend)], [address]: funded });
  await assert.rejects(account(env), (e: Error) => e instanceof Stop && e.exitCode === 0 && /account:spend settled/.test(e.message));
  assert.deepEqual(
    refusals.filter((l) => l.startsWith('refusal ')).map((l) => l.split(':')[0]),
    ['refusal account-verify/flipped-bit', 'refusal account-spend/other-key', 'refusal account-verify/output-changed', 'refusal account-spend/no-withdrawal'],
  );
  assert.deepEqual(settledShape(settled[0]), [
    ['account-spend', 'spend#0', true],
    ['account-spend', 'spend#1', true],
    ['account-spend', 'spend#2', true],
    ['account-verify', 'withdraw#0', true],
  ]);
  assert.ok(fits(settled[0]));
  show('account:spend', settled[0]);
});

test('offline: the mint settles under pq-mint for the demo key, fits the size limit, and a policy for another key fails locally', async () => {
  const verifyRef = utxo(TX(3), 0, 20_000_000n, { refScript: SCRIPTS.accountVerify.hash });
  const { env, refusals, settled } = realEnv({ [OPERATOR]: [COLLATERAL, FUNDING, verifyRef] });
  await assert.rejects(mint(env), (e: Error) => e instanceof Stop && e.exitCode === 0 && /mint:token settled/.test(e.message));
  assert.ok(refusals.some((l) => /^refusal pq-mint\/other-key-hash: local error/.test(l)));
  assert.deepEqual(settledShape(settled[0]), [
    ['pq-mint', 'mint#0', true],
    ['account-verify', 'withdraw#0', true],
  ]);
  const out = settled[0].plan.outputs[0];
  assert.equal(new TextDecoder().decode(out.value.assets[0].name), 'SLH-DSA-128s');
  assert.ok(fits(settled[0]));
  show('mint:token', settled[0]);
});
