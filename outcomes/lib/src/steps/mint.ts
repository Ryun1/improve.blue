// mint: show a policy built for another key hash refused (evaluated, never
// submitted); then mint one token named for the scheme under pq-mint for the
// demo's key, with one signature in the zero withdrawal from account-verify.

import { I } from '../data.ts';
import type { Units } from '../judge.ts';
import type { Utxo } from '../koios.ts';
import { withUnits } from '../settle.ts';
import type { Network } from '../network.ts';
import type { Built } from '../script.ts';
import type { Plan, PlanOutput } from '../tx.ts';
import { signAccount } from './account.ts';
import { refreshHeader, type BoolEnv, type KeyPair, type Scheme } from './bool.ts';
import { Stop, ZERO_UNITS, begin, change, findRef, fundingInput, payTo, refuse, requireCollateral, runTx } from './common.ts';

/** What a mint is built from besides its policy and key. */
export type MintSetting = { tokenName: string; operator: string; accountVerify: Built; verifyRef: Utxo; collateral: Utxo; funding: Utxo; validToSlot: number };

/** The draft that mints one token under policy into its own operator output, signed with the key. */
export async function mintDraft(network: Network, s: MintSetting, policy: Built, sign: Scheme['sign'], key: Pick<KeyPair, 'pk' | 'sk'>, minLovelace: (out: PlanOutput) => Promise<bigint>): Promise<(fee: bigint, units: Units[]) => Plan> {
  const name = new TextEncoder().encode(s.tokenName);
  const bare: PlanOutput = payTo(s.operator, 0n, { value: { lovelace: 0n, assets: [{ policy: policy.hash, name, qty: 1n }] } });
  const tokenOut: PlanOutput = { ...bare, value: { ...bare.value, lovelace: await minLovelace(bare) } };
  return (fee, units) =>
    signAccount(
      network,
      withUnits(
        {
          inputs: [{ utxo: s.funding }],
          outputs: [tokenOut, payTo(s.operator, change([s.funding], [tokenOut], fee))],
          fee,
          collateral: s.collateral,
          mint: { use: { script: policy }, assets: [{ name, qty: 1n }], redeemer: I(0), units: ZERO_UNITS },
          withdrawal: { use: { script: s.accountVerify, ref: s.verifyRef }, redeemer: I(0), units: ZERO_UNITS },
          validToSlot: s.validToSlot,
        },
        units,
      ),
      sign,
      key,
    );
}

export async function mint(env: BoolEnv): Promise<void> {
  const { validToSlot } = await begin(env, 'mint', refreshHeader);
  const { accountVerify } = env.scripts;
  const utxos = await env.chain.utxosAt(env.operator);
  const collateral = requireCollateral(utxos);
  const verifyRef = findRef(utxos, accountVerify);
  if (verifyRef === undefined) throw new Stop('mint: the account-verify reference script is not on chain: run `node demo.ts publish --submit` first', 1);
  const setting: MintSetting = { tokenName: env.scheme.tokenName, operator: env.operator, accountVerify, verifyRef, collateral, funding: fundingInput(utxos), validToSlot };
  const draftWith = (policy: Built) => mintDraft(env.entry.network, setting, policy, env.scheme.sign, env.pq, env.minLovelace);

  await refuse(env, 'pq-mint', 'other-key-hash', (await draftWith(env.mintFor(env.scheme.otherKey.keyHash)))(2_500_000n, []));
  const draft = await draftWith(env.mintFor(env.pq.keyHash));
  await runTx(env, 'mint:token', async () => async (fee, units) => draft(fee, units), 'nothing: the demo is complete', validToSlot);
}
