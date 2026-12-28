// close: the last spend of lock A, after spend:3. One output, the lock's
// value less the fee, to the operator's own address, carrying the datum
// Constr 0 [B pk, I (q + 1)] the wrapper requires of the first output: the
// wrapper checks that datum, not the output's address or value.

import { finalShape } from '../vault.ts';
import { Stop, begin, checkSpend, feeFor, isConfirmed, leafRecord, lockOf, planOf, signSpend, submitSpend, vaultCtx, type Env } from './common.ts';

export async function close(env: Env): Promise<void> {
  const { validToSlot } = await begin(env, 'close');
  if (isConfirmed(env, 'close')) {
    env.log(`close: confirmed earlier (${leafRecord(env, 'close').txHash}, leaf ${leafRecord(env, 'close').leaf}), skipped`);
    return;
  }
  if (!isConfirmed(env, 'spend:3')) throw new Stop('close: lock A is closed after spend:3: run `node demo.ts spend --submit` first', 1);
  const ctx = await vaultCtx(env, 'close');
  const { utxo: a, counter } = await lockOf(env, ctx, 'spend:3');
  const shape = finalShape(a, env.pq.pk, ctx.operator);
  const fee = await feeFor(env, ctx, a, shape, validToSlot);
  const signed = signSpend(env, a, shape, fee, { from: counter });
  const settled = await checkSpend(env, 'close', planOf(env, ctx, a, signed.outputs, signed.sig, fee, validToSlot), signed);
  await submitSpend(env, 'close', settled, 'nothing: the demo is complete', validToSlot);
}
