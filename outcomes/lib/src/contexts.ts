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
import { dataEquals, decodeData, serialiseData, type Data } from './data.ts';
import type { Entry } from './entry.ts';
import { fromHex, toHex } from './hex.ts';
import type { Outcome } from './judge.ts';
import type { Network } from './network.ts';
import { parseResults, resultsFile } from './results.ts';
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
  return readRows(contextsFile(entry));
}

function readRows(file: string): ContextRecord[] {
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

const outcomeOf = (o: Outcome): ContextRecord['outcome'] => (o === 'unit' || o === 'error' ? o : 'other');

/** The rows of one transaction: for each of its local runs, the context that run was given. `txId` is the transaction's, as it was for the runs. */
export function contextRows(network: Network, prefix: string, kind: ContextRecord['kind'], plan: Plan, txId: Uint8Array, runs: LocalRun[]): ContextRecord[] {
  const given = scriptContexts(network, plan, txId);
  return runs.map((run) => {
    const found = given.find((c) => c.name === run.name && c.purpose === run.purpose);
    if (found === undefined) throw new Error(`${prefix}: the transaction does not run ${run.name} (${run.purpose})`);
    return {
      id: `${prefix}/${run.purpose}`,
      kind,
      contract: run.name,
      purpose: run.purpose,
      context: toHex(serialiseData(found.context)),
      outcome: outcomeOf(run.outcome),
      mem: run.units.mem,
      cpu: run.units.cpu,
    };
  });
}

/** What checkContexts found, as ids of rows (in `wrong` and `headerRefs`, each with the reason after a colon). All five empty: the contexts are those of the results. */
export type ContextCheck = {
  /** Scripts of a recorded step, or of a recorded refusal, that have no row. A refusal without any row is named once, as "refusal/<contract>/<case>". */
  missing: string[];
  /** Rows of no recorded step or refusal, or of a purpose that its transaction does not have. */
  extra: string[];
  duplicate: string[];
  /** Rows that are not what the results file records: another transaction's, or other units or another outcome. */
  wrong: string[];
  /**
   * Refusals, as "refusal/<contract>/<case>", whose transaction uses other reference scripts than the results file's header lists:
   * the rows are of another run, or the header is not right. The header is written from Koios's list of the operator's outputs, so one answer can make it so.
   */
  headerRefs: string[];
};

/** The transaction a context describes: its id, its reference inputs, and the purpose of every script it runs, as the results file names them. */
function transactionOf(context: string): { txId: string; refInputs: string[]; purposes: string[] } {
  // Constr 0 [txInfo, redeemer, scriptInfo], as ctx.ts builds it.
  const info = (decodeData(fromHex(context)) as any).fields[0].fields;
  const position = (what: string, among: Data[], one: Data): string => {
    const i = among.findIndex((x) => dataEquals(x, one));
    if (i < 0) throw new Error(`a ${what} redeemer of nothing in the transaction`);
    return `${what}#${i}`;
  };
  const keys = (map: any): Data[] => map.map.map(([k]: [Data, Data]) => k);
  const outRefs = (inputs: any): Data[] => inputs.list.map((i: any) => i.fields[0]);
  const purposes = keys(info[9]).map((key: any): string => {
    const [of] = key.fields;
    if (key.constr === 0) return position('mint', keys(info[4]), of);
    if (key.constr === 1) return position('spend', outRefs(info[0]), of);
    if (key.constr === 2) return position('withdraw', keys(info[6]), of);
    return `publish#${of.int}`;
  });
  return { txId: toHex(info[11].bytes), refInputs: outRefs(info[1]).map((r: any) => `${toHex(r.fields[0].bytes)}#${r.fields[1].int}`), purposes };
}

/**
 * Sets a contexts file beside the results file of its run, one of the
 * entry's network. Every script of
 * every recorded step must have its row, of that very transaction and with
 * those units; and every recorded refusal a row for each script its
 * transaction runs. The results file does not name a refused transaction, so
 * the refusal is tied to the run by the reference scripts it uses, which
 * must be outputs the results file's header lists. That says less than the
 * rest, as the header can be at fault (see ContextCheck.headerRefs). A file
 * that is not there counts as empty.
 */
export function checkContexts(entry: Entry, resultsPath: string, contextsPath: string): ContextCheck {
  const { steps, refusals, scripts } = existsSync(resultsPath) ? parseResults(readFileSync(resultsPath, 'utf8'), resultsPath, entry) : { steps: [], refusals: [], scripts: [] };
  const rows = readRows(contextsPath);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const known = new Set<string>();
  const missing: string[] = [];
  const wrong = new Map<string, string>();
  /** Notes the first thing wrong with a row; a context that cannot be read is one. */
  const check = (id: string, faults: () => [boolean, string][]): void => {
    let fault: string | undefined;
    try {
      fault = faults().find(([is]) => is)?.[1];
    } catch (e) {
      fault = `its context cannot be read: ${(e as Error).message}`;
    }
    if (fault !== undefined && !wrong.has(id)) wrong.set(id, fault);
  };
  const kindAndPurpose = (r: ContextRecord, kind: ContextRecord['kind']): [boolean, string][] => [
    [r.kind !== kind, `its kind is ${r.kind}, not ${kind}`],
    [!r.id.endsWith(`/${r.purpose}`), `its purpose is ${r.purpose}`],
  ];

  for (const s of steps)
    for (const x of s.scripts) {
      const id = `${s.step}/${x.purpose}`;
      known.add(id);
      const r = byId.get(id);
      if (r === undefined) missing.push(id);
      else
        check(id, () => [
          ...kindAndPurpose(r, 'accept'),
          [r.contract !== x.name, `it is a run of ${r.contract}, not ${x.name}`],
          [r.outcome !== 'unit', `its outcome is ${r.outcome}`],
          [r.mem !== x.local.mem || r.cpu !== x.local.cpu, `its units are mem ${r.mem} cpu ${r.cpu}, not mem ${x.local.mem} cpu ${x.local.cpu}`],
          [transactionOf(r.context).txId !== s.txHash, `it is of transaction ${transactionOf(r.context).txId}, not ${s.txHash}`],
        ]);
    }

  const headerRefs: string[] = [];
  const listed = scripts.map((s) => s.refUtxo).filter((u) => u !== null);
  for (const f of refusals) {
    const prefix = `refusal/${f.contract}/${f.case}`;
    const mine = rows.filter((r) => r.id.startsWith(`${prefix}/`));
    if (mine.length === 0) {
      missing.push(prefix);
      continue;
    }
    let tx: ReturnType<typeof transactionOf> | undefined;
    for (const r of mine)
      check(r.id, () => {
        const own = transactionOf(r.context);
        tx ??= own;
        return [
          ...kindAndPurpose(r, 'refuse'),
          [own.txId !== tx.txId, `it is of transaction ${own.txId}, and the row before it of ${tx.txId}`],
          [own.refInputs.length === 0, 'its transaction uses no reference script'],
        ];
      });
    if (tx?.refInputs.some((u) => !listed.includes(u))) headerRefs.push(`${prefix}: its transaction uses the reference scripts [${tx.refInputs.join(', ')}], and the header lists [${listed.join(', ')}]`);
    for (const purpose of tx?.purposes ?? mine.map((r) => r.purpose)) {
      known.add(`${prefix}/${purpose}`);
      if (!byId.has(`${prefix}/${purpose}`)) missing.push(`${prefix}/${purpose}`);
    }
    // The results file records the outcome of the refused contract's first run that did not succeed.
    const refused = mine.filter((r) => r.contract === f.contract);
    if (refused.length > 0 && !refused.some((r) => r.outcome === outcomeOf(f.local)))
      check(refused[0].id, () => [[true, `no run of ${f.contract} has the recorded outcome ${f.local}`]]);
  }

  return {
    missing,
    extra: [...byId.keys()].filter((id) => !known.has(id)),
    duplicate: [...new Set(rows.map((r) => r.id).filter((id, i, all) => all.indexOf(id) !== i))],
    wrong: [...wrong].map(([id, why]) => `${id}: ${why}`),
    headerRefs,
  };
}

/** What a check found in the contexts file, one line each; none if it found nothing. headerRefs is not among them: it can be the header's fault. */
export function contextFaults(c: ContextCheck): string[] {
  return (['missing', 'extra', 'duplicate', 'wrong'] as const).flatMap((k) => c[k].map((x) => `${k}: ${x}`));
}
