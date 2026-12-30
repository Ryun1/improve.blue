// The write-up's tables, generated: `node src/report.ts` rewrites the part of
// README.md between the results markers from results/preview.json (absent
// or empty before the run on preview), results/headroom.json and the
// challenge's results.jsonl (the record's own scoring rows);
// `node src/report.ts --check` only says whether README.md is current and
// exits 1 if it is not. Nothing in the tables is typed by hand. A step
// still pending is an error: the write-up shows confirmed transactions only.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT } from '../../lib/src/entry.ts';
import { fromHex } from '../../lib/src/hex.ts';
import type { Units } from '../../lib/src/judge.ts';
import { BEGIN, END, addressLink, execFee, feeParts, int, ogmiosBrief, pct, reencodedNote, short, table, tada, tadaOf, txLink, writeOrCheck } from '../../lib/src/report.ts';
import { committedResults, emptyResults, explorerLink, parseResults, type Results, type StepRecord } from '../../lib/src/results.ts';
import { scriptAddress } from '../../lib/src/wallet.ts';
import { ENTRY } from './entry.ts';
import type { Headroom, ShapeStats } from './headroom.ts';
import { LEAVES } from './lms.ts';

/** The record this demo ran (verifier/PROVENANCE.md). */
export const RAN = 'cardanochest-marker-byte';

/** The demo's record in the challenge's results.jsonl: `submission`'s promoted line. */
export type ChallengeRecord = {
  submission: string;
  by: string;
  pr: number;
  buildsOn: string;
  value: number;
  runs: { feeRatio: number; wrapperFee: number; wrapperExecFee: number }[];
};

export function readChallengeRecord(file = join(REPO_ROOT, 'challenges/aiken-lms/results.jsonl'), submission = RAN): ChallengeRecord {
  const rows = readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l));
  const rec = rows.find((r) => r.status === 'promoted' && r.submission === submission);
  if (rec === undefined) throw new Error(`${file} has no promoted line for ${submission}`);
  return {
    submission: rec.submission,
    by: rec.by,
    pr: rec.pr,
    buildsOn: rec.builds_on,
    value: rec.value,
    runs: rec.runs.map((x: any) => ({ feeRatio: x.metrics.fee_ratio, wrapperFee: x.metrics.fidelity_wrapper_fee, wrapperExecFee: x.metrics.fidelity_wrapper_exec_fee })),
  };
}

/** A step record as this entry writes it for a vault spend. */
type Step = StepRecord & { slot: number; leaf?: number; message?: string; minFee?: string };
type LeafRefusal = Results['refusals'][number] & { leaf?: number };

/** What each step did, in a few words. */
const STEP_TEXT: Record<string, string> = {
  setup: 'made the operator a 10 tADA collateral output',
  publish: 'published the vault as a reference script',
  lock: 'locked 10 tADA at the vault as lock A, counter 0',
  'spend:1': 'spent lock A: 1 tADA to the operator, the rest continues',
  'spend:2': 'spent lock A again, from the output spend:1 made',
  'spend:3': 'spent lock A a third time',
  'ahead:lock': "locked 5 tADA as lock B, its counter 8 past the signer's next leaf",
  'ahead:spend': "spent lock B at its counter's leaf, after the skip, to the operator",
  close: "spent lock A's last output to the operator",
};

/** What each refusal presented, in a few words. */
const REFUSAL_TEXT: Record<string, string> = {
  'flipped-bit': "the spend's own signature with one bit flipped",
  'outputs-changed': "the spend's own signature, one lovelace moved between the signed outputs",
  replay: "the previous spend's published signature, against the lock it made",
  'wrong-counter': 'a fresh leaf over outputs whose continuing datum keeps the counter at that leaf',
  'leaf-behind-counter': "a fresh leaf, below lock B's counter",
};

const sameUnits = (a: Units, b: Units): boolean => a.mem === b.mem && a.cpu === b.cpu;
const leafText = (leaf: number | undefined): string => (leaf === undefined ? '–' : String(leaf));

function confirmedSteps(r: Results): Step[] {
  for (const s of r.steps) if (s.status !== 'confirmed' || s.slot === undefined) throw new Error(`${s.step} (${s.txHash}) is ${s.status}, not confirmed: the write-up shows confirmed transactions only`);
  return r.steps as Step[];
}

/**
 * A fee taken apart. With a recorded minimum fee (a vault spend), the
 * reference scripts' part is the minimum less execution and size, and what
 * was paid above the minimum is its own part; without one, the reference
 * scripts' part is the rest of the fee.
 */
export function stepFeeParts(s: Step): { exec: bigint; size: bigint; refScripts: bigint; above?: bigint } {
  const f = feeParts(s);
  if (s.minFee === undefined) return f;
  const min = BigInt(s.minFee);
  return { exec: f.exec, size: f.size, refScripts: min - f.exec - f.size, above: BigInt(s.fee) - min };
}

function stepsTable(steps: Step[]): string {
  return table(
    ['Step', 'What it did', 'Leaf', 'Transaction', 'Size (bytes)', 'Fee (tADA)', 'Minimum fee', 'Execution', 'Size', 'Reference scripts', 'Above the minimum'],
    ['l', 'l', 'r', 'l', 'r', 'r', 'r', 'r', 'r', 'r', 'r'],
    steps.map((s) => {
      const f = stepFeeParts(s);
      return [
        `\`${s.step}\``,
        STEP_TEXT[s.step] ?? '',
        leafText(s.leaf),
        txLink(ENTRY.network, s.txHash),
        int(s.bytes),
        tada(s.fee),
        s.minFee === undefined ? '–' : tada(s.minFee),
        tada(f.exec),
        tada(f.size),
        tada(f.refScripts),
        f.above === undefined ? '–' : tada(f.above),
      ];
    }),
  );
}

function spendsTable(steps: Step[]): string {
  const rows: (string | number)[][] = [];
  for (const s of steps)
    for (const x of s.scripts) {
      const margin = (d: number, u: number): string => (d === u ? '0' : `+${pct(d / u - 1)}`);
      rows.push([
        `\`${s.step}\``,
        leafText(s.leaf),
        sameUnits(x.local, x.ogmios) ? 'equal' : `local ${int(x.local.mem)} / ${int(x.local.cpu)}; Ogmios ${int(x.ogmios.mem)} / ${int(x.ogmios.cpu)}`,
        int(x.local.mem),
        int(x.local.cpu),
        int(x.declared.mem),
        int(x.declared.cpu),
        `${margin(x.declared.mem, x.local.mem)} / ${margin(x.declared.cpu, x.local.cpu)}`,
      ]);
    }
  return table(
    ['Step', 'Leaf', 'Local vs Ogmios', 'Used memory', 'Used steps', 'Declared memory', 'Declared steps', 'Declared over used (memory / steps)'],
    ['l', 'r', 'l', 'r', 'r', 'r', 'r', 'r'],
    rows,
  );
}

/** Which leaf did what, in leaf order, as the results file records it; a gap is leaves no recorded transaction or refusal used. */
function leavesTable(steps: Step[], refusals: LeafRefusal[]): string {
  const uses = new Map<number, string[]>();
  const add = (leaf: number | undefined, what: string): void => {
    if (leaf === undefined) return;
    uses.set(leaf, [...(uses.get(leaf) ?? []), what]);
  };
  for (const s of steps) add(s.leaf, `\`${s.step}\` (submitted)`);
  for (const f of refusals) add(f.leaf, `refusal \`${f.case}\``);
  const leaves = [...uses.keys()].sort((a, b) => a - b);
  const rows: string[][] = [];
  let prev = -1;
  for (const q of leaves) {
    if (q > prev + 1) rows.push([q - 1 === prev + 1 ? String(prev + 1) : `${prev + 1} to ${q - 1}`, 'not used by any recorded transaction or refusal']);
    rows.push([String(q), uses.get(q)!.join('; ')]);
    prev = q;
  }
  return table(['Leaf', 'Signed for'], ['r', 'l'], rows);
}

function vaultThreeWays(r: Results, steps: Step[], rec: ChallengeRecord): string {
  const rows: (string | number)[][] = [];
  for (const c of r.judgeVault?.cases ?? [])
    rows.push([`Judge: the record in the challenge's wrapper, \`wrapper-cases\` seed 1, case ${c.id}`, int(c.units.mem), int(c.units.cpu), tadaOf(Number(c.feeLovelace)), '–']);
  rec.runs.forEach((run, i) =>
    rows.push([`Judge: \`fidelity_wrapper_fee\` of \`${rec.submission}\`, scoring run ${i + 1} (mean)`, '–', '–', tadaOf(run.wrapperExecFee), `${tadaOf(run.wrapperFee)} (no size fee)`]),
  );
  for (const s of steps.filter((s) => s.leaf !== undefined)) {
    const v = s.scripts[0];
    rows.push([`Chain: \`${s.step}\`, units used (local = Ogmios: ${sameUnits(v.local, v.ogmios) ? 'yes' : 'no'})`, int(v.ogmios.mem), int(v.ogmios.cpu), tada(execFee([v.ogmios])), '–']);
    rows.push([`Chain: \`${s.step}\`, units declared and fee paid`, int(v.declared.mem), int(v.declared.cpu), tada(execFee([v.declared])), tada(s.fee)]);
  }
  return table(['Source', 'Memory', 'Steps', 'Execution fee (tADA)', 'Whole fee (tADA)'], ['l', 'r', 'r', 'r', 'r'], rows);
}

function refusalsTable(refusals: LeafRefusal[]): string {
  return table(
    ['Case', 'What was presented', 'Leaf of the signature', 'Local evaluation', 'Ogmios'],
    ['l', 'l', 'r', 'l', 'l'],
    refusals.map((f) => [`\`${f.case}\``, REFUSAL_TEXT[f.case] ?? '', leafText(f.leaf), f.local, ogmiosBrief(f.ogmios)]),
  );
}

function scriptsTable(r: Results): string {
  return table(
    ['Script', 'Hash', 'Size (bytes)', 'Reference-script output'],
    ['l', 'l', 'r', 'l'],
    r.scripts.map((s) => {
      const ref = s.refUtxo === null ? 'carried in the transaction' : `[\`${short(s.refUtxo.split('#')[0])}#${s.refUtxo.split('#')[1]}\`](${explorerLink(ENTRY.network, s.refUtxo.split('#')[0])})`;
      return [s.name, `\`${s.hash}\``, int(s.bytes), ref];
    }),
  );
}

function addressesTable(r: Results): string {
  const rows: string[][] = [];
  if (r.operator) rows.push(['Operator (Ed25519 key: collateral, funding, the payments)', addressLink(ENTRY.network, r.operator)]);
  if (r.key) rows.push(['LMS public key', `${int(r.key.pk.length / 2)} bytes, \`${r.key.pk}\``]);
  const vault = r.scripts.find((s) => s.name === 'vault')?.hash;
  if (vault) rows.push(['Vault address (locks A and B)', addressLink(ENTRY.network, scriptAddress(fromHex(vault)))]);
  return table(['', ''], ['l', 'l'], rows);
}

function headroomTable(h: Headroom): string {
  const rows: (string | number)[][] = [];
  const add = (name: string, s: ShapeStats): void => {
    for (const [what, k, limit] of [
      ['memory', 'mem', h.limits.mem],
      ['steps', 'cpu', h.limits.cpu],
    ] as const) {
      const st = s[k];
      rows.push([name, what, int(st.min), int(st.median), int(st.p99), int(st.max), int(h.declared[k]), int(limit), pct(st.max / limit)]);
    }
  };
  add('chain spend (lock continues, operator paid)', h.chain);
  add('last spend (one output, to the operator)', h.final);
  return table(['Transaction', 'Units', 'Min', 'Median', '99th percentile', 'Max', 'Declared by every spend', 'Limit', 'Max of limit'], ['l', 'l', 'r', 'r', 'r', 'r', 'r', 'r', 'r'], rows);
}

/** The generated block, markers included. */
export function renderResults(r: Results, h: Headroom, rec: ChallengeRecord): string {
  const steps = confirmedSteps(r);
  const refusals = r.refusals as LeafRefusal[];
  const run: string[] =
    steps.length === 0 && refusals.length === 0
      ? ['### On preview', '', 'Not yet run on preview: `results/preview.json` records no transaction and no refusal.', '']
      : [
          `### Transactions (${steps.length}, all confirmed on preview)`,
          '',
          'The fee is what the chain charged, taken apart: "Execution" is the declared units at 0.0577 lovelace a memory unit and 0.0000721 a step, rounded up; "Size" is 44 lovelace a byte (of the copy that was signed) plus 155,381; "Reference scripts" is 15 lovelace a byte of the reference script the transaction uses, which for a vault spend is its minimum fee less those two, and for any other step the rest of the fee. "Minimum fee" is the ledger\'s minimum for the signed vault spend as submitted. The fee paid was fixed before signing, from a draft with the longest counter datum, so it can be a few bytes\' worth above that minimum: "Above the minimum" is the difference.',
          '',
          stepsTable(steps),
          '',
          ...(reencodedNote(steps) === '' ? [] : [reencodedNote(steps), '']),
          '### Every vault spend',
          '',
          `"Used" is what evaluation of the exact submitted transaction reported: the judge's evaluator on the demo's model of the script context ("local") and the ledger's evaluator through Ogmios. "Declared" is what the transaction carries and pays for: the bound in \`results/headroom.json\`, the same for every spend, fixed before the fee and the signature.`,
          '',
          spendsTable(steps.filter((s) => s.scripts.length > 0)),
          '',
          `### Leaves of the key (${LEAVES.toLocaleString('en')} in all)`,
          '',
          'Every leaf the results file records, and what for: the leaf of each submitted transaction and of each refusal. Dry runs sign with the LMS key too and record nothing in the results file, so a leaf "not used by any recorded transaction or refusal" may still have been bound by a dry run; the signer\'s state, kept with the seed and not published, holds every leaf it bound.',
          '',
          leavesTable(steps, refusals),
          '',
          '### The vault, three ways',
          '',
          vaultThreeWays(r, steps, rec),
          '',
          `### Refused, never submitted (${refusals.length})`,
          '',
          "Each case was built as a real transaction against an output on chain, evaluated by the judge's evaluator and by Ogmios, and refused by both. Ogmios error 3010 means a script failed.",
          '',
          refusalsTable(refusals),
          '',
          '### Scripts',
          '',
          scriptsTable(r),
          '',
          '### Keys and addresses',
          '',
          addressesTable(r),
          '',
        ];
  const parts = [
    BEGIN,
    "<!-- Generated by `node src/report.ts` from results/preview.json, results/headroom.json and the challenge's results.jsonl. Do not edit by hand. -->",
    '',
    ...run,
    `### Headroom: ${int(h.n)} spends, ${h.keys} keys × ${h.leavesPerKey} leaves`,
    '',
    `Over the limits: ${h.chain.overLimit + h.final.overLimit} of ${int(2 * h.n)} evaluations. Every vault spend declares the larger maximum of the two shapes plus ${pct(h.marginBips / 10_000)}: ${int(h.declared.mem)} memory and ${int(h.declared.cpu)} steps.`,
    '',
    headroomTable(h),
    END,
  ];
  return parts.join('\n');
}

export function loadInputs(): { r: Results; h: Headroom; rec: ChallengeRecord } {
  const file = committedResults(ENTRY);
  const r = existsSync(file) ? parseResults(readFileSync(file, 'utf8'), file, ENTRY) : emptyResults(ENTRY.network);
  const h = JSON.parse(readFileSync(join(ENTRY.root, 'results/headroom.json'), 'utf8')) as Headroom;
  return { r, h, rec: readChallengeRecord() };
}

function main(args: string[]): number {
  const { r, h, rec } = loadInputs();
  return writeOrCheck(join(ENTRY.root, 'README.md'), renderResults(r, h, rec), args);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
