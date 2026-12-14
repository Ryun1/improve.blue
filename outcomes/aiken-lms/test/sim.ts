// An offline preview for the steps' tests: the real transaction building
// (cardano-cli build-raw and calculate-min-fee, with the protocol
// parameters of lib/test/fixtures), the real local evaluation with the
// judge, the real LMS signer on a throwaway keys directory, and a fake
// chain in place of Koios. The fake chain keeps a UTxO set: a submitted
// transaction spends its inputs and adds its outputs. Its Ogmios is the
// local evaluation: it refuses (3010) a transaction a script of which
// fails, and gives the local units of one that succeeds. The operator's
// signing is a fake that returns the transaction unchanged: no key is read.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { builtScript } from '../../lib/src/compose.ts';
import { fromHex, toHex } from '../../lib/src/hex.ts';
import { useFetch, type Evaluated, type OnChain, type Utxo } from '../../lib/src/koios.ts';
import { scriptHash } from '../../lib/src/script.ts';
import { localUnits, planScripts, settle } from '../../lib/src/settle.ts';
import { buildUnsigned, minFee, minLovelace, type Plan } from '../../lib/src/tx.ts';
import { addressFromBech32, addressToBech32 } from '../../lib/src/wallet.ts';
import { identifier } from '../src/lms.ts';
import { openSigner, SEED_FILE, STATE_FILE } from '../src/signer.ts';
import { declaredFromHeadroom, recordedLeaves, type Env } from '../src/steps/common.ts';

export const OPERATOR = 'addr_test1vq037qex5tvwqjpk2fr3tnhgr0ejhutnj0vm4jalt3p5zqcznlrj6';
export const TIP = 1_000_000;
const PARAMS = readFileSync(join(import.meta.dirname, '../../lib/test/fixtures/preview-protocol-params.json'), 'utf8');

/** A keys directory with a fixed LMS seed and a new state (key generation is cached per seed within a process). */
export function keysWithSeed(dir: string, seedByte = 0x42): string {
  mkdirSync(dir, { recursive: true });
  const seed = new Uint8Array(32).fill(seedByte);
  writeFileSync(join(dir, SEED_FILE), toHex(seed) + '\n', { mode: 0o600 });
  writeFileSync(join(dir, STATE_FILE), JSON.stringify({ version: 1, keyId: toHex(identifier(seed)), next: 0, used: [] }) + '\n', { mode: 0o600 });
  return dir;
}

/** The fake chain's state, shared by the Envs of successive runs. */
export type World = { utxos: Map<string, Utxo>; onChain: Map<string, OnChain>; byCbor: Map<string, { plan: Plan; txId: string }> };

export type Sim = {
  env: Env;
  logs: string[];
  world: World;
  submitted: { hash: string; plan: Plan }[];
  evaluated: { plan: Plan; ok: boolean }[];
  /** Makes the chain's next submit throw this once: before the transaction reaches the chain, or (reached) after. */
  failNext: { submit?: Error; reached?: boolean };
};

const key = (u: { ref: { txId: Uint8Array; index: number } }): string => `${toHex(u.ref.txId)}#${u.ref.index}`;

/** A fresh offline preview with the operator holding one 9,000 tADA output; a new Env on the keys directory. */
export function simulate(keysDir: string, opts: { submit: boolean; world?: World }): Sim {
  useFetch(async (input) => {
    if (new URL(String(input)).pathname.endsWith('/cli_protocol_params')) return new Response(PARAMS);
    throw new Error(`offline, but asked for ${input}`);
  });
  const world: World = opts.world ?? { utxos: new Map(), onChain: new Map(), byCbor: new Map() };
  const { utxos, onChain, byCbor } = world;
  if (opts.world === undefined) {
    const funding: Utxo = { ref: { txId: new Uint8Array(32).fill(0xf0), index: 0 }, out: { address: addressFromBech32(OPERATOR), value: { lovelace: 9_000_000_000n, assets: [] } }, address: OPERATOR };
    utxos.set(key(funding), funding);
  }
  const sim: Sim = { env: undefined as unknown as Env, logs: [], world, submitted: [], evaluated: [], failNext: {} };

  // The fake Ogmios evaluates what the steps evaluated locally a moment before: one judge run per transaction id.
  const evaluated = new Map<string, ReturnType<typeof localUnits>>();
  const local = (plan: Plan, txId?: Uint8Array) => {
    const id = txId === undefined ? undefined : toHex(txId);
    const known = id === undefined ? undefined : evaluated.get(id);
    if (known !== undefined) return known;
    const runs = localUnits(plan, txId);
    if (id !== undefined) evaluated.set(id, runs);
    return runs;
  };
  const build = async (plan: Plan) => {
    const b = await buildUnsigned(plan);
    byCbor.set(b.cborHex, { plan, txId: toHex(b.txId) });
    return b;
  };
  const evaluate = async (cborHex: string): Promise<{ ok: true; scripts: Evaluated[] } | { ok: false; error: string }> => {
    const found = byCbor.get(cborHex);
    if (found === undefined) throw new Error('the fake Ogmios was given a transaction that was not built here');
    const runs = local(found.plan, fromHex(found.txId));
    const ok = runs.every((r) => r.outcome === 'unit');
    sim.evaluated.push({ plan: found.plan, ok });
    if (!ok) return { ok: false, error: 'Ogmios 3010: Some scripts of the transactions terminated with error(s). {"validator":{"index":0,"purpose":"spend"}}' };
    const scripts = planScripts(found.plan);
    return { ok: true, scripts: scripts.map((s, i) => ({ ...s.ogmios, units: runs[i].units })) };
  };
  const signer = openSigner({ dir: keysDir, resultsLeaves: recordedLeaves });
  const pq = { pk: signer.pk, keyHash: signer.keyHash };
  sim.env = {
    submit: opts.submit,
    chain: {
      tip: async () => ({ slot: TIP }),
      utxosAt: async (address) => [...utxos.values()].filter((u) => u.address === address),
      isRegistered: async () => false,
      txOnChain: async (hash) => onChain.get(hash) ?? null,
      awaitTx: async (hash) => {
        const found = onChain.get(hash);
        if (!found) throw new Error(`awaitTx ${hash}: not on the fake chain`);
        return found;
      },
      evaluate,
      submit: async (cborHex) => {
        const fail = sim.failNext;
        sim.failNext = {};
        if (fail.submit && !fail.reached) throw fail.submit;
        const found = byCbor.get(cborHex);
        if (found === undefined) throw new Error('the fake chain was given a transaction that was not built here');
        const { plan, txId } = found;
        for (const i of plan.inputs) if (!utxos.delete(key(i.utxo))) throw new Error(`the fake chain: input ${key(i.utxo)} is not unspent`);
        plan.outputs.forEach((o, index) => {
          const { refScriptFlatHex, ...out } = o;
          const u: Utxo = { ref: { txId: fromHex(txId), index }, out: refScriptFlatHex === undefined ? out : { ...out, refScript: scriptHash(refScriptFlatHex) }, address: addressToBech32(o.address) };
          utxos.set(key(u), u);
        });
        onChain.set(txId, {
          slot: TIP - 1,
          fee: plan.fee,
          bytes: cborHex.length / 2 - 1,
          declared: planScripts(plan).map((s) => ({ ...s.ogmios, units: s.units })),
        });
        sim.submitted.push({ hash: txId, plan });
        if (fail.submit) throw fail.submit;
        return txId;
      },
      awaitSpent: async () => {},
    },
    signWithOperator: (cborHex) => cborHex,
    settle: (draft) => settle(draft, { deps: { build, minFee, localUnits: local, evaluate } }),
    build,
    localUnits: local,
    minLovelace,
    operator: OPERATOR,
    pq,
    signer,
    scripts: { vault: builtScript('vault') },
    declared: declaredFromHeadroom(),
    minFee,
    judgeVault: () => ({ from: 'fake', cases: [] }),
    log: (line) => sim.logs.push(line),
  };
  return sim;
}
