// The results file of the preview run (results/preview.json, or
// PQ_DEMO_RESULTS): what was put on chain and what was refused, with enough
// beside it (keys' public halves, scripts, the judge's own numbers) for the
// write-up. Only public data goes in: no signing key, no seed. Amounts are
// decimal strings; execution units are numbers. Every write replaces the
// file whole.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { O_ROOT, type Outcome, type Units } from './judge.ts';
import type { Evaluated } from './koios.ts';
import type { Settled } from './settle.ts';

export type StepRecord = {
  step: string; // e.g. "vault:spend-1"
  txHash: string;
  status: 'pending' | 'confirmed';
  slot?: number;
  validToSlot: number; // a pending record absent from the chain after this slot never will be on it
  fee: string;
  bytes: number; // signed, as the ledger counts it
  scripts: Settled['scripts'];
  resigns: number;
  marginBips: number;
  explorer: string;
  note?: string;
};
/** A case the contract must refuse: refused by the local evaluation (`local`) and by Ogmios (its error, `ogmios`). */
export type Refusal = { contract: string; case: string; local: Outcome; ogmios: string };
export type ScriptEntry = { name: string; hash: string; bytes: number; refUtxo: string | null };
/** The judge's evaluation of the record in its own wrapper, on its mock contexts (wrapper-cases with seed 1). */
export type JudgeVault = { from: string /* the judge command, e.g. "wrapper-cases 1" */; cases: { id: string; outcome: Outcome; units: Units; feeLovelace: string }[] };
export type Results = {
  network: 'preview';
  magic: 2;
  operator: string | null;
  mldsa: { pk: string; keyHash: string } | null;
  scripts: ScriptEntry[];
  judgeVault: JudgeVault | null;
  steps: StepRecord[];
  refusals: Refusal[];
};

export function resultsFile(): string {
  return process.env.PQ_DEMO_RESULTS ?? join(O_ROOT, 'results/preview.json');
}

export function explorerLink(txHash: string): string {
  return `https://preview.cardanoscan.io/transaction/${txHash}`;
}

const EMPTY: Results = { network: 'preview', magic: 2, operator: null, mldsa: null, scripts: [], judgeVault: null, steps: [], refusals: [] };

export function load(): Results {
  const file = resultsFile();
  if (!existsSync(file)) return structuredClone(EMPTY);
  const r = JSON.parse(readFileSync(file, 'utf8')) as Results;
  if (r.network !== 'preview' || r.magic !== 2) throw new Error(`${file} is not a preview results file`);
  return r;
}

function save(r: Results): void {
  const file = resultsFile();
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(r, null, 2) + '\n');
  renameSync(tmp, file);
}

function update(fn: (r: Results) => void): void {
  const r = load();
  fn(r);
  save(r);
}

/**
 * Refuses a results file whose header records another operator or another
 * ML-DSA public key: it is the record of another run (the committed
 * results/preview.json is the run of 2026-12-14), and is never rewritten
 * with these keys. A file without a header, or with these keys, passes.
 */
export function checkHeader(operator: string, pk: string): void {
  const r = load();
  const others: string[] = [];
  if (r.operator !== null && r.operator !== operator) others.push(`operator ${r.operator}, not ${operator}`);
  if (r.mldsa !== null && r.mldsa.pk !== pk) others.push(`ML-DSA key hash ${r.mldsa.keyHash}, not this key's`);
  if (others.length > 0)
    throw new Error(
      `${resultsFile()} is the record of another run (${others.join('; ')}) and is left unchanged: ` +
        'set PQ_DEMO_RESULTS to a new path for a run with these keys',
    );
}

/** Sets the operator, the ML-DSA public key, the scripts and (if given) the judge's numbers. Refuses a header of other keys (see checkHeader). */
export function setHeader(h: { operator: string; mldsa: { pk: string; keyHash: string }; scripts: ScriptEntry[]; judgeVault?: JudgeVault }): void {
  checkHeader(h.operator, h.mldsa.pk);
  update((r) => {
    r.operator = h.operator;
    r.mldsa = h.mldsa;
    r.scripts = h.scripts;
    if (h.judgeVault) r.judgeVault = h.judgeVault;
  });
}

/** Records a transaction about to be submitted. A step already recorded is an error: resolve or clear it first. */
export function recordPending(rec: StepRecord): void {
  if (rec.status !== 'pending') throw new Error(`recordPending was given a ${rec.status} record`);
  update((r) => {
    const old = r.steps.find((s) => s.step === rec.step || s.txHash === rec.txHash);
    if (old) throw new Error(`${old.step} is already recorded (${old.status}, ${old.txHash})`);
    r.steps.push(rec);
  });
}

/** Marks a pending transaction confirmed, after checking that its fee and declared units on chain are the ones recorded. */
export function confirm(txHash: string, slot: number, declared: Evaluated[], fee: bigint): void {
  update((r) => {
    const rec = r.steps.find((s) => s.txHash === txHash);
    if (rec === undefined) throw new Error(`no record of transaction ${txHash}`);
    if (BigInt(rec.fee) !== fee) throw new Error(`${rec.step} (${txHash}) has fee ${fee} on chain, but ${rec.fee} was recorded`);
    const onChain = declared.map((d) => `${d.purpose}#${d.index} mem ${d.units.mem} cpu ${d.units.cpu}`).sort();
    const recorded = rec.scripts.map((s) => `${s.purpose} mem ${s.declared.mem} cpu ${s.declared.cpu}`).sort();
    if (onChain.join() !== recorded.join())
      throw new Error(`${rec.step} (${txHash}) declares [${onChain.join('; ')}] on chain, but [${recorded.join('; ')}] was recorded`);
    rec.status = 'confirmed';
    rec.slot = slot;
  });
}

/** Removes a pending record whose transaction can no longer reach the chain. */
export function clearPending(txHash: string): void {
  update((r) => {
    const rec = r.steps.find((s) => s.txHash === txHash);
    if (rec === undefined || rec.status !== 'pending') throw new Error(`no pending record of transaction ${txHash}`);
    r.steps = r.steps.filter((s) => s !== rec);
  });
}

/** Records a refusal, replacing an earlier one of the same contract and case. */
export function recordRefusal(ref: Refusal): void {
  update((r) => {
    r.refusals = [...r.refusals.filter((x) => !(x.contract === ref.contract && x.case === ref.case)), ref];
  });
}
