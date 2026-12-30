// account: pay three 5 tADA outputs to account-spend with the datum
// B blake2b_256(pk); show four spends refused (evaluated, never submitted);
// then spend all three in one transaction whose zero withdrawal from
// account-verify carries one signature over the whole transaction.

import { accountMessage, accountRedeemer, type TxOut } from '../ctx.ts';
import { I, dataEquals } from '../data.ts';
import { toHex } from '../hex.ts';
import type { Units } from '../judge.ts';
import type { Utxo } from '../koios.ts';
import type { Network } from '../network.ts';
import type { Built } from '../script.ts';
import { load } from '../results.ts';
import { withUnits } from '../settle.ts';
import { toModel, type Plan } from '../tx.ts';
import { scriptAddress } from '../wallet.ts';
import { keyHashDatum, refreshHeader, type BoolEnv, type KeyPair, type Scheme } from './bool.ts';
import { Stop, ZERO_UNITS, begin, change, findRef, fundingInput, isConfirmed, payTo, refuse, requireCollateral, runTx } from './common.ts';

export const ACCOUNT_LOVELACE = 5_000_000n;

/** Signs the plan's account message with the key and puts [pk, sig] in its withdrawal's redeemer. */
export function signAccount(network: Network, plan: Plan, sign: Scheme['sign'], { pk, sk }: Pick<KeyPair, 'pk' | 'sk'>): Plan {
  if (plan.withdrawal === undefined) throw new Error('an account transaction needs its withdrawal from account-verify');
  const sig = sign(sk, accountMessage(toModel(network, plan)));
  return { ...plan, withdrawal: { ...plan.withdrawal, redeemer: accountRedeemer(pk, sig) } };
}

/** What an account spend is built from besides the outputs it spends. */
export type AccountSetting = {
  operator: string;
  accountVerify: Built;
  accountSpend: Built;
  verifyRef: Utxo;
  spendRef: Utxo;
  collateral: Utxo;
  validToSlot: number;
};

/** The spend of the funded outputs to the operator (or to `outputs`), unsigned (redeemer I 0), with or without the withdrawal. */
export function accountSpendPlan(s: AccountSetting, funded: Utxo[], fee: bigint, units: Units[], opts: { outputs?: TxOut[]; withdraw?: boolean } = {}): Plan {
  return withUnits(
    {
      inputs: funded.map((u) => ({ utxo: u, script: { use: { script: s.accountSpend, ref: s.spendRef }, redeemer: I(0), units: ZERO_UNITS } })),
      outputs: opts.outputs ?? [payTo(s.operator, change(funded, [], fee))],
      fee,
      collateral: s.collateral,
      ...(opts.withdraw === false ? {} : { withdrawal: { use: { script: s.accountVerify, ref: s.verifyRef }, redeemer: I(0), units: ZERO_UNITS } }),
      validToSlot: s.validToSlot,
    },
    units,
  );
}

export async function account(env: BoolEnv): Promise<void> {
  const { validToSlot } = await begin(env, 'account', refreshHeader);
  const { accountVerify, accountSpend } = env.scripts;
  const address = scriptAddress(accountSpend.hash);
  const operatorUtxos = await env.chain.utxosAt(env.operator);
  const collateral = requireCollateral(operatorUtxos);
  const verifyRef = findRef(operatorUtxos, accountVerify);
  const spendRef = findRef(operatorUtxos, accountSpend);
  if (verifyRef === undefined || spendRef === undefined)
    throw new Stop('account: the reference scripts of account-verify and account-spend are not on chain: run `node demo.ts publish --submit` first', 1);

  await runTx(
    env,
    'account:fund',
    async () => {
      const funding = fundingInput(operatorUtxos);
      const outs = [0, 1, 2].map(() => payTo(address, ACCOUNT_LOVELACE, { datum: keyHashDatum(env) }));
      return async (fee, units) => withUnits({ inputs: [{ utxo: funding }], outputs: [...outs, payTo(env.operator, change([funding], outs, fee))], fee, validToSlot }, units);
    },
    'the account refusals and account:spend, which need the funded outputs on chain',
    validToSlot,
  );
  if (isConfirmed(env, 'account:spend')) {
    env.log('account:spend: confirmed earlier, skipped');
    return;
  }

  const fundTx = load(env.entry).steps.find((s) => s.step === 'account:fund')!.txHash;
  const funded = (await env.chain.utxosAt(address, fundTx)).filter(
    (u) => toHex(u.ref.txId) === fundTx && u.out.datum !== undefined && dataEquals(u.out.datum, keyHashDatum(env)),
  );
  if (funded.length !== 3) throw new Stop(`account: ${funded.length} of the three outputs of account:fund (${fundTx}) are unspent at ${address}`, 1);

  const setting: AccountSetting = { operator: env.operator, accountVerify, accountSpend, verifyRef, spendRef, collateral, validToSlot };
  const unsigned = (fee: bigint, units: Units[], opts: { outputs?: TxOut[]; withdraw?: boolean } = {}): Plan => accountSpendPlan(setting, funded, fee, units, opts);
  const { network } = env.entry;
  const { sign, otherKey } = env.scheme;
  const FEE = 2_500_000n;

  const flipped = signAccount(network, unsigned(FEE, []), sign, env.pq);
  const [, sig] = (flipped.withdrawal!.redeemer as { list: { bytes: Uint8Array }[] }).list;
  sig.bytes[100] ^= 1;
  await refuse(env, 'account-verify', 'flipped-bit', flipped);
  // A valid signature by another key: account-verify accepts it; account-spend refuses its key hash.
  await refuse(env, 'account-spend', 'other-key', signAccount(network, unsigned(FEE, []), sign, otherKey));
  // Signed with the change at its full amount; the transaction moves one lovelace of it to the fee.
  const signed = signAccount(network, unsigned(FEE, []), sign, env.pq);
  const changed = unsigned(FEE + 1n, [], { outputs: [payTo(env.operator, change(funded, [], FEE + 1n))] });
  await refuse(env, 'account-verify', 'output-changed', { ...changed, withdrawal: signed.withdrawal });
  await refuse(env, 'account-spend', 'no-withdrawal', unsigned(FEE, [], { withdraw: false }));

  await runTx(env, 'account:spend', async () => async (fee, units) => signAccount(network, unsigned(fee, units), sign, env.pq), 'mint', validToSlot);
}
