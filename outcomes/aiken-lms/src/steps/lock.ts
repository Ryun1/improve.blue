// lock: lock A, 10 tADA at the vault with the counter at 0 (datum
// Constr 0 [B pk, I 0]). No leaf is used.

import { withUnits } from '../../../lib/src/settle.ts';
import { scriptAddress } from '../../../lib/src/wallet.ts';
import { lockDatum } from '../vault.ts';
import { begin, change, fundingInput, payTo, runTx, type Env } from './common.ts';

export const LOCK_A_LOVELACE = 10_000_000n;

export async function lock(env: Env): Promise<void> {
  const { validToSlot } = await begin(env, 'lock');
  const address = scriptAddress(env.scripts.vault.hash);
  await runTx(
    env,
    'lock',
    async () => {
      const funding = fundingInput(await env.chain.utxosAt(env.operator));
      const a = payTo(address, LOCK_A_LOVELACE, { datum: lockDatum(env.pq.pk, 0) });
      return async (fee, units) => withUnits({ inputs: [{ utxo: funding }], outputs: [a, payTo(env.operator, change([funding], [a], fee))], fee, validToSlot }, units);
    },
    'spend',
    validToSlot,
  );
}
