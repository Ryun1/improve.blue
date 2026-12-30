// Settling a transaction before it is paid for: fix its fee and execution
// units, sign its post-quantum message for exactly that fee and those units, check
// that every script succeeds locally within what is declared, and check that
// Ogmios (the ledger's evaluator) gives the same units as the local
// evaluation of the same script on the context the model derives. Nothing
// here signs with the operator's key or submits: the caller does that.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scriptContext, type Purpose } from './ctx.ts';
import type { Data } from './data.ts';
import type { Entry } from './entry.ts';
import { toHex } from './hex.ts';
import { evalCases, type Outcome, type Units } from './judge.ts';
import { evaluate, type Evaluated, type Evaluation } from './koios.ts';
import type { Network } from './network.ts';
import type { Built } from './script.ts';
import { buildUnsigned, minFee, toModel, type Plan } from './tx.ts';

/** Per-transaction limits on both networks and mainnet (maxTxExecutionUnits) and the largest transaction. */
export const TX_LIMITS: Units = { mem: 16_500_000, cpu: 10_000_000_000 };
export const MAX_TX_BYTES = 16_384;
/** An upper bound on what the operator's one key witness adds to a transaction. */
export const KEY_WITNESS_BYTES = 110;
/** The fee of the first draft, before the units are known. */
const FIRST_FEE = 2_000_000n;
/** How often the final fee may be raised; once is enough where the size changes with the fee by one CBOR step of the change. */
const MAX_FEE_RAISES = 5;
/** Scripts that contain the record verifier: their units vary with the signature, so they get a margin. */
const VERIFIER_SCRIPTS = new Set(['vault', 'account-verify']);

/** Builds the plan and signs its post-quantum message for that fee and those declared units (in planScripts order; none = the limits split evenly). */
export type Draft = (fee: bigint, units: Units[]) => Promise<Plan>;
export type ScriptRun = { name: string; purpose: string; declared: Units; local: Units; ogmios: Units };
export type Settled = {
  plan: Plan;
  cborHex: string; // unsigned
  txId: string;
  bytes: number; // unsigned, without the validity flag; the key witness adds about 106
  fee: bigint;
  scripts: ScriptRun[];
  resigns: number;
  marginBips: number;
};
export type LocalRun = { name: string; purpose: string; outcome: Outcome; units: Units };
export type Deps = {
  build: (plan: Plan) => Promise<{ cborHex: string; txId: Uint8Array; bytes: number }>;
  minFee: (plan: Plan) => Promise<bigint>;
  localUnits: (plan: Plan, txId?: Uint8Array) => LocalRun[];
  evaluate: (txCborHex: string) => Promise<Evaluation>;
};

const realDeps = (entry: Entry): Deps => ({
  build: (plan) => buildUnsigned(entry.network, plan),
  minFee: (plan) => minFee(entry.network, plan),
  localUnits: (plan, txId) => localUnits(entry, plan, txId),
  evaluate: (cborHex) => evaluate(entry.network, cborHex),
});

/** One script run of a plan: what it is, the ledger's purpose for it, and Ogmios's name for that purpose. */
export type PlanScript = { script: Built; purpose: Purpose; ogmios: Pick<Evaluated, 'purpose' | 'index'>; label: string; units: Units };

const refHex = (r: { txId: Uint8Array; index: number }): string => `${toHex(r.txId)}#${String(r.index).padStart(5, '0')}`;

/** The plan's script runs in a fixed order: spending inputs (in plan order), the mint, the withdrawal, the certificates. */
export function planScripts(plan: Plan): PlanScript[] {
  const sortedInputs = plan.inputs.map((i) => refHex(i.utxo.ref)).sort();
  const one = (script: Built, purpose: Purpose, ogmios: PlanScript['ogmios'], units: Units): PlanScript => ({
    script,
    purpose,
    ogmios,
    label: `${ogmios.purpose}#${ogmios.index}`,
    units,
  });
  const out: PlanScript[] = [];
  for (const i of plan.inputs)
    if (i.script)
      out.push(one(i.script.use.script, { kind: 'spend', ref: i.utxo.ref }, { purpose: 'spend', index: sortedInputs.indexOf(refHex(i.utxo.ref)) }, i.script.units));
  if (plan.mint) out.push(one(plan.mint.use.script, { kind: 'mint', policy: plan.mint.use.script.hash }, { purpose: 'mint', index: 0 }, plan.mint.units));
  if (plan.withdrawal) {
    const w = plan.withdrawal;
    out.push(one(w.use.script, { kind: 'reward', cred: { kind: 'script', hash: w.use.script.hash } }, { purpose: 'withdraw', index: 0 }, w.units));
  }
  (plan.certs ?? []).forEach((c, index) => out.push(one(c.use.script, { kind: 'cert', index }, { purpose: 'publish', index }, c.units)));
  return out;
}

/** The plan with these declared units, in planScripts order; an empty list gives every script an even share of the limits. */
export function withUnits(plan: Plan, units: Units[]): Plan {
  const n = planScripts(plan).length;
  if (units.length === 0) units = Array.from({ length: n }, () => ({ mem: Math.floor(TX_LIMITS.mem / n), cpu: Math.floor(TX_LIMITS.cpu / n) }));
  if (units.length !== n) throw new Error(`the plan runs ${n} scripts but ${units.length} units were given`);
  let k = 0;
  const next = (): Units => units[k++];
  return {
    ...plan,
    inputs: plan.inputs.map((i) => (i.script ? { ...i, script: { ...i.script, units: next() } } : i)),
    ...(plan.mint ? { mint: { ...plan.mint, units: next() } } : {}),
    ...(plan.withdrawal ? { withdrawal: { ...plan.withdrawal, units: next() } } : {}),
    ...(plan.certs ? { certs: plan.certs.map((c) => ({ ...c, units: next() })) } : {}),
  };
}

/** Whether one script's units are within what a whole transaction may use. localUnits gives a script over them the outcome 'error', also one that succeeds. */
export const withinTxLimits = (u: Units): boolean => within(u, TX_LIMITS);
const within = (u: Units, limit: Units): boolean => u.mem <= limit.mem && u.cpu <= limit.cpu;
const fmt = (u: Units): string => `mem ${u.mem.toLocaleString('en')}, cpu ${u.cpu.toLocaleString('en')}`;

/** The context each script run of the plan is given, in planScripts order. txId is the built transaction's (32 zero bytes before it is built). */
export function scriptContexts(network: Network, plan: Plan, txId?: Uint8Array): { name: string; purpose: string; context: Data }[] {
  const model = toModel(network, plan, txId);
  return planScripts(plan).map((s) => ({ name: s.script.name, purpose: s.label, context: scriptContext(model, s.purpose) }));
}

/**
 * Each script of the plan evaluated by the judge on the context the model
 * gives it. The judge's own cap is far above a transaction's, so a run over
 * the per-transaction limits is reported as an error here, as the ledger
 * would.
 */
export function localUnits(entry: Entry, plan: Plan, txId?: Uint8Array): LocalRun[] {
  const contexts = scriptContexts(entry.network, plan, txId);
  const scripts = planScripts(plan);
  const dir = mkdtempSync(join(tmpdir(), 'pq-settle-'));
  try {
    const byScript = new Map<string, { script: Built; at: number[] }>();
    scripts.forEach((s, at) => {
      const key = toHex(s.script.hash);
      const group = byScript.get(key) ?? { script: s.script, at: [] };
      group.at.push(at);
      byScript.set(key, group);
    });
    const runs: LocalRun[] = new Array(scripts.length);
    for (const [key, { script, at }] of byScript) {
      const file = join(dir, `${key}.flat.hex`);
      writeFileSync(file, script.flatHex);
      const results = evalCases(entry, file, at.map((i) => ({ id: `s${i}`, args: [contexts[i].context] })));
      results.forEach((r, j) => {
        const s = scripts[at[j]];
        runs[at[j]] = { name: s.script.name, purpose: s.label, outcome: withinTxLimits(r.units) ? r.outcome : 'error', units: r.units };
      });
    }
    return runs;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function requireSuccess(runs: LocalRun[], when: string): void {
  const failed = runs.filter((r) => r.outcome !== 'unit');
  if (failed.length > 0)
    throw new Error(`${when}, the local evaluation does not succeed: ${failed.map((r) => `${r.name} (${r.purpose}) gives ${r.outcome} with ${fmt(r.units)}`).join('; ')}`);
}

function withMargin(u: Units, bips: number): Units {
  return { mem: Math.ceil((u.mem * (10_000 + bips)) / 10_000), cpu: Math.ceil((u.cpu * (10_000 + bips)) / 10_000) };
}

/** Settles one transaction; see the file comment. Defaults: a 50-bip margin on verifier scripts, 20 re-signs. */
export async function settle(entry: Entry, draft: Draft, opts: { marginBips?: number; maxResigns?: number; deps?: Deps } = {}): Promise<Settled> {
  const marginBips = opts.marginBips ?? 50;
  const maxResigns = opts.maxResigns ?? 20;
  const deps = opts.deps ?? realDeps(entry);

  // 1. A first draft, to measure each script.
  const first = await draft(FIRST_FEE, []);
  const firstRuns = deps.localUnits(first);
  requireSuccess(firstRuns, 'in the first draft');

  // 2. Declared units and the fee they cost.
  const declared = firstRuns.map((r) => (VERIFIER_SCRIPTS.has(r.name) ? withMargin(r.units, marginBips) : r.units));
  const total = declared.reduce((a, u) => ({ mem: a.mem + u.mem, cpu: a.cpu + u.cpu }), { mem: 0, cpu: 0 });
  if (!within(total, TX_LIMITS))
    throw new Error(`the declared units total ${fmt(total)}, over the transaction limits of ${fmt(TX_LIMITS)}: ${firstRuns.map((r, i) => `${r.name} ${fmt(declared[i])}`).join('; ')}`);
  let fee = await deps.minFee(withUnits(first, declared));

  // 3. The final draft: its signature changes with the fee, and so may its units.
  // So may its size: the change is what the fee leaves, and from 2^32 lovelace on
  // it takes 4 bytes more. A draft whose own minimum is over its fee is made
  // again at that minimum. The fee only rises, so the loop ends.
  let raises = 0;
  let resigns = 0;
  let plan: Plan;
  let built: Awaited<ReturnType<Deps['build']>>;
  let runs: LocalRun[];
  for (;;) {
    plan = await draft(fee, declared);
    if (plan.fee !== fee) throw new Error(`the draft was asked for fee ${fee} but has fee ${plan.fee}`);
    const min = await deps.minFee(plan);
    if (min > fee) {
      if (raises === MAX_FEE_RAISES) throw new Error(`the minimum fee is still over the fee after ${MAX_FEE_RAISES} raises: ${min} > ${fee}`);
      raises++;
      fee = min;
      continue;
    }
    built = await deps.build(plan);
    runs = deps.localUnits(plan, built.txId);
    requireSuccess(runs, 'with the final fee');
    const over = runs.filter((r, i) => !within(r.units, declared[i]));
    if (over.length === 0) break;
    if (resigns === maxResigns)
      throw new Error(
        `after ${maxResigns} re-signs the local units still exceed the declared ones: ${over.map((r) => `${r.name} (${r.purpose}) ${fmt(r.units)} > ${fmt(declared[runs.indexOf(r)])}`).join('; ')}`,
      );
    resigns++;
  }
  if (built.bytes + KEY_WITNESS_BYTES > MAX_TX_BYTES) throw new Error(`the transaction is ${built.bytes} bytes before its key witness; the limit is ${MAX_TX_BYTES}`);

  // 4. Ogmios must agree with the local evaluation, unit for unit.
  const scripts = planScripts(plan);
  let ogmios: Units[] = [];
  if (scripts.length > 0) {
    const ev = await deps.evaluate(built.cborHex);
    if (!ev.ok) throw new Error(`Ogmios refuses the transaction that succeeds locally (${runs.map((r) => `${r.name} ${r.purpose}`).join(', ')}): ${ev.error}`);
    const unmatched = new Set(ev.scripts);
    ogmios = scripts.map((s, i) => {
      const found = ev.scripts.find((e) => e.purpose === s.ogmios.purpose && e.index === s.ogmios.index);
      if (found === undefined) throw new Error(`Ogmios gives no units for ${s.script.name} (${s.label}); it gives ${JSON.stringify(ev.scripts)}`);
      unmatched.delete(found);
      const local = runs[i].units;
      if (found.units.mem !== local.mem || found.units.cpu !== local.cpu)
        throw new Error(
          `${s.script.name} (${s.label}): local ${fmt(local)}; Ogmios ${fmt(found.units)}. ` +
            `The script context the model derives differs from the ledger's (a different size or shape of context costs different units).`,
        );
      return found.units;
    });
    if (unmatched.size > 0) throw new Error(`Ogmios ran scripts the plan does not name: ${JSON.stringify([...unmatched])}`);
  }

  return {
    plan,
    cborHex: built.cborHex,
    txId: toHex(built.txId),
    bytes: built.bytes,
    fee,
    scripts: scripts.map((s, i) => ({ name: s.script.name, purpose: s.label, declared: declared[i], local: runs[i].units, ogmios: ogmios[i] })),
    resigns,
    marginBips,
  };
}
