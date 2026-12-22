// Runs the binaries of the entry's challenge judge: `uplc-judge` (check,
// import, eval) and `wrapper-cases`.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeData, serialiseData, type Data } from './data.ts';
import { challengePath, type Entry } from './entry.ts';
import { fromHex, toHex } from './hex.ts';

export type Units = { mem: number; cpu: number };
export type Outcome = 'true' | 'false' | 'unit' | 'error' | 'other';
/** One case's result. An integer result (a verifier that returns one, such as aiken-lms's) has outcome 'other' and its value in `int`. */
export type CaseResult = { id: string; outcome: Outcome; units: Units; raw: unknown; int?: bigint };

/** The entry's challenge judge binary directory (<challenge>/judge/bin), or `PQ_DEMO_JUDGE_BIN` if set. */
export function judgeBin(entry: Entry, name: 'uplc-judge' | 'wrapper-cases'): string {
  const dir = process.env.PQ_DEMO_JUDGE_BIN ?? challengePath(entry, 'judge/bin');
  const path = join(dir, name);
  if (!existsSync(path)) throw new Error(`judge binary ${path} is missing: run ${entry.challenge}/setup.sh`);
  return path;
}

/** Runs a judge binary and parses the JSON it prints, whatever its exit status. */
function run(entry: Entry, name: 'uplc-judge' | 'wrapper-cases', args: string[]): { status: number | null; json: any } {
  const r = spawnSync(judgeBin(entry, name), args, { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.error) throw r.error;
  try {
    return { status: r.status, json: JSON.parse(r.stdout) };
  } catch {
    throw new Error(`${name} ${args[0]} exited ${r.status} without JSON: ${r.stdout}${r.stderr}`);
  }
}

/** The judge's reason for a refusal, which comes as `refusal` and `detail`, or as `error`. */
function why(json: any): string {
  return json.error ?? `${json.refusal}: ${json.detail}`;
}

export function check(entry: Entry, flatHexFile: string): { ok: boolean; scriptBytes: number; detail: string } {
  const { json } = run(entry, 'uplc-judge', ['check', flatHexFile]);
  return { ok: json.ok === true, scriptBytes: json.script_bytes ?? 0, detail: json.ok === true ? '' : why(json) };
}

/** Encodes a text UPLC program to flat hex; throws with the judge's refusal. */
export function importUplc(entry: Entry, uplcTextFile: string, outHexFile: string): { scriptBytes: number } {
  const { json } = run(entry, 'uplc-judge', ['import', uplcTextFile, '--out', outHexFile]);
  if (json.ok !== true) throw new Error(`uplc-judge import ${uplcTextFile}: ${why(json)}`);
  return { scriptBytes: json.script_bytes };
}

function outcomeOf(result: Record<string, unknown>): Outcome {
  if (result.bool === true) return 'true';
  if (result.bool === false) return 'false';
  if (result.unit === true) return 'unit';
  if ('error' in result) return 'error';
  return 'other';
}

/**
 * Applies the program (or the wrapper to the program) to each case's
 * arguments. The judge takes ids of 1 to 64 characters from A-Z a-z 0-9 . _ -,
 * each used once.
 */
export function evalCases(
  entry: Entry,
  flatHexFile: string,
  cases: { id: string; args: Data[] }[],
  opts: { wrapperHexFile?: string } = {},
): CaseResult[] {
  const dir = mkdtempSync(join(tmpdir(), 'pq-judge-'));
  try {
    const casesFile = join(dir, 'cases.json');
    const body = { cases: cases.map((c) => ({ id: c.id, args: c.args.map((a) => ({ cbor: toHex(serialiseData(a)) })) })) };
    writeFileSync(casesFile, JSON.stringify(body));
    const args = ['eval', '--program', flatHexFile, '--cases', casesFile];
    if (opts.wrapperHexFile) args.push('--wrapper', opts.wrapperHexFile);
    const { json } = run(entry, 'uplc-judge', args);
    if (json.ok !== true) throw new Error(`uplc-judge eval ${flatHexFile}: ${why(json)}`);
    return json.cases.map((c: any) => ({
      id: c.id,
      outcome: outcomeOf(c.result),
      units: { mem: c.mem, cpu: c.cpu },
      raw: c,
      ...(typeof c.result.int === 'string' ? { int: BigInt(c.result.int) } : {}),
    }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The judge's mock ScriptContext cases for its wrapper, for one seed. */
export function wrapperCases(entry: Entry, seed: number): { id: string; args: Data[] }[] {
  const { status, json } = run(entry, 'wrapper-cases', ['--seed', String(seed)]);
  if (status !== 0) throw new Error(`wrapper-cases --seed ${seed} exited ${status}`);
  return json.cases.map((c: { id: string; args: { cbor: string }[] }) => ({
    id: c.id,
    args: c.args.map((a) => decodeData(fromHex(a.cbor))),
  }));
}
