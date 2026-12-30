// The write-up's generated part: `node src/report.ts` rewrites the part of
// README.md between the results markers from results/preview.json,
// results/headroom.json, contracts/build/scripts.json and the challenge's
// results.jsonl (the record's own scoring rows); `node src/report.ts
// --check` only says whether README.md is current and exits 1 if it is not.
// Nothing in the tables is typed by hand. Before the run on preview there
// is no results/preview.json (or it records nothing), and the block says
// so. A step still pending is an error: the write-up shows confirmed
// transactions only.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT } from '../../lib/src/entry.ts';
import { fromHex } from '../../lib/src/hex.ts';
import type { Units } from '../../lib/src/judge.ts';
import { addressLink, BEGIN, END, execFee, feeParts, int, ogmiosBrief, pct, reencodedNote, short, table, tada, tadaOf, txLink, writeOrCheck } from '../../lib/src/report.ts';
import { committedResults, emptyResults, explorerLink, parseResults, type Results, type ScriptEntry, type StepRecord } from '../../lib/src/results.ts';
import { rewardAddress, scriptAddress } from '../../lib/src/wallet.ts';
import { ENTRY } from './entry.ts';
import type { Headroom, Shape } from './headroom.ts';

/** The record this demo ran (verifier/PROVENANCE.md). The challenge's final record is a later one. */
export const RAN = 'cardanochest-shared-prefix';

/** The demo's record in the challenge's results.jsonl: `submission`'s promoted line, and the promoted line it builds on. */
export type ChallengeRecord = {
  submission: string;
  by: string;
  pr: number;
  buildsOn: string;
  buildsOnBy: string;
  buildsOnPr: number;
  value: number;
  runs: { feeRatio: number; wrapperFee: number; wrapperExecFee: number }[];
};

export function readChallengeRecord(file = join(REPO_ROOT, 'challenges/plutus-slh-dsa/results.jsonl'), submission = RAN): ChallengeRecord {
  const rows = readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l));
  const promoted = rows.filter((r) => r.status === 'promoted');
  const rec = promoted.find((r) => r.submission === submission);
  if (rec === undefined) throw new Error(`${file} has no promoted line for ${submission}`);
  const base = promoted.find((r) => r.submission === rec.builds_on);
  if (base === undefined) throw new Error(`${file} has no promoted line for ${rec.builds_on}, which the record builds on`);
  return {
    submission: rec.submission,
    by: rec.by,
    pr: rec.pr,
    buildsOn: rec.builds_on,
    buildsOnBy: base.by,
    buildsOnPr: base.pr,
    value: rec.value,
    runs: rec.runs.map((x: any) => ({
      feeRatio: x.metrics.fee_ratio,
      wrapperFee: x.metrics.fidelity_wrapper_fee,
      wrapperExecFee: x.metrics.fidelity_wrapper_exec_fee,
    })),
  };
}

/** What each step did, in a few words. */
const STEP_TEXT: Record<string, string> = {
  setup: 'made the operator a 10 tADA collateral output',
  'publish:register': "registered account-verify's stake credential (its certifying branch ran)",
  'publish:vault-ref': 'published the vault as a reference script',
  'publish:account-refs': 'published account-verify and account-spend as reference scripts',
  'vault:lock': 'locked 10 tADA twice at the vault, datum the SLH-DSA public key',
  'vault:spend-1': 'spent the first locked output: one SLH-DSA verification',
  'vault:spend-2': 'spent the second locked output with its own signature',
  'account:fund': 'paid three 5 tADA outputs to the SLH-DSA address',
  'account:spend': 'spent all three with one SLH-DSA signature',
  'mint:token': "minted one `SLH-DSA-128s` token under the key's own policy",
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

/** The steps that carry an SLH-DSA signature, linked from the summary. */
const SIGNED_STEPS = ['vault:spend-1', 'vault:spend-2', 'account:spend', 'mint:token'];

const sameUnits = (a: Units, b: Units): boolean => a.mem === b.mem && a.cpu === b.cpu;
const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const count = (n: number): string => WORDS[n] ?? int(n);

function confirmedSteps(r: Results): (StepRecord & { slot: number })[] {
  for (const s of r.steps) if (s.status !== 'confirmed' || s.slot === undefined) throw new Error(`${s.step} (${s.txHash}) is ${s.status}, not confirmed: the write-up shows confirmed transactions only`);
  return r.steps as (StepRecord & { slot: number })[];
}

function summary(r: Results, steps: StepRecord[]): string {
  if (steps.length === 0)
    return 'Not yet run on preview: `results/preview.json` records no transaction and no refusal. The tables below that need the chain are empty until the run; the headroom study, the scripts and the challenge\'s numbers are already here.';
  const fees = steps.reduce((a, s) => a + BigInt(s.fee), 0n);
  const runs = steps.flatMap((s) => s.scripts);
  const lines = [
    `The demo made ${count(steps.length)} transaction${steps.length === 1 ? '' : 's'} on preview, every one confirmed, for ${tada(fees)} tADA in fees.`,
    `On ${runs.every((x) => sameUnits(x.local, x.ogmios)) ? 'every' : 'not every'} script run the local evaluation and Ogmios gave the same units; ` +
      `${steps.every((s) => s.resigns === 0) ? 'no transaction needed a second signature' : 'some transaction needed a second signature'}.`,
    `${count(r.refusals.length)[0].toUpperCase()}${count(r.refusals.length).slice(1)} tampered transaction${r.refusals.length === 1 ? ' was' : 's were'} refused` +
      `${r.refusals.every((f) => f.local === 'error' && f.ogmios.startsWith('Ogmios 3010')) ? ' by both evaluators' : ''} and never submitted.`,
    '',
    ...SIGNED_STEPS.filter((name) => steps.some((s) => s.step === name)).map((name) => {
      const s = steps.find((x) => x.step === name)!;
      return `- [\`${name}\`](${explorerLink(ENTRY.network, s.txHash)}): ${STEP_TEXT[name]}; ${int(s.bytes)} bytes, fee ${tada(s.fee)} tADA.`;
    }),
  ];
  return lines.join('\n');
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

function scriptsTable(scripts: ScriptEntry[], onChain: boolean): string {
  return table(
    ['Script', 'Hash', 'Size (bytes)', 'Reference-script output'],
    ['l', 'l', 'r', 'l'],
    scripts.map((s) => {
      const ref =
        s.refUtxo === null
          ? onChain
            ? 'carried in the transaction'
            : '–'
          : `[\`${short(s.refUtxo.split('#')[0])}#${s.refUtxo.split('#')[1]}\`](${explorerLink(ENTRY.network, s.refUtxo.split('#')[0])})`;
      return [s.name, `\`${s.hash}\``, int(s.bytes), ref];
    }),
  );
}

/** ", <what> in <link to the step's transaction>", if the step is confirmed. */
function madeIn(r: Results, step: string, what: string): string {
  const s = r.steps.find((x) => x.step === step && x.status === 'confirmed');
  return s ? `, ${what} in [\`${short(s.txHash)}\`](${explorerLink(ENTRY.network, s.txHash)})` : '';
}

function addressesTable(r: Results): string {
  const hash = (name: string): string | undefined => r.scripts.find((s) => s.name === name)?.hash;
  const rows: string[][] = [];
  if (r.operator) rows.push(['Operator (Ed25519 key: collateral, funding)', addressLink(ENTRY.network, r.operator)]);
  if (r.key) rows.push(['SLH-DSA-SHA2-128s public key', `\`${r.key.pk}\` (${int(r.key.pk.length / 2)} bytes), blake2b-256 \`${r.key.keyHash}\``]);
  const vault = hash('vault');
  if (vault) rows.push(['Vault address', addressLink(ENTRY.network, scriptAddress(fromHex(vault)))]);
  const spend = hash('account-spend');
  if (spend) rows.push(['SLH-DSA address (account-spend; the datum names the key)', addressLink(ENTRY.network, scriptAddress(fromHex(spend)))]);
  const verify = hash('account-verify');
  if (verify) rows.push(["account-verify's stake address", `\`${rewardAddress(fromHex(verify))}\`${madeIn(r, 'publish:register', 'registered')}`]);
  const mint = hash('pq-mint');
  if (mint) rows.push(['Token policy (pq-mint for this key)', `\`${mint}\`${madeIn(r, 'mint:token', 'token minted')}`]);
  return table(['', ''], ['l', 'l'], rows);
}

const KINDS = (h: Headroom): [string, Shape][] => [
  ['vault spend', h.vault],
  ['account spend (account-verify and three account-spend)', h.account],
  ['mint (pq-mint and account-verify)', h.mint],
];

function headroomUnitsTable(h: Headroom): string {
  const rows: (string | number)[][] = [];
  for (const [name, s] of KINDS(h))
    for (const [what, k, limit] of [
      ['memory', 'mem', h.limits.mem],
      ['steps', 'cpu', h.limits.cpu],
    ] as const) {
      const st = s[k];
      rows.push([name, what, int(st.min), int(st.median), int(st.p99), int(st.max), int(limit), `${int(limit - st.max)} (${pct((limit - st.max) / limit)})`]);
    }
  return table(['Transaction', 'Units', 'Min', 'Median', '99th percentile', 'Max', 'Limit', 'Smallest spare'], ['l', 'l', 'r', 'r', 'r', 'r', 'r', 'r'], rows);
}

function headroomSizeTable(h: Headroom): string {
  return table(
    ['Transaction', 'Size without the key witness (bytes)', 'With it, at most', 'Limit', 'Smallest spare', 'Fee (tADA), min / median / max'],
    ['l', 'r', 'r', 'r', 'r', 'r'],
    KINDS(h).map(([name, s]) => {
      const most = s.bytes.max + h.keyWitnessBytes;
      return [
        name,
        s.bytes.min === s.bytes.max ? int(s.bytes.max) : `${int(s.bytes.min)} to ${int(s.bytes.max)}`,
        int(most),
        int(h.maxTxBytes),
        `${int(h.maxTxBytes - most)} (${pct((h.maxTxBytes - most) / h.maxTxBytes)})`,
        `${tada(BigInt(s.fee.min))} / ${tada(BigInt(s.fee.median))} / ${tada(BigInt(s.fee.max))}`,
      ];
    }),
  );
}

const signedPct = (bips: number): string => `${bips < 0 ? '−' : '+'}${(Math.abs(bips) / 100).toFixed(2)}%`;

/** The generated block, markers included. */
export function renderResults(r: Results, h: Headroom, rec: ChallengeRecord, built: ScriptEntry[]): string {
  const steps = confirmedSteps(r);
  const ran = steps.length > 0;
  const none = (what: string): string => `None yet: ${what} once the demo has run on preview.`;
  const drift = KINDS(h).map(([, s]) => s.drift);
  const parts = [
    BEGIN,
    "<!-- Generated by `node src/report.ts` from results/preview.json, results/headroom.json, contracts/build/scripts.json and the challenge's results.jsonl. Do not edit by hand. -->",
    '',
    `### On preview`,
    '',
    summary(r, steps),
    '',
    `### Transactions (${steps.length}${ran ? ', all confirmed on preview' : ''})`,
    '',
    ran
      ? [
          'The fee is what the chain charged, taken apart: "Execution" is the declared units at 0.0577 lovelace a memory unit and 0.0000721 a step, rounded up; "Size" is 44 lovelace a byte plus 155,381; "Reference scripts" is the rest, which is 15 lovelace a byte of the reference scripts the transaction uses.',
          '',
          stepsTable(steps),
          ...(reencodedNote(steps) === '' ? [] : ['', reencodedNote(steps)]),
        ].join('\n')
      : none('each transaction, its size and its fee taken apart are listed here'),
    '',
    '### Every script run',
    '',
    ran
      ? [
          '"Used" is what evaluation of the exact submitted transaction reported: the judge\'s evaluator on the demo\'s model of the script context ("local") and the ledger\'s evaluator through Ogmios. "Declared" is what the transaction carries and pays for.',
          '',
          scriptsRunTable(steps),
        ].join('\n')
      : none('each script run, with the units used and declared, is listed here'),
    '',
    '### The vault, three ways',
    '',
    vaultThreeWays(r, steps, rec),
    '',
    `### Refused, never submitted (${r.refusals.length})`,
    '',
    r.refusals.length > 0
      ? [
          "Each case was built as a real transaction against outputs on chain, evaluated by the judge's evaluator and by Ogmios, and refused by both. Ogmios error 3010 means a script failed.",
          '',
          refusalsTable(r),
        ].join('\n')
      : none('the tampered transactions and how each evaluator refused them are listed here'),
    '',
    '### Scripts',
    '',
    r.scripts.length > 0 ? scriptsTable(r.scripts, true) : scriptsTable(built, false),
    '',
    '### Keys and addresses',
    '',
    r.operator ? addressesTable(r) : none('the operator, the SLH-DSA public key and the addresses are listed here'),
    '',
    `### Headroom: ${int(h.n)} keys`,
    '',
    `Each of ${int(h.n)} fresh keys signed the demo's three kinds of signed transaction, each settled offline as the demo settles it (\`src/headroom.ts\`). ` +
      `Over a limit: ${h.vault.overLimit} vault spends, ${h.account.overLimit} account spends and ${h.mint.overLimit} mints of ${int(h.n)}. ` +
      `From the first draft to the signed transaction the verifier's units moved by between ${signedPct(Math.min(...drift.map((d) => d.min)))} and ${signedPct(Math.max(...drift.map((d) => d.max)))}; ` +
      `the declared units are the first draft's plus ${(h.marginBips / 100).toFixed(0)}%.`,
    '',
    headroomUnitsTable(h),
    '',
    `Size: the operator's key witness adds at most ${h.keyWitnessBytes} bytes. The fee is what preview's protocol parameters charge for that transaction.`,
    '',
    headroomSizeTable(h),
    END,
  ];
  return parts.join('\n');
}

export const EMPTY_RESULTS: Results = emptyResults(ENTRY.network);

export function loadInputs(): { r: Results; h: Headroom; rec: ChallengeRecord; built: ScriptEntry[] } {
  const file = committedResults(ENTRY);
  const r = existsSync(file) ? parseResults(readFileSync(file, 'utf8'), file, ENTRY) : structuredClone(EMPTY_RESULTS);
  const h = JSON.parse(readFileSync(join(ENTRY.root, 'results/headroom.json'), 'utf8')) as Headroom;
  const listed: { name: string; hash: string; bytes: number }[] = JSON.parse(readFileSync(join(ENTRY.root, 'contracts/build/scripts.json'), 'utf8'));
  return { r, h, rec: readChallengeRecord(), built: listed.map((s) => ({ ...s, refUtxo: null })) };
}

function main(args: string[]): number {
  const { r, h, rec, built } = loadInputs();
  return writeOrCheck(join(ENTRY.root, 'README.md'), renderResults(r, h, rec, built), args);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
