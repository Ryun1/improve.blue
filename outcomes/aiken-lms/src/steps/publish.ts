// publish: put the vault on chain as a reference script at the operator's
// address, so that each spend carries its reference, not its 1,400 bytes.

import { withUnits } from '../../../lib/src/settle.ts';
import type { Plan, PlanOutput } from '../../../lib/src/tx.ts';
import { begin, change, findRef, fundingInput, payTo, refreshHeader, runTx, type Env } from './common.ts';

export async function publish(env: Env): Promise<void> {
  const { validToSlot } = await begin(env, 'publish');
  const { vault } = env.scripts;
  await runTx(
    env,
    'publish',
    async () => {
      const utxos = await env.chain.utxosAt(env.operator);
      const held = findRef(utxos, vault);
      if (held !== undefined) throw new Error('publish: the operator already holds the vault as a reference script; record or spend it by hand');
      const funding = fundingInput(utxos);
      const bare: PlanOutput = { ...payTo(env.operator, 0n), refScriptFlatHex: vault.flatHex };
      const ref: PlanOutput = { ...bare, value: { lovelace: await env.minLovelace(bare), assets: [] } };
      return async (fee, units): Promise<Plan> =>
        withUnits({ inputs: [{ utxo: funding }], outputs: [ref, payTo(env.operator, change([funding], [ref], fee))], fee, validToSlot }, units);
    },
    'lock',
    validToSlot,
  );
  // The results file names the output that now holds the reference script.
  if (env.submit) await refreshHeader(env);
}
