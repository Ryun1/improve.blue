// What every entry's report shares: the ledger's fee arithmetic (to take a
// recorded fee apart), amounts and links as the write-ups print them,
// Markdown tables, and the generated block of a README between the results
// markers. An entry's own src/report.ts renders its tables with these.

import { readFileSync, writeFileSync } from 'node:fs';
import type { Units } from './judge.ts';
import type { Network } from './network.ts';
import { explorerLink, type StepRecord } from './results.ts';

export const BEGIN = '<!-- results:begin -->';
export const END = '<!-- results:end -->';

// The protocol parameters of both networks (as in lib/test/fixtures/*-protocol-params.json):
// 0.0577 lovelace a memory unit, 0.0000721 a step, 44 a byte plus 155,381.
const PRICE_MEM_PER_1E7 = 577_000n;
const PRICE_CPU_PER_1E7 = 721n;
export const FEE_PER_BYTE = 44n;
export const FEE_FIXED = 155_381n;

/** The ledger's size fee for a transaction of this many bytes. */
export function sizeFee(bytes: number): bigint {
  return FEE_PER_BYTE * BigInt(bytes) + FEE_FIXED;
}

/** A fee taken apart: execution (declared units), size (of the copy that was signed, which is the one the fee was computed for), and the rest, which is the reference scripts' fee. */
export function feeParts(s: StepRecord): { exec: bigint; size: bigint; refScripts: bigint } {
  const exec = execFee(s.scripts.map((x) => x.declared));
  const size = sizeFee(s.signedBytes ?? s.bytes);
  return { exec, size, refScripts: BigInt(s.fee) - exec - size };
}

/** The ledger's execution fee for these units: the prices applied to the total, rounded up. */
export function execFee(units: Units[]): bigint {
  const mem = units.reduce((a, u) => a + BigInt(u.mem), 0n);
  const cpu = units.reduce((a, u) => a + BigInt(u.cpu), 0n);
  const num = mem * PRICE_MEM_PER_1E7 + cpu * PRICE_CPU_PER_1E7;
  return (num + 9_999_999n) / 10_000_000n;
}

/** An integer with thousands separators. */
export const int = (n: number | bigint): string => n.toLocaleString('en');
/** Lovelace as tADA with six decimals. */
export const tada = (lovelace: bigint | string): string => {
  const l = BigInt(lovelace);
  return `${l / 1_000_000n}.${String(l % 1_000_000n).padStart(6, '0')}`;
};
/** A fractional lovelace amount (the judge's) as tADA with six decimals. */
export const tadaOf = (lovelace: number): string => tada(BigInt(Math.round(lovelace)));
/** A fraction as a percentage with two decimals. */
export const pct = (x: number): string => `${(x * 100).toFixed(2)}%`;
/** A hash shortened to its first 8 and last 4 digits. */
export const short = (hash: string): string => `${hash.slice(0, 8)}…${hash.slice(-4)}`;
/** A Markdown link to a transaction on the network's explorer. */
export const txLink = (network: Network, hash: string): string => `[\`${short(hash)}\`](${explorerLink(network, hash)})`;
/** A Markdown link to an address on the network's explorer. */
export const addressLink = (network: Network, addr: string): string => `[\`${addr.slice(0, 16)}…${addr.slice(-6)}\`](${network.explorer}/address/${addr})`;
const row = (cells: (string | number)[]): string => `| ${cells.join(' | ')} |`;
/** A Markdown table; align gives each column's alignment, left or right. */
export const table = (head: string[], align: ('l' | 'r')[], rows: (string | number)[][]): string =>
  [row(head), row(align.map((a) => (a === 'r' ? '---:' : '---'))), ...rows.map(row)].join('\n');

/** Ogmios's refusal, briefly: its code and the scripts it names (the stored text may be cut short). */
export function ogmiosBrief(text: string): string {
  const code = /^Ogmios (\d+)/.exec(text)?.[1] ?? '?';
  const failed = [...text.matchAll(/"validator":\{"index":(\d+),"purpose":"(\w+)"\}/g)].map((m) => `${m[2]}#${m[1]}`);
  const cut = text.length >= 1000 ? ', …' : '';
  return `${code}: ${failed.length > 0 ? `${failed.join(', ')}${cut} failed` : 'refused'}`;
}

/** Replaces the block between the markers (inclusive) with `block`; the markers must appear once each, in order. */
export function replaceBlock(doc: string, block: string): string {
  const b = doc.indexOf(BEGIN);
  const e = doc.indexOf(END);
  if (b < 0 || e < b || doc.indexOf(BEGIN, b + 1) >= 0 || doc.indexOf(END, e + 1) >= 0) throw new Error(`the document needs one ${BEGIN} followed by one ${END}`);
  return doc.slice(0, b) + block + doc.slice(e + END.length);
}

/**
 * An entry's `node src/report.ts [--check]`: puts `block` into the README
 * between the markers, or with --check only says whether it is there
 * already. Returns the exit code: 1 if --check finds the README stale.
 */
export function writeOrCheck(readme: string, block: string, args: string[]): number {
  const doc = readFileSync(readme, 'utf8');
  const next = replaceBlock(doc, block);
  if (args.includes('--check')) {
    if (next !== doc) {
      console.error('README.md is not current: run node src/report.ts');
      return 1;
    }
    console.log('README.md is current');
    return 0;
  }
  if (next !== doc) writeFileSync(readme, next);
  console.log(next === doc ? 'README.md unchanged' : 'README.md updated');
  return 0;
}

/**
 * A paragraph for a report whose results hold transactions whose copy on
 * chain differs in size from the copy the demo signed ('' when there are none).
 */
export function reencodedNote(steps: { step: string; bytes: number; signedBytes?: number }[]): string {
  const changed = steps.filter((s) => s.signedBytes !== undefined && s.signedBytes !== s.bytes);
  if (changed.length === 0) return '';
  const list = changed.map((s) => `\`${s.step}\` (signed ${int(s.signedBytes!)} bytes, on chain ${int(s.bytes)})`).join(', ');
  return (
    `Sizes are those of the chain's copies. ${changed.length === 1 ? 'One transaction differs' : `${changed.length} transactions differ`} in size, by a few bytes, from the copy the demo signed and submitted: ${list}. ` +
    "The transaction hash is the same, so the body is the same. In the three cases seen so far, the chain's witness set lacks set tags (CBOR tag 258) that the signed copy had; where on the way it was re-encoded was not determined. " +
    'The fee, computed for the signed copy, was accepted.'
  );
}
