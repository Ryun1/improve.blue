// smoke: the withdrawal path and the tooling, with the always-true script
// before the large ones: register its stake credential (skipped when the
// chain says it is registered), then one zero withdrawal from it.

import { I } from '../../../lib/src/data.ts';
import { withUnits } from '../../../lib/src/settle.ts';
import { STAKE_DEPOSIT } from '../../../lib/src/tx.ts';
import { rewardAddress } from '../../../lib/src/wallet.ts';
import { refreshHeader } from '../../../lib/src/steps/bool.ts';
import { ZERO_UNITS, begin, change, fundingInput, payTo, requireCollateral, runTx } from '../../../lib/src/steps/common.ts';
import type { Env } from './common.ts';

export async function smoke(env: Env): Promise<void> {
  const { validToSlot } = await begin(env, 'smoke', refreshHeader);
  const script = env.scripts.alwaysTrue;
  const stake = rewardAddress(script.hash);
  if (await env.chain.isRegistered(stake)) env.log(`smoke:register: ${stake} is registered on chain; skipped`);
  else
    await runTx(
      env,
      'smoke:register',
      async () => {
        const utxos = await env.chain.utxosAt(env.operator);
        const collateral = requireCollateral(utxos);
        const funding = fundingInput(utxos);
        return async (fee, units) =>
          withUnits(
            {
              inputs: [{ utxo: funding }],
              outputs: [payTo(env.operator, change([funding], [], fee, STAKE_DEPOSIT))],
              fee,
              collateral,
              certs: [{ kind: 'regStake', use: { script }, redeemer: I(0), units: ZERO_UNITS }],
              validToSlot,
            },
            units,
          );
      },
      'smoke:withdraw, a zero withdrawal from the always-true credential',
      validToSlot,
    );
  await runTx(
    env,
    'smoke:withdraw',
    async () => {
      const utxos = await env.chain.utxosAt(env.operator);
      const collateral = requireCollateral(utxos);
      const funding = fundingInput(utxos);
      return async (fee, units) =>
        withUnits(
          {
            inputs: [{ utxo: funding }],
            outputs: [payTo(env.operator, change([funding], [], fee))],
            fee,
            collateral,
            withdrawal: { use: { script }, redeemer: I(0), units: ZERO_UNITS },
            validToSlot,
          },
          units,
        );
    },
    'publish',
    validToSlot,
  );
}
