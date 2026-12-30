// The script contexts file (contexts.json, beside the results file): the
// full ScriptContext of every script run of the recorded transactions and
// refusals, as the local evaluator was given it, with the outcome and units
// it gave. With it, another verifier can be run on the same cases later: a
// refused transaction never reaches the chain, and signing is randomised, so
// neither can be made again. Only public data goes in: public keys and
// signatures.
//
// One run has one contexts file, so give each run's results file a directory
// of its own. A row is written before its transaction is submitted; a step
// that is run again replaces its rows.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { decodeData, serialiseData } from './data.ts';
import type { Entry } from './entry.ts';
import { fromHex, toHex } from './hex.ts';
import { resultsFile } from './results.ts';
import { scriptContexts, type LocalRun } from './settle.ts';
import type { Plan } from './tx.ts';

export type ContextRecord = {
  /** "<step>/<purpose>", or "refusal/<contract>/<case>/<purpose>"; each used once. */
  id: string;
  /** Whether the transaction is one the contracts accept, or a refusal: in a refusal a script other than the refused one may still succeed (see outcome). */
  kind: 'accept' | 'refuse';
  /** The script that ran, e.g. "vault". */
  contract: string;
  purpose: string; // as in the results file, e.g. "spend#0"
  /** Lower-case hex of the CBOR of the ScriptContext, the script's one argument. */
  context: string;
  outcome: 'unit' | 'error' | 'other';
  mem: number;
  cpu: number;
};

export function contextsFile(entry: Entry): string {
  return join(dirname(resultsFile(entry)), 'contexts.json');
}

/** The recorded contexts; none if there is no file. */
export function loadContexts(entry: Entry): ContextRecord[] {
  const file = contextsFile(entry);
  if (!existsSync(file)) return [];
  const rows: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(rows)) throw new Error(`${file} is not a contexts file`);
  return rows;
}

/** Throws unless the hex is lower-case and holds one Data item, encoded as the evaluator is given it. */
function checkContext(r: ContextRecord): void {
  let encoded: string;
  try {
    encoded = toHex(serialiseData(decodeData(fromHex(r.context))));
  } catch (e) {
    throw new Error(`${r.id}: its context is not the hex of a Data item: ${(e as Error).message}`);
  }
  if (encoded !== r.context) throw new Error(`${r.id}: its context is not in the encoding of serialiseData, in lower-case hex`);
}

/** Records these rows, each replacing an earlier one of the same id. The file is replaced whole, or on any error left as it was. */
export function recordContexts(entry: Entry, rows: ContextRecord[]): void {
  if (rows.length === 0) return; // a transaction that runs no script
  rows.forEach(checkContext);
  const byId = new Map(loadContexts(entry).map((r) => [r.id, r]));
  for (const r of rows) byId.set(r.id, r);
  const file = contextsFile(entry);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify([...byId.values()], null, 2) + '\n');
  renameSync(tmp, file);
}

/** The rows of one transaction: for each of its local runs, the context that run was given. `txId` is the transaction's, as it was for the runs. */
export function contextRows(prefix: string, kind: ContextRecord['kind'], plan: Plan, txId: Uint8Array, runs: LocalRun[]): ContextRecord[] {
  const given = scriptContexts(plan, txId);
  return runs.map((run) => {
    const found = given.find((c) => c.name === run.name && c.purpose === run.purpose);
    if (found === undefined) throw new Error(`${prefix}: the transaction does not run ${run.name} (${run.purpose})`);
    return {
      id: `${prefix}/${run.purpose}`,
      kind,
      contract: run.name,
      purpose: run.purpose,
      context: toHex(serialiseData(found.context)),
      outcome: run.outcome === 'unit' || run.outcome === 'error' ? run.outcome : 'other',
      mem: run.units.mem,
      cpu: run.units.cpu,
    };
  });
}
