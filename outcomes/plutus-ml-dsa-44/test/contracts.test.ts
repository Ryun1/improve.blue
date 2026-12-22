import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { B, C, I, L, type Data } from '../../lib/src/data.ts';
import { toHex } from '../../lib/src/hex.ts';
import { ENTRY } from '../src/entry.ts';
import { REPO_ROOT } from '../../lib/src/entry.ts';
import { blake2b256 } from '../../lib/src/hash.ts';
import { check, evalCases, wrapperCases, type CaseResult } from '../../lib/src/judge.ts';
import { keygen, sign } from '../src/mldsa.ts';
import { accountMessage, accountRedeemer, scriptContext, type Purpose, type TxIn, type TxModel, type TxOut } from '../../lib/src/ctx.ts';
import type { Built } from '../../lib/src/script.ts';
import { CONTRACTS_DIR, applyToVerifier, buildContracts, buildDir, buildMint, withConstants } from '../../lib/src/compose.ts';
import { entryScripts } from '../src/steps/common.ts';

const VERIFIER_HEX = ENTRY.verifierHex;
const BUILD_DIR = buildDir(ENTRY);

const scratch = mkdtempSync(join(tmpdir(), 'contracts-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const WRAPPER_UPLC = join(REPO_ROOT, 'challenges/plutus-ml-dsa-44/judge/wrapper/wrapper.uplc');
const WRAPPER_HEX = join(REPO_ROOT, 'challenges/plutus-ml-dsa-44/judge/wrapper/wrapper.flat.hex');
const TX_LIMIT = { mem: 16_500_000, cpu: 10_000_000_000 };

const scripts = entryScripts();
const fileOf = (b: Built): string => {
  const path = join(scratch, `${b.name}-${toHex(b.hash)}.flat.hex`);
  writeFileSync(path, b.flatHex);
  return path;
};

/** Evaluates each named context under one script and returns the outcomes by name. */
function run(b: Built, cases: Record<string, Data>): Record<string, CaseResult> {
  const results = evalCases(ENTRY, fileOf(b), Object.entries(cases).map(([id, ctx]) => ({ id, args: [ctx] })));
  return Object.fromEntries(results.map((r) => [r.id, r]));
}
function outcomes(results: Record<string, CaseResult>): Record<string, string> {
  return Object.fromEntries(Object.entries(results).map(([id, r]) => [id, r.outcome]));
}

// ---- step 1: compose and the vault --------------------------------------

test('withConstants puts each constant in its placeholder as hex, and refuses a missing or unused one', () => {
  const file = join(scratch, 'template.uplc');
  writeFileSync(file, '(program 1.1.0 [(lam x x) (con bytestring #{{A}})])');
  assert.equal(withConstants(file, { A: Uint8Array.of(0xab, 0x01) }), '(program 1.1.0 [(lam x x) (con bytestring #ab01)])');
  assert.throws(() => withConstants(file, {}), /A/);
  assert.throws(() => withConstants(file, { A: Uint8Array.of(1), B: Uint8Array.of(2) }), /B/);
});

test('the vault passes check and matches the judge wrapper around the record, case for case', () => {
  const vault = join(BUILD_DIR, 'vault.flat.hex');
  assert.equal(check(ENTRY, vault).ok, true, check(ENTRY, vault).detail);
  const cases = wrapperCases(ENTRY, 1);
  const ours = evalCases(ENTRY, vault, cases);
  const judges = evalCases(ENTRY, VERIFIER_HEX, cases, { wrapperHexFile: WRAPPER_HEX });
  assert.deepEqual(
    ours.map((r) => [r.id, r.outcome, r.units]),
    judges.map((r) => [r.id, r.outcome, r.units]),
  );
  assert.ok(ours.every((r) => r.outcome === 'unit'));
});

test('applyToVerifier throws when the verifier differs from the record by one digit', () => {
  const altered = join(scratch, 'altered.flat.hex');
  const hex = readFileSync(VERIFIER_HEX, 'utf8');
  const i = hex.length - 10;
  writeFileSync(altered, hex.slice(0, i) + (hex[i] === '0' ? '1' : '0') + hex.slice(i + 1));
  assert.throws(() => applyToVerifier(ENTRY, WRAPPER_UPLC, join(scratch, 'out.flat.hex'), altered), /record/);
});

test('every built contract passes check, and the committed build equals a fresh one', () => {
  const fresh = join(scratch, 'fresh');
  buildContracts(ENTRY, fresh, { alwaysTrue: true });
  for (const name of ['vault', 'account-verify', 'account-spend', 'always-true']) {
    const file = join(BUILD_DIR, `${name}.flat.hex`);
    assert.equal(check(ENTRY, file).ok, true, `${name}: ${check(ENTRY, file).detail}`);
    assert.equal(readFileSync(join(fresh, `${name}.flat.hex`), 'utf8'), readFileSync(file, 'utf8'), name);
  }
  assert.equal(readFileSync(join(fresh, 'scripts.json'), 'utf8'), readFileSync(join(BUILD_DIR, 'scripts.json'), 'utf8'));
  const listed = JSON.parse(readFileSync(join(BUILD_DIR, 'scripts.json'), 'utf8'));
  assert.deepEqual(
    listed,
    [scripts.vault, scripts.accountVerify, scripts.accountSpend, scripts.alwaysTrue].map((b) => ({
      name: b.name,
      hash: toHex(b.hash),
      bytes: b.bytes,
    })),
  );
  assert.equal(scripts.alwaysTrue.flatHex, '0101002499');
  assert.ok(readFileSync(join(CONTRACTS_DIR, 'account-spend.uplc'), 'utf8').includes('#{{VERIFY_HASH}}'));
});

// ---- step 2: the account ------------------------------------------------

const filled = (n: number, x: number): Uint8Array => new Uint8Array(n).fill(x);
const owner = keygen(filled(32, 1));
const stranger = keygen(filled(32, 2));
const ownerHash = blake2b256(owner.pk);
const strangerHash = blake2b256(stranger.pk);
const AV = scripts.accountVerify.hash;
const AS = scripts.accountSpend.hash;
const avCred = { kind: 'script' as const, hash: AV };
const rewardPurpose: Purpose = { kind: 'reward', cred: avCred };
const mint = buildMint(ownerHash, ENTRY);
const TOKEN = new TextEncoder().encode('pq');

const accountInput = (index: number, datum: Data | undefined): TxIn => ({
  ref: { txId: filled(32, 0x30 + index), index },
  resolved: { address: { payment: { kind: 'script', hash: AS } }, value: { lovelace: 5_000_000n + BigInt(index), assets: [] }, datum },
});
const keyAddress = (x: number) => ({ payment: { kind: 'key' as const, hash: filled(28, x) } });

type Shape = {
  datums?: (Data | undefined)[];
  withMint?: boolean;
  /** The rewarding redeemer is left out (and so is the withdrawal), or given for another script. */
  reward?: 'own' | 'none' | 'other';
};

/** The account transaction, signed by the owner over accountMessage. */
function accountTx(shape: Shape = {}): TxModel {
  const datums = shape.datums ?? [B(ownerHash), B(ownerHash), B(ownerHash)];
  const inputs = datums.map((d, i) => accountInput(i, d));
  const outputs: TxOut[] = [
    { address: keyAddress(7), value: { lovelace: 9_000_000n, assets: shape.withMint ? [{ policy: mint.hash, name: TOKEN, qty: 1n }] : [] } },
    { address: { payment: { kind: 'script', hash: AS } }, value: { lovelace: 7_000_000n, assets: [] }, datum: B(ownerHash) },
  ];
  const rewardCred = shape.reward === 'other' ? { kind: 'script' as const, hash: filled(28, 0xee) } : avCred;
  const tx: TxModel = {
    inputs: [...inputs, { ref: { txId: filled(32, 0x50), index: 3 }, resolved: { address: keyAddress(9), value: { lovelace: 4_000_000n, assets: [] } } }],
    refInputs: [],
    outputs,
    fee: 600_000n,
    mint: shape.withMint ? [{ policy: mint.hash, name: TOKEN, qty: 1n }] : [],
    certs: [],
    withdrawals: shape.reward === 'none' ? [] : [{ cred: rewardCred, amount: 0n }],
    signatories: [],
    redeemers: inputs.map((i) => ({ purpose: { kind: 'spend' as const, ref: i.ref }, data: I(0) })),
    txId: filled(32, 0),
  };
  if (shape.withMint) tx.redeemers.push({ purpose: { kind: 'mint', policy: mint.hash }, data: I(0) });
  if (shape.reward !== 'none') {
    const sig = sign(owner.sk, accountMessage(tx), filled(32, 0));
    tx.redeemers.push({ purpose: { kind: 'reward', cred: rewardCred }, data: accountRedeemer(owner.pk, sig) });
  }
  return tx;
}

/** The context's three fields with scriptInfo replaced. */
function withScriptInfo(ctx: Data, scriptInfo: Data): Data {
  assert.ok('constr' in ctx);
  return C(0, ctx.fields[0], ctx.fields[1], scriptInfo);
}
function withRedeemer(ctx: Data, redeemer: Data): Data {
  assert.ok('constr' in ctx);
  return C(0, ctx.fields[0], redeemer, ctx.fields[2]);
}
const spendOf = (tx: TxModel, i: number): Purpose => ({ kind: 'spend', ref: tx.inputs[i].ref });

test('account-verify accepts the owner signature for a withdrawal and refuses everything else', () => {
  const tx = accountTx();
  const ok = scriptContext(tx, rewardPurpose);
  const [pkD, sigD] = 'constr' in ok && 'list' in ok.fields[1] ? ok.fields[1].list : assert.fail('redeemer');
  const sig = 'bytes' in sigD ? sigD.bytes : assert.fail('sig');
  const flipped = Uint8Array.from(sig);
  flipped[100] ^= 1;
  const strangerSig = sign(stranger.sk, accountMessage(tx), filled(32, 0));
  const lovelaceChanged = structuredClone(tx);
  lovelaceChanged.outputs[0].value.lovelace += 1n;
  const feeChanged = structuredClone(tx);
  feeChanged.fee += 1n;
  const spendInfo = C(1, C(0, B(tx.inputs[0].ref.txId), I(0)), C(0, B(ownerHash)));
  const results = run(scripts.accountVerify, {
    ok,
    bitFlipped: withRedeemer(ok, L(pkD, B(flipped))),
    strangerSignature: withRedeemer(ok, L(pkD, B(strangerSig))),
    outputLovelaceChanged: scriptContext(lovelaceChanged, rewardPurpose),
    feeChanged: scriptContext(feeChanged, rewardPurpose),
    threeItems: withRedeemer(ok, L(pkD, sigD, I(0))),
    signatureAlone: withRedeemer(ok, sigD),
    spendPurpose: withScriptInfo(ok, spendInfo),
    mintPurpose: withScriptInfo(ok, C(0, B(mint.hash))),
    tag4Purpose: withScriptInfo(ok, C(4, C(1, B(AV)))),
  });
  assert.deepEqual(outcomes(results), {
    ok: 'unit',
    bitFlipped: 'error',
    strangerSignature: 'error',
    outputLovelaceChanged: 'error',
    feeChanged: 'error',
    threeItems: 'error',
    signatureAlone: 'error',
    spendPurpose: 'error',
    mintPurpose: 'error',
    tag4Purpose: 'error',
  });
});

test('account-verify accepts a stake registration certificate and refuses other certificates', () => {
  const tx: TxModel = {
    ...accountTx({ reward: 'none' }),
    certs: [{ kind: 'regStake', cred: avCred, deposit: 2_000_000n }],
    redeemers: [{ purpose: { kind: 'cert', index: 0 }, data: I(0) }],
  };
  const ok = scriptContext(tx, { kind: 'cert', index: 0 });
  const certInfo = (tag: number): Data => C(3, I(0), C(tag, C(1, B(AV)), C(0, I(2_000_000))));
  assert.deepEqual(outcomes(run(scripts.accountVerify, { tag0: ok, tag1: withScriptInfo(ok, certInfo(1)), tag2: withScriptInfo(ok, certInfo(2)) })), {
    tag0: 'unit',
    tag1: 'error',
    tag2: 'error',
  });
});

test('account-spend accepts each input of the owner, and only with the owner key in the withdrawal', () => {
  const tx = accountTx();
  const ok = scriptContext(tx, spendOf(tx, 0));
  const noReward = accountTx({ reward: 'none' });
  const otherScript = accountTx({ reward: 'other' });
  const strangerDatum = accountTx({ datums: [B(strangerHash), B(ownerHash), B(ownerHash)] });
  const intDatum = accountTx({ datums: [I(1), B(ownerHash), B(ownerHash)] });
  const noDatum = accountTx({ datums: [undefined, B(ownerHash), B(ownerHash)] });
  const results = run(scripts.accountSpend, {
    input0: ok,
    input1: scriptContext(tx, spendOf(tx, 1)),
    input2: scriptContext(tx, spendOf(tx, 2)),
    noRewardingRedeemer: scriptContext(noReward, spendOf(noReward, 0)),
    rewardingAnotherScript: scriptContext(otherScript, spendOf(otherScript, 0)),
    strangerDatum: scriptContext(strangerDatum, spendOf(strangerDatum, 0)),
    intDatum: scriptContext(intDatum, spendOf(intDatum, 0)),
    noDatum: scriptContext(noDatum, spendOf(noDatum, 0)),
    mintPurpose: withScriptInfo(ok, C(0, B(AS))),
  });
  assert.deepEqual(outcomes(results), {
    input0: 'unit',
    input1: 'unit',
    input2: 'unit',
    noRewardingRedeemer: 'error',
    rewardingAnotherScript: 'error',
    strangerDatum: 'error',
    intDatum: 'error',
    noDatum: 'error',
    mintPurpose: 'error',
  });
});

test('pq-mint mints for its key alongside the withdrawal, and not for another key or without the withdrawal', () => {
  const tx = accountTx({ withMint: true });
  const noReward = accountTx({ withMint: true, reward: 'none' });
  const mintPurpose: Purpose = { kind: 'mint', policy: mint.hash };
  assert.equal(mint.name, 'pq-mint');
  assert.equal(check(ENTRY, fileOf(mint)).ok, true, check(ENTRY, fileOf(mint)).detail);
  assert.throws(() => buildMint(filled(28, 1), ENTRY), /32/);
  const ok = scriptContext(tx, mintPurpose);
  assert.deepEqual(outcomes(run(mint, { ok, noRewardingRedeemer: scriptContext(noReward, mintPurpose) })), { ok: 'unit', noRewardingRedeemer: 'error' });
  assert.deepEqual(outcomes(run(buildMint(strangerHash, ENTRY), { otherKey: ok })), { otherKey: 'error' });
});

test('budget: account-verify, three account-spend and pq-mint fit one transaction', () => {
  const tx = accountTx({ withMint: true });
  const verify = run(scripts.accountVerify, { reward: scriptContext(tx, rewardPurpose) }).reward;
  const spends = run(scripts.accountSpend, { s0: scriptContext(tx, spendOf(tx, 0)), s1: scriptContext(tx, spendOf(tx, 1)), s2: scriptContext(tx, spendOf(tx, 2)) });
  const minted = run(mint, { mint: scriptContext(tx, { kind: 'mint', policy: mint.hash }) }).mint;
  const all = [verify, ...Object.values(spends), minted];
  assert.ok(all.every((r) => r.outcome === 'unit'), JSON.stringify(all.map((r) => r.outcome)));
  const sum = all.reduce((s, r) => ({ mem: s.mem + r.units.mem, cpu: s.cpu + r.units.cpu }), { mem: 0, cpu: 0 });
  const show = (r: CaseResult) => `${r.units.mem} mem, ${r.units.cpu} steps`;
  console.log(
    [
      `account-verify ${show(verify)}`,
      ...Object.entries(spends).map(([id, r]) => `account-spend ${id} ${show(r)}`),
      `pq-mint ${show(minted)}`,
      `sum ${sum.mem} mem, ${sum.cpu} steps; left ${TX_LIMIT.mem - sum.mem} mem, ${TX_LIMIT.cpu - sum.cpu} steps`,
    ].join('\n'),
  );
  assert.ok(sum.mem <= TX_LIMIT.mem, `memory ${sum.mem} > ${TX_LIMIT.mem}`);
  assert.ok(sum.cpu <= TX_LIMIT.cpu, `steps ${sum.cpu} > ${TX_LIMIT.cpu}`);
});
