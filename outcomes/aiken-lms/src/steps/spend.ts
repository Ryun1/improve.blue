// spend: three spends of lock A in a chain. Each pays 1 tADA to the
// operator, takes its fee out of the lock and continues the lock with the
// counter past the leaf it used. Before them, five refusals are evaluated
// (locally and by Ogmios, never submitted), in an order that never needs
// a leaf for two messages:
//   before the first spend still to make (spend:1 on a first run):
//     flipped-bit      that spend's own signature with one bit flipped;
//     outputs-changed  that spend's own signature over outputs moved by one
//                      lovelace;
//   (both reuse the leaf the spend is signed at: no extra leaf);
//   before the first spend from spend:2 on:
//     replay           the previous spend's published signature, presented
//                      against the lock that spend made (no new leaf);
//     wrong-counter    a fresh leaf signs outputs whose continuing datum
//                      keeps the counter at that leaf instead of leaf + 1.
// A refusal recorded with --submit is not evaluated (or signed) again.

import { fromHex } from '../../../lib/src/hex.ts';
import { chainShape, wrongCounterShape } from '../vault.ts';
import {
  begin,
  checkSpend,
  feeFor,
  isConfirmed,
  isRefused,
  leafRecord,
  lockOf,
  planOf,
  refuseAt,
  signSpend,
  submitSpend,
  vaultCtx,
  type Env,
} from './common.ts';

export const SPENDS = 3;

export async function spend(env: Env): Promise<void> {
  const { validToSlot } = await begin(env, 'spend');
  for (let k = 1; k <= SPENDS; k++) {
    const step = `spend:${k}`;
    if (isConfirmed(env, step)) {
      env.log(`${step}: confirmed earlier (${leafRecord(env, step).txHash}, leaf ${leafRecord(env, step).leaf}), skipped`);
      continue;
    }
    const ctx = await vaultCtx(env, step);
    const prev = k === 1 ? 'lock' : `spend:${k - 1}`;
    const { utxo: lock, counter } = await lockOf(env, ctx, prev);
    const shape = chainShape(lock, env.pq.pk, ctx.operator);
    const fee = await feeFor(env, ctx, lock, shape, validToSlot);

    if (k >= 2) {
      if (!isRefused(env, 'vault', 'replay')) {
        const rec = leafRecord(env, prev);
        const sig = env.signer.published(rec.leaf, fromHex(rec.message));
        await refuseAt(env, 'replay', planOf(env, ctx, lock, shape(rec.leaf, fee), sig, fee, validToSlot), rec.leaf);
      }
      if (!isRefused(env, 'vault', 'wrong-counter')) {
        const w = signSpend(env, lock, wrongCounterShape(lock, env.pq.pk, ctx.operator), fee, { from: counter });
        await refuseAt(env, 'wrong-counter', planOf(env, ctx, lock, w.outputs, w.sig, fee, validToSlot), w.q);
      }
    }

    const signed = signSpend(env, lock, shape, fee, { from: counter });
    const plan = planOf(env, ctx, lock, signed.outputs, signed.sig, fee, validToSlot);
    if (!isRefused(env, 'vault', 'flipped-bit')) {
      const flipped = signed.sig.slice();
      flipped[1000] ^= 0x01;
      await refuseAt(env, 'flipped-bit', planOf(env, ctx, lock, signed.outputs, flipped, fee, validToSlot), signed.q);
    }
    if (!isRefused(env, 'vault', 'outputs-changed')) {
      const [cont, pay] = signed.outputs;
      const moved = [
        { ...cont, value: { ...cont.value, lovelace: cont.value.lovelace - 1n } },
        { ...pay, value: { ...pay.value, lovelace: pay.value.lovelace + 1n } },
      ];
      await refuseAt(env, 'outputs-changed', planOf(env, ctx, lock, moved, signed.sig, fee, validToSlot), signed.q);
    }
    const settled = await checkSpend(env, step, plan, signed);
    await submitSpend(env, step, settled, k < SPENDS ? `spend:${k + 1}` : 'ahead', validToSlot);
  }
}
