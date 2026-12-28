// ahead: lock B, 5 tADA at the vault with its counter 8 past the signer's
// next leaf (a counter ahead of the key, as after leaves were used
// elsewhere). Then the refusal of a leaf behind the counter: a fresh leaf,
// below B's counter, signs a spend of B, which the vault refuses. Only once
// that refusal is recorded (with --submit) does the signer skip forward to
// B's counter, and B is spent at that leaf to the operator, the one output
// carrying the datum the wrapper requires. Leaves skipped are never used.

import { withUnits } from '../../../lib/src/settle.ts';
import { scriptAddress } from '../../../lib/src/wallet.ts';
import { finalShape, lockDatum, spendMessage } from '../vault.ts';
import {
  Stop,
  begin,
  change,
  checkSpend,
  feeFor,
  fundingInput,
  isConfirmed,
  isRefused,
  leafRecord,
  lockOf,
  payTo,
  planOf,
  refuseAt,
  runTx,
  signSpend,
  submitSpend,
  vaultCtx,
  type Env,
} from './common.ts';

export const LOCK_B_LOVELACE = 5_000_000n;
/** How far lock B's counter is ahead of the signer's next leaf when B is made. */
export const AHEAD_BY = 8;

export async function ahead(env: Env): Promise<void> {
  const { validToSlot } = await begin(env, 'ahead');
  const address = scriptAddress(env.scripts.vault.hash);
  await runTx(
    env,
    'ahead:lock',
    async () => {
      const funding = fundingInput(await env.chain.utxosAt(env.operator));
      const b = payTo(address, LOCK_B_LOVELACE, { datum: lockDatum(env.pq.pk, env.signer.next() + AHEAD_BY) });
      return async (fee, units) => withUnits({ inputs: [{ utxo: funding }], outputs: [b, payTo(env.operator, change([funding], [b], fee))], fee, validToSlot }, units);
    },
    'the leaf-behind-counter refusal and ahead:spend, which need lock B on chain',
    validToSlot,
  );
  if (isConfirmed(env, 'ahead:spend')) {
    env.log(`ahead:spend: confirmed earlier (${leafRecord(env, 'ahead:spend').txHash}, leaf ${leafRecord(env, 'ahead:spend').leaf}), skipped`);
    return;
  }
  const ctx = await vaultCtx(env, 'ahead');
  const { utxo: b, counter } = await lockOf(env, ctx, 'ahead:lock');
  const shape = finalShape(b, env.pq.pk, ctx.operator);
  const fee = await feeFor(env, ctx, b, shape, validToSlot);

  if (!isRefused(env, 'vault', 'leaf-behind-counter')) {
    // A run that signed the refusal and did not record it left it bound to its leaf: that leaf serves again.
    const range = { below: counter };
    if (env.signer.next() >= counter && env.signer.bound((q) => spendMessage(b, shape(q, fee)), range) === undefined)
      throw new Stop(`ahead: the signer's next leaf is not behind lock B's counter ${counter}, so the refusal of a leaf behind it cannot be made with a fresh leaf`, 1);
    const behind = signSpend(env, b, shape, fee, range);
    await refuseAt(env, 'leaf-behind-counter', planOf(env, ctx, b, behind.outputs, behind.sig, fee, validToSlot), behind.q);
    if (!env.submit)
      throw new Stop(`dry run: the refusal leaf-behind-counter evaluated, not recorded; the signer skips to lock B's counter ${counter} only once it is recorded (with --submit). Next: ahead:spend`, 0);
  }
  if (env.signer.next() < counter) {
    env.signer.skipTo(counter);
    env.log(`ahead: the signer skips to leaf ${counter}, lock B's counter; the leaves between are never used`);
  }
  const signed = signSpend(env, b, shape, fee, { from: counter });
  const settled = await checkSpend(env, 'ahead:spend', planOf(env, ctx, b, signed.outputs, signed.sig, fee, validToSlot), signed);
  await submitSpend(env, 'ahead:spend', settled, 'close', validToSlot);
}
