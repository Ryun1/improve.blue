// Headroom study: for many keys, the demo's three transactions that carry an
// SLH-DSA signature (a vault spend, the account spend, the mint) settled
// offline exactly as the demo settles them, and what they use of a
// transaction's limits: execution units, and size against 16,384 bytes.
//
//   node src/headroom.ts --n 200 [--jobs N] [--out FILE]
//
// Sample i uses the key from the seed sha512("headroom-key" || i), cut to
// 48 bytes, i written as ASCII decimal; signing is deterministic, so the
// file is the same on every run with the same --n, whatever --jobs. Each
// transaction is settled with the library's settle and this entry's
// SETTLE_OPTS, cardano-cli and the judge's evaluator; preview's protocol
// parameters come from lib/test/fixtures/preview-protocol-params.json, and
// Ogmios is stood in for by the local evaluation (the demo checks the two
// agree on chain). Nothing is read from the chain or the keys directory. It
// writes, by default, results/headroom.json.

import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha512 } from '@noble/hashes/sha2.js';
import { B } from '../../lib/src/data.ts';
import { buildMint } from '../../lib/src/compose.ts';
import { LIB_ROOT } from '../../lib/src/entry.ts';
import { blake2b256 } from '../../lib/src/hash.ts';
import type { Units } from '../../lib/src/judge.ts';
import { useFetch, type Evaluated, type Utxo } from '../../lib/src/koios.ts';
import { KEY_WITNESS_BYTES, MAX_TX_BYTES, TX_LIMITS, localUnits, settle, type Draft, type LocalRun } from '../../lib/src/settle.ts';
import { accountSpendPlan, signAccount } from '../../lib/src/steps/account.ts';
import { mintDraft } from '../../lib/src/steps/mint.ts';
import { vaultSig, vaultSpendPlan } from '../../lib/src/steps/vault.ts';
import { buildUnsigned, minFee, minLovelace, type Plan } from '../../lib/src/tx.ts';
import { addressFromBech32, addressToBech32, scriptAddress } from '../../lib/src/wallet.ts';
import { ENTRY } from './entry.ts';
import { SEED_BYTES, keygen, sign } from './slhdsa.ts';
import { MARGIN_BIPS, SCHEME, SETTLE_OPTS, entryScripts } from './steps/common.ts';

/** Per-transaction limits on the test networks and mainnet. */
export const LIMITS: Units = TX_LIMITS;

export type Stats = { min: number; median: number; p99: number; max: number };
/** One sample: units used (summed over the transaction's scripts), unsigned bytes, fee in lovelace, and drift in basis points (see Shape). */
export type Sample = [mem: number, cpu: number, bytes: number, fee: number, driftBips: number];
export type Shape = {
  mem: Stats;
  cpu: Stats;
  /** Unsigned size; the operator's key witness adds at most keyWitnessBytes. */
  bytes: Stats;
  fee: Stats;
  /** How far the verifier script's units moved from the first draft to the signed transaction, in basis points (the larger of memory and steps; negative is fewer). */
  drift: Stats;
  overLimit: number;
  worst: { key: number; mem: number; cpu: number };
  samples: Sample[];
};
export type Headroom = { n: number; limits: Units; maxTxBytes: number; keyWitnessBytes: number; marginBips: number; vault: Shape; account: Shape; mint: Shape };

const ascii = (s: string): Uint8Array => new TextEncoder().encode(s);
const filled = (n: number, x: number): Uint8Array => new Uint8Array(n).fill(x);
export const seedOf = (i: number): Uint8Array => sha512(ascii(`headroom-key${i}`)).slice(0, SEED_BYTES);

/** Nearest-rank statistics: the median is the ceil(n/2)-th smallest, p99 the ceil(0.99 n)-th. */
export function stats(values: number[]): Stats {
  const s = [...values].sort((a, b) => a - b);
  const rank = (q: number): number => s[Math.max(0, Math.ceil(q * s.length) - 1)];
  return { min: s[0], median: rank(0.5), p99: rank(0.99), max: s[s.length - 1] };
}

const OPERATOR = addressToBech32({ payment: { kind: 'key', hash: filled(28, 0x09) } });
const VALID_TO = 100_000_000;
const utxo = (k: number, index: number, lovelace: bigint, extra: Partial<Utxo['out']> = {}, address = OPERATOR): Utxo => ({
  ref: { txId: filled(32, k), index },
  out: { address: addressFromBech32(address), value: { lovelace, assets: [] }, ...extra },
  address,
});

/** Settles one draft offline; returns the summed units, size, fee and the verifier's drift. */
async function settleOne(draft: Draft, verifier: string): Promise<Sample> {
  const calls: LocalRun[][] = [];
  const recording = (plan: Plan, txId?: Uint8Array): LocalRun[] => {
    const runs = localUnits(ENTRY, plan, txId);
    calls.push(runs);
    return runs;
  };
  const last = (): LocalRun[] => calls[calls.length - 1];
  const s = await settle(ENTRY, draft, {
    ...SETTLE_OPTS,
    deps: {
      build: (plan) => buildUnsigned(ENTRY.network, plan),
      minFee: (plan) => minFee(ENTRY.network, plan),
      localUnits: recording,
      evaluate: async () => ({
        ok: true,
        scripts: last().map((r) => {
          const [purpose, index] = r.purpose.split('#');
          return { purpose: purpose as Evaluated['purpose'], index: Number(index), units: r.units };
        }),
      }),
    },
  });
  const sum = s.scripts.reduce((a, x) => ({ mem: a.mem + x.local.mem, cpu: a.cpu + x.local.cpu }), { mem: 0, cpu: 0 });
  const first = calls[0].find((r) => r.name === verifier)!.units;
  const final = s.scripts.find((r) => r.name === verifier)!.local;
  const bips = (a: number, b: number): number => Math.round(((a - b) / b) * 10_000);
  const d = [bips(final.mem, first.mem), bips(final.cpu, first.cpu)];
  const drift = Math.abs(d[0]) >= Math.abs(d[1]) ? d[0] : d[1];
  return [sum.mem, sum.cpu, s.bytes, Number(s.fee), drift];
}

type Measured = { vault: Sample[]; account: Sample[]; mint: Sample[] };

/** Settles the three transactions of samples [start, start + count). */
export async function measure(start: number, count: number): Promise<Measured> {
  const params = readFileSync(join(LIB_ROOT, 'test/fixtures/preview-protocol-params.json'), 'utf8');
  useFetch(async (input) => {
    if (new URL(String(input)).pathname.endsWith('/cli_protocol_params')) return new Response(params);
    throw new Error(`the headroom study is offline, but asked for ${input}`);
  });
  const scripts = entryScripts();
  const collateral = utxo(1, 0, 10_000_000n);
  const funding = utxo(1, 1, 9_000_000_000n);
  const verifyRef = utxo(3, 0, 20_000_000n, { refScript: scripts.accountVerify.hash });
  const spendRef = utxo(4, 0, 20_000_000n, { refScript: scripts.accountSpend.hash });
  const vaultRef = utxo(2, 0, 20_000_000n, { refScript: scripts.vault.hash });
  const out: Measured = { vault: [], account: [], mint: [] };
  for (let i = start; i < start + count; i++) {
    const { pk, sk } = keygen(seedOf(i));
    const keyHash = blake2b256(pk);
    const locked = utxo(0x20, 0, 10_000_000n, { datum: B(pk) }, scriptAddress(scripts.vault.hash));
    const vs = { operator: OPERATOR, script: scripts.vault, ref: vaultRef, collateral, validToSlot: VALID_TO };
    out.vault.push(await settleOne(async (fee, units) => vaultSpendPlan(vs, locked, fee, units, vaultSig(sign, sk, locked)), 'vault'));
    const accountAddress = scriptAddress(scripts.accountSpend.hash);
    const funded = [0, 1, 2].map((k) => utxo(0x30, k, 5_000_000n, { datum: B(keyHash) }, accountAddress));
    const as = { operator: OPERATOR, accountVerify: scripts.accountVerify, accountSpend: scripts.accountSpend, verifyRef, spendRef, collateral, validToSlot: VALID_TO };
    out.account.push(await settleOne(async (fee, units) => signAccount(ENTRY.network, accountSpendPlan(as, funded, fee, units), sign, { pk, sk }), 'account-verify'));
    const ms = { tokenName: SCHEME.tokenName, operator: OPERATOR, accountVerify: scripts.accountVerify, verifyRef, collateral, funding, validToSlot: VALID_TO };
    const draft = await mintDraft(ENTRY.network, ms, buildMint(keyHash, ENTRY), sign, { pk, sk }, (out) => minLovelace(ENTRY.network, out));
    out.mint.push(await settleOne(async (fee, units) => draft(fee, units), 'account-verify'));
  }
  return out;
}

function shape(samples: Sample[]): Shape {
  const share = ([mem, cpu]: Sample): number => Math.max(mem / LIMITS.mem, cpu / LIMITS.cpu);
  let worst = 0;
  samples.forEach((s, i) => {
    if (share(s) > share(samples[worst])) worst = i;
  });
  const col = (k: number): number[] => samples.map((s) => s[k]);
  return {
    mem: stats(col(0)),
    cpu: stats(col(1)),
    bytes: stats(col(2)),
    fee: stats(col(3)),
    drift: stats(col(4)),
    overLimit: samples.filter(([mem, cpu, bytes]) => mem > LIMITS.mem || cpu > LIMITS.cpu || bytes + KEY_WITNESS_BYTES > MAX_TX_BYTES).length,
    worst: { key: worst, mem: samples[worst][0], cpu: samples[worst][1] },
    samples,
  };
}

/** Compact JSON: one line per field, the samples five to a line. */
export function render(r: Headroom): string {
  const shapeText = (s: Shape): string => {
    const rows: string[] = [];
    for (let i = 0; i < s.samples.length; i += 5) rows.push('      ' + s.samples.slice(i, i + 5).map((p) => JSON.stringify(p)).join(', '));
    const fields = [
      `"mem": ${JSON.stringify(s.mem)}`,
      `"cpu": ${JSON.stringify(s.cpu)}`,
      `"bytes": ${JSON.stringify(s.bytes)}`,
      `"fee": ${JSON.stringify(s.fee)}`,
      `"drift": ${JSON.stringify(s.drift)}`,
      `"overLimit": ${s.overLimit}`,
      `"worst": ${JSON.stringify(s.worst)}`,
      `"samples": [\n${rows.join(',\n')}\n    ]`,
    ];
    return `{\n    ${fields.join(',\n    ')}\n  }`;
  };
  return [
    '{',
    `  "n": ${r.n},`,
    `  "limits": ${JSON.stringify(r.limits)},`,
    `  "maxTxBytes": ${r.maxTxBytes},`,
    `  "keyWitnessBytes": ${r.keyWitnessBytes},`,
    `  "marginBips": ${r.marginBips},`,
    `  "vault": ${shapeText(r.vault)},`,
    `  "account": ${shapeText(r.account)},`,
    `  "mint": ${shapeText(r.mint)}`,
    '}',
    '',
  ].join('\n');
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
          let text = '';
          child.stdout.setEncoding('utf8').on('data', (d) => (text += d));
          child.on('error', fail);
          child.on('close', (code) => (code === 0 ? ok(JSON.parse(text)) : fail(new Error(`worker for samples ${start}..${start + count - 1} exited ${code}`))));
        }),
    ),
  );
  return {
    n,
    limits: LIMITS,
    maxTxBytes: MAX_TX_BYTES,
    keyWitnessBytes: KEY_WITNESS_BYTES,
    marginBips: MARGIN_BIPS,
    vault: shape(parts.flatMap((p) => p.vault)),
    account: shape(parts.flatMap((p) => p.account)),
    mint: shape(parts.flatMap((p) => p.mint)),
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
    process.stdout.write(JSON.stringify(await measure(Number(args[1]), Number(args[2]))));
    return;
  }
  const n = positive(option(args, '--n'), '--n');
  const jobs = Math.min(n, positive(option(args, '--jobs') ?? String(Math.max(1, availableParallelism() - 2)), '--jobs'));
  const out = option(args, '--out') ?? join(ENTRY.root, 'results/headroom.json');
  const t0 = performance.now();
  const r = await study(n, jobs);
  writeFileSync(out, render(r));
  const line = (name: string, s: Shape) =>
    `${name}: mem max ${s.mem.max} (${((100 * s.mem.max) / LIMITS.mem).toFixed(2)}%), steps max ${s.cpu.max} (${((100 * s.cpu.max) / LIMITS.cpu).toFixed(2)}%), ` +
    `bytes max ${s.bytes.max} + ${KEY_WITNESS_BYTES} of ${MAX_TX_BYTES}, fee max ${s.fee.max}, drift ${s.drift.min}..${s.drift.max} bips, over limit ${s.overLimit}`;
  console.log(`${n} samples on ${jobs} workers in ${((performance.now() - t0) / 1000).toFixed(1)} s -> ${out}`);
  console.log(line('vault', r.vault));
  console.log(line('account', r.account));
  console.log(line('mint', r.mint));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
