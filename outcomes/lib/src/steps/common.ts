// What every step of the demo shares: the environment it runs in (chain
// access, settle, signing; all injectable), the start of a step (a preview
// tip, pending records resolved), choosing the operator's inputs, running
// one transaction from draft to confirmation, and checking one refusal.
//
// A dry run (env.submit false) settles and evaluates but never signs with
// the operator's key, never submits and never writes the results file.

import type { Address, TxOut } from '../ctx.ts';
import { B, type Data } from '../data.ts';
import { toHex } from '../hex.ts';
import type { Outcome } from '../judge.ts';
import type { OnChain, Utxo, evaluate } from '../koios.ts';
import {
  checkHeader,
  clearPending,
  confirm,
  explorerLink,
  load,
  recordPending,
  recordRefusal,
  setHeader,
  type JudgeVault,
  type ScriptEntry,
} from '../results.ts';
import type { Built } from '../script.ts';
import type { Deps, Draft, Settled } from '../settle.ts';
import { blake2b256, keygen } from '../mldsa.ts';
import type { Plan, PlanOutput } from '../tx.ts';
import { addressFromBech32 } from '../wallet.ts';

export type Chain = {
  tip(): Promise<{ slot: number }>;
  utxosAt(address: string): Promise<Utxo[]>;
  isRegistered(stakeAddress: string): Promise<boolean>;
  txOnChain(hash: string): Promise<OnChain | null>;
  awaitTx(hash: string): Promise<OnChain>;
  evaluate: typeof evaluate;
  submit(signedCborHex: string): Promise<string>;
  /** Waits until the address's outputs no longer list any of these references (Koios's UTxO view can lag its blocks). */
  awaitSpent(address: string, refs: string[]): Promise<void>;
};

export type Env = {
  submit: boolean;
  chain: Chain;
  signWithOperator(cborHex: string): string;
  settle(draft: Draft): Promise<Settled>;
  build: Deps['build'];
  localUnits: Deps['localUnits'];
  minLovelace(out: PlanOutput): Promise<bigint>;
  operator: string; // bech32
  mldsa: { pk: Uint8Array; sk: Uint8Array; keyHash: Uint8Array };
  scripts: { vault: Built; accountVerify: Built; accountSpend: Built; alwaysTrue: Built };
  mintFor(keyHash: Uint8Array): Built;
  judgeVault(): JudgeVault;
  log(line: string): void;
};

/** Ends the run early: exit code 0 for a dry run that went as far as it could, 1 for a step that cannot go on. */
export class Stop extends Error {
  readonly exitCode: number;
  constructor(message: string, exitCode: number) {
    super(message);
    this.exitCode = exitCode;
  }
}

/** Every transaction may be included until this many slots (seconds) after the tip it was built at. */
export const VALIDITY_SLOTS = 3600;
/** A pending record is cleared only this long after its validity ended, to be clear of rollbacks and of Koios lagging. */
const CLEAR_AFTER_SLOTS = 600;
export const COLLATERAL_LOVELACE = 10_000_000n;
/** How much of Ogmios's error a refusal keeps. */
const REFUSAL_TEXT = 1000;

export const ZERO_UNITS = { mem: 0, cpu: 0 };
/** A key that is not the demo's, for the refusals; its seed is public on purpose. */
export const OTHER_KEY = (() => {
  const { pk, sk } = keygen(new Uint8Array(32).fill(0x5a));
  return { pk, sk, keyHash: blake2b256(pk) };
})();
export const refText = (u: { ref: { txId: Uint8Array; index: number } }): string => `${toHex(u.ref.txId)}#${u.ref.index}`;
const ada = (lovelace: bigint): string => `${(Number(lovelace) / 1e6).toLocaleString('en', { maximumFractionDigits: 6 })} tADA`;

export function payTo(address: string | Address, lovelace: bigint, extra: Partial<TxOut> = {}): TxOut {
  return { address: typeof address === 'string' ? addressFromBech32(address) : address, value: { lovelace, assets: [] }, ...extra };
}

const pureAda = (u: Utxo): boolean => u.out.value.assets.length === 0 && u.out.datum === undefined && u.out.refScript === undefined;
const byRef = (a: Utxo, b: Utxo): number => refText(a).localeCompare(refText(b));

/** The operator's collateral: its first pure-ada output of exactly 10 tADA, or undefined. */
export function findCollateral(utxos: Utxo[]): Utxo | undefined {
  return utxos.filter((u) => pureAda(u) && u.out.value.lovelace === COLLATERAL_LOVELACE).sort(byRef)[0];
}

export function requireCollateral(utxos: Utxo[]): Utxo {
  const c = findCollateral(utxos);
  if (c === undefined) throw new Stop('the operator has no 10 tADA collateral output: run `node demo.ts setup --submit` first', 1);
  return c;
}

/** The operator's largest pure-ada output that is not the collateral (ties broken by reference). */
export function fundingInput(utxos: Utxo[]): Utxo {
  const collateral = findCollateral(utxos);
  const candidates = utxos.filter((u) => pureAda(u) && u !== collateral).sort((a, b) => (a.out.value.lovelace === b.out.value.lovelace ? byRef(a, b) : a.out.value.lovelace > b.out.value.lovelace ? -1 : 1));
  if (candidates.length === 0) throw new Stop('the operator has no pure-ada output to pay with, besides the collateral', 1);
  return candidates[0];
}

/** The operator's output holding this script as a reference script, if any. */
export function findRef(utxos: Utxo[], script: Built): Utxo | undefined {
  return utxos.filter((u) => u.out.refScript !== undefined && toHex(u.out.refScript) === toHex(script.hash)).sort(byRef)[0];
}

/** The change left after the given outputs, the fee and any deposit; refuses one below 1 tADA. */
export function change(inputs: Utxo[], outputs: TxOut[], fee: bigint, deposit = 0n): bigint {
  const left = inputs.reduce((a, u) => a + u.out.value.lovelace, 0n) - outputs.reduce((a, o) => a + o.value.lovelace, 0n) - fee - deposit;
  if (left < 1_000_000n) throw new Error(`the inputs leave ${left} lovelace of change`);
  return left;
}

export const isConfirmed = (step: string): boolean => load().steps.some((s) => s.step === step && s.status === 'confirmed');

/**
 * The start of every step: a results file that is not another run's record
 * (see checkHeader), a preview tip, and each pending record either found on
 * chain and confirmed, or cleared once it can no longer get there.
 * Returns the slot to give a new transaction as its upper validity bound.
 */
export async function begin(env: Env, step: string): Promise<{ validToSlot: number }> {
  try {
    checkHeader(env.operator, toHex(env.mldsa.pk));
  } catch (e) {
    throw new Stop((e as Error).message, 1);
  }
  const { slot } = await env.chain.tip();
  for (const rec of load().steps.filter((s) => s.status === 'pending')) {
    const onChain = await env.chain.txOnChain(rec.txHash);
    if (onChain !== null) {
      if (!env.submit) throw new Stop(`${rec.step} (${rec.txHash}) is on chain at slot ${onChain.slot} but recorded as pending: run with --submit to record it`, 1);
      confirm(rec.txHash, onChain.slot, onChain.declared, onChain.fee);
      env.log(`${rec.step}: the pending ${rec.txHash} is on chain at slot ${onChain.slot}; recorded as confirmed`);
    } else if (slot > rec.validToSlot + CLEAR_AFTER_SLOTS) {
      if (!env.submit) throw new Stop(`${rec.step} (${rec.txHash}) never reached the chain and has expired: run with --submit to clear its record`, 1);
      clearPending(rec.txHash);
      env.log(`${rec.step}: the pending ${rec.txHash} expired at slot ${rec.validToSlot} without reaching the chain; its record is cleared`);
    } else {
      throw new Stop(
        `${rec.step}: transaction ${rec.txHash} was submitted but is not on chain; it may still be included until slot ${rec.validToSlot} ` +
          `(tip ${slot}). Run again after slot ${rec.validToSlot + CLEAR_AFTER_SLOTS}; it will then be confirmed or cleared.`,
        1,
      );
    }
  }
  if (env.submit) await refreshHeader(env);
  env.log(`${step}: tip slot ${slot}${env.submit ? '' : ' (dry run: nothing is signed with the operator key, submitted or recorded)'}`);
  return { validToSlot: slot + VALIDITY_SLOTS };
}

/** Writes the results file's header: operator, ML-DSA public key, scripts with their reference outputs, the judge's vault numbers. */
export async function refreshHeader(env: Env): Promise<void> {
  const utxos = await env.chain.utxosAt(env.operator);
  const { vault, accountVerify, accountSpend, alwaysTrue } = env.scripts;
  const entry = (b: Built): ScriptEntry => {
    const ref = findRef(utxos, b);
    return { name: b.name, hash: toHex(b.hash), bytes: b.bytes, refUtxo: ref ? refText(ref) : null };
  };
  setHeader({
    operator: env.operator,
    mldsa: { pk: toHex(env.mldsa.pk), keyHash: toHex(env.mldsa.keyHash) },
    scripts: [vault, accountVerify, accountSpend, alwaysTrue, env.mintFor(env.mldsa.keyHash)].map(entry),
    judgeVault: load().judgeVault ?? env.judgeVault(),
  });
}

function describe(env: Env, step: string, s: Settled): void {
  const units = (u: { mem: number; cpu: number }): string => `mem ${u.mem.toLocaleString('en')} cpu ${u.cpu.toLocaleString('en')}`;
  env.log(`${step}: tx ${s.txId}, fee ${s.fee} lovelace (${ada(s.fee)}), ${s.bytes} bytes before the key witness, ${s.resigns} re-signs`);
  for (const r of s.scripts)
    env.log(`  ${r.name} ${r.purpose}: declared ${units(r.declared)}; local ${units(r.local)}; Ogmios ${r.ogmios ? units(r.ogmios) : '(not run)'}`);
}

/**
 * One transaction of a step: skipped if confirmed; otherwise settled, and,
 * when submitting, signed with the operator's key, recorded as pending,
 * submitted, awaited and confirmed. A dry run stops after settling, saying
 * what would come next. Returns the transaction's hash, or null if skipped.
 */
export async function runTx(env: Env, step: string, makeDraft: () => Promise<Draft>, next: string, validToSlot: number): Promise<string | null> {
  if (isConfirmed(step)) {
    env.log(`${step}: confirmed earlier (${load().steps.find((s) => s.step === step)!.txHash}), skipped`);
    return null;
  }
  const s = await env.settle(await makeDraft());
  if (s.plan.validToSlot !== validToSlot) throw new Error(`${step}: the draft's validity bound is ${s.plan.validToSlot}, not ${validToSlot}`);
  describe(env, step, s);
  if (!env.submit) throw new Stop(`dry run: ${step} settled and evaluated, not submitted. Next: ${next}`, 0);

  const signed = env.signWithOperator(s.cborHex);
  // Recorded before it is submitted: a crash from here on leaves a pending
  // record, which the next run confirms or clears instead of submitting again.
  recordPending({
    step,
    txHash: s.txId,
    status: 'pending',
    validToSlot,
    fee: String(s.fee),
    bytes: signed.length / 2 - 1,
    scripts: s.scripts,
    resigns: s.resigns,
    marginBips: s.marginBips,
    explorer: explorerLink(s.txId),
  });
  let hash: string;
  try {
    hash = await env.chain.submit(signed);
  } catch (e) {
    // A 4xx answer is a refusal (by the node, or Koios's rate limit): the
    // transaction is in no mempool, so its record can go. Anything else
    // (a network error, a 5xx) may have reached the node: the record stays.
    if (/\/submittx answered 4\d\d/.test((e as Error).message)) {
      clearPending(s.txId);
      throw new Error(`${step}: the transaction was refused on submission and its pending record cleared: ${(e as Error).message}`);
    }
    throw e;
  }
  if (hash !== s.txId) throw new Error(`${step}: Koios returned hash ${hash} for transaction ${s.txId}`);
  env.log(`${step}: submitted ${hash}; waiting for it on chain`);
  const onChain = await env.chain.awaitTx(hash);
  confirm(hash, onChain.slot, onChain.declared, onChain.fee);
  env.log(`${step}: confirmed at slot ${onChain.slot}, ${onChain.bytes} bytes: ${explorerLink(hash)}`);
  const spent = s.plan.inputs.filter((i) => i.utxo.address === env.operator).map((i) => refText(i.utxo));
  if (spent.length > 0) await env.chain.awaitSpent(env.operator, spent);
  return hash;
}

/** True if this refusal is recorded already (then it is not evaluated again). */
export const isRefused = (contract: string, caseName: string): boolean => load().refusals.some((r) => r.contract === contract && r.case === caseName);

/**
 * A case the contract must refuse, evaluated and never submitted: the
 * contract's local evaluation must fail and Ogmios must refuse the
 * transaction because a script failed (3010). Either accepting stops the
 * step. Recorded when submitting.
 */
export async function refuse(env: Env, contract: string, caseName: string, plan: Plan): Promise<void> {
  if (isRefused(contract, caseName)) {
    env.log(`refusal ${contract}/${caseName}: recorded earlier, skipped`);
    return;
  }
  const built = await env.build(plan);
  const runs = env.localUnits(plan, built.txId);
  const own = runs.filter((r) => r.name === contract);
  if (own.length === 0) throw new Error(`refusal ${contract}/${caseName}: the transaction does not run ${contract}`);
  const failed = own.find((r) => r.outcome !== 'unit');
  if (failed === undefined) throw new Error(`refusal ${contract}/${caseName}: the local evaluation accepts it (${own.map((r) => r.purpose).join(', ')}), so the contract is wrong`);
  const ev = await env.chain.evaluate(built.cborHex);
  if (ev.ok) throw new Error(`refusal ${contract}/${caseName}: Ogmios accepts it (${JSON.stringify(ev.scripts)}), so the contract is wrong`);
  if (!ev.error.startsWith('Ogmios 3010')) throw new Error(`refusal ${contract}/${caseName}: Ogmios refuses it, but not because a script failed: ${ev.error}`);
  const local: Outcome = failed.outcome;
  env.log(`refusal ${contract}/${caseName}: local ${local} (${failed.purpose}); Ogmios ${ev.error.slice(0, 160)}`);
  if (env.submit) recordRefusal({ contract, case: caseName, local, ogmios: ev.error.slice(0, REFUSAL_TEXT) });
}

/** The vault's and account's datums. */
export const pkDatum = (env: Env): Data => B(env.mldsa.pk);
export const keyHashDatum = (env: Env): Data => B(env.mldsa.keyHash);
