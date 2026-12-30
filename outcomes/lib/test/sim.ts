// An offline test network for tests of the steps: the real transaction building
// (cardano-cli build-raw and calculate-min-fee, with the protocol
// parameters of the entry's network in fixtures/), the real local evaluation with the judge, and a
// fake chain in place of Koios. The fake chain keeps a UTxO set: a submitted
// transaction spends its inputs and adds its outputs. Its Ogmios is the
// local evaluation: it refuses (3010) a transaction a script of which
// fails, and gives the local units of one that succeeds. The operator's
// signing is a fake that returns the transaction unchanged: no key is read.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Entry } from '../src/entry.ts';
import { fromHex, toHex } from '../src/hex.ts';
import { useFetch, type Evaluated, type OnChain, type Utxo } from '../src/koios.ts';
import { scriptHash } from '../src/script.ts';
import { localUnits, planScripts, settle, type Deps } from '../src/settle.ts';
import type { Env } from '../src/steps/common.ts';
import { buildUnsigned, minFee, minLovelace, type Plan } from '../src/tx.ts';
import { addressFromBech32, addressToBech32, rewardAddress } from '../src/wallet.ts';

export const OPERATOR = 'addr_test1vq037qex5tvwqjpk2fr3tnhgr0ejhutnj0vm4jalt3p5zqcznlrj6';
export const TIP = 1_000_000;

/** The fake chain's state, shared by the Envs of successive runs. */
export type World = { utxos: Map<string, Utxo>; onChain: Map<string, OnChain>; byCbor: Map<string, { plan: Plan; txId: string }>; registered: Set<string> };

export type Sim<E extends Env> = {
  env: E;
  logs: string[];
  world: World;
  submitted: { hash: string; plan: Plan; cborHex: string }[];
  evaluated: { plan: Plan; ok: boolean; cborHex: string }[];
  /** What the steps waited to see leave Koios's view, by address. */
  awaited: { address: string; refs: string[] }[];
  /** Makes the chain's next submit throw this once: before the transaction reaches the chain, or (reached) after. */
  failNext: { submit?: Error; reached?: boolean };
};

const key = (u: { ref: { txId: Uint8Array; index: number } }): string => `${toHex(u.ref.txId)}#${u.ref.index}`;

/** A fresh offline copy of the entry's network with the operator holding one 9,000 tADA output, or the given one; `own` adds an entry's part to the library's Env. */
export function simulateChain<E extends Env>(
  opts: { entry: Entry; submit: boolean; world?: World; pq: Env['pq']; settleOpts?: { marginBips?: number; maxResigns?: number } },
  own: (base: Env) => E,
): Sim<E> {
  const { network } = opts.entry;
  const params = readFileSync(join(import.meta.dirname, `fixtures/${network.name}-protocol-params.json`), 'utf8');
  useFetch(async (input) => {
    if (new URL(String(input)).pathname.endsWith('/cli_protocol_params')) return new Response(params);
    throw new Error(`offline, but asked for ${input}`);
  });
  const world: World = opts.world ?? { utxos: new Map(), onChain: new Map(), byCbor: new Map(), registered: new Set() };
  const { utxos, onChain, byCbor, registered } = world;
  if (opts.world === undefined) {
    const funding: Utxo = { ref: { txId: new Uint8Array(32).fill(0xf0), index: 0 }, out: { address: addressFromBech32(OPERATOR), value: { lovelace: 9_000_000_000n, assets: [] } }, address: OPERATOR };
    utxos.set(key(funding), funding);
  }
  const sim: Sim<E> = { env: undefined as unknown as E, logs: [], world, submitted: [], evaluated: [], awaited: [], failNext: {} };

  // The fake Ogmios evaluates what the steps evaluated locally a moment before: one judge run per transaction id.
  const evaluated = new Map<string, ReturnType<typeof localUnits>>();
  const local = (plan: Plan, txId?: Uint8Array) => {
    const id = txId === undefined ? undefined : toHex(txId);
    const known = id === undefined ? undefined : evaluated.get(id);
    if (known !== undefined) return known;
    const runs = localUnits(opts.entry, plan, txId);
    if (id !== undefined) evaluated.set(id, runs);
    return runs;
  };
  const build = async (plan: Plan) => {
    const b = await buildUnsigned(network, plan);
    byCbor.set(b.cborHex, { plan, txId: toHex(b.txId) });
    return b;
  };
  const evaluate = async (cborHex: string): Promise<{ ok: true; scripts: Evaluated[] } | { ok: false; error: string }> => {
    const found = byCbor.get(cborHex);
    if (found === undefined) throw new Error('the fake Ogmios was given a transaction that was not built here');
    const runs = local(found.plan, fromHex(found.txId));
    const ok = runs.every((r) => r.outcome === 'unit');
    sim.evaluated.push({ plan: found.plan, ok, cborHex });
    if (!ok) return { ok: false, error: 'Ogmios 3010: Some scripts of the transactions terminated with error(s). {"validator":{"index":0,"purpose":"spend"}}' };
    const scripts = planScripts(found.plan);
    return { ok: true, scripts: scripts.map((s, i) => ({ ...s.ogmios, units: runs[i].units })) };
  };
  const deps: Deps = { build, minFee: (plan) => minFee(network, plan), localUnits: local, evaluate };
  sim.env = own({
    entry: opts.entry,
    submit: opts.submit,
    chain: {
      tip: async () => ({ slot: TIP }),
      utxosAt: async (address) => [...utxos.values()].filter((u) => u.address === address),
      isRegistered: async (stake) => registered.has(stake),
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
        for (const c of plan.certs ?? []) registered.add(rewardAddress(c.use.script.hash));
        onChain.set(txId, {
          slot: TIP - 1,
          fee: plan.fee,
          bytes: cborHex.length / 2 - 1,
          declared: planScripts(plan).map((s) => ({ ...s.ogmios, units: s.units })),
        });
        sim.submitted.push({ hash: txId, plan, cborHex });
        if (fail.submit) throw fail.submit;
        return txId;
      },
      awaitSpent: async (address, refs) => void sim.awaited.push({ address, refs }),
    },
    signWithOperator: (cborHex) => cborHex,
    settle: (draft) => settle(opts.entry, draft, { ...opts.settleOpts, deps }),
    build,
    localUnits: local,
    minLovelace: (out) => minLovelace(network, out),
    operator: OPERATOR,
    pq: opts.pq,
    log: (line) => sim.logs.push(line),
  });
  return sim;
}
