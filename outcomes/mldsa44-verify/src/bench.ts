// results/bench.json: what src/compare.ts measured, and the table made of it
// with the demo's evidence and the timings. web/src/closing.ts reads `ran`,
// `rows`, `agree`, `run` and `commit`. All but `price`, `scripts` and `cases`
// can be made again without the patched uplc, and the tests do.
//
// `run` and `commit` name the run on GitHub whose timing set the price. They
// are not a run of the comparison: that is src/compare.ts, with any patched uplc.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ContextRecord } from '../../lib/src/contexts.ts';
import type { Units } from '../../lib/src/judge.ts';
import { execFee, sizeFee } from '../../lib/src/report.ts';
import { committedResults, parseResults, type Results } from '../../lib/src/results.ts';
import { ENTRY } from '../../plutus-ml-dsa-44/src/entry.ts';
import { HOLDERS } from './contracts.ts';
import { ROOT, loadRuns, projection, readings, type Price, type Reading } from './price.ts';

export const BENCH_FILE: string = join(ROOT, 'results/bench.json');
const CONTEXTS_FILE = join(ENTRY.root, 'results/contexts.json');

/** The record of mldsa44-verify, whose C the builtin calls. */
export const RAN = 'lisicky-seamless';

/** One evaluation: see ranOf in compare.ts. */
export type Ran = Units & { outcome: 'unit' | 'refused' | 'failed' | 'other'; why: string };
export type Case = { id: string; kind: ContextRecord['kind']; contract: string; onchain: Ran; builtin: Ran };
/** What only the tool can tell. The sizes are bytes of flat, of the scripts that call the builtin. */
export type Measured = { price: Price; scripts: { name: string; builtin: number }[]; cases: Case[] };
export type Row = { label: string; onchain: number; builtin: number; unit: 'bytes' | 'mem' | 'steps' | 'lovelace' };
export type Bench = {
  ran: string;
  rows: Row[];
  agree: { accept: number; refuse: number };
  /** The run whose timing set cpu_constant, and its commit. Not a run of the comparison. */
  run: string;
  commit: string;
  price: Price;
  timings: Reading[];
  /** sha256 of the demo's contexts.json. */
  contexts: string;
  scripts: { name: string; onchain: number; builtin: number }[];
  cases: Case[];
};

export const loadContextRows = (): ContextRecord[] => JSON.parse(readFileSync(CONTEXTS_FILE, 'utf8'));
export function loadDemo(): Results {
  const file = committedResults(ENTRY);
  return parseResults(readFileSync(file, 'utf8'), file, ENTRY);
}
export const loadBench = (): Bench => JSON.parse(readFileSync(BENCH_FILE, 'utf8'));
export const renderBench = (b: Bench): string => JSON.stringify(b, null, 2) + '\n';

/** minFeeRefScriptCostPerByte: lovelace for each byte of a reference script, below 25,600 bytes. */
export const REF_SCRIPT_BYTE = 15;
/** The ledger's fee for reference scripts of these sizes in flat: it counts each with its CBOR byte string header. */
export const refScriptFee = (sizes: number[]): bigint => BigInt(REF_SCRIPT_BYTE * sizes.reduce((a, n) => a + n + (n < 24 ? 1 : n < 256 ? 2 : 3), 0));

const total = (units: Units[]): Units => units.reduce((a, u) => ({ mem: a.mem + u.mem, cpu: a.cpu + u.cpu }), { mem: 0, cpu: 0 });

/** The transaction a row belongs to: "vault:spend-1", or "refusal/vault/flipped-bit". */
export const transactionOf = (id: string): string => id.slice(0, id.lastIndexOf('/'));

/** Whether this row was refused because the verifier in it said false. compare.ts holds this against a verifier that always says true. */
export const saidFalse = (c: Case): boolean => (HOLDERS as readonly string[]).includes(c.contract) && c.onchain.outcome === 'refused';

/** The demo's transactions that run one of its contracts, with whether each version accepts them all through. Not the smoke test's, whose script is always-true. */
export function transactions(cases: Case[]): { id: string; rows: Case[]; onchain: boolean; builtin: boolean; verifies: boolean; saidFalse: boolean }[] {
  const by = new Map<string, Case[]>();
  for (const c of cases) if (c.contract !== 'always-true') by.set(transactionOf(c.id), [...(by.get(transactionOf(c.id)) ?? []), c]);
  return [...by].map(([id, rows]) => ({
    id,
    rows,
    onchain: rows.every((r) => r.onchain.outcome === 'unit'),
    builtin: rows.every((r) => r.builtin.outcome === 'unit'),
    // A certificate runs account-verify too, but not the verifier in it.
    verifies: rows.some((r) => r.contract === 'vault' || (r.contract === 'account-verify' && !r.id.includes('/publish#'))),
    saidFalse: rows.some(saidFalse),
  }));
}

/** What Plutus V3 charges for one step of its machine. */
const STEP: Units = { mem: 100, cpu: 16_000 };
/**
 * The machine steps that a refused vault spend with the builtin lacks. uplc
 * charges steps 200 at a time, and the rest when a script ends well, but not
 * when it ends in an error. The vault takes fewer than 200 in all.
 */
export function uncharged(cases: Case[]): number {
  const of = (id: string): Units => cases.find((c) => c.id === id)!.builtin;
  const [whole, refused] = [of('vault:spend-1/spend#0'), of('refusal/vault/flipped-bit/spend#0')];
  const [byCpu, byMem] = [(whole.cpu - refused.cpu) / STEP.cpu, (whole.mem - refused.mem) / STEP.mem];
  if (byCpu !== byMem || !Number.isInteger(byCpu) || byCpu <= 0 || byCpu >= 200) throw new Error(`a refused vault spend lacks ${byCpu} machine steps by its steps and ${byMem} by its memory`);
  return byCpu;
}

/** Units used, their fee, and the whole fee of one recorded transaction, on chain and with the builtin. `refs` are its reference scripts. */
function spend(demo: Results, cases: Case[], scripts: Bench['scripts'], step: string, refs: string[]): Record<'onchain' | 'builtin', Units & { exec: bigint; fee: bigint }> {
  const tx = demo.steps.find((s) => s.step === step);
  const rows = cases.filter((c) => transactionOf(c.id) === step);
  if (tx === undefined || rows.length === 0) throw new Error(`no recorded ${step}`);
  const sized = (side: 'onchain' | 'builtin'): bigint => refScriptFee(refs.map((name) => scripts.find((s) => s.name === name)![side]));
  const size = sizeFee(tx.signedBytes ?? tx.bytes);
  // The same rule must give what the chain charged for the units the transaction declared.
  const charged = size + execFee(tx.scripts.map((s) => s.declared)) + sized('onchain');
  if (charged !== BigInt(tx.fee)) throw new Error(`${step} paid ${tx.fee} lovelace, and the fee rule gives ${charged}`);
  const side = (k: 'onchain' | 'builtin') => {
    const units = total(rows.map((r) => r[k]));
    const exec = execFee([units]);
    return { ...units, exec, fee: size + exec + sized(k) };
  };
  return { onchain: side('onchain'), builtin: side('builtin') };
}

/** bench.json from what the tool gave, the demo's evidence and results/timings. */
export function benchOf(m: Measured): Bench {
  const demo = loadDemo();
  const bytes = (name: string): number => demo.scripts.find((s) => s.name === name)!.bytes;
  const verifier = readFileSync(ENTRY.verifierHex, 'utf8').replace(/\s/g, '').length / 2;
  const scripts = [
    ...m.scripts.map(({ name, builtin }) => ({ name, onchain: name === 'verifier' ? verifier : bytes(name), builtin })),
    // The same script in both versions.
    { name: 'account-spend', onchain: bytes('account-spend'), builtin: bytes('account-spend') },
  ];
  const vault = spend(demo, m.cases, scripts, 'vault:spend-1', ['vault']);
  const account = spend(demo, m.cases, scripts, 'account:spend', ['account-verify', 'account-spend']);
  const row = (label: string, unit: Row['unit'], of: typeof vault, k: 'mem' | 'cpu' | 'exec' | 'fee'): Row => ({ label, onchain: Number(of.onchain[k]), builtin: Number(of.builtin[k]), unit });
  const { onchain, builtin } = scripts.find((s) => s.name === 'vault')!;
  const timings = readings(loadRuns());
  const { setBy } = projection(timings);
  const txs = transactions(m.cases);
  return {
    ran: RAN,
    rows: [
      { label: 'Vault script', onchain, builtin, unit: 'bytes' },
      row('Vault spend, memory', 'mem', vault, 'mem'),
      row('Vault spend, steps', 'steps', vault, 'cpu'),
      row('Vault spend, execution fee', 'lovelace', vault, 'exec'),
      row('Vault spend, whole fee', 'lovelace', vault, 'fee'),
      row('Account spend, memory', 'mem', account, 'mem'),
      row('Account spend, steps', 'steps', account, 'cpu'),
      row('Account spend, whole fee', 'lovelace', account, 'fee'),
    ],
    agree: { accept: txs.filter((t) => t.onchain && t.builtin).length, refuse: txs.filter((t) => !t.onchain && !t.builtin).length },
    run: setBy.run,
    commit: setBy.commit,
    price: m.price,
    timings,
    contexts: createHash('sha256').update(readFileSync(CONTEXTS_FILE)).digest('hex'),
    scripts,
    cases: m.cases,
  };
}
