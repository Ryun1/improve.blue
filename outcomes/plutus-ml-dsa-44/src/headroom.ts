// Headroom study: how the execution units of one verifier use are spread
// over many keys and signatures, measured locally with the judge's evaluator.
//
//   node src/headroom.ts --n 1000 [--jobs N] [--out FILE]
//
// Sample i uses the key from seed sha256("headroom-key" || i) and the signing
// randomness sha256("headroom-rnd" || i), i written as ASCII decimal, so the
// file is the same on every run with the same --n. It writes, by default,
// results/headroom.json.

import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from '@noble/hashes/sha2.js';
import { B, I } from '../../lib/src/data.ts';
import { buildDir, builtScripts } from '../../lib/src/compose.ts';
import { accountMessage, accountRedeemer, scriptContext, vaultMessage, type Address, type TxIn, type TxModel, type TxOut } from '../../lib/src/ctx.ts';
import { blake2b256 } from '../../lib/src/hash.ts';
import { evalCases, type CaseResult, type Units } from '../../lib/src/judge.ts';
import { ENTRY } from './entry.ts';
import { keygen, sign } from './mldsa.ts';

/** Per-transaction limits on preview and mainnet. */
export const LIMITS: Units = { mem: 16_500_000, cpu: 10_000_000_000 };

export type Stats = { min: number; median: number; p99: number; max: number };
export type Shape = { mem: Stats; cpu: Stats; overLimit: number; worst: { key: number; mem: number; cpu: number }; samples: [number, number][] };
export type Headroom = { n: number; limits: Units; vault: Shape; account: Shape };

const ascii = (s: string): Uint8Array => new TextEncoder().encode(s);
const filled = (n: number, x: number): Uint8Array => new Uint8Array(n).fill(x);
const seedOf = (label: string, i: number): Uint8Array => sha256(ascii(`${label}${i}`));
const keyAddress = (x: number): Address => ({ payment: { kind: 'key', hash: filled(28, x) } });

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

const scripts = builtScripts(ENTRY);
const fileOf = (name: string): string => join(buildDir(ENTRY), `${name}.flat.hex`);

/** One vault input locked to pk, one output; the redeemer signs vaultMessage. */
function vaultTx(pk: Uint8Array, sk: Uint8Array, rnd: Uint8Array): TxModel {
  const input: TxIn = {
    ref: { txId: filled(32, 0x20), index: 0 },
    resolved: { address: { payment: { kind: 'script', hash: scripts.vault.hash } }, value: { lovelace: 10_000_000n, assets: [] }, datum: B(pk) },
  };
  const outputs: TxOut[] = [{ address: keyAddress(7), value: { lovelace: 9_500_000n, assets: [] } }];
  const sig = sign(sk, vaultMessage(input.ref, outputs), rnd);
  return {
    inputs: [input],
    refInputs: [],
    outputs,
    fee: 500_000n,
    mint: [],
    certs: [],
    withdrawals: [],
    signatories: [],
    redeemers: [{ purpose: { kind: 'spend', ref: input.ref }, data: B(sig) }],
    txId: filled(32, 0),
  };
}

/** The demo's account shape: three account inputs, a key input, two outputs and a zero withdrawal from account-verify. */
function accountTx(pk: Uint8Array, sk: Uint8Array, rnd: Uint8Array): TxModel {
  const AS = scripts.accountSpend.hash;
  const owner = B(blake2b256(pk));
  const accountInputs: TxIn[] = [0, 1, 2].map((index) => ({
    ref: { txId: filled(32, 0x30 + index), index },
    resolved: { address: { payment: { kind: 'script', hash: AS } }, value: { lovelace: 5_000_000n + BigInt(index), assets: [] }, datum: owner },
  }));
  const avCred = { kind: 'script' as const, hash: scripts.accountVerify.hash };
  const tx: TxModel = {
    inputs: [...accountInputs, { ref: { txId: filled(32, 0x50), index: 3 }, resolved: { address: keyAddress(9), value: { lovelace: 4_000_000n, assets: [] } } }],
    refInputs: [],
    outputs: [
      { address: keyAddress(7), value: { lovelace: 9_000_000n, assets: [] } },
      { address: { payment: { kind: 'script', hash: AS } }, value: { lovelace: 7_000_000n, assets: [] }, datum: owner },
    ],
    fee: 600_000n,
    mint: [],
    certs: [],
    withdrawals: [{ cred: avCred, amount: 0n }],
    signatories: [],
    redeemers: accountInputs.map((i) => ({ purpose: { kind: 'spend' as const, ref: i.ref }, data: I(0) })),
    txId: filled(32, 0),
  };
  const sig = sign(sk, accountMessage(tx), rnd);
  tx.redeemers.push({ purpose: { kind: 'reward', cred: avCred }, data: accountRedeemer(pk, sig) });
  return tx;
}

type Measured = { vault: [number, number][]; account: [number, number][] };

/** Evaluates samples [start, start + count): one judge call per script. */
export function measure(start: number, count: number): Measured {
  const vault: { id: string; args: ReturnType<typeof scriptContext>[] }[] = [];
  const verify: typeof vault = [];
  const spend: typeof vault = [];
  for (let i = start; i < start + count; i++) {
    const { pk, sk } = keygen(seedOf('headroom-key', i));
    const rnd = seedOf('headroom-rnd', i);
    const v = vaultTx(pk, sk, rnd);
    vault.push({ id: `vault-${i}`, args: [scriptContext(v, { kind: 'spend', ref: v.inputs[0].ref })] });
    const a = accountTx(pk, sk, rnd);
    verify.push({ id: `verify-${i}`, args: [scriptContext(a, { kind: 'reward', cred: { kind: 'script', hash: scripts.accountVerify.hash } })] });
    for (let k = 0; k < 3; k++) spend.push({ id: `spend-${i}-${k}`, args: [scriptContext(a, { kind: 'spend', ref: a.inputs[k].ref })] });
  }
  const pair = (u: Units): [number, number] => [u.mem, u.cpu];
  const vaultUnits = unitsOf(evalCases(ENTRY, fileOf('vault'), vault));
  const verifyUnits = unitsOf(evalCases(ENTRY, fileOf('account-verify'), verify));
  const spendUnits = unitsOf(evalCases(ENTRY, fileOf('account-spend'), spend));
  const account = verifyUnits.map((u, j) => {
    const s = spendUnits.slice(3 * j, 3 * j + 3);
    return pair(s.reduce((t, x) => ({ mem: t.mem + x.mem, cpu: t.cpu + x.cpu }), u));
  });
  return { vault: vaultUnits.map(pair), account };
}

function shape(samples: [number, number][]): Shape {
  const share = ([mem, cpu]: [number, number]): number => Math.max(mem / LIMITS.mem, cpu / LIMITS.cpu);
  let worst = 0;
  samples.forEach((s, i) => {
    if (share(s) > share(samples[worst])) worst = i;
  });
  return {
    mem: stats(samples.map((s) => s[0])),
    cpu: stats(samples.map((s) => s[1])),
    overLimit: samples.filter(([mem, cpu]) => mem > LIMITS.mem || cpu > LIMITS.cpu).length,
    worst: { key: worst, mem: samples[worst][0], cpu: samples[worst][1] },
    samples,
  };
}

/** Compact JSON: one line per field, the samples eight pairs to a line. */
export function render(r: Headroom): string {
  const shapeText = (s: Shape): string => {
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
  return `{\n  "n": ${r.n},\n  "limits": ${JSON.stringify(r.limits)},\n  "vault": ${shapeText(r.vault)},\n  "account": ${shapeText(r.account)}\n}\n`;
}

/** Splits [0, n) into contiguous slices, measures each in a child process, and puts the results back in sample order. */
export async function study(n: number, jobs: number): Promise<Headroom> {
  const size = Math.ceil(n / jobs);
  const slices: [number, number][] = [];
  for (let start = 0; start < n; start += size) slices.push([start, Math.min(size, n - start)]);
  const parts = await Promise.all(
    slices.map(
      ([start, count]) =>
        new Promise<Measured>((ok, fail) => {
          const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--worker', String(start), String(count)], { stdio: ['ignore', 'pipe', 'inherit'] });
          let out = '';
          child.stdout.setEncoding('utf8').on('data', (d) => (out += d));
          child.on('error', fail);
          child.on('close', (code) => (code === 0 ? ok(JSON.parse(out)) : fail(new Error(`worker for samples ${start}..${start + count - 1} exited ${code}`))));
        }),
    ),
  );
  return {
    n,
    limits: LIMITS,
    vault: shape(parts.flatMap((p) => p.vault)),
    account: shape(parts.flatMap((p) => p.account)),
  };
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
    process.stdout.write(JSON.stringify(measure(Number(args[1]), Number(args[2]))));
    return;
  }
  const n = positive(option(args, '--n'), '--n');
  const jobs = Math.min(n, positive(option(args, '--jobs') ?? String(Math.max(1, availableParallelism() - 2)), '--jobs'));
  const out = option(args, '--out') ?? join(ENTRY.root, 'results/headroom.json');
  const t0 = performance.now();
  const r = await study(n, jobs);
  writeFileSync(out, render(r));
  const line = (name: string, s: Shape) =>
    `${name}: mem max ${s.mem.max} (${((100 * s.mem.max) / LIMITS.mem).toFixed(2)}%), steps max ${s.cpu.max} (${((100 * s.cpu.max) / LIMITS.cpu).toFixed(2)}%), over limit ${s.overLimit}`;
  console.log(`${n} samples on ${jobs} workers in ${((performance.now() - t0) / 1000).toFixed(1)} s -> ${out}`);
  console.log(line('vault', r.vault));
  console.log(line('account', r.account));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
