// vault: lock 10 tADA twice at the vault (one transaction, two outputs,
// datum B pk); show four spends of the first output refused (evaluated,
// never submitted); then spend each output in its own transaction with its
// own signature over [its reference, the transaction's outputs].

import { vaultMessage, type TxOut } from '../ctx.ts';
import { B, dataEquals } from '../data.ts';
import { toHex } from '../hex.ts';
import type { Utxo } from '../koios.ts';
import { keygen, sign } from '../mldsa.ts';
import { withUnits } from '../settle.ts';
import type { Plan } from '../tx.ts';
import { scriptAddress } from '../wallet.ts';
import { load } from '../results.ts';
import { Stop, ZERO_UNITS, begin, change, findRef, fundingInput, isConfirmed, payTo, pkDatum, refuse, requireCollateral, runTx, type Env } from './common.ts';

export const LOCK_LOVELACE = 10_000_000n;
/** A key that is not the demo's, for the refusals; its seed is public on purpose. */
export const OTHER_KEY = keygen(new Uint8Array(32).fill(0x5a));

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
  const locked = (await env.chain.utxosAt(address)).filter((u) => toHex(u.ref.txId) === lockTx && u.out.datum !== undefined && dataEquals(u.out.datum, pkDatum(env)));
  const [first, second] = [0, 1].map((i) => locked.find((u) => u.ref.index === i));

  /** A spend of one locked output to the operator (or to `outputs`), with the redeemer B (redeemerFor(outputs)). */
  const spend = (u: Utxo, fee: bigint, units: Parameters<typeof withUnits>[1], redeemerFor: (outputs: TxOut[]) => Uint8Array, outputs?: TxOut[]): Plan => {
    const outs = outputs ?? [payTo(env.operator, change([u], [], fee))];
    const plan: Plan = {
      inputs: [{ utxo: u, script: { use: { script, ref }, redeemer: B(redeemerFor(outs)), units: ZERO_UNITS } }],
      outputs: outs,
      fee,
      collateral,
      validToSlot,
    };
    return withUnits(plan, units);
  };
  const ownSig = (u: Utxo) => (outs: TxOut[]) => sign(env.mldsa.sk, vaultMessage(u.ref, outs));

  if (!isConfirmed('vault:spend-1')) {
    if (first === undefined || second === undefined) throw new Stop(`vault: the two outputs of vault:lock (${lockTx}) are not both unspent at ${address}`, 1);
    const FEE = 2_500_000n;
    const flipped = (outs: TxOut[]): Uint8Array => {
      const sig = ownSig(first)(outs);
      sig[100] ^= 1;
      return sig;
    };
    await refuse(env, 'vault', 'flipped-bit', spend(first, FEE, [], flipped));
    await refuse(env, 'vault', 'other-key', spend(first, FEE, [], (outs) => sign(OTHER_KEY.sk, vaultMessage(first.ref, outs))));
    // Signed with the change at its full amount; the transaction moves one lovelace of it to the fee.
    const signedOuts = [payTo(env.operator, change([first], [], FEE))];
    const changedOuts = [payTo(env.operator, change([first], [], FEE + 1n))];
    await refuse(env, 'vault', 'output-changed', spend(first, FEE + 1n, [], () => ownSig(first)(signedOuts), changedOuts));
    await refuse(env, 'vault', 'other-output-signature', spend(second, FEE, [], (outs) => sign(env.mldsa.sk, vaultMessage(first.ref, outs))));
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
