// The three entries' vault spends side by side: `node lib/src/compare.ts`
// (from outcomes/) rewrites the part of outcomes/README.md between the
// compare markers; with --check it only says whether that part is current
// and exits 1 if it is not. Every number comes from an entry's files: its
// results/preview.json (the transaction, its size, units and fee, and the
// key's public half), contracts/build/scripts.json (the vault's size),
// verifier/program.flat.hex and verifier/PROVENANCE.md (the record), and its
// scheme module's PK_BYTES, SIG_BYTES and LEAVES.
//
// Only one entry can be registered per process (entry.ts), and every
// entry's src/entry.ts registers itself on import, as do the two bool
// entries' scheme modules. So this module imports no entry: it starts one
// short child process per entry that imports the entry's src/entry.ts and
// scheme module and prints the entry description and the constants as JSON;
// the results file is then parsed here with the entry's keyField.

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { B, serialiseData } from './data.ts';
import type { Entry } from './entry.ts';
import { LIB_ROOT } from './entry.ts';
import type { Units } from './judge.ts';
import { int, pct, table, tada, txLink } from './report.ts';
import { parseResults, type StepRecord } from './results.ts';
import { MAX_TX_BYTES, TX_LIMITS } from './settle.ts';

export const COMPARE_BEGIN = '<!-- compare:begin -->';
export const COMPARE_END = '<!-- compare:end -->';

/** outcomes/: the entries' parent directory. */
const OUTCOMES = join(LIB_ROOT, '..');

/** What no file of an entry says: the scheme's full name and kind, its scheme module, and which step is its first vault spend. */
export const COMPARED = [
  { slug: 'plutus-ml-dsa-44', scheme: 'ML-DSA-44', kind: 'lattice', module: 'mldsa.ts', spend: 'vault:spend-1' },
  { slug: 'plutus-slh-dsa', scheme: 'SLH-DSA-SHA2-128s', kind: 'hash-based, stateless', module: 'slhdsa.ts', spend: 'vault:spend-1' },
  { slug: 'aiken-lms', scheme: 'LMS', kind: 'hash-based, stateful', module: 'lms.ts', spend: 'spend:1' },
] as const;

/** One entry's row: its scheme, key and signature sizes, its record, and its first vault spend. */
export type CompareRow = {
  slug: string;
  scheme: string;
  kind: string;
  pkBytes: number;
  sigBytes: number;
  /** The scheme module's LEAVES, for a stateful scheme; null otherwise. */
  leaves: number | null;
  record: string;
  verifierBytes: number;
  vaultBytes: number;
  spend: StepRecord;
  units: Units;
};

type Described = { entry: Entry; PK_BYTES: number; SIG_BYTES: number; LEAVES?: number };

const CHILD = `
const e = await import(process.env.COMPARE_ENTRY);
const m = await import(process.env.COMPARE_MODULE);
process.stdout.write(JSON.stringify({ entry: e.ENTRY, PK_BYTES: m.PK_BYTES, SIG_BYTES: m.SIG_BYTES, LEAVES: m.LEAVES }));
`;

/** The entry's description and its scheme module's constants, from a child process that registers that entry alone. */
function describe(slug: string, module: string): Described {
  const src = join(OUTCOMES, slug, 'src');
  const out = execFileSync(process.execPath, ['--input-type=module', '--no-warnings', '-e', CHILD], {
    env: { ...process.env, COMPARE_ENTRY: pathToFileURL(join(src, 'entry.ts')).href, COMPARE_MODULE: pathToFileURL(join(src, module)).href },
    stdio: ['ignore', 'pipe', 'inherit'],
    encoding: 'utf8',
  });
  const d = JSON.parse(out) as Described;
  if (d.entry?.slug !== slug || !Number.isInteger(d.PK_BYTES) || !Number.isInteger(d.SIG_BYTES)) throw new Error(`${slug}: ${module} or src/entry.ts did not give PK_BYTES, SIG_BYTES and the entry`);
  return d;
}

/** Reads one entry's row from its files. */
export function loadRow(c: (typeof COMPARED)[number]): CompareRow {
  const d = describe(c.slug, c.module);
  const root = d.entry.root;
  const file = join(root, 'results/preview.json');
  const r = parseResults(readFileSync(file, 'utf8'), file, d.entry.keyField);
  if (r.key === null) throw new Error(`${file} records no ${d.entry.keyField} key`);
  if (r.key.pk.length !== 2 * d.PK_BYTES) throw new Error(`${file}: the key is ${r.key.pk.length / 2} bytes, but ${c.module} says PK_BYTES = ${d.PK_BYTES}`);
  const spend = r.steps.find((s) => s.step === c.spend);
  if (spend === undefined || spend.status !== 'confirmed') throw new Error(`${file} has no confirmed ${c.spend}`);
  const provenance = readFileSync(join(root, 'verifier/PROVENANCE.md'), 'utf8');
  const record = /^\| Submission \| `([^`]+)` \|/m.exec(provenance)?.[1];
  if (record === undefined) throw new Error(`${c.slug}/verifier/PROVENANCE.md names no submission`);
  const hex = readFileSync(d.entry.verifierHex, 'utf8').replace(/\s/g, '');
  const built = JSON.parse(readFileSync(join(root, 'contracts/build/scripts.json'), 'utf8')) as { name: string; bytes: number }[];
  const vault = built.find((b) => b.name === 'vault');
  if (vault === undefined) throw new Error(`${c.slug}/contracts/build/scripts.json has no vault`);
  const units = spend.scripts.reduce((a, s) => ({ mem: a.mem + s.declared.mem, cpu: a.cpu + s.declared.cpu }), { mem: 0, cpu: 0 });
  return {
    slug: c.slug,
    scheme: c.scheme,
    kind: c.kind,
    pkBytes: d.PK_BYTES,
    sigBytes: d.SIG_BYTES,
    leaves: d.LEAVES ?? null,
    record,
    verifierBytes: hex.length / 2,
    vaultBytes: vault.bytes,
    spend,
    units,
  };
}

/** The three entries' rows, in the order of COMPARED. */
export const loadRows = (): CompareRow[] => COMPARED.map(loadRow);

/** The bytes a signature of this size takes in a redeemer: a Plutus bytestring, in 64-byte chunks with their headers past 64 bytes. */
export const sigDataBytes = (sigBytes: number): number => serialiseData(B(new Uint8Array(sigBytes))).length;

const share = (n: number, limit: number): string => `${int(n)} (${pct(n / limit)})`;
const times = (a: bigint, b: bigint): string => (Number(a) / Number(b)).toFixed(2);

/** The block between the compare markers, markers included. Throws if the numbers no longer support a sentence below the table. */
export function renderCompare(rows: CompareRow[]): string {
  const by = (slug: string): CompareRow => {
    const r = rows.find((x) => x.slug === slug);
    if (r === undefined) throw new Error(`no row for ${slug}`);
    return r;
  };
  const [ml, slh, lms] = COMPARED.map((c) => by(c.slug));
  const memShare = (r: CompareRow): number => r.units.mem / TX_LIMITS.mem;
  const cpuShare = (r: CompareRow): number => r.units.cpu / TX_LIMITS.cpu;
  const peak = (r: CompareRow): number => Math.max(memShare(r), cpuShare(r));
  const sizeShare = (r: CompareRow): number => r.spend.bytes / MAX_TX_BYTES;

  const head = [
    'Scheme',
    'Kind',
    'Public key (bytes)',
    'Signature (bytes)',
    'Record, verifier flat (bytes)',
    'Vault script (bytes)',
    'Spend on chain (bytes)',
    `Memory (of ${int(TX_LIMITS.mem)})`,
    `Steps (of ${int(TX_LIMITS.cpu)})`,
    'Fee (tADA)',
    'Transaction',
  ];
  const body = rows.map((r) => [
    `[${r.scheme}](${r.slug}/)`,
    r.kind,
    int(r.pkBytes),
    int(r.sigBytes),
    `\`${r.record}\`, ${int(r.verifierBytes)}`,
    int(r.vaultBytes),
    int(r.spend.bytes),
    share(r.units.mem, TX_LIMITS.mem),
    share(r.units.cpu, TX_LIMITS.cpu),
    tada(r.spend.fee),
    txLink(r.spend.txHash),
  ]);

  // Each sentence is checked against the numbers before it is written.
  const room = MAX_TX_BYTES - slh.spend.bytes;
  const slhSig = sigDataBytes(slh.sigBytes);
  const fees = rows.map((r) => BigInt(r.spend.fee));
  const cheapest = rows[fees.indexOf(fees.reduce((a, b) => (b < a ? b : a)))];
  const checks: [boolean, string][] = [
    [peak(ml) > 0.9 && peak(ml) > sizeShare(ml), 'ML-DSA-44 is no longer bound by its execution budget'],
    [peak(slh) < 0.5 && peak(lms) < 0.5, 'SLH-DSA or LMS uses half of a budget limit or more'],
    [slhSig > room, 'a second SLH-DSA signature now fits in the spend'],
    [cheapest === lms && lms.leaves !== null, 'LMS is not the cheapest spend, or lms.ts gives no LEAVES'],
  ];
  for (const [ok, what] of checks) if (!ok) throw new Error(`the text below the table would be wrong: ${what}`);

  // Grouped by step name: "`vault:spend-1` for ML-DSA-44 and SLH-DSA-SHA2-128s, `spend:1` for LMS".
  const bySpend = new Map<string, string[]>();
  for (const c of COMPARED) bySpend.set(c.spend, [...(bySpend.get(c.spend) ?? []), c.scheme]);
  const which = [...bySpend].map(([spend, schemes]) => `\`${spend}\` for ${schemes.length === 1 ? schemes[0] : `${schemes.slice(0, -1).join(', ')} and ${schemes.at(-1)}`}`).join(', ');
  const text = [
    `Each row is the entry's first vault spend as it ran on preview (${which}). The key, signature and record sizes come from each entry's scheme module and \`verifier/\`, the vault's size from its \`contracts/build/scripts.json\`, the rest from its \`results/preview.json\`. Memory and steps are the units the transaction declared, with their share of preview's per-transaction limits; a transaction may also be at most ${int(MAX_TX_BYTES)} bytes.`,
    '',
    table(head, ['l', 'l', 'r', 'r', 'l', 'r', 'r', 'r', 'r', 'r', 'l'], body),
    '',
    `For ${ml.scheme} the execution budget is what binds: the spend uses ${pct(memShare(ml))} of the memory limit and ${pct(cpuShare(ml))} of the steps, leaving ${pct(1 - memShare(ml))} of the memory for anything else, while the transaction is only ${pct(sizeShare(ml))} of the size limit. ` +
      `${slh.scheme} and ${lms.scheme} are not close to any limit with one signature: at most ${pct(peak(slh))} and ${pct(peak(lms))} of either budget limit, and ${pct(sizeShare(slh))} and ${pct(sizeShare(lms))} of the size limit. ` +
      `What stops a second ${slh.scheme} signature in one spend is the transaction's size: in a redeemer the ${int(slh.sigBytes)}-byte signature takes ${int(slhSig)} bytes (a Plutus bytestring, in 64-byte chunks each with its header), more than the ${int(room)} bytes the spend leaves.`,
    '',
    `${lms.scheme} is the cheapest: the fee of ${ml.scheme} is ${times(BigInt(ml.spend.fee), BigInt(lms.spend.fee))} times that of ${lms.scheme}, and the fee of ${slh.scheme} ${times(BigInt(slh.spend.fee), BigInt(lms.spend.fee))} times. ` +
      `But its key is one-time per leaf: each of the key's ${int(lms.leaves!)} leaves may sign one message only, so the signer must keep state of the leaves it has used, which the two stateless schemes do not need.`,
  ];
  return [COMPARE_BEGIN, ...text, COMPARE_END].join('\n');
}

/** Replaces the block between the compare markers (inclusive) with `block`; the markers must appear once each, in order. */
export function replaceCompare(doc: string, block: string): string {
  const b = doc.indexOf(COMPARE_BEGIN);
  const e = doc.indexOf(COMPARE_END);
  if (b < 0 || e < b || doc.indexOf(COMPARE_BEGIN, b + 1) >= 0 || doc.indexOf(COMPARE_END, e + 1) >= 0)
    throw new Error(`the document needs one ${COMPARE_BEGIN} followed by one ${COMPARE_END}`);
  return doc.slice(0, b) + block + doc.slice(e + COMPARE_END.length);
}

/** `node lib/src/compare.ts [--check]` on this README: writes the block, or with --check says whether it is current. Returns the exit code: 1 if --check finds it stale. */
export function compareMain(args: string[], readme: string = join(OUTCOMES, 'README.md'), block: string = renderCompare(loadRows())): number {
  const doc = readFileSync(readme, 'utf8');
  const next = replaceCompare(doc, block);
  if (args.includes('--check')) {
    if (next !== doc) {
      console.error(`${readme} is not current: run node lib/src/compare.ts`);
      return 1;
    }
    console.log(`${readme} is current`);
    return 0;
  }
  if (next !== doc) writeFileSync(readme, next);
  console.log(`${readme} ${next === doc ? 'unchanged' : 'updated'}`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = compareMain(process.argv.slice(2));
