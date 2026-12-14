// setup: give the operator a 10 tADA pure-ada output to use as collateral.
// Nothing to do if one exists.

import { withUnits } from '../../../lib/src/settle.ts';
import { COLLATERAL_LOVELACE, begin, change, findCollateral, fundingInput, payTo, refText, runTx, type Env } from './common.ts';

export async function setup(env: Env): Promise<void> {
  const { validToSlot } = await begin(env, 'setup');
  const utxos = await env.chain.utxosAt(env.operator);
  const collateral = findCollateral(utxos);
  if (collateral !== undefined) {
    env.log(`setup: the collateral ${refText(collateral)} (10 tADA) exists; nothing to do`);
    return;
  }
  const funding = fundingInput(utxos);
  await runTx(
    env,
    'setup',
    async () => async (fee, units) => {
      const outputs = [payTo(env.operator, COLLATERAL_LOVELACE)];
      outputs.push(payTo(env.operator, change([funding], outputs, fee)));
      return withUnits({ inputs: [{ utxo: funding }], outputs, fee, validToSlot }, units);
    },
    'publish',
    validToSlot,
  );
}
