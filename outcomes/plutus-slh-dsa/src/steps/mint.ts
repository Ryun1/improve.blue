// mint: show a policy built for another key hash refused (evaluated, never
// submitted); then mint one token named SLH-DSA-128s under pq-mint for the
// demo's key, with one signature in the zero withdrawal from account-verify.

import { I } from '../../../lib/src/data.ts';
import type { Units } from '../../../lib/src/judge.ts';
import type { Utxo } from '../../../lib/src/koios.ts';
import { withUnits } from '../../../lib/src/settle.ts';
import type { Built } from '../../../lib/src/script.ts';
import type { Plan, PlanOutput } from '../../../lib/src/tx.ts';
import { signAccount } from './account.ts';
import { OTHER_KEY, Stop, ZERO_UNITS, begin, change, findRef, fundingInput, payTo, refuse, requireCollateral, runTx, type Env } from './common.ts';

export const TOKEN_NAME = new TextEncoder().encode('SLH-DSA-128s');

/** What a mint is built from besides its policy and key. */
export type MintSetting = { operator: string; accountVerify: Built; verifyRef: Utxo; collateral: Utxo; funding: Utxo; validToSlot: number };

/** The draft that mints one SLH-DSA-128s token under policy into its own operator output, signed with (pk, sk). */
export async function mintDraft(s: MintSetting, policy: Built, pk: Uint8Array, sk: Uint8Array, minLovelace: (out: PlanOutput) => Promise<bigint>): Promise<(fee: bigint, units: Units[]) => Plan> {
  const bare: PlanOutput = payTo(s.operator, 0n, { value: { lovelace: 0n, assets: [{ policy: policy.hash, name: TOKEN_NAME, qty: 1n }] } });
  const tokenOut: PlanOutput = { ...bare, value: { ...bare.value, lovelace: await minLovelace(bare) } };
  return (fee, units) =>
    signAccount(
      withUnits(
        {
          inputs: [{ utxo: s.funding }],
          outputs: [tokenOut, payTo(s.operator, change([s.funding], [tokenOut], fee))],
          fee,
          collateral: s.collateral,
          mint: { use: { script: policy }, assets: [{ name: TOKEN_NAME, qty: 1n }], redeemer: I(0), units: ZERO_UNITS },
          withdrawal: { use: { script: s.accountVerify, ref: s.verifyRef }, redeemer: I(0), units: ZERO_UNITS },
          validToSlot: s.validToSlot,
        },
        units,
      ),
      pk,
      sk,
    );
}

export async function mint(env: Env): Promise<void> {
  const { validToSlot } = await begin(env, 'mint');
  const { accountVerify } = env.scripts;
  const utxos = await env.chain.utxosAt(env.operator);
  const collateral = requireCollateral(utxos);
  const verifyRef = findRef(utxos, accountVerify);
  if (verifyRef === undefined) throw new Stop('mint: the account-verify reference script is not on chain: run `node demo.ts publish --submit` first', 1);
  const setting: MintSetting = { operator: env.operator, accountVerify, verifyRef, collateral, funding: fundingInput(utxos), validToSlot };
  const { pk, sk } = env.pq;
  const draftWith = (policy: Built) => mintDraft(setting, policy, pk, sk, env.minLovelace);

  await refuse(env, 'pq-mint', 'other-key-hash', (await draftWith(env.mintFor(OTHER_KEY.keyHash)))(2_500_000n, []));
  const draft = await draftWith(env.mintFor(env.pq.keyHash));
  await runTx(env, 'mint:token', async () => async (fee, units) => draft(fee, units), 'nothing: the demo is complete', validToSlot);
}
