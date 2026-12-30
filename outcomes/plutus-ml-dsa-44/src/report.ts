// The write-up's tables, generated: `node src/report.ts` rewrites the part of
// README.md between the results markers from the entry's results file
// (results/preprod.json: ENTRY names the network), results/headroom.json
// and the challenge's results.jsonl (the record's own scoring rows);
// `node src/report.ts --check` only says whether README.md is current and
// exits 1 if it is not. Nothing in the tables is typed by hand.
// A step still pending is an error: the write-up shows confirmed
// transactions only.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT } from '../../lib/src/entry.ts';
import { fromHex } from '../../lib/src/hex.ts';
import type { Units } from '../../lib/src/judge.ts';
import {
  BEGIN,
  END,
  addressLink,
  execFee,
  feeParts,
  int,
  ogmiosBrief,
  pct,
  short,
  table,
  tada,
  tadaOf,
  txLink,
  writeOrCheck,
} from '../../lib/src/report.ts';
import { committedResults, explorerLink, parseResults, type Results, type StepRecord } from '../../lib/src/results.ts';
import { rewardAddress, scriptAddress } from '../../lib/src/wallet.ts';
import { ENTRY } from './entry.ts';
import type { Headroom, Shape } from './headroom.ts';

/** The record this demo ran (verifier/PROVENANCE.md). The challenge's record may be a later one. */
export const RAN = 'colll78-v8-20261218';

/** The demo's record in the challenge's results.jsonl: `submission`'s promoted line. */
export type ChallengeRecord = {
  submission: string;
  by: string;
  pr: number;
  buildsOn: string;
  value: number;
  runs: { feeRatio: number; memMax: number; wrapperFee: number; wrapperExecFee: number }[];
};

export function readChallengeRecord(file = join(REPO_ROOT, 'challenges/plutus-ml-dsa-44/results.jsonl'), submission = RAN): ChallengeRecord {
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
    runs: rec.runs.map((x: any) => ({
      feeRatio: x.metrics.fee_ratio,
      memMax: x.metrics.mem_max,
      wrapperFee: x.metrics.fidelity_wrapper_fee,
      wrapperExecFee: x.metrics.fidelity_wrapper_exec_fee,
    })),
  };
}

/** What each step did, in a few words. */
const STEP_TEXT: Record<string, string> = {
  setup: 'made the operator a 10 tADA collateral output',
  'smoke:register': 'registered the always-true stake credential',
  'smoke:withdraw': 'a zero withdrawal from the always-true script, to test the tooling',
  'publish:register': "registered account-verify's stake credential (its certifying branch ran)",
  'publish:vault-ref': 'published the vault as a reference script',
  'publish:account-refs': 'published account-verify and account-spend as reference scripts',
  'vault:lock': 'locked 10 tADA twice at the vault, datum the ML-DSA public key',
  'vault:spend-1': 'spent the first locked output: one ML-DSA-44 verification',
  'vault:spend-2': 'spent the second locked output with its own signature',
  'account:fund': 'paid three 5 tADA outputs to the ML-DSA address',
  'account:spend': 'spent all three with one ML-DSA-44 signature',
  'mint:token': 'minted one `ML-DSA-44` token under the key\'s own policy',
};

/** What each refusal changed, in a few words. */
const REFUSAL_TEXT: Record<string, string> = {
  'vault/flipped-bit': 'one bit of the signature flipped',
  'vault/other-key': "another key's valid signature",
  'vault/output-changed': 'one lovelace moved from the signed output to the fee',
  'vault/other-output-signature': "the first output's signature used on the second",
  'account-verify/flipped-bit': 'one bit of the signature flipped',
  'account-spend/other-key': "another key's valid signature; account-verify accepts it, account-spend refuses its key hash",
  'account-verify/output-changed': 'one lovelace moved from the signed output to the fee',
  'account-spend/no-withdrawal': 'the withdrawal that carries the signature left out',
  'pq-mint/other-key-hash': 'a policy made for another key, signed by the demo key',
};

const sameUnits = (a: Units, b: Units): boolean => a.mem === b.mem && a.cpu === b.cpu;

function confirmedSteps(r: Results): (StepRecord & { slot: number })[] {
  for (const s of r.steps) if (s.status !== 'confirmed' || s.slot === undefined) throw new Error(`${s.step} (${s.txHash}) is ${s.status}, not confirmed: the write-up shows confirmed transactions only`);
  return r.steps as (StepRecord & { slot: number })[];
}

function stepsTable(steps: StepRecord[]): string {
  return table(
    ['Step', 'What it did', 'Transaction', 'Size (bytes)', 'Fee (tADA)', 'Execution', 'Size', 'Reference scripts', 'Re-signs'],
    ['l', 'l', 'l', 'r', 'r', 'r', 'r', 'r', 'r'],
    steps.map((s) => {
      const f = feeParts(s);
      return [`\`${s.step}\``, STEP_TEXT[s.step] ?? '', txLink(ENTRY.network, s.txHash), int(s.bytes), tada(s.fee), tada(f.exec), tada(f.size), tada(f.refScripts), s.resigns];
    }),
  );
}

function scriptsRunTable(steps: StepRecord[]): string {
  const rows: (string | number)[][] = [];
  for (const s of steps)
    for (const x of s.scripts) {
      const equal = sameUnits(x.local, x.ogmios);
      const margin = (d: number, u: number): string => (d === u ? '0' : `+${pct(d / u - 1)}`);
      rows.push([
        `\`${s.step}\``,
        `${x.name} (${x.purpose})`,
        equal ? 'equal' : `local ${int(x.local.mem)} / ${int(x.local.cpu)}; Ogmios ${int(x.ogmios.mem)} / ${int(x.ogmios.cpu)}`,
        int(x.local.mem),
        int(x.local.cpu),
        int(x.declared.mem),
        int(x.declared.cpu),
        `${margin(x.declared.mem, x.local.mem)} / ${margin(x.declared.cpu, x.local.cpu)}`,
      ]);
    }
  return table(
    ['Step', 'Script (purpose)', 'Local vs Ogmios', 'Used memory', 'Used steps', 'Declared memory', 'Declared steps', 'Declared over used (memory / steps)'],
    ['l', 'l', 'l', 'r', 'r', 'r', 'r', 'r'],
    rows,
  );
}

function vaultThreeWays(r: Results, steps: StepRecord[], rec: ChallengeRecord): string {
  const rows: (string | number)[][] = [];
  for (const c of r.judgeVault?.cases ?? [])
    rows.push([`Judge: the record in the challenge's wrapper, \`wrapper-cases\` seed 1, case ${c.id}`, int(c.units.mem), int(c.units.cpu), tadaOf(Number(c.feeLovelace)), '–']);
  rec.runs.forEach((run, i) =>
    rows.push([`Judge: \`fidelity_wrapper_fee\` of \`${rec.submission}\`, scoring run ${i + 1} (mean)`, '–', '–', tadaOf(run.wrapperExecFee), `${tadaOf(run.wrapperFee)} (no size fee)`]),
  );
  for (const s of steps.filter((s) => s.step.startsWith('vault:spend'))) {
    const v = s.scripts.find((x) => x.name === 'vault');
    if (v === undefined) continue;
    rows.push([`Chain: \`${s.step}\`, units used (local = Ogmios: ${sameUnits(v.local, v.ogmios) ? 'yes' : 'no'})`, int(v.ogmios.mem), int(v.ogmios.cpu), tada(execFee([v.ogmios])), '–']);
    rows.push([`Chain: \`${s.step}\`, units declared and fee paid`, int(v.declared.mem), int(v.declared.cpu), tada(execFee([v.declared])), tada(s.fee)]);
  }
  return table(['Source', 'Memory', 'Steps', 'Execution fee (tADA)', 'Whole fee (tADA)'], ['l', 'r', 'r', 'r', 'r'], rows);
}

function refusalsTable(r: Results): string {
  return table(
    ['Contract', 'Case', 'What was changed', 'Local evaluation', 'Ogmios'],
    ['l', 'l', 'l', 'l', 'l'],
    r.refusals.map((f) => [f.contract, `\`${f.case}\``, REFUSAL_TEXT[`${f.contract}/${f.case}`] ?? '', f.local, ogmiosBrief(f.ogmios)]),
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

/** ", <what> in <link to the step's transaction>", if the step is confirmed; links go to transactions only, whose explorer pattern is known. */
function madeIn(r: Results, step: string, what: string): string {
  const s = r.steps.find((x) => x.step === step && x.status === 'confirmed');
  return s ? `, ${what} in [\`${short(s.txHash)}\`](${explorerLink(ENTRY.network, s.txHash)})` : '';
}

function addressesTable(r: Results): string {
  const hash = (name: string): string | undefined => r.scripts.find((s) => s.name === name)?.hash;
  const rows: string[][] = [];
  if (r.operator) rows.push(['Operator (Ed25519 key: collateral, funding)', addressLink(ENTRY.network, r.operator)]);
  if (r.key) rows.push(['ML-DSA-44 public key', `${int(r.key.pk.length / 2)} bytes, blake2b-256 \`${r.key.keyHash}\` (the key itself is in \`results/${ENTRY.network.name}.json\`)`]);
  const vault = hash('vault');
  if (vault) rows.push(['Vault address', addressLink(ENTRY.network, scriptAddress(fromHex(vault)))]);
  const spend = hash('account-spend');
  if (spend) rows.push(['ML-DSA address (account-spend; the datum names the key)', addressLink(ENTRY.network, scriptAddress(fromHex(spend)))]);
  const verify = hash('account-verify');
  if (verify) {
    const stake = rewardAddress(fromHex(verify));
    rows.push(["account-verify's stake address", `\`${stake}\`${madeIn(r, 'publish:register', 'registered')}`]);
  }
  const mint = hash('pq-mint');
  if (mint) rows.push(['Token policy (pq-mint for this key)', `\`${mint}\`${madeIn(r, 'mint:token', 'token minted')}`]);
  return table(['', ''], ['l', 'l'], rows);
}

function headroomTable(h: Headroom): string {
  const rows: (string | number)[][] = [];
  const add = (name: string, s: Shape): void => {
    for (const [what, k, limit] of [
      ['memory', 'mem', h.limits.mem],
      ['steps', 'cpu', h.limits.cpu],
    ] as const) {
      const st = s[k];
      rows.push([name, what, int(st.min), int(st.median), int(st.p99), int(st.max), int(limit), `${int(limit - st.max)} (${pct((limit - st.max) / limit)})`]);
    }
  };
  add('vault', h.vault);
  add('account (account-verify and three account-spend)', h.account);
  return table(['Transaction', 'Units', 'Min', 'Median', '99th percentile', 'Max', 'Limit', 'Smallest spare'], ['l', 'l', 'r', 'r', 'r', 'r', 'r', 'r'], rows);
}

/** The generated block, markers included. */
export function renderResults(r: Results, h: Headroom, rec: ChallengeRecord): string {
  const steps = confirmedSteps(r);
  const parts = [
    BEGIN,
    `<!-- Generated by \`node src/report.ts\` from results/${ENTRY.network.name}.json, results/headroom.json and the challenge's results.jsonl. Do not edit by hand. -->`,
    '',
    `### Transactions (${steps.length}, all confirmed on ${ENTRY.network.name})`,
    '',
    'The fee is what the chain charged, taken apart: "Execution" is the declared units at 0.0577 lovelace a memory unit and 0.0000721 a step, rounded up; "Size" is 44 lovelace a byte plus 155,381; "Reference scripts" is the rest, which is 15 lovelace a byte of the reference scripts the transaction uses (`test/report.test.ts` checks that it is exactly that).',
    '',
    stepsTable(steps),
    '',
    '### Every script run',
    '',
    '"Used" is what evaluation of the exact submitted transaction reported: the judge\'s evaluator on the demo\'s model of the script context ("local") and the ledger\'s evaluator through Ogmios. "Declared" is what the transaction carries and pays for.',
    '',
    scriptsRunTable(steps),
    '',
    '### The vault, three ways',
    '',
    vaultThreeWays(r, steps, rec),
    '',
    `### Refused, never submitted (${r.refusals.length})`,
    '',
    'Each case was built as a real transaction against outputs on chain, evaluated by the judge\'s evaluator and by Ogmios, and refused by both. Ogmios error 3010 means a script failed.',
    '',
    refusalsTable(r),
    '',
    '### Scripts',
    '',
    scriptsTable(r),
    '',
    '### Keys and addresses',
    '',
    addressesTable(r),
    '',
    `### Headroom: ${int(h.n)} keys and signatures`,
    '',
    `Over the limits: ${h.vault.overLimit} of ${int(h.n)} vault transactions and ${h.account.overLimit} of ${int(h.n)} account transactions. Worst vault sample: key ${h.vault.worst.key}; worst account sample: key ${h.account.worst.key}.`,
    '',
    headroomTable(h),
    END,
  ];
  return parts.join('\n');
}

export function loadInputs(): { r: Results; h: Headroom; rec: ChallengeRecord } {
  const file = committedResults(ENTRY);
  const r = parseResults(readFileSync(file, 'utf8'), file, ENTRY);
  const h = JSON.parse(readFileSync(join(ENTRY.root, 'results/headroom.json'), 'utf8')) as Headroom;
  return { r, h, rec: readChallengeRecord() };
}

function main(args: string[]): number {
  const { r, h, rec } = loadInputs();
  return writeOrCheck(join(ENTRY.root, 'README.md'), renderResults(r, h, rec), args);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
