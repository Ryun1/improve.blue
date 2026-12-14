// mint: show a policy built for another key hash refused (evaluated, never
// submitted); then mint one token named ML-DSA-44 under pq-mint for the
// demo's key, with one signature in the zero withdrawal from account-verify.

import { I } from '../../../lib/src/data.ts';
import { withUnits } from '../../../lib/src/settle.ts';
import type { Built } from '../../../lib/src/script.ts';
import type { Plan, PlanOutput } from '../../../lib/src/tx.ts';
import { signAccount } from './account.ts';
import { OTHER_KEY, Stop, ZERO_UNITS, begin, change, findRef, fundingInput, payTo, refuse, requireCollateral, runTx, type Env } from './common.ts';

export const TOKEN_NAME = new TextEncoder().encode('ML-DSA-44');

export async function mint(env: Env): Promise<void> {
  const { validToSlot } = await begin(env, 'mint');
  const { accountVerify } = env.scripts;
  const utxos = await env.chain.utxosAt(env.operator);
  const collateral = requireCollateral(utxos);
  const verifyRef = findRef(utxos, accountVerify);
  if (verifyRef === undefined) throw new Stop('mint: the account-verify reference script is not on chain: run `node demo.ts publish --submit` first', 1);
  const funding = fundingInput(utxos);
  const { pk, sk } = env.pq;

  /** Mints one ML-DSA-44 token under policy into its own operator output, signed by the demo's key. */
  const draftWith = async (policy: Built) => {
    const bare: PlanOutput = payTo(env.operator, 0n, { value: { lovelace: 0n, assets: [{ policy: policy.hash, name: TOKEN_NAME, qty: 1n }] } });
    const tokenOut: PlanOutput = { ...bare, value: { ...bare.value, lovelace: await env.minLovelace(bare) } };
    return (fee: bigint, units: Parameters<typeof withUnits>[1]): Plan =>
      signAccount(
        withUnits(
          {
            inputs: [{ utxo: funding }],
            outputs: [tokenOut, payTo(env.operator, change([funding], [tokenOut], fee))],
            fee,
            collateral,
            mint: { use: { script: policy }, assets: [{ name: TOKEN_NAME, qty: 1n }], redeemer: I(0), units: ZERO_UNITS },
            withdrawal: { use: { script: accountVerify, ref: verifyRef }, redeemer: I(0), units: ZERO_UNITS },
            validToSlot,
          },
          units,
        ),
        pk,
        sk,
      );
  };

  const otherPolicy = env.mintFor(OTHER_KEY.keyHash);
  await refuse(env, 'pq-mint', 'other-key-hash', (await draftWith(otherPolicy))(2_500_000n, []));
  const policy = env.mintFor(env.pq.keyHash);
  const draft = await draftWith(policy);
  await runTx(env, 'mint:token', async () => async (fee, units) => draft(fee, units), 'nothing: the demo is complete', validToSlot);
}
