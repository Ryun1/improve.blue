// The results file of an entry's run (results/<network>.json in the entry's
// directory, or PQ_DEMO_RESULTS): what was put on chain and what was refused, with enough
// beside it (keys' public halves, scripts, the judge's own numbers) for the
// write-up. Only public data goes in: no signing key, no seed. Amounts are
// decimal strings; execution units are numbers. Every write replaces the
// file whole.
//
// In the file, the post-quantum key's public half is under the field the
// entry names (Entry.keyField, "mldsa" for plutus-ml-dsa-44); in memory it
// is always `key`. parseResults and renderResultsFile translate.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Entry } from './entry.ts';
import type { Outcome, Units } from './judge.ts';
import type { Evaluated } from './koios.ts';
import { PREPROD, PREVIEW, type Network } from './network.ts';
import type { Settled } from './settle.ts';

export type StepRecord = {
  step: string; // e.g. "vault:spend-1"
  txHash: string;
  status: 'pending' | 'confirmed';
  slot?: number;
  validToSlot: number; // a pending record absent from the chain after this slot never will be on it
  fee: string;
  bytes: number; // signed, as the ledger counts it; the chain's copy once confirmed
  signedBytes?: number; // only when the chain's copy differs in size from the one that was signed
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
/** A post-quantum public key in hex, and its blake2b-256 hash in hex. */
export type PqKey = { pk: string; keyHash: string };
export type Results = {
  network: Network['name'];
  magic: Network['magic'];
  operator: string | null;
  key: PqKey | null; // in the file: the field Entry.keyField
  scripts: ScriptEntry[];
  judgeVault: JudgeVault | null;
  steps: StepRecord[];
  refusals: Refusal[];
};

/** The entry's own results file, the record of its run: what the reports read, whatever PQ_DEMO_RESULTS says. */
export const committedResults = (entry: Entry): string => join(entry.root, `results/${entry.network.name}.json`);

export function resultsFile(entry: Entry): string {
  return process.env.PQ_DEMO_RESULTS ?? committedResults(entry);
}

export function explorerLink(network: Network, txHash: string): string {
  return `${network.explorer}/transaction/${txHash}`;
}

/** The results of a run on this network that has recorded nothing. */
export const emptyResults = (network: Network): Results => ({ network: network.name, magic: network.magic, operator: null, key: null, scripts: [], judgeVault: null, steps: [], refusals: [] });

/** The text of the entry's results file as Results; the key is read from the field Entry.keyField. A file of another network than the entry's is an error. */
export function parseResults(text: string, what: string, { keyField, network }: Pick<Entry, 'keyField' | 'network'>): Results {
  const raw = JSON.parse(text);
  if (raw.network !== network.name || raw.magic !== network.magic) {
    const its = [PREVIEW, PREPROD].find((n) => n.name === raw.network && n.magic === raw.magic);
    throw new Error(its ? `${what} is a results file of ${its.name}, not of ${network.name}` : `${what} is not a results file of ${network.name}`);
  }
  return {
    network: raw.network,
    magic: raw.magic,
    operator: raw.operator ?? null,
    key: raw[keyField] ?? null,
    scripts: raw.scripts ?? [],
    judgeVault: raw.judgeVault ?? null,
    steps: raw.steps ?? [],
    refusals: raw.refusals ?? [],
  };
}

/** The file's text for these results: the key under `keyField`, fields in a fixed order, two-space JSON. */
export function renderResultsFile(r: Results, keyField: string): string {
  const { network, magic, operator, key, scripts, judgeVault, steps, refusals } = r;
  return JSON.stringify({ network, magic, operator, [keyField]: key, scripts, judgeVault, steps, refusals }, null, 2) + '\n';
}

export function load(entry: Entry): Results {
  const file = resultsFile(entry);
  if (!existsSync(file)) return emptyResults(entry.network);
  return parseResults(readFileSync(file, 'utf8'), file, entry);
}

function save(entry: Entry, r: Results): void {
  const file = resultsFile(entry);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, renderResultsFile(r, entry.keyField));
  renameSync(tmp, file);
}

function update(entry: Entry, fn: (r: Results) => void): void {
  const r = load(entry);
  fn(r);
  save(entry, r);
}

/**
 * Refuses a results file whose header records another operator or another
 * post-quantum public key: it is the record of another run (a committed
 * results file is the record of an entry's run), and is never
 * rewritten with these keys. A file without a header, or with these keys,
 * passes.
 */
export function checkHeader(entry: Entry, operator: string, pk: string): void {
  const r = load(entry);
  const others: string[] = [];
  if (r.operator !== null && r.operator !== operator) others.push(`operator ${r.operator}, not ${operator}`);
  if (r.key !== null && r.key.pk !== pk) others.push(`${entry.scheme} key hash ${r.key.keyHash}, not this key's`);
  if (others.length > 0)
    throw new Error(
      `${resultsFile(entry)} is the record of another run (${others.join('; ')}) and is left unchanged: ` +
        'set PQ_DEMO_RESULTS to a new path for a run with these keys',
    );
}

/**
 * Refuses a results file whose header lists a script that is not one of
 * these, by name and hash: it is the record of a run with other scripts,
 * whose outputs these cannot spend. A file that lists no script passes.
 */
export function checkScripts(entry: Entry, scripts: Pick<ScriptEntry, 'name' | 'hash'>[]): void {
  const now = new Map(scripts.map((s) => [s.name, s.hash]));
  const others = load(entry).scripts.filter((s) => now.get(s.name) !== s.hash);
  if (others.length > 0)
    throw new Error(
      `${resultsFile(entry)} is the record of another run (${others.map((s) => `${s.name} ${s.hash}, ${now.has(s.name) ? `not ${now.get(s.name)}` : 'which is no script of this run'}`).join('; ')}) and is left unchanged: ` +
        'set PQ_DEMO_RESULTS to a new path for a run with these scripts',
    );
}

/**
 * Sets the operator, the post-quantum public key, the scripts and (if given)
 * the judge's numbers. Refuses a header of other keys (see checkHeader). A
 * script given without a reference output keeps the one the header has, if a
 * recorded transaction of this run made it: no step spends one, so a list of
 * outputs without it is a wrong answer of Koios.
 */
export function setHeader(entry: Entry, h: { operator: string; key: PqKey; scripts: ScriptEntry[]; judgeVault?: JudgeVault }): void {
  checkHeader(entry, h.operator, h.key.pk);
  update(entry, (r) => {
    r.operator = h.operator;
    r.key = h.key;
    const made = new Set(r.steps.map((s) => s.txHash));
    r.scripts = h.scripts.map((s) => {
      const known = r.scripts.find((o) => o.name === s.name && o.hash === s.hash)?.refUtxo ?? null;
      return s.refUtxo === null && known !== null && made.has(known.split('#')[0]) ? { ...s, refUtxo: known } : s;
    });
    if (h.judgeVault) r.judgeVault = h.judgeVault;
  });
}

/** Records a transaction about to be submitted. A step already recorded is an error: resolve or clear it first. */
export function recordPending(entry: Entry, rec: StepRecord): void {
  if (rec.status !== 'pending') throw new Error(`recordPending was given a ${rec.status} record`);
  update(entry, (r) => {
    const old = r.steps.find((s) => s.step === rec.step || s.txHash === rec.txHash);
    if (old) throw new Error(`${old.step} is already recorded (${old.status}, ${old.txHash})`);
    r.steps.push(rec);
  });
}

/**
 * Marks a recorded transaction confirmed, after checking the fee and the
 * declared units the chain has against the record. With `bytes` (the size
 * of the chain's copy): if it differs from the size of the copy that was
 * signed and submitted, `bytes` becomes the chain's and `signedBytes` keeps
 * the signed copy's. That has been seen when the chain's copy has a witness
 * set encoded differently (the hash, and so the body, the same); where on
 * the way it was re-encoded was not determined.
 */
export function confirm(entry: Entry, txHash: string, slot: number, declared: Evaluated[], fee: bigint, bytes?: number): void {
  update(entry, (r) => {
    const rec = r.steps.find((s) => s.txHash === txHash);
    if (rec === undefined) throw new Error(`no record of transaction ${txHash}`);
    if (BigInt(rec.fee) !== fee) throw new Error(`${rec.step} (${txHash}) has fee ${fee} on chain, but ${rec.fee} was recorded`);
    const onChain = declared.map((d) => `${d.purpose}#${d.index} mem ${d.units.mem} cpu ${d.units.cpu}`).sort();
    const recorded = rec.scripts.map((s) => `${s.purpose} mem ${s.declared.mem} cpu ${s.declared.cpu}`).sort();
    if (onChain.join() !== recorded.join())
      throw new Error(`${rec.step} (${txHash}) declares [${onChain.join('; ')}] on chain, but [${recorded.join('; ')}] was recorded`);
    rec.status = 'confirmed';
    rec.slot = slot;
    if (bytes !== undefined && bytes !== (rec.signedBytes ?? rec.bytes)) {
      rec.signedBytes = rec.signedBytes ?? rec.bytes;
      rec.bytes = bytes;
    }
  });
}

/** Removes a pending record whose transaction can no longer reach the chain. */
export function clearPending(entry: Entry, txHash: string): void {
  update(entry, (r) => {
    const rec = r.steps.find((s) => s.txHash === txHash);
    if (rec === undefined || rec.status !== 'pending') throw new Error(`no pending record of transaction ${txHash}`);
    r.steps = r.steps.filter((s) => s !== rec);
  });
}

/** Records a refusal, replacing an earlier one of the same contract and case. */
export function recordRefusal(entry: Entry, ref: Refusal): void {
  update(entry, (r) => {
    r.refusals = [...r.refusals.filter((x) => !(x.contract === ref.contract && x.case === ref.case)), ref];
  });
}
