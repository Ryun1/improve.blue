import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { B, C, I, L, M, dataEquals, type Data } from '../src/data.ts';
import { toHex } from '../src/hex.ts';
import { evalCases, importUplc, wrapperCases } from '../src/judge.ts';
import { verify } from '../../plutus-ml-dsa-44/src/mldsa.ts';
import { ENTRY } from './entry.ts';
import {
  accountMessage,
  accountRedeemer,
  outRefData,
  rewardingPurposeData,
  scriptContext,
  txInfoFields,
  txOutData,
  vaultMessage,
  type Credential,
  type OutRef,
  type TxIn,
  type TxModel,
  type TxOut,
} from '../src/ctx.ts';

const scratch = mkdtempSync(join(tmpdir(), 'ctx-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const filled = (n: number, x: number): Uint8Array => new Uint8Array(n).fill(x);
const ascii = (s: string): Uint8Array => new TextEncoder().encode(s);

// ---- (a) the judge's mock contexts ------------------------------------

/** The fields of a Data constructor, checking its tag. */
function fieldsOf(d: Data, tag: number): Data[] {
  assert.ok('constr' in d && d.constr === tag, `expected Constr ${tag}`);
  return d.fields;
}
const bytesOf = (d: Data): Uint8Array => ('bytes' in d ? d.bytes : assert.fail('expected bytes'));
const intOf = (d: Data): bigint => ('int' in d ? d.int : assert.fail('expected an integer'));
const listOf = (d: Data): Data[] => ('list' in d ? d.list : assert.fail('expected a list'));

function parseOutRef(d: Data): OutRef {
  const [txId, index] = fieldsOf(d, 0);
  return { txId: bytesOf(txId), index: Number(intOf(index)) };
}

function parseCredential(d: Data): Credential {
  assert.ok('constr' in d);
  return { kind: d.constr === 0 ? 'key' : 'script', hash: bytesOf(fieldsOf(d, d.constr)[0]) };
}

/** The outputs of the mock contexts: no stake part, ada only, no datum, no reference script. */
function parseSimpleTxOut(d: Data): TxOut {
  const [address, value, datum, refScript] = fieldsOf(d, 0);
  const [payment, stake] = fieldsOf(address, 0);
  fieldsOf(stake, 1);
  assert.ok('map' in value && value.map.length === 1);
  const [[adaPolicy, adaTokens]] = value.map;
  assert.equal(bytesOf(adaPolicy).length, 0);
  assert.ok('map' in adaTokens);
  fieldsOf(datum, 0);
  fieldsOf(refScript, 1);
  return { address: { payment: parseCredential(payment) }, value: { lovelace: intOf(adaTokens.map[0][1]), assets: [] } };
}

test('(a) the vault message recomputed from each mock context of seed 1 verifies under its datum key', () => {
  const cases = wrapperCases(ENTRY, 1);
  assert.equal(cases.length, 4);
  for (const { id, args } of cases) {
    const [txInfo, redeemer, scriptInfo] = fieldsOf(args[0], 0);
    const [ownRefData, maybeDatum] = fieldsOf(scriptInfo, 1);
    const pk = bytesOf(fieldsOf(maybeDatum, 0)[0]);
    const sig = bytesOf(redeemer);
    const outputsData = listOf(fieldsOf(txInfo, 0)[2]);

    const ownRef = parseOutRef(ownRefData);
    const outputs = outputsData.map(parseSimpleTxOut);
    assert.ok(dataEquals(outRefData(ownRef), ownRefData), `${id}: ownRef`);
    outputs.forEach((o, i) => assert.ok(dataEquals(txOutData(o), outputsData[i]), `${id}: output ${i}`));
    assert.equal(verify(pk, vaultMessage(ownRef, outputs), sig), true, `${id}: signature`);
  }
});

// ---- (b) a hand-built transaction -------------------------------------

const vault: Credential = { kind: 'script', hash: filled(28, 0xa1) };
const account: Credential = { kind: 'script', hash: filled(28, 0xa2) };
const wallet: Credential = { kind: 'key', hash: filled(28, 0x0c) };
const walletStake: Credential = { kind: 'key', hash: filled(28, 0x5c) };
const policy = filled(28, 0xb0);
const datum = B(filled(40, 0xd0));
const spendRedeemer = B(filled(50, 0x51));
const scriptRef: OutRef = { txId: filled(32, 0x22), index: 1 };
const keyRef: OutRef = { txId: filled(32, 0x11), index: 3 };
const VALID_TO = 1_765_000_000_000;

const scriptInput: TxIn = {
  ref: scriptRef,
  resolved: { address: { payment: vault }, value: { lovelace: 10_000_000n, assets: [] }, datum },
};
const keyInput: TxIn = {
  ref: keyRef,
  resolved: { address: { payment: wallet, stake: walletStake }, value: { lovelace: 20_000_000n, assets: [] } },
};

function handBuilt(): TxModel {
  return {
    inputs: [scriptInput, keyInput],
    refInputs: [],
    outputs: [
      {
        address: { payment: wallet, stake: walletStake },
        value: { lovelace: 2_000_000n, assets: [{ policy, name: ascii('tok'), qty: 1n }] },
      },
      { address: { payment: wallet }, value: { lovelace: 27_500_000n, assets: [] } },
    ],
    fee: 500_000n,
    mint: [{ policy, name: ascii('tok'), qty: 1n }],
    certs: [],
    withdrawals: [{ cred: account, amount: 0n }],
    validToMs: VALID_TO,
    signatories: [wallet.hash],
    redeemers: [
      { purpose: { kind: 'reward', cred: account }, data: I(0) },
      { purpose: { kind: 'mint', policy }, data: I(7) },
      { purpose: { kind: 'spend', ref: scriptRef }, data: spendRedeemer },
    ],
    txId: filled(32, 0xee),
  };
}

const NOTHING = C(1);
const just = (d: Data): Data => C(0, d);
const ada = (n: bigint): [Data, Data] => [B(new Uint8Array()), M([B(new Uint8Array()), I(n)])];

test('(b) txInfoFields has the 16 Plutus V3 TxInfo fields, encoded as plutus-ledger-api V3 does', () => {
  const fields = txInfoFields(handBuilt());
  assert.equal(fields.length, 16);
  const keyAddress = C(0, C(0, B(wallet.hash)), just(C(0, C(0, B(walletStake.hash)))));
  const expected: Data[] = [
    // inputs, sorted: the key input's txId (0x11…) sorts before the script input's (0x22…)
    L(
      C(0, C(0, B(keyRef.txId), I(3)), C(0, keyAddress, M(ada(20_000_000n)), C(0), NOTHING)),
      C(0, C(0, B(scriptRef.txId), I(1)), C(0, C(0, C(1, B(vault.hash)), NOTHING), M(ada(10_000_000n)), C(2, datum), NOTHING)),
    ),
    L(),
    L(
      C(0, keyAddress, M(ada(2_000_000n), [B(policy), M([B(ascii('tok')), I(1)])]), C(0), NOTHING),
      C(0, C(0, C(0, B(wallet.hash)), NOTHING), M(ada(27_500_000n)), C(0), NOTHING),
    ),
    I(500_000),
    M([B(policy), M([B(ascii('tok')), I(1)])]),
    L(),
    M([C(1, B(account.hash)), I(0)]),
    // validity: from -infinity (closed) to VALID_TO (open)
    C(0, C(0, C(0), C(1)), C(0, C(1, I(VALID_TO)), C(0))),
    L(B(wallet.hash)),
    // redeemers ordered spend, mint, cert, reward
    M([C(1, C(0, B(scriptRef.txId), I(1))), spendRedeemer], [C(0, B(policy)), I(7)], [C(2, C(1, B(account.hash))), I(0)]),
    M(),
    B(filled(32, 0xee)),
    M(),
    L(),
    NOTHING,
    NOTHING,
  ];
  fields.forEach((f, i) => assert.ok(dataEquals(f, expected[i]), `field ${i}`));
});

/** headList (tailList^n (the fields of x)): field n of a constructor. */
function field(x: string, n: number): string {
  let fields = `[(force (force (builtin sndPair))) [(builtin unConstrData) ${x}]]`;
  for (let i = 0; i < n; i++) fields = `[(force (builtin tailList)) ${fields}]`;
  return `[(force (builtin headList)) ${fields}]`;
}

/** A program λctx. λwant. equalsData (pick ctx) want, encoded by the judge. */
function probe(name: string, pick: (ctx: string) => string): string {
  const uplc = join(scratch, `${name}.uplc`);
  const hex = join(scratch, `${name}.hex`);
  writeFileSync(uplc, `(program 1.1.0 (lam ctx (lam want [(builtin equalsData) ${pick('ctx')} want])))`);
  importUplc(ENTRY, uplc, hex);
  return hex;
}

test('(b) a UPLC probe reads the fee, the scriptInfo tag, the datum and the redeemer from the spend context', () => {
  const ctx = scriptContext(handBuilt(), { kind: 'spend', ref: scriptRef });
  const picks: Record<string, [(ctx: string) => string, Data, Data]> = {
    fee: [(c) => field(field(c, 0), 3), I(500_000), I(500_001)],
    scriptInfoTag: [(c) => `[(builtin iData) [(force (force (builtin fstPair))) [(builtin unConstrData) ${field(c, 2)}]]]`, I(1), I(0)],
    datum: [(c) => field(field(field(c, 2), 1), 0), datum, B(filled(40, 0xd1))],
    redeemer: [(c) => field(c, 1), spendRedeemer, I(0)],
  };
  for (const [name, [pick, want, wrong]] of Object.entries(picks)) {
    const results = evalCases(ENTRY, probe(name, pick), [
      { id: 'right', args: [ctx, want] },
      { id: 'wrong', args: [ctx, wrong] },
    ]);
    assert.deepEqual(results.map((r) => r.outcome), ['true', 'false'], name);
  }
});

test('(b) scriptContext gives each purpose its own redeemer and scriptInfo', () => {
  const tx = handBuilt();
  const spend = scriptContext(tx, { kind: 'spend', ref: scriptRef });
  assert.ok(dataEquals(spend, C(0, C(0, ...txInfoFields(tx)), spendRedeemer, C(1, outRefData(scriptRef), just(datum)))));
  const mint = scriptContext(tx, { kind: 'mint', policy });
  assert.ok(dataEquals(mint, C(0, C(0, ...txInfoFields(tx)), I(7), C(0, B(policy)))));
  const reward = scriptContext(tx, { kind: 'reward', cred: account });
  assert.ok(dataEquals(reward, C(0, C(0, ...txInfoFields(tx)), I(0), rewardingPurposeData(account.hash))));
  assert.throws(() => scriptContext(tx, { kind: 'mint', policy: filled(28, 0xb1) }), /no redeemer/);
});

test('rewardingPurposeData and accountRedeemer have the V3 shapes', () => {
  assert.ok(dataEquals(rewardingPurposeData(account.hash), C(2, C(1, B(account.hash)))));
  assert.ok(dataEquals(accountRedeemer(filled(3, 1), filled(4, 2)), L(B(filled(3, 1)), B(filled(4, 2)))));
});

test('a registration certificate and its cert purpose', () => {
  const tx = handBuilt();
  tx.certs = [{ kind: 'regStake', cred: account }, { kind: 'regStake', cred: vault, deposit: 2_000_000n }];
  tx.redeemers.push({ purpose: { kind: 'cert', index: 1 }, data: I(9) });
  const fields = txInfoFields(tx);
  assert.ok(dataEquals(fields[5], L(C(0, C(1, B(account.hash)), NOTHING), C(0, C(1, B(vault.hash)), just(I(2_000_000))))));
  const keys = 'map' in fields[9] ? fields[9].map.map(([k]) => ('constr' in k ? k.constr : -1)) : [];
  assert.deepEqual(keys, [1, 0, 3, 2]);
  const cert = scriptContext(tx, { kind: 'cert', index: 1 });
  assert.ok(dataEquals(cert, C(0, C(0, ...fields), I(9), C(3, I(1), C(0, C(1, B(vault.hash)), just(I(2_000_000)))))));
});

test('the validity range for each combination of bounds', () => {
  const range = (from?: number, to?: number): Data => txInfoFields({ ...handBuilt(), validFromMs: from, validToMs: to })[7];
  const lower = (b: Data, closed: boolean): Data => C(0, b, C(closed ? 1 : 0));
  assert.ok(dataEquals(range(), C(0, lower(C(0), true), lower(C(2), true))));
  assert.ok(dataEquals(range(1000), C(0, lower(C(1, I(1000)), true), lower(C(2), true))));
  assert.ok(dataEquals(range(undefined, 2000), C(0, lower(C(0), true), lower(C(1, I(2000)), false))));
  assert.ok(dataEquals(range(1000, 2000), C(0, lower(C(1, I(1000)), true), lower(C(1, I(2000)), false))));
});

// ---- (c) what the account message covers ------------------------------

test('(c) accountMessage covers fee, outputs, inputs, mint and validity, not redeemers or txId', () => {
  const base = toHex(accountMessage(handBuilt()));
  const changed = (edit: (tx: TxModel) => void): boolean => {
    const tx = handBuilt();
    edit(tx);
    return toHex(accountMessage(tx)) !== base;
  };
  assert.equal(changed(() => {}), false);
  assert.equal(changed((tx) => (tx.fee += 1n)), true, 'fee');
  assert.equal(changed((tx) => (tx.outputs[1] = { ...tx.outputs[1], value: { lovelace: 27_500_001n, assets: [] } })), true, 'output lovelace');
  assert.equal(changed((tx) => (tx.inputs[1] = { ...keyInput, ref: { ...keyRef, index: 4 } })), true, 'input index');
  assert.equal(changed((tx) => (tx.mint = [{ policy, name: ascii('tok'), qty: 2n }])), true, 'mint quantity');
  assert.equal(changed((tx) => (tx.validToMs = VALID_TO + 1000)), true, 'validToMs');
  assert.equal(changed((tx) => (tx.redeemers[2] = { ...tx.redeemers[2], data: I(1) })), false, 'redeemer data');
  assert.equal(changed((tx) => (tx.txId = filled(32, 0xef))), false, 'txId');
});

// ---- (d) ordering -------------------------------------------------------

test('(d) inputs and reference inputs given unsorted come out sorted by (txId, index)', () => {
  const at = (txId: Uint8Array, index: number): TxIn => ({ ref: { txId, index }, resolved: keyInput.resolved });
  const unsorted = [at(filled(32, 0x30), 10), at(filled(32, 0x10), 0), at(filled(32, 0x30), 2), at(filled(32, 0x20), 0)];
  const order = (d: Data): string[] => listOf(d).map((i) => {
    const ref = parseOutRef(fieldsOf(i, 0)[0]);
    return `${toHex(ref.txId).slice(0, 2)}#${ref.index}`;
  });
  const fields = txInfoFields({ ...handBuilt(), inputs: [...unsorted, scriptInput], refInputs: unsorted, redeemers: [] });
  assert.deepEqual(order(fields[0]), ['10#0', '20#0', '22#1', '30#2', '30#10']);
  assert.deepEqual(order(fields[1]), ['10#0', '20#0', '30#2', '30#10']);
});

test('(d) policies and token names ascend bytewise; withdrawals put script credentials first', () => {
  const p1 = filled(28, 0x01);
  const p2 = filled(28, 0x02);
  const tx: TxModel = {
    ...handBuilt(),
    mint: [
      { policy: p2, name: ascii('b'), qty: 1n },
      { policy: p1, name: ascii('zz'), qty: -1n },
      { policy: p2, name: ascii('a'), qty: 5n },
      { policy: p1, name: ascii('z'), qty: 3n },
    ],
    withdrawals: [{ cred: wallet, amount: 1n }, { cred: account, amount: 2n }, { cred: vault, amount: 3n }],
    redeemers: [],
  };
  const fields = txInfoFields(tx);
  assert.ok(dataEquals(fields[4], M(
    [B(p1), M([B(ascii('z')), I(3)], [B(ascii('zz')), I(-1)])],
    [B(p2), M([B(ascii('a')), I(5)], [B(ascii('b')), I(1)])],
  )));
  assert.ok(dataEquals(fields[6], M([C(1, B(vault.hash)), I(3)], [C(1, B(account.hash)), I(2)], [C(0, B(wallet.hash)), I(1)])));
});
