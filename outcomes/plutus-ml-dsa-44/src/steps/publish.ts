// publish: register account-verify's stake credential (its certifying
// branch runs, carried in the witness set), then put the vault, and
// account-verify with account-spend, on chain as reference scripts at the
// operator's address (one transaction for the vault, one for the other two).

import { I } from '../../../lib/src/data.ts';
import { withUnits } from '../../../lib/src/settle.ts';
import type { Built } from '../../../lib/src/script.ts';
import { STAKE_DEPOSIT, type Plan, type PlanOutput } from '../../../lib/src/tx.ts';
import { rewardAddress } from '../../../lib/src/wallet.ts';
import { ZERO_UNITS, begin, change, findRef, fundingInput, payTo, refreshHeader, requireCollateral, runTx, type Env } from './common.ts';

export async function publish(env: Env): Promise<void> {
  const { validToSlot } = await begin(env, 'publish');
  const { vault, accountVerify, accountSpend } = env.scripts;
  const stake = rewardAddress(accountVerify.hash);
  if (await env.chain.isRegistered(stake)) env.log(`publish:register: ${stake} is registered on chain; skipped`);
  else
    await runTx(
      env,
      'publish:register',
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
              certs: [{ kind: 'regStake', use: { script: accountVerify }, redeemer: I(0), units: ZERO_UNITS }],
              validToSlot,
            },
            units,
          );
      },
      'publish:vault-ref, the vault as a reference script',
      validToSlot,
    );
  await publishRefs(env, 'publish:vault-ref', [vault], 'publish:account-refs, account-verify and account-spend as reference scripts', validToSlot);
  await publishRefs(env, 'publish:account-refs', [accountVerify, accountSpend], 'vault', validToSlot);
  // The results file names the outputs that now hold the reference scripts.
  if (env.submit) await refreshHeader(env);
}

async function publishRefs(env: Env, step: string, scripts: Built[], next: string, validToSlot: number): Promise<void> {
  await runTx(
    env,
    step,
    async () => {
      const utxos = await env.chain.utxosAt(env.operator);
      const held = scripts.map((b) => findRef(utxos, b)).filter((u) => u !== undefined);
      if (held.length > 0) throw new Error(`${step}: the operator already holds a reference script for it (${held.length}); record or spend it by hand`);
      const funding = fundingInput(utxos);
      const refs: PlanOutput[] = [];
      for (const b of scripts) {
        const out: PlanOutput = { ...payTo(env.operator, 0n), refScriptFlatHex: b.flatHex };
        refs.push({ ...out, value: { lovelace: await env.minLovelace(out), assets: [] } });
      }
      return async (fee, units): Promise<Plan> =>
        withUnits({ inputs: [{ utxo: funding }], outputs: [...refs, payTo(env.operator, change([funding], refs, fee))], fee, validToSlot }, units);
    },
    next,
    validToSlot,
  );
}
