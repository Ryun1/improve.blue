// vault: lock 10 tADA twice at the vault (one transaction, two outputs,
// datum B pk); show four spends of the first output refused (evaluated,
// never submitted); then spend each output in its own transaction with its
// own signature over [its reference, the transaction's outputs].

import { vaultMessage, type TxOut } from '../../../lib/src/ctx.ts';
import { B, dataEquals } from '../../../lib/src/data.ts';
import { toHex } from '../../../lib/src/hex.ts';
import type { Units } from '../../../lib/src/judge.ts';
import type { Utxo } from '../../../lib/src/koios.ts';
import type { Built } from '../../../lib/src/script.ts';
import { sign } from '../slhdsa.ts';
import { withUnits } from '../../../lib/src/settle.ts';
import type { Plan } from '../../../lib/src/tx.ts';
import { scriptAddress } from '../../../lib/src/wallet.ts';
import { load } from '../../../lib/src/results.ts';
import { OTHER_KEY, Stop, ZERO_UNITS, begin, change, findRef, fundingInput, isConfirmed, payTo, pkDatum, refuse, requireCollateral, runTx, type Env } from './common.ts';

export const LOCK_LOVELACE = 10_000_000n;

/** What a vault spend is built from besides the output it spends. */
export type VaultSetting = { operator: string; script: Built; ref: Utxo; collateral: Utxo; validToSlot: number };

/** A spend of one locked output to the operator (or to `outputs`), with the redeemer B (redeemerFor(outputs)). */
export function vaultSpendPlan(s: VaultSetting, u: Utxo, fee: bigint, units: Units[], redeemerFor: (outputs: TxOut[]) => Uint8Array, outputs?: TxOut[]): Plan {
  const outs = outputs ?? [payTo(s.operator, change([u], [], fee))];
  const plan: Plan = {
    inputs: [{ utxo: u, script: { use: { script: s.script, ref: s.ref }, redeemer: B(redeemerFor(outs)), units: ZERO_UNITS } }],
    outputs: outs,
    fee,
    collateral: s.collateral,
    validToSlot: s.validToSlot,
  };
  return withUnits(plan, units);
}

/** The signature of sk over the vault message of u and these outputs. */
export const vaultSig = (sk: Uint8Array, u: Utxo) => (outs: TxOut[]): Uint8Array => sign(sk, vaultMessage(u.ref, outs));

export async function vault(env: Env): Promise<void> {
  const { validToSlot } = await begin(env, 'vault');
  const script = env.scripts.vault;
  const address = scriptAddress(script.hash);
  const operatorUtxos = await env.chain.utxosAt(env.operator);
  const collateral = requireCollateral(operatorUtxos);
  const ref = findRef(operatorUtxos, script);
  if (ref === undefined) throw new Stop('vault: the vault reference script is not on chain: run `node demo.ts publish --submit` first', 1);

  await runTx(
    env,
    'vault:lock',
    async () => {
      const funding = fundingInput(operatorUtxos);
      const locks = [0, 1].map(() => payTo(address, LOCK_LOVELACE, { datum: pkDatum(env) }));
      return async (fee, units) => withUnits({ inputs: [{ utxo: funding }], outputs: [...locks, payTo(env.operator, change([funding], locks, fee))], fee, validToSlot }, units);
    },
    'the vault refusals and vault:spend-1, which need the locked outputs on chain',
    validToSlot,
  );

  const lockTx = load().steps.find((s) => s.step === 'vault:lock')!.txHash;
  const locked = (await env.chain.utxosAt(address, lockTx)).filter((u) => toHex(u.ref.txId) === lockTx && u.out.datum !== undefined && dataEquals(u.out.datum, pkDatum(env)));
  const [first, second] = [0, 1].map((i) => locked.find((u) => u.ref.index === i));
  const setting: VaultSetting = { operator: env.operator, script, ref, collateral, validToSlot };
  const spend = (u: Utxo, fee: bigint, units: Units[], redeemerFor: (outputs: TxOut[]) => Uint8Array, outputs?: TxOut[]): Plan =>
    vaultSpendPlan(setting, u, fee, units, redeemerFor, outputs);
  const ownSig = (u: Utxo) => vaultSig(env.pq.sk, u);

  if (!isConfirmed('vault:spend-1')) {
    if (first === undefined || second === undefined) throw new Stop(`vault: the two outputs of vault:lock (${lockTx}) are not both unspent at ${address}`, 1);
    const FEE = 2_500_000n;
    const flipped = (outs: TxOut[]): Uint8Array => {
      const sig = ownSig(first)(outs);
      sig[100] ^= 1;
      return sig;
    };
    await refuse(env, 'vault', 'flipped-bit', spend(first, FEE, [], flipped));
    await refuse(env, 'vault', 'other-key', spend(first, FEE, [], vaultSig(OTHER_KEY.sk, first)));
    // Signed with the change at its full amount; the transaction moves one lovelace of it to the fee.
    const signedOuts = [payTo(env.operator, change([first], [], FEE))];
    const changedOuts = [payTo(env.operator, change([first], [], FEE + 1n))];
    await refuse(env, 'vault', 'output-changed', spend(first, FEE + 1n, [], () => ownSig(first)(signedOuts), changedOuts));
    await refuse(env, 'vault', 'other-output-signature', spend(second, FEE, [], ownSig(first)));
  }

  for (const [step, u, next] of [
    ['vault:spend-1', first, 'vault:spend-2'],
    ['vault:spend-2', second, 'account'],
  ] as const)
    await runTx(
      env,
      step,
      async () => {
        if (u === undefined) throw new Stop(`${step}: its output of vault:lock (${lockTx}) is not unspent at ${address}`, 1);
        return async (fee, units) => spend(u, fee, units, ownSig(u));
      },
      next,
      validToSlot,
    );
}
