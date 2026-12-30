// The price of the builtin in ../plutus/price.json, and how it is made: a
// projection, since no Cardano network has the builtin. The rule (the design
// chose the highest ratio of any reading before these timings were taken):
//
//   cpu_constant  Plutus's price for verifyEd25519Signature times the ratio
//                 of the PORTABLE time of the library, or of the record it is
//                 made from, to libsodium's Ed25519 time on the same machine,
//                 for a 32-byte message; the highest ratio of any reading,
//                 rounded up to a million steps.
//   cpu_per_word  the same for each 8 bytes more, from `make bench`'s 32 and
//                 16,384-byte messages; the highest, rounded up to a thousand.
//   memory        10 units, as Plutus has it for its own signature builtins.
//
// results/timings/ has one file for each run of GitHub's runners.
//
//   node src/price.ts           prints what the rule gives and what price.json has
//   node src/price.ts --write   writes price.json

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT: string = resolve(import.meta.dirname, '..');
const REPO = resolve(ROOT, '../..');
const PRICE_FILE = join(ROOT, 'plutus/price.json');

/** What Plutus charges for verifyEd25519Signature, without the part that grows with the message: the number the challenge's judge uses too. */
export const K_ED25519 = 53_384_111;

export type Price = { cpu_constant: number; cpu_per_word: number; memory: number };
/** price.json: the price the patched uplc is built with. */
export const PRICE: Price & { status: string } = JSON.parse(readFileSync(PRICE_FILE, 'utf8'));

type Metrics = { cpu_model: string; us_per_verify: number; portable_us_per_verify: number; ed25519_us_per_verify: number };
/** One file of results/timings: what `make bench` printed in that run and, where it ran, what the challenge's judge measured. */
export type RunFile = {
  run: string;
  commit: string;
  at: string;
  bench: { cpu: string; arch: string; rows: { path: string; msglen: number; us: number }[]; ed25519_us: Record<string, number> };
  judge?: { ours: Metrics; unpatched: Metrics };
};
/** The times of one measurement, in microseconds: by message length for the portable and the native path, and Ed25519's for 32 bytes. */
export type Reading = {
  run: string;
  commit: string;
  at: string;
  arch: string;
  cpu: string;
  source: 'make bench' | 'judge, our copy' | 'judge, the record';
  portable: Record<number, number>;
  native: Record<number, number>;
  ed25519: number;
};

/** The steps that this time would be, at Plutus's price for the Ed25519 time beside it. */
export const equivalent = (us: number, ed25519: number): number => (K_ED25519 * us) / ed25519;

export function loadRuns(dir = join(ROOT, 'results/timings')): { file: string; data: RunFile }[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((file) => ({ file, data: JSON.parse(readFileSync(join(dir, file), 'utf8')) }));
}

/** Every reading of these runs: one of `make bench`, and two of the judge where it ran, each on its own CPU. */
export function readings(runs: { data: RunFile }[]): Reading[] {
  return runs.flatMap(({ data: { run, commit, at, bench, judge } }) => {
    const times = (portable: boolean): Record<number, number> => Object.fromEntries(bench.rows.filter((r) => (r.path === 'portable') === portable).map((r) => [r.msglen, r.us]));
    const base = { run, commit, at, arch: bench.arch };
    const judged = (source: Reading['source'], m: Metrics): Reading => ({
      ...base,
      cpu: m.cpu_model,
      source,
      portable: { 32: m.portable_us_per_verify },
      native: { 32: m.us_per_verify },
      ed25519: m.ed25519_us_per_verify,
    });
    return [
      { ...base, cpu: bench.cpu, source: 'make bench', portable: times(true), native: times(false), ed25519: bench.ed25519_us['32'] },
      ...(judge ? [judged('judge, our copy', judge.ours), judged('judge, the record', judge.unpatched)] : []),
    ];
  });
}

export const constantOf = (r: Reading): number => equivalent(r.portable[32], r.ed25519);
/** The steps for each 8 bytes of message, between 32 and 16,384 bytes. */
export const perWordOf = (r: Reading): number => equivalent(r.portable[16384] - r.portable[32], r.ed25519) / ((16384 - 32) / 8);
const highest = (rs: Reading[], of: (r: Reading) => number): Reading => rs.reduce((a, b) => (of(b) > of(a) ? b : a));

export type Projection = { price: Price; setBy: Reading; exactConstant: number; slopeBy: Reading; exactPerWord: number };

/** The rule of the file comment. */
export function projection(all: Reading[]): Projection {
  const bench = all.filter((r) => r.source === 'make bench');
  if (bench.length === 0) throw new Error('no make bench reading, so no slope');
  const setBy = highest(all, constantOf);
  const slopeBy = highest(bench, perWordOf);
  const [exactConstant, exactPerWord] = [constantOf(setBy), perWordOf(slopeBy)];
  return {
    price: { cpu_constant: Math.ceil(exactConstant / 1e6) * 1e6, cpu_per_word: Math.ceil(exactPerWord / 1e3) * 1e3, memory: 10 },
    setBy,
    exactConstant,
    slopeBy,
    exactPerWord,
  };
}

/** The last day whose scoring runs count: later rows of the challenge's results.jsonl change nothing here. */
export const SCORED_UNTIL = '2026-12-30';

/** The readings of every scoring run of the challenge until then, for 32-byte messages. They are for comparison and set nothing. */
export function scoringRuns(file = join(REPO, 'challenges/mldsa44-verify/results.jsonl')): { cpu: string; us: number; portable: number; ed25519: number; implied: number }[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l))
    .filter((row) => row.at.slice(0, 10) <= SCORED_UNTIL)
    .flatMap((row) => row.runs.map((r: any) => r.metrics))
    .filter((m: any) => m?.ed25519_us_per_verify !== undefined)
    .map((m: any) => ({ cpu: m.cpu_model, us: m.us_per_verify, portable: m.portable_us_per_verify, ed25519: m.ed25519_us_per_verify, implied: m.implied_cpu_units }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const p = projection(readings(loadRuns()));
  console.log(`cpu_constant ${p.price.cpu_constant}: ${Math.round(p.exactConstant)}, ${p.setBy.source} on ${p.setBy.cpu}, ${p.setBy.run}`);
  console.log(`cpu_per_word ${p.price.cpu_per_word}: ${Math.round(p.exactPerWord)}, ${p.slopeBy.cpu}, ${p.slopeBy.run}`);
  console.log(`price.json has ${PRICE.cpu_constant}, ${PRICE.cpu_per_word} and ${PRICE.memory}`);
  if (process.argv.includes('--write')) writeFileSync(PRICE_FILE, JSON.stringify({ status: 'a projection from timings (src/price.ts); no Cardano network has the builtin', ...p.price }, null, 2) + '\n');
}
