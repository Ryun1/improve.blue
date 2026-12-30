// The parts of an entry's demo.ts that are the same for every entry: the
// command line (`node demo.ts <step> [--submit]`), the real chain (Koios),
// an Env whose operator signing and submission refuse to run in a dry run,
// and the judge's own numbers for the challenge's wrapper.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { requireTools } from './cli.ts';
import { challengePath, type Entry } from './entry.ts';
import { evalCases, wrapperCases } from './judge.ts';
import * as koios from './koios.ts';
import type { Network } from './network.ts';
import type { JudgeVault } from './results.ts';
import { localUnits, settle } from './settle.ts';
import { Stop, type Chain, type Env } from './steps/common.ts';
import { buildUnsigned, minLovelace, signWithOperator } from './tx.ts';
import { keysDir, operator } from './wallet.ts';

export function dryRunRefusal(what: string): never {
  throw new Error(`dry run: refusing to ${what}; pass --submit to do it`);
}

/** The network's Koios as the steps' Chain; submit refuses unless submitting. */
export function koiosChain(network: Network, submitting: boolean): Chain {
  return {
    tip: () => koios.tip(network),
    utxosAt: (address, txHash) => koios.utxosAt(network, address, txHash),
    isRegistered: (stake) => koios.isRegistered(network, stake),
    txOnChain: (hash) => koios.txOnChain(network, hash),
    awaitTx: (hash) => koios.awaitTx(network, hash),
    evaluate: (cborHex) => koios.evaluate(network, cborHex),
    submit: submitting ? (cborHex) => koios.submit(network, cborHex) : () => dryRunRefusal('submit'),
    awaitSpent: async (address, refs) => {
      for (let i = 0; i < 60; i++) {
        const listed = new Set((await koios.utxosAt(network, address)).map((u) => `${Buffer.from(u.ref.txId).toString('hex')}#${u.ref.index}`));
        if (!refs.some((r) => listed.has(r))) return;
        await new Promise((r) => setTimeout(r, 5000));
      }
      throw new Error(`Koios still lists ${refs.join(', ')} at ${address} as unspent after 5 minutes`);
    },
  };
}

/** The library's part of a real Env: Koios, cardano-cli, the judge, the operator from the keys directory, log to stdout. `settleOpts` are the entry's, if settle's defaults do not suit its scheme. */
export function baseEnv(entry: Entry, submitting: boolean, pq: Env['pq'], settleOpts: { marginBips?: number; maxResigns?: number } = {}): Env {
  const { network } = entry;
  return {
    entry,
    submit: submitting,
    chain: koiosChain(network, submitting),
    signWithOperator: submitting ? (cborHex) => signWithOperator(network, cborHex) : () => dryRunRefusal('sign with the operator key'),
    settle: (draft) => settle(entry, draft, settleOpts),
    build: (plan) => buildUnsigned(network, plan),
    localUnits: (plan, txId) => localUnits(entry, plan, txId),
    minLovelace: (out) => minLovelace(network, out),
    operator: operator().address,
    pq,
    log: (line) => console.log(line),
  };
}

/** The judge's evaluation of the record in the challenge's judge/wrapper/wrapper.flat.hex on wrapper-cases seed 1. */
export function judgeVault(entry: Entry): JudgeVault {
  const wrapper = challengePath(entry, 'judge/wrapper/wrapper.flat.hex');
  const cases = evalCases(entry, entry.verifierHex, wrapperCases(entry, 1), { wrapperHexFile: wrapper });
  return {
    from: 'uplc-judge eval of the record in judge/wrapper/wrapper.flat.hex on wrapper-cases 1',
    cases: cases.map((c) => ({ id: c.id, outcome: c.outcome, units: c.units, feeLovelace: String((c.raw as { fee_lovelace: number }).fee_lovelace) })),
  };
}

/**
 * `node demo.ts <status|step|all> [--submit]`: checks the arguments and the
 * tools, makes the Env, and runs `status`, one step, or every step in
 * order. Making the Env makes the entry's post-quantum key if the keys
 * directory has none, for `status` too; the run says so when it did. A Stop
 * ends the run with its exit code (0 for a dry run that went as far as it
 * could). Returns the exit code; 2 for a usage error.
 */
export async function runDemo<E extends Env>(
  entry: Entry,
  argv: string[],
  steps: Record<string, (env: E) => Promise<void>>,
  status: (env: E) => Promise<void>,
  makeEnv: (submitting: boolean) => E,
): Promise<number> {
  const submitting = argv.includes('--submit');
  const unknown = argv.filter((a) => a.startsWith('--') && a !== '--submit');
  const [name, ...rest] = argv.filter((a) => !a.startsWith('--'));
  if (name === undefined || rest.length > 0 || unknown.length > 0 || !(name === 'status' || name === 'all' || name in steps)) {
    console.error(`usage: node demo.ts <status|${Object.keys(steps).join('|')}|all> [--submit]`);
    console.error(`Every step, status included, first makes the entry's ${entry.scheme} key if the keys directory has none.`);
    return 2;
  }
  requireTools(entry);
  const seed = join(keysDir(), entry.keyFile);
  const hadKey = existsSync(seed);
  const env = makeEnv(submitting);
  if (!hadKey && existsSync(seed)) console.log(`made a new ${entry.scheme} key: its seed is ${seed}`);
  try {
    if (name === 'status') await status(env);
    else for (const step of name === 'all' ? Object.keys(steps) : [name]) await steps[step](env);
    return 0;
  } catch (e) {
    if (e instanceof Stop) {
      console.log(e.message);
      return e.exitCode;
    }
    throw e;
  }
}
