// What this entry's steps share beyond the library's steps/common.ts: the
// LMS signer and the vault in the environment, the results header, the
// locks, and the settling of a vault spend fee first.
//
// A vault spend's signed message covers its outputs, and its fee comes out
// of the lock, so the fee is fixed before the one signature is made:
//   1. the units every spend declares come from results/headroom.json
//      (the study's maximum plus its margin), not from the transaction;
//   2. a draft with a placeholder signature of the right length (and the
//      longest counter datum) gives the size, and minFee with those units
//      gives the fee;
//   3. the outputs follow from the fee and the leaf; the signer signs them
//      once (a re-run with the same outputs gets the same signature back);
//   4. the transaction is built and evaluated locally: it must succeed
//      within the declared units, its minimum fee must not exceed the fee,
//      and Ogmios must give exactly the local units;
//   5. only then, and only with --submit, is it signed with the operator's
//      key, recorded as pending with its leaf, submitted and awaited.
// Nothing here re-signs with another fee: a spend whose local units exceed
// the declared ones stops, and its leaf stays used.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Address, TxOut } from '../../../lib/src/ctx.ts';
import { entry } from '../../../lib/src/entry.ts';
import { toHex } from '../../../lib/src/hex.ts';
import type { Units } from '../../../lib/src/judge.ts';
import type { Utxo } from '../../../lib/src/koios.ts';
import { clearPending, confirm, explorerLink, load, recordPending, recordRefusal, setHeader, type JudgeVault, type Refusal, type StepRecord } from '../../../lib/src/results.ts';
import type { Built } from '../../../lib/src/script.ts';
import { KEY_WITNESS_BYTES, MAX_TX_BYTES, type ScriptRun } from '../../../lib/src/settle.ts';
import {
  Stop,
  begin as beginStep,
  findRef,
  isRefused,
  refText,
  refuse,
  requireCollateral,
  scriptEntry,
  type Env as BaseEnv,
} from '../../../lib/src/steps/common.ts';
import type { Plan } from '../../../lib/src/tx.ts';
import { addressFromBech32, scriptAddress } from '../../../lib/src/wallet.ts';
import type { Signer } from '../signer.ts';
import { DRAFT_FEE, PLACEHOLDER_LEAF, PLACEHOLDER_SIG, readLockDatum, spendMessage, spendPlan, type Shape } from '../vault.ts';
import '../entry.ts';

export * from '../../../lib/src/steps/common.ts';

export type Env = BaseEnv & {
  pq: { pk: Uint8Array; keyHash: Uint8Array };
  signer: Signer;
  scripts: { vault: Built };
  /** The units every vault spend declares, from results/headroom.json. */
  declared: { units: Units; marginBips: number; from: string };
  minFee(plan: Plan): Promise<bigint>;
  judgeVault(): JudgeVault;
};

/** The units every vault spend declares: results/headroom.json's bound (the study's maximum plus its margin). */
export function declaredFromHeadroom(file: string = join(entry().root, 'results/headroom.json')): Env['declared'] {
  const h = JSON.parse(readFileSync(file, 'utf8'));
  const units: Units = h.declared;
  if (!Number.isInteger(units?.mem) || !Number.isInteger(units?.cpu)) throw new Error(`${file} has no declared units`);
  return { units, marginBips: h.marginBips, from: `results/headroom.json: the maximum of ${h.n} spends plus ${h.marginBips} bips` };
}

/** A results record of a vault spend: the library's, with the leaf it used, the message that leaf signed, and the minimum fee. */
export type LeafRecord = StepRecord & { leaf: number; message: string; minFee: string };
/** A refusal with the leaf of the signature it presented. */
export type LeafRefusal = Refusal & { leaf: number };

/** The leaves the results file records, in steps (any status) and refusals. */
export function recordedLeaves(): number[] {
  const r = load();
  const of = (x: object): number[] => ('leaf' in x && typeof x.leaf === 'number' ? [x.leaf] : []);
  return [...r.steps.flatMap(of), ...r.refusals.flatMap(of)];
}

/** The library's begin, with this entry's header written when submitting. */
export const begin = (env: Env, step: string): Promise<{ validToSlot: number }> => beginStep(env, step, refreshHeader);

/** Writes the results file's header: operator, LMS public key, the vault with its reference output, the judge's vault numbers. */
export async function refreshHeader(env: Env): Promise<void> {
  const utxos = await env.chain.utxosAt(env.operator);
  setHeader({
    operator: env.operator,
    key: { pk: toHex(env.pq.pk), keyHash: toHex(env.pq.keyHash) },
    scripts: [scriptEntry(utxos, env.scripts.vault)],
    judgeVault: load().judgeVault ?? env.judgeVault(),
  });
}

/** What a vault spend needs from the operator: the collateral and the vault's reference script. */
export type VaultCtx = { address: string; operator: Address; collateral: Utxo; ref: Utxo };

export async function vaultCtx(env: Env, step: string): Promise<VaultCtx> {
  const utxos = await env.chain.utxosAt(env.operator);
  const collateral = requireCollateral(utxos);
  const ref = findRef(utxos, env.scripts.vault);
  if (ref === undefined) throw new Stop(`${step}: the vault reference script is not on chain: run \`node demo.ts publish --submit\` first`, 1);
  return { address: scriptAddress(env.scripts.vault.hash), operator: addressFromBech32(env.operator), collateral, ref };
}

/** The lock output 0 of a confirmed step's transaction, unspent at the vault, with this key and its counter. */
export async function lockOf(env: Env, ctx: VaultCtx, step: string): Promise<{ utxo: Utxo; counter: number }> {
  const rec = load().steps.find((s) => s.step === step && s.status === 'confirmed');
  if (rec === undefined) throw new Stop(`${step} is not confirmed: run it with --submit first`, 1);
  const utxo = (await env.chain.utxosAt(ctx.address)).find((u) => toHex(u.ref.txId) === rec.txHash && u.ref.index === 0);
  if (utxo === undefined) throw new Stop(`the lock made by ${step} (${rec.txHash}#0) is not unspent at ${ctx.address}; if it was spent a moment ago, run again`, 1);
  const d = readLockDatum(utxo.out.datum);
  if (d === undefined || toHex(d.pk) !== toHex(env.pq.pk)) throw new Error(`${refText(utxo)} does not carry this key's lock datum`);
  return { utxo, counter: Number(d.next) };
}

/** Step 2: the fee of a spend of `lock` with this shape, from a draft with a placeholder signature and the longest datum, at the declared units. */
export async function feeFor(env: Env, ctx: VaultCtx, lock: Utxo, shape: Shape, validToSlot: number): Promise<bigint> {
  const draft = spendPlan({
    lock,
    vault: env.scripts.vault,
    ref: ctx.ref,
    collateral: ctx.collateral,
    outputs: shape(PLACEHOLDER_LEAF, DRAFT_FEE),
    sig: PLACEHOLDER_SIG,
    fee: DRAFT_FEE,
    units: env.declared.units,
    validToSlot,
  });
  return env.minFee(draft);
}

/** A spend signed once: its leaf, the message the leaf is bound to, the outputs and the signature. */
export type Signed = { q: number; msg: Uint8Array; outputs: TxOut[]; sig: Uint8Array };

/** Step 3: the outputs for the fee, signed at a leaf from `from` on (see Signer.signFor). */
export function signSpend(env: Env, lock: Utxo, shape: Shape, fee: bigint, from: number): Signed {
  const r = env.signer.signFor((q) => spendMessage(lock, shape(q, fee)), { from });
  const outputs = shape(r.q, fee);
  if (toHex(spendMessage(lock, outputs)) !== toHex(r.msg)) throw new Error('the outputs do not give the message the leaf was bound to');
  return { q: r.q, msg: r.msg, outputs, sig: r.sig };
}

/** The plan of a signed spend (or of another signature over other outputs, for a refusal). */
export const planOf = (env: Env, ctx: VaultCtx, lock: Utxo, outputs: TxOut[], sig: Uint8Array, fee: bigint, validToSlot: number): Plan =>
  spendPlan({ lock, vault: env.scripts.vault, ref: ctx.ref, collateral: ctx.collateral, outputs, sig, fee, units: env.declared.units, validToSlot });

export type SettledSpend = { plan: Plan; cborHex: string; txId: string; bytes: number; fee: bigint; minFee: bigint; scripts: ScriptRun[]; leaf: number; message: string };

const fmt = (u: Units): string => `mem ${u.mem.toLocaleString('en')}, cpu ${u.cpu.toLocaleString('en')}`;

/** Step 4: the signed spend built and evaluated, locally and by Ogmios. Throws if anything is off; signs nothing with the operator's key. */
export async function checkSpend(env: Env, step: string, plan: Plan, signed: Signed): Promise<SettledSpend> {
  const declared = env.declared.units;
  const built = await env.build(plan);
  const runs = env.localUnits(plan, built.txId);
  if (runs.length !== 1 || runs[0].outcome !== 'unit')
    throw new Error(`${step}: the local evaluation does not succeed: ${runs.map((r) => `${r.name} (${r.purpose}) gives ${r.outcome} with ${fmt(r.units)}`).join('; ')}`);
  const local = runs[0].units;
  if (local.mem > declared.mem || local.cpu > declared.cpu)
    throw new Error(`${step}: the spend at leaf ${signed.q} uses ${fmt(local)}, over the declared ${fmt(declared)} (${env.declared.from}); raise the margin and run the headroom study again`);
  const min = await env.minFee(plan);
  if (min > plan.fee) throw new Error(`${step}: the signed transaction's minimum fee ${min} is over its fee ${plan.fee}`);
  if (built.bytes + KEY_WITNESS_BYTES > MAX_TX_BYTES) throw new Error(`${step}: the transaction is ${built.bytes} bytes before its key witness; the limit is ${MAX_TX_BYTES}`);
  const ev = await env.chain.evaluate(built.cborHex);
  if (!ev.ok) throw new Error(`${step}: Ogmios refuses the spend that succeeds locally: ${ev.error}`);
  if (ev.scripts.length !== 1 || ev.scripts[0].purpose !== 'spend' || ev.scripts[0].index !== 0)
    throw new Error(`${step}: Ogmios runs ${JSON.stringify(ev.scripts)}, not one spend`);
  const ogmios = ev.scripts[0].units;
  if (ogmios.mem !== local.mem || ogmios.cpu !== local.cpu)
    throw new Error(`${step}: vault (spend#0): local ${fmt(local)}; Ogmios ${fmt(ogmios)}. The script context the model derives differs from the ledger's.`);
  return {
    plan,
    cborHex: built.cborHex,
    txId: toHex(built.txId),
    bytes: built.bytes,
    fee: plan.fee,
    minFee: min,
    scripts: [{ name: env.scripts.vault.name, purpose: 'spend#0', declared, local, ogmios }],
    leaf: signed.q,
    message: toHex(signed.msg),
  };
}

/**
 * Step 5, as the library's runTx does it for its own drafts: a dry run
 * stops here; with --submit the transaction is signed with the operator's
 * key, recorded as pending (with its leaf) before it is submitted, then
 * awaited and confirmed, and the spent lock awaited out of Koios's view.
 */
export async function submitSpend(env: Env, step: string, s: SettledSpend, next: string, validToSlot: number): Promise<string> {
  if (s.plan.validToSlot !== validToSlot) throw new Error(`${step}: the plan's validity bound is ${s.plan.validToSlot}, not ${validToSlot}`);
  const u = s.scripts[0];
  env.log(`${step}: tx ${s.txId}, leaf ${s.leaf}, fee ${s.fee} lovelace (minimum ${s.minFee}), ${s.bytes} bytes before the key witness`);
  env.log(`  ${u.name} ${u.purpose}: declared ${fmt(u.declared)}; local ${fmt(u.local)}; Ogmios ${fmt(u.ogmios)}`);
  if (!env.submit) throw new Stop(`dry run: ${step} settled and evaluated, not submitted. Next: ${next}`, 0);

  const signed = env.signWithOperator(s.cborHex);
  const rec: LeafRecord = {
    step,
    txHash: s.txId,
    status: 'pending',
    validToSlot,
    fee: String(s.fee),
    bytes: signed.length / 2 - 1,
    scripts: s.scripts,
    resigns: 0,
    marginBips: env.declared.marginBips,
    explorer: explorerLink(s.txId),
    leaf: s.leaf,
    message: s.message,
    minFee: String(s.minFee),
  };
  recordPending(rec);
  let hash: string;
  try {
    hash = await env.chain.submit(signed);
  } catch (e) {
    if (/\/submittx answered 4\d\d/.test((e as Error).message)) {
      clearPending(s.txId);
      throw new Error(`${step}: the transaction was refused on submission and its pending record cleared: ${(e as Error).message}`);
    }
    throw e;
  }
  if (hash !== s.txId) throw new Error(`${step}: Koios returned hash ${hash} for transaction ${s.txId}`);
  env.log(`${step}: submitted ${hash}; waiting for it on chain`);
  const onChain = await env.chain.awaitTx(hash);
  confirm(hash, onChain.slot, onChain.declared, onChain.fee, onChain.bytes);
  env.log(`${step}: confirmed at slot ${onChain.slot}, ${onChain.bytes} bytes: ${explorerLink(hash)}`);
  const lock = s.plan.inputs[0].utxo;
  await env.chain.awaitSpent(lock.address, [refText(lock)]);
  return hash;
}

/** A refusal (the library's refuse), recorded with the leaf of the signature it presents. */
export async function refuseAt(env: Env, caseName: string, plan: Plan, leaf: number): Promise<void> {
  if (isRefused('vault', caseName)) {
    env.log(`refusal vault/${caseName}: recorded earlier, skipped`);
    return;
  }
  await refuse(env, 'vault', caseName, plan);
  env.log(`refusal vault/${caseName}: presented a signature at leaf ${leaf}`);
  if (env.submit) {
    const r = load().refusals.find((x) => x.contract === 'vault' && x.case === caseName)!;
    recordRefusal({ ...r, leaf } as LeafRefusal);
  }
}

/** The record of a confirmed vault spend. */
export function leafRecord(step: string): LeafRecord {
  const rec = load().steps.find((s) => s.step === step && s.status === 'confirmed') as LeafRecord | undefined;
  if (rec === undefined || typeof rec.leaf !== 'number') throw new Error(`${step} is not a confirmed vault spend with a leaf`);
  return rec;
}
