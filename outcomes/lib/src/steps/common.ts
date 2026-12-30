// What every step of an entry's demo shares: the environment it runs in
// (chain access, settle, signing; all injectable), the start of a step (a
// tip of the entry's network, pending records resolved), choosing the
// operator's inputs, running one transaction from draft to confirmation, and checking one
// refusal. An entry extends Env with its own key and scripts.
//
// A dry run (env.submit false) settles and evaluates but never signs with
// the operator's key, never submits and never writes the results file or the
// contexts file.

import { checkContexts, contextFaults, contextRows, contextsFile, recordContexts } from '../contexts.ts';
import type { Address, TxOut } from '../ctx.ts';
import type { Entry } from '../entry.ts';
import { fromHex, toHex } from '../hex.ts';
import type { Outcome } from '../judge.ts';
import { KoiosError, type Evaluation, type OnChain, type Utxo } from '../koios.ts';
import { checkHeader, checkScripts, clearPending, confirm, explorerLink, load, recordPending, recordRefusal, resultsFile, type Refusal, type ScriptEntry } from '../results.ts';
import type { Built } from '../script.ts';
import { withinTxLimits, type Deps, type Draft, type Settled } from '../settle.ts';
import type { Plan, PlanOutput } from '../tx.ts';
import { addressFromBech32 } from '../wallet.ts';

export type Chain = {
  tip(): Promise<{ slot: number }>;
  /** With txHash, only the outputs of that transaction. */
  utxosAt(address: string, txHash?: string): Promise<Utxo[]>;
  isRegistered(stakeAddress: string): Promise<boolean>;
  txOnChain(hash: string): Promise<OnChain | null>;
  awaitTx(hash: string): Promise<OnChain>;
  evaluate(txCborHex: string): Promise<Evaluation>;
  submit(signedCborHex: string): Promise<string>;
  /** Waits until the address's outputs no longer list any of these references (Koios's UTxO view can lag its blocks). */
  awaitSpent(address: string, refs: string[]): Promise<void>;
};

export type Env = {
  /** The entry whose results file, contracts and judge are used. */
  entry: Entry;
  submit: boolean;
  chain: Chain;
  signWithOperator(cborHex: string): string;
  settle(draft: Draft): Promise<Settled>;
  build: Deps['build'];
  localUnits: Deps['localUnits'];
  minLovelace(out: PlanOutput): Promise<bigint>;
  operator: string; // bech32
  /** The public half of the entry's post-quantum key (an entry adds its signing half or signer to its own Env); begin checks pk against the results header. */
  pq: { pk: Uint8Array; keyHash: Uint8Array };
  /** The scripts of this run. If the entry gives them, begin refuses a results file whose header lists another (see checkScripts). */
  runScripts?(): Built[];
  /** If set, begin stops where the contexts of a recorded step or refusal are missing or another transaction's (see checkContexts), and status says how the contexts file stands. */
  requireContexts?: boolean;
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

export const isConfirmed = (env: Env, step: string): boolean => load(env.entry).steps.some((s) => s.step === step && s.status === 'confirmed');

/**
 * The start of every step: a results file that is not another run's record
 * (see checkHeader and checkScripts) and whose contexts are there, where
 * the entry requires them (Env.requireContexts), a tip of the entry's
 * network, and each pending record either found on chain and confirmed, or cleared once it can no
 * longer get there; then, when submitting, refreshHeader (the entry's: it
 * writes the results file's header with setHeader). Returns the slot to give a new
 * transaction as its upper validity bound.
 */
export async function begin<E extends Env>(env: E, step: string, refreshHeader?: (env: E) => Promise<void>): Promise<{ validToSlot: number }> {
  try {
    checkHeader(env.entry, env.operator, toHex(env.pq.pk));
    if (env.runScripts) checkScripts(env.entry, env.runScripts().map((b) => ({ name: b.name, hash: toHex(b.hash) })));
  } catch (e) {
    throw new Stop((e as Error).message, 1);
  }
  if (env.requireContexts) requireRecordedContexts(env.entry);
  const { slot } = await env.chain.tip();
  for (const rec of load(env.entry).steps.filter((s) => s.status === 'pending')) {
    const onChain = await env.chain.txOnChain(rec.txHash);
    if (onChain !== null) {
      if (!env.submit) throw new Stop(`${rec.step} (${rec.txHash}) is on chain at slot ${onChain.slot} but recorded as pending: run with --submit to record it`, 1);
      confirm(env.entry, rec.txHash, onChain.slot, onChain.declared, onChain.fee, onChain.bytes);
      env.log(`${rec.step}: the pending ${rec.txHash} is on chain at slot ${onChain.slot}; recorded as confirmed`);
    } else if (slot > rec.validToSlot + CLEAR_AFTER_SLOTS) {
      if (!env.submit) throw new Stop(`${rec.step} (${rec.txHash}) never reached the chain and has expired: run with --submit to clear its record`, 1);
      clearPending(env.entry, rec.txHash);
      env.log(`${rec.step}: the pending ${rec.txHash} expired at slot ${rec.validToSlot} without reaching the chain; its record is cleared`);
    } else {
      throw new Stop(
        `${rec.step}: transaction ${rec.txHash} was submitted but is not on chain; it may still be included until slot ${rec.validToSlot} ` +
          `(tip ${slot}). Run again after slot ${rec.validToSlot + CLEAR_AFTER_SLOTS}; it will then be confirmed or cleared.`,
        1,
      );
    }
  }
  if (env.submit && refreshHeader) await refreshHeader(env);
  env.log(`${step}: tip slot ${slot}${env.submit ? '' : ' (dry run: nothing is signed with the operator key, submitted or recorded)'}`);
  return { validToSlot: slot + VALIDITY_SLOTS };
}

/**
 * Stops if a recorded step or refusal has no contexts, or another
 * transaction's. Rows of nothing recorded are let be: a step that was not
 * submitted leaves them, and replaces them when it is run again. So is a
 * header whose reference outputs are not those of the refusals: refreshHeader,
 * which can put it right, comes after this.
 */
function requireRecordedContexts(entry: Entry): void {
  const check = checkContexts(entry, resultsFile(entry), contextsFile(entry));
  const faults = contextFaults({ ...check, extra: [], duplicate: [] });
  if (faults.length === 0) return;
  throw new Stop(
    `${contextsFile(entry)} does not hold the contexts of what ${resultsFile(entry)} records (${faults.join('; ')}). They cannot be made again: ` +
      'put back the contexts.json of this run, beside its results file',
    1,
  );
}

/** A script as the results header lists it, with the operator's output holding it as a reference script, if any. */
export function scriptEntry(utxos: Utxo[], b: Built): ScriptEntry {
  const ref = findRef(utxos, b);
  return { name: b.name, hash: toHex(b.hash), bytes: b.bytes, refUtxo: ref ? refText(ref) : null };
}

function describe(env: Env, step: string, s: Settled): void {
  const units = (u: { mem: number; cpu: number }): string => `mem ${u.mem.toLocaleString('en')} cpu ${u.cpu.toLocaleString('en')}`;
  env.log(`${step}: tx ${s.txId}, fee ${s.fee} lovelace (${ada(s.fee)}), ${s.bytes} bytes before the key witness, ${s.resigns} re-signs`);
  for (const r of s.scripts)
    env.log(`  ${r.name} ${r.purpose}: declared ${units(r.declared)}; local ${units(r.local)}; Ogmios ${r.ogmios ? units(r.ogmios) : '(not run)'}`);
}

/** What submitAndConfirm needs of a settled transaction. */
export type Submission = Pick<Settled, 'plan' | 'cborHex' | 'txId' | 'fee' | 'scripts' | 'resigns' | 'marginBips'> & { validToSlot: number };

/**
 * Signs a settled transaction with the operator's key, saves the contexts
 * its scripts were evaluated on, records it as pending, submits it, waits
 * for it on chain, records it as confirmed, and waits until Koios no longer
 * lists `spent.refs` at `spent.address`.
 * `extra` are the entry's own public fields of the record, such as the leaf
 * of an LMS signature. Returns the transaction's hash.
 */
export async function submitAndConfirm(env: Env, step: string, s: Submission, spent: { address: string; refs: string[] }, extra: Record<string, unknown> = {}): Promise<string> {
  const signed = env.signWithOperator(s.cborHex);
  // settle returns only where every script succeeds.
  const runs = s.scripts.map((r) => ({ name: r.name, purpose: r.purpose, outcome: 'unit' as const, units: r.local }));
  recordContexts(env.entry, contextRows(env.entry.network, step, 'accept', s.plan, fromHex(s.txId), runs));
  // Recorded before it is submitted: a crash from here on leaves a pending
  // record, which the next run confirms or clears instead of submitting again.
  recordPending(env.entry, {
    step,
    txHash: s.txId,
    status: 'pending',
    validToSlot: s.validToSlot,
    fee: String(s.fee),
    bytes: signed.length / 2 - 1,
    scripts: s.scripts,
    resigns: s.resigns,
    marginBips: s.marginBips,
    explorer: explorerLink(env.entry.network, s.txId),
    ...extra,
  });
  let hash: string;
  try {
    hash = await env.chain.submit(signed);
  } catch (e) {
    // A 4xx answer is a refusal: the transaction is in no mempool, so its
    // record can go. Anything else (a network error, a 5xx) may have reached
    // the node: the record stays. So it does for a timeout (408) and a rate
    // limit (429), which a proxy can answer after it passed the call on.
    if (e instanceof KoiosError && e.path === '/submittx' && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) {
      clearPending(env.entry, s.txId);
      throw new Error(`${step}: the transaction was refused on submission and its pending record cleared: ${e.message}`);
    }
    throw e;
  }
  if (hash !== s.txId) throw new Error(`${step}: Koios returned hash ${hash} for transaction ${s.txId}`);
  env.log(`${step}: submitted ${hash}; waiting for it on chain`);
  const onChain = await env.chain.awaitTx(hash);
  confirm(env.entry, hash, onChain.slot, onChain.declared, onChain.fee, onChain.bytes);
  env.log(`${step}: confirmed at slot ${onChain.slot}, ${onChain.bytes} bytes: ${explorerLink(env.entry.network, hash)}`);
  if (spent.refs.length > 0) await env.chain.awaitSpent(spent.address, spent.refs);
  return hash;
}

/**
 * One transaction of a step: skipped if confirmed; otherwise settled, and,
 * when submitting, submitted and confirmed (submitAndConfirm). A dry run stops after settling, saying
 * what would come next. Returns the transaction's hash, or null if skipped.
 */
export async function runTx(env: Env, step: string, makeDraft: () => Promise<Draft>, next: string, validToSlot: number): Promise<string | null> {
  if (isConfirmed(env, step)) {
    env.log(`${step}: confirmed earlier (${load(env.entry).steps.find((s) => s.step === step)!.txHash}), skipped`);
    return null;
  }
  const s = await env.settle(await makeDraft());
  if (s.plan.validToSlot !== validToSlot) throw new Error(`${step}: the draft's validity bound is ${s.plan.validToSlot}, not ${validToSlot}`);
  describe(env, step, s);
  if (!env.submit) throw new Stop(`dry run: ${step} settled and evaluated, not submitted. Next: ${next}`, 0);

  const spent = s.plan.inputs.filter((i) => i.utxo.address === env.operator).map((i) => refText(i.utxo));
  return submitAndConfirm(env, step, { ...s, validToSlot }, { address: env.operator, refs: spent });
}

/** True if this refusal is recorded already (then it is not evaluated again). */
export const isRefused = (env: Env, contract: string, caseName: string): boolean => load(env.entry).refusals.some((r) => r.contract === contract && r.case === caseName);

/**
 * A case the contract must refuse, evaluated and never submitted: the
 * contract's local evaluation must fail and Ogmios must refuse the
 * transaction because a script failed (3010). Either accepting stops the
 * step, and so does a script over the transaction limits: that is no refusal
 * by the contract. Recorded when submitting, in one write, with `extra` (an
 * entry's own public fields, such as the leaf of an LMS signature), after
 * the contexts of every script the transaction runs.
 */
export async function refuse(env: Env, contract: string, caseName: string, plan: Plan, extra: Record<string, unknown> = {}): Promise<void> {
  if (isRefused(env, contract, caseName)) {
    env.log(`refusal ${contract}/${caseName}: recorded earlier, skipped`);
    return;
  }
  const built = await env.build(plan);
  const runs = env.localUnits(plan, built.txId);
  const own = runs.filter((r) => r.name === contract);
  if (own.length === 0) throw new Error(`refusal ${contract}/${caseName}: the transaction does not run ${contract}`);
  // A script over the limits has the outcome 'error' too, so this comes first.
  const over = runs.filter((r) => !withinTxLimits(r.units));
  if (over.length > 0)
    throw new Error(
      `refusal ${contract}/${caseName}: ${over.map((r) => `${r.name} (${r.purpose}) uses mem ${r.units.mem.toLocaleString('en')} cpu ${r.units.cpu.toLocaleString('en')}`).join(', ')}, ` +
        'over the transaction limits, so this is not a refusal by the contract; nothing is recorded',
    );
  const failed = own.find((r) => r.outcome !== 'unit');
  if (failed === undefined) throw new Error(`refusal ${contract}/${caseName}: the local evaluation accepts it (${own.map((r) => r.purpose).join(', ')}), so the contract is wrong`);
  const ev = await env.chain.evaluate(built.cborHex);
  if (ev.ok) throw new Error(`refusal ${contract}/${caseName}: Ogmios accepts it (${JSON.stringify(ev.scripts)}), so the contract is wrong`);
  if (!ev.error.startsWith('Ogmios 3010')) throw new Error(`refusal ${contract}/${caseName}: Ogmios refuses it, but not because a script failed: ${ev.error}`);
  // The words of Plutus's evaluator when a script runs out of units.
  if (/overspending the budget/i.test(ev.error)) throw new Error(`refusal ${contract}/${caseName}: Ogmios says that a script ran out of its budget, so this is not a refusal by the contract; nothing is recorded: ${ev.error}`);
  const local: Outcome = failed.outcome;
  env.log(`refusal ${contract}/${caseName}: local ${local} (${failed.purpose}); Ogmios ${ev.error.slice(0, 160)}`);
  if (!env.submit) return;
  // The contexts first: a refusal on record is not evaluated again.
  recordContexts(env.entry, contextRows(env.entry.network, `refusal/${contract}/${caseName}`, 'refuse', plan, built.txId, runs));
  recordRefusal(env.entry, { contract, case: caseName, local, ogmios: ev.error.slice(0, REFUSAL_TEXT), ...extra } as Refusal);
}
