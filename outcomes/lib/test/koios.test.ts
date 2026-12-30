import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { KoiosError, awaitTx, awaitUtxo, evaluate, isRegistered, paramsFile, submit, tip, txOnChain, useFetch, utxosAt } from '../src/koios.ts';
import { PREPROD, PREVIEW } from '../src/network.ts';
import { C, I } from '../src/data.ts';
import { fromHex } from '../src/hex.ts';

const FIXTURES = join(import.meta.dirname, 'fixtures');
const OPERATOR = 'addr_test1vq037qex5tvwqjpk2fr3tnhgr0ejhutnj0vm4jalt3p5zqcznlrj6';
const SCRIPT_ADDR = 'addr_test1wqvxuvh64q9zdqgrjt76d42eclk5wgdxtnsun4808cwg0dqxy2mj0';
const TX_A = '78b683a44f19b1984f436a4deebf50aba1d61fa81a9e207bf8abbe9e131e120a';
const POLICY = '186e32faa80a26810392fda6d559c7ed4721a65ce1c9d4ef3e1c87b4';

type Call = { path: string; body: unknown; headers: Record<string, string> };

/** A fake fetch that answers each path with the handler's JSON (or a Response it returns) and records the calls. */
function fake(handlers: Record<string, (body: any, n: number) => unknown>): Call[] {
  const calls: Call[] = [];
  const counts: Record<string, number> = {};
  useFetch(
    async (input, init) => {
      const path = new URL(String(input)).pathname.replace('/api/v1', '');
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const raw = init?.body;
      const body = typeof raw === 'string' ? JSON.parse(raw) : raw;
      calls.push({ path, body, headers });
      const handler = handlers[path];
      if (handler === undefined) return new Response('not found', { status: 404 });
      counts[path] = (counts[path] ?? 0) + 1;
      const out = handler(body, counts[path]);
      return out instanceof Response ? out : Response.json(out);
    },
    { pollMs: 5 },
  );
  return calls;
}

afterEach(() => useFetch(undefined));

const utxoRow = (index: number, extra: Record<string, unknown> = {}) => ({
  tx_hash: TX_A,
  tx_index: index,
  address: OPERATOR,
  value: '10000000',
  datum_hash: null,
  inline_datum: null,
  reference_script: null,
  asset_list: [],
  is_spent: false,
  ...extra,
});

test('utxosAt maps lovelace, assets, an inline datum and a reference-script hash', async () => {
  const calls = fake({
    '/address_utxos': () => [
      utxoRow(0),
      utxoRow(1, {
        address: SCRIPT_ADDR,
        value: '12345678901234567890',
        asset_list: [{ policy_id: POLICY, asset_name: '7071', fingerprint: 'asset1x', decimals: 0, quantity: '1' }],
        inline_datum: { bytes: 'd8799f05ff', value: { constructor: 0, fields: [{ int: 5 }] } },
        reference_script: { hash: POLICY, size: 6, type: 'plutusV3', bytes: '450101002499', value: null },
      }),
    ],
  });
  const utxos = await utxosAt(PREVIEW, OPERATOR);
  assert.deepEqual(calls[0].body, { _addresses: [OPERATOR], _extended: true });
  assert.equal(utxos.length, 2);
  assert.deepEqual(utxos[0], {
    ref: { txId: fromHex(TX_A), index: 0 },
    address: OPERATOR,
    out: { address: { payment: { kind: 'key', hash: fromHex('1f1f0326a2d8e04836524715cee81bf32bf17393d9bacbbf5c434103') } }, value: { lovelace: 10000000n, assets: [] } },
  });
  const u = utxos[1];
  assert.equal(u.address, SCRIPT_ADDR);
  assert.deepEqual(u.out.address.payment, { kind: 'script', hash: fromHex(POLICY) });
  assert.equal(u.out.value.lovelace, 12345678901234567890n);
  assert.deepEqual(u.out.value.assets, [{ policy: fromHex(POLICY), name: fromHex('7071'), qty: 1n }]);
  assert.deepEqual(u.out.datum, C(0, I(5)));
  assert.deepEqual(u.out.refScript, fromHex(POLICY));
});

test('utxosAt leaves out spent outputs and outputs with only a datum hash, and refuses a mainnet address', async () => {
  fake({ '/address_utxos': () => [utxoRow(0, { is_spent: true }), utxoRow(1, { datum_hash: '00'.repeat(32) }), utxoRow(2)] });
  assert.deepEqual((await utxosAt(PREVIEW, OPERATOR)).map((u) => u.ref.index), [2]);
  await assert.rejects(utxosAt(PREVIEW, 'addr1vyaxvaz5g79dmshaz8wrycr5jcl42aw8jxxlns9u90s9laqxkpq2z'), /testnet/);
});

test('utxosAt with a transaction reads only its outputs, and one whose datum does not decode is left out', async () => {
  const TX_B = 'cd'.repeat(32);
  // Anyone can pay to a script address with any datum: this one is a tag the model does not know.
  const strange = { inline_datum: { bytes: 'd9ffff80', value: null } };
  fake({ '/address_utxos': () => [utxoRow(0, { tx_hash: TX_B, value: 'not read' }), utxoRow(1, strange), utxoRow(2, { inline_datum: { bytes: '05', value: { int: 5 } } })] });
  const ours = await utxosAt(PREVIEW, OPERATOR, TX_A);
  assert.deepEqual(ours.map((u) => [u.ref.index, u.out.datum]), [[2, I(5)]]);
  fake({ '/address_utxos': () => [utxoRow(0, { tx_hash: TX_B, ...strange }), utxoRow(1)] });
  assert.deepEqual((await utxosAt(PREVIEW, OPERATOR)).map((u) => u.ref.index), [1]);
  assert.equal((await awaitUtxo(PREVIEW, OPERATOR, { txId: fromHex(TX_A), index: 1 }, 50)).ref.index, 1);
  // Only the datum may be unreadable: a row that is wrong in another way is an error, not a missing output.
  fake({ '/address_utxos': () => [utxoRow(0, { value: 'ten' })] });
  await assert.rejects(utxosAt(PREVIEW, OPERATOR), /ten/);
});

test('awaitUtxo polls until the output appears', async () => {
  fake({ '/address_utxos': (_b, n) => (n < 3 ? [utxoRow(0)] : [utxoRow(0), utxoRow(4)]) });
  const u = await awaitUtxo(PREVIEW, OPERATOR, { txId: fromHex(TX_A), index: 4 }, 1000);
  assert.equal(u.ref.index, 4);
});

test('awaitUtxo rejects naming the address when the output never appears', async () => {
  fake({ '/address_utxos': () => [utxoRow(0)] });
  await assert.rejects(awaitUtxo(PREVIEW, OPERATOR, { txId: fromHex(TX_A), index: 9 }, 50), (e: Error) => {
    assert.match(e.message, new RegExp(OPERATOR));
    assert.match(e.message, new RegExp(`${TX_A}#9`));
    return true;
  });
});

test('tip reads the preview tip and refuses a mainnet one', async () => {
  const preview = JSON.parse(readFileSync(join(FIXTURES, 'koios-tip-preview.json'), 'utf8'));
  fake({ '/tip': () => preview });
  assert.deepEqual(await tip(PREVIEW), { slot: 130589676, epoch: 1511, height: 4957540 });
  // A mainnet tip of the same moment: mainnet's slot 0 is at 1591566291.
  const mainnet = [{ ...preview[0], abs_slot: 1797245676 - 1591566291, epoch_no: 600 }];
  fake({ '/tip': () => mainnet });
  await assert.rejects(tip(PREVIEW), /not preview/);
});

test('evaluate maps Ogmios budgets to units and an Ogmios failure to ok false', async () => {
  const calls = fake({
    '/ogmios': () => ({
      jsonrpc: '2.0',
      method: 'evaluateTransaction',
      result: [
        { validator: { index: 0, purpose: 'publish' }, budget: { memory: 500, cpu: 64100 } },
        { validator: { index: 1, purpose: 'spend' }, budget: { memory: 15900000, cpu: 9010000000 } },
      ],
    }),
  });
  assert.deepEqual(await evaluate(PREVIEW, '84a0'), {
    ok: true,
    scripts: [
      { purpose: 'publish', index: 0, units: { mem: 500, cpu: 64100 } },
      { purpose: 'spend', index: 1, units: { mem: 15900000, cpu: 9010000000 } },
    ],
  });
  assert.deepEqual(calls[0].body, { jsonrpc: '2.0', method: 'evaluateTransaction', params: { transaction: { cbor: '84a0' } } });

  const failure = {
    code: 3010,
    message: 'Some scripts of the transactions terminated with error(s).',
    data: [{ validator: { index: 0, purpose: 'withdraw' }, error: { code: 3012, message: 'Some of the scripts failed to evaluate to a positive outcome.' } }],
  };
  // Koios answers an Ogmios error with status 400 and the JSON-RPC error as the body.
  fake({ '/ogmios': () => Response.json({ jsonrpc: '2.0', method: 'evaluateTransaction', error: failure }, { status: 400 }) });
  const r = await evaluate(PREVIEW, '84a0');
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /3010/);
  assert.match((r as { error: string }).error, /withdraw/);
});

test('submit posts the raw bytes as application/cbor and returns the hash', async () => {
  const hash = 'ab'.repeat(32);
  const calls = fake({ '/submittx': () => hash });
  assert.equal(await submit(PREVIEW, '84a0f5f6'), hash);
  assert.equal(calls[0].headers['content-type'], 'application/cbor');
  assert.deepEqual(new Uint8Array(calls[0].body as Uint8Array), fromHex('84a0f5f6'));

  fake({ '/submittx': () => new Response('{"error":"BadInputsUTxO"}', { status: 400 }) });
  await assert.rejects(
    submit(PREVIEW, '84a0f5f6'),
    (e: Error) => e instanceof KoiosError && e.path === '/submittx' && e.status === 400 && e.message === 'Koios /submittx answered 400: {"error":"BadInputsUTxO"}',
  );
});

const txCbor = JSON.parse(readFileSync(join(FIXTURES, 'koios-tx-cbor.json'), 'utf8')) as { tx_hash: string }[];

test('txOnChain reads slot, fee, size and the declared redeemer units from the transaction on chain', async () => {
  fake({ '/tx_cbor': (body) => txCbor.filter((t) => body._tx_hashes.includes(t.tx_hash)) });
  // Registration of the always-true credential (f1aa…) and its zero withdrawal (7e2e…), made by hand on 2026-12-14.
  assert.deepEqual(await txOnChain(PREVIEW, 'f1aa4eb4d9d61112c1b1a60645df6ff19447c6782081c8ed1f1de5a5101e8d97'), {
    slot: 130589106,
    fee: 170727n,
    bytes: 348,
    declared: [{ purpose: 'publish', index: 0, units: { mem: 500, cpu: 64100 } }],
  });
  // Koios's tx_info gives this one fee 170287 and tx_size 338.
  assert.deepEqual(await txOnChain(PREVIEW, '7e2e410272fded00866d1ee19e459f6d87ee9cb9acd250c7680f12bc51eec5ee'), {
    slot: 130589163,
    fee: 170287n,
    bytes: 338,
    declared: [{ purpose: 'withdraw', index: 0, units: { mem: 500, cpu: 64100 } }],
  });
  assert.equal(await txOnChain(PREVIEW, '00'.repeat(32)), null);
});

test('awaitTx polls until the transaction is on chain, and rejects naming it after the timeout', async () => {
  const hash = '7e2e410272fded00866d1ee19e459f6d87ee9cb9acd250c7680f12bc51eec5ee';
  fake({ '/tx_cbor': (_b, n) => (n < 3 ? [] : txCbor.filter((t) => t.tx_hash === hash)) });
  assert.equal((await awaitTx(PREVIEW, hash, 1000)).slot, 130589163);
  fake({ '/tx_cbor': () => [] });
  await assert.rejects(awaitTx(PREVIEW, hash, 50), new RegExp(hash));
});

test('isRegistered reads account_info: registered, deregistered, and unknown to the chain', async () => {
  const stake = 'stake_test17qvxuvh64q9zdqgrjt76d42eclk5wgdxtnsun4808cwg0dqxv5r99';
  const row = (status: string) => ({ stake_address: stake, status, delegated_pool: null, deposit: '2000000', rewards_available: '0' });
  const calls = fake({ '/account_info': () => [row('registered')] });
  assert.equal(await isRegistered(PREVIEW, stake), true);
  assert.deepEqual(calls[0].body, { _stake_addresses: [stake] });
  fake({ '/account_info': () => [row('not registered')] });
  assert.equal(await isRegistered(PREVIEW, stake), false);
  // Koios gives no row at all for a credential that has never been registered.
  fake({ '/account_info': () => [] });
  assert.equal(await isRegistered(PREVIEW, stake), false);
  await assert.rejects(isRegistered(PREVIEW, 'stake1uxyz'), /testnet/);
});

test('a Koios error status is an error that names the path', async () => {
  fake({ '/tip': () => new Response('slow down', { status: 429 }) });
  await assert.rejects(tip(PREVIEW), /\/tip.*429/);
});

// The protocol version each network was at on 30 December 2026. The runs recorded on preview, those of
// aiken-lms and plutus-slh-dsa, were made at version 11: that this passes does not say that they work at 12.
for (const [network, since, major] of [[PREVIEW, 130_000_000, 12], [PREPROD, 142_000_000, 11]] as const)
  test(`live: the ${network.name} tip and protocol parameters`, { skip: process.env.PQ_DEMO_OFFLINE === '1' && 'PQ_DEMO_OFFLINE=1' }, async () => {
    const t = await tip(network);
    assert.ok(t.slot > since, `slot ${t.slot}`);
    const params = JSON.parse(readFileSync(await paramsFile(network), 'utf8'));
    assert.equal(params.protocolVersion.major, major);
  });

test('the parameters of each network are its own, fetched once', async (t) => {
  // Each network's own Koios, even where PQ_DEMO_KOIOS is set, as CI has it. No call leaves: the fetch is a fake.
  const set = process.env.PQ_DEMO_KOIOS;
  delete process.env.PQ_DEMO_KOIOS;
  t.after(() => void (set !== undefined && (process.env.PQ_DEMO_KOIOS = set)));
  const asked: string[] = [];
  useFetch(async (input) => {
    asked.push(new URL(String(input)).host);
    return Response.json({ protocolVersion: { major: 11 }, of: asked.at(-1) });
  });
  const of = async (n: typeof PREVIEW): Promise<string> => JSON.parse(readFileSync(await paramsFile(n), 'utf8')).of;
  assert.deepEqual([await of(PREVIEW), await of(PREPROD), await of(PREVIEW)], ['preview.koios.rest', 'preprod.koios.rest', 'preview.koios.rest']);
  assert.equal(asked.length, 2);
});

test('a call that changes nothing is tried again when the connection fails before an answer; a submission is not', async () => {
  let tips = 0;
  let submits = 0;
  useFetch(async (input) => {
    const path = new URL(String(input)).pathname.replace('/api/v1', '');
    if (path === '/tip') {
      tips++;
      if (tips < 3) throw new TypeError('fetch failed');
      return Response.json([{ abs_slot: 7, block_time: 1666656007, epoch_no: 1, block_height: 2 }]);
    }
    submits++;
    throw new TypeError('fetch failed');
  }, { pollMs: 5 });
  assert.equal((await tip(PREVIEW)).slot, 7);
  assert.equal(tips, 3);
  await assert.rejects(submit(PREVIEW, '00'), /fetch failed/);
  assert.equal(submits, 1);
});

test('a call whose connection keeps failing gives the failure after three tries, with a pause between them', async () => {
  const at: number[] = [];
  useFetch(
    async () => {
      at.push(Date.now());
      throw new TypeError('fetch failed');
    },
    { pollMs: 40 },
  );
  await assert.rejects(tip(PREVIEW), /fetch failed/);
  assert.equal(at.length, 3);
  for (let i = 1; i < at.length; i++) assert.ok(at[i] - at[i - 1] >= 35, `pause ${at[i] - at[i - 1]} ms`);
});
