// Headroom study: how the execution units of one vault spend are spread
// over many keys, leaves and messages, measured locally with the judge's
// evaluator on the script contexts of the demo's own transactions. The
// demo declares its units from this file before it signs (the fee follows
// from them, and the signed outputs carry the fee), so its maximum, with a
// margin, is the bound every spend declares.
//
//   node src/headroom.ts --keys 50 --leaves 20 [--jobs N] [--out FILE]
//
// Key k comes from the seed sha256("headroom-key" || k); its j-th sample
// signs at leaf (53 j + 11 k) mod 1024 (distinct for j < 1024) a spend of a
// lock whose reference is sha256("headroom-lock" || k || "-" || j), in both
// of the demo's shapes: a spend of the chain (the lock continues, the
// operator is paid) and a last spend (one output, to the operator). k and
// j are written as ASCII decimal, so the file is the same on every run with
// the same --keys and --leaves, whatever the number of workers. It writes,
// by default, results/headroom.json.

import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from '@noble/hashes/sha2.js';
import { buildDir, builtScript } from '../../lib/src/compose.ts';
import { scriptContext, type Address } from '../../lib/src/ctx.ts';
import { evalCases, type CaseResult, type Units } from '../../lib/src/judge.ts';
import type { Utxo } from '../../lib/src/koios.ts';
import { toModel } from '../../lib/src/tx.ts';
import { addressToBech32 } from '../../lib/src/wallet.ts';
import { ENTRY } from './entry.ts';
import { LEAVES, keygen, signAt, type LmsKey } from './lms.ts';
import { chainShape, finalShape, lockDatum, spendMessage, spendPlan, type Shape } from './vault.ts';

/** Per-transaction limits on the test networks and mainnet. */
export const LIMITS: Units = { mem: 16_500_000, cpu: 10_000_000_000 };
/** The margin the demo declares over the study's maximum, in basis points of each of mem and steps. */
export const MARGIN_BIPS = 500;

export type Stats = { min: number; median: number; p99: number; max: number };
export type ShapeStats = { mem: Stats; cpu: Stats; overLimit: number; worst: { sample: number; mem: number; cpu: number }; samples: [number, number][] };
export type Headroom = {
  keys: number;
  leavesPerKey: number;
  n: number;
  limits: Units;
  chain: ShapeStats;
  final: ShapeStats;
  marginBips: number;
  /** What every vault spend of the demo declares: the larger maximum of the two shapes, mem and steps each, plus the margin, rounded up. */
  declared: Units;
};

const ascii = (s: string): Uint8Array => new TextEncoder().encode(s);
const filled = (n: number, x: number): Uint8Array => new Uint8Array(n).fill(x);
export const leafOf = (key: number, j: number): number => (53 * j + 11 * key) % LEAVES;

/** Nearest-rank statistics: the median is the ceil(n/2)-th smallest, p99 the ceil(0.99 n)-th. */
export function stats(values: number[]): Stats {
  const s = [...values].sort((a, b) => a - b);
  const rank = (q: number): number => s[Math.max(0, Math.ceil(q * s.length) - 1)];
  return { min: s[0], median: rank(0.5), p99: rank(0.99), max: s[s.length - 1] };
}

/** The units of each result; any outcome other than unit is a bug, not a statistic. */
export function unitsOf(results: CaseResult[]): Units[] {
  const bad = results.find((r) => r.outcome !== 'unit');
  if (bad !== undefined) throw new Error(`case ${bad.id} evaluated to ${bad.outcome}: ${JSON.stringify(bad.raw)}`);
  return results.map((r) => r.units);
}

const vault = builtScript(ENTRY, 'vault');
const fileOf = (name: string): string => join(buildDir(ENTRY), `${name}.flat.hex`);
const operatorAddress: Address = { payment: { kind: 'key', hash: filled(28, 7) } };
const utxo = (txId: Uint8Array, index: number, address: Address, lovelace: bigint, extra: Partial<Utxo['out']> = {}): Utxo => ({
  ref: { txId, index },
  out: { address, value: { lovelace, assets: [] }, ...extra },
  address: addressToBech32(address),
});

/** The context of one vault spend of the demo's shape, signed at leaf q. */
function spendContext(key: LmsKey, q: number, lockId: Uint8Array, shape: (lock: Utxo) => Shape, lovelace: bigint) {
  const lock = utxo(lockId, 0, { payment: { kind: 'script', hash: vault.hash } }, lovelace, { datum: lockDatum(key.pk, q) });
  const ref = utxo(filled(32, 0x0e), 0, operatorAddress, 20_000_000n, { refScript: vault.hash });
  const collateral = utxo(filled(32, 0x0c), 1, operatorAddress, 10_000_000n);
  const fee = 400_000n;
  const outputs = shape(lock)(q, fee);
  const sig = signAt(key, q, spendMessage(lock, outputs));
  const plan = spendPlan({ lock, vault, ref, collateral, outputs, sig, fee, units: { mem: 0, cpu: 0 }, validToSlot: 90_000_000 });
  return scriptContext(toModel(ENTRY.network, plan, sha256(lockId)), { kind: 'spend', ref: lock.ref });
}

type Measured = { chain: [number, number][]; final: [number, number][] };

/** Evaluates keys [start, start + count), `leaves` samples each, in both shapes: one judge call per shape. */
export function measure(start: number, count: number, leaves: number): Measured {
  const chain: { id: string; args: ReturnType<typeof scriptContext>[] }[] = [];
  const final: typeof chain = [];
  for (let k = start; k < start + count; k++) {
    const key = keygen(sha256(ascii(`headroom-key${k}`)));
    for (let j = 0; j < leaves; j++) {
      const q = leafOf(k, j);
      const lockId = sha256(ascii(`headroom-lock${k}-${j}`));
      chain.push({ id: `chain-${k}-${j}`, args: [spendContext(key, q, lockId, (l) => chainShape(l, key.pk, operatorAddress), 10_000_000n)] });
      final.push({ id: `final-${k}-${j}`, args: [spendContext(key, q, lockId, (l) => finalShape(l, key.pk, operatorAddress), 5_000_000n)] });
    }
  }
  const pair = (u: Units): [number, number] => [u.mem, u.cpu];
  return { chain: unitsOf(evalCases(ENTRY, fileOf('vault'), chain)).map(pair), final: unitsOf(evalCases(ENTRY, fileOf('vault'), final)).map(pair) };
}

function shapeStats(samples: [number, number][]): ShapeStats {
  const share = ([mem, cpu]: [number, number]): number => Math.max(mem / LIMITS.mem, cpu / LIMITS.cpu);
  let worst = 0;
  samples.forEach((s, i) => {
    if (share(s) > share(samples[worst])) worst = i;
  });
  return {
    mem: stats(samples.map((s) => s[0])),
    cpu: stats(samples.map((s) => s[1])),
    overLimit: samples.filter(([mem, cpu]) => mem > LIMITS.mem || cpu > LIMITS.cpu).length,
    worst: { sample: worst, mem: samples[worst][0], cpu: samples[worst][1] },
    samples,
  };
}

/** The bound every spend declares (see Headroom.declared). */
export function declaredBound(shapes: ShapeStats[], marginBips: number): Units {
  const up = (x: number): number => Math.ceil((x * (10_000 + marginBips)) / 10_000);
  return { mem: up(Math.max(...shapes.map((s) => s.mem.max))), cpu: up(Math.max(...shapes.map((s) => s.cpu.max))) };
}

/** Compact JSON: one line per field, the samples eight pairs to a line. */
export function render(r: Headroom): string {
  const shapeText = (s: ShapeStats): string => {
    const rows: string[] = [];
    for (let i = 0; i < s.samples.length; i += 8) rows.push('      ' + s.samples.slice(i, i + 8).map((p) => JSON.stringify(p)).join(', '));
    const fields = [
      `"mem": ${JSON.stringify(s.mem)}`,
      `"cpu": ${JSON.stringify(s.cpu)}`,
      `"overLimit": ${s.overLimit}`,
      `"worst": ${JSON.stringify(s.worst)}`,
      `"samples": [\n${rows.join(',\n')}\n    ]`,
    ];
    return `{\n    ${fields.join(',\n    ')}\n  }`;
  };
  return (
    `{\n  "keys": ${r.keys},\n  "leavesPerKey": ${r.leavesPerKey},\n  "n": ${r.n},\n  "limits": ${JSON.stringify(r.limits)},\n` +
    `  "chain": ${shapeText(r.chain)},\n  "final": ${shapeText(r.final)},\n  "marginBips": ${r.marginBips},\n  "declared": ${JSON.stringify(r.declared)}\n}\n`
  );
}

/** Splits the keys into contiguous slices, measures each in a child process, and puts the results back in sample order. */
export async function study(keys: number, leaves: number, jobs: number): Promise<Headroom> {
  const size = Math.ceil(keys / jobs);
  const slices: [number, number][] = [];
  for (let start = 0; start < keys; start += size) slices.push([start, Math.min(size, keys - start)]);
  const parts = await Promise.all(
    slices.map(
      ([start, count]) =>
        new Promise<Measured>((ok, fail) => {
          const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--worker', String(start), String(count), String(leaves)], { stdio: ['ignore', 'pipe', 'inherit'] });
          let out = '';
          child.stdout.setEncoding('utf8').on('data', (d) => (out += d));
          child.on('error', fail);
          child.on('close', (code) => (code === 0 ? ok(JSON.parse(out)) : fail(new Error(`worker for keys ${start}..${start + count - 1} exited ${code}`))));
        }),
    ),
  );
  const chain = shapeStats(parts.flatMap((p) => p.chain));
  const final = shapeStats(parts.flatMap((p) => p.final));
  return { keys, leavesPerKey: leaves, n: keys * leaves, limits: LIMITS, chain, final, marginBips: MARGIN_BIPS, declared: declaredBound([chain, final], MARGIN_BIPS) };
}

function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args[i + 1];
}

function positive(text: string | undefined, name: string): number {
  const v = Number(text);
  if (!Number.isInteger(v) || v < 1) throw new Error(`${name} must be a positive integer, got ${text}`);
  return v;
}

async function main(args: string[]): Promise<void> {
  if (args[0] === '--worker') {
    process.stdout.write(JSON.stringify(measure(Number(args[1]), Number(args[2]), Number(args[3]))));
    return;
  }
  const keys = positive(option(args, '--keys'), '--keys');
  const leaves = positive(option(args, '--leaves'), '--leaves');
  if (leaves > LEAVES) throw new Error(`--leaves is at most ${LEAVES}`);
  const jobs = Math.min(keys, positive(option(args, '--jobs') ?? String(Math.max(1, availableParallelism() - 2)), '--jobs'));
  const out = option(args, '--out') ?? join(ENTRY.root, 'results/headroom.json');
  const t0 = performance.now();
  const r = await study(keys, leaves, jobs);
  writeFileSync(out, render(r));
  const line = (name: string, s: ShapeStats) =>
    `${name}: mem max ${s.mem.max} (${((100 * s.mem.max) / LIMITS.mem).toFixed(2)}%), steps max ${s.cpu.max} (${((100 * s.cpu.max) / LIMITS.cpu).toFixed(2)}%), over limit ${s.overLimit}`;
  console.log(`${r.n} samples (${keys} keys x ${leaves} leaves) on ${jobs} workers in ${((performance.now() - t0) / 1000).toFixed(1)} s -> ${out}`);
  console.log(line('chain', r.chain));
  console.log(line('final', r.final));
  console.log(`declared: mem ${r.declared.mem}, steps ${r.declared.cpu} (max + ${r.marginBips} bips)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
