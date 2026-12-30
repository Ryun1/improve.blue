// What an entry's demo builds and prints, on the offline network of sim.ts:
// every step in order, first as a dry run and then submitted, with a
// submission the node refuses and one whose answer is lost on the way, and
// `status` at the end. A test compares it with the one committed in the
// entry's test/fixtures/transcript.json, so a change to the steps that
// should change nothing can show that it does not: transactions are named
// by their id and the sha256 of their whole CBOR, witnesses included.
//
// PQ_DEMO_WRITE_TRANSCRIPT=1 writes the file instead, for a change that is
// meant to show in it.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import * as koios from '../src/koios.ts';
import { PREVIEW } from '../src/network.ts';
import { Stop, type Env } from '../src/steps/common.ts';
import type { Sim, World } from './sim.ts';

type Run = {
  run: string;
  log: string[];
  /** How the run ended early: a Stop with its exit code, or an error. */
  end?: string;
  /** Transactions evaluated and submitted, in order: "<sha256 of the CBOR> accepted|refused" and "<id> <sha256>". */
  evaluated: string[];
  submitted: string[];
  awaited: { address: string; refs: string[] }[];
};
export type Transcript = { runs: Run[]; /** sha256 of the results file at the end. */ results: string };

const sha256 = (x: string | Uint8Array): string => createHash('sha256').update(x).digest('hex');
const ofHex = (hex: string): string => sha256(Buffer.from(hex, 'hex'));

/** The error Koios's client gives for a submission the node refuses. */
async function refusedSubmission(): Promise<Error> {
  koios.useFetch(async () => new Response('{"error":"FeeTooSmallUTxO"}', { status: 400 }));
  try {
    await koios.submit(PREVIEW, '84a0');
  } catch (e) {
    return e as Error;
  }
  throw new Error('a 400 answer was not an error');
}

/**
 * Runs the demo. `simulate` makes the Env of one run on the world of the
 * runs before; before the submitted run of each step in `failing`, two runs
 * fail: one refused, one submitted without an answer.
 */
export async function transcript<E extends Env>(
  steps: [string, (env: E) => Promise<void>][],
  status: (env: E) => Promise<void>,
  failing: string[],
  simulate: (opts: { submit: boolean; world?: World }) => Sim<E>,
): Promise<Transcript> {
  const results = process.env.PQ_DEMO_RESULTS!;
  const runs: Run[] = [];
  let world: World | undefined;
  const run = async (name: string, step: (env: E) => Promise<void>, submit: boolean, failNext: Sim<E>['failNext'] = {}): Promise<void> => {
    const sim = simulate({ submit, world });
    world = sim.world;
    sim.failNext = failNext;
    let end: string | undefined;
    try {
      await step(sim.env);
    } catch (e) {
      end = e instanceof Stop ? `stop ${e.exitCode}: ${e.message}` : `error: ${(e as Error).message}`;
    }
    runs.push({
      run: `${name}${submit ? ' --submit' : ''}`,
      log: sim.logs.map((l) => l.replaceAll(results, '<results>')),
      ...(end === undefined ? {} : { end }),
      evaluated: sim.evaluated.map((x) => `${ofHex(x.cborHex)} ${x.ok ? 'accepted' : 'refused'}`),
      submitted: sim.submitted.map((x) => `${x.hash} ${ofHex(x.cborHex)}`),
      awaited: sim.awaited,
    });
  };
  await run('status', status, false);
  for (const [name, step] of steps) {
    await run(name, step, false);
    if (failing.includes(name)) {
      await run(name, step, true, { submit: await refusedSubmission() });
      await run(name, step, true, { submit: new Error('fetch failed'), reached: true });
      await run('status', status, false);
    }
    await run(name, step, true);
  }
  await run('status', status, false);
  return { runs, results: sha256(readFileSync(results)) };
}

/** Fails unless the transcript is the committed one. */
export function assertTranscript(t: Transcript, file: string): void {
  if (process.env.PQ_DEMO_WRITE_TRANSCRIPT === '1') {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(t, null, 1) + '\n');
  }
  const committed = JSON.parse(readFileSync(file, 'utf8')) as Transcript;
  // Run by run, so that a difference is shown where it is.
  assert.deepEqual(t.runs.map((r) => r.run), committed.runs.map((r) => r.run));
  t.runs.forEach((r, i) => assert.deepEqual(JSON.parse(JSON.stringify(r)), committed.runs[i], `run ${i}: ${r.run}`));
  assert.equal(t.results, committed.results);
}
