// account: pay three 5 tADA outputs to account-spend with the datum
// B blake2b_256(pk); show four spends refused (evaluated, never submitted);
// then spend all three in one transaction whose zero withdrawal from
// account-verify carries one signature over the whole transaction.

import { accountMessage, accountRedeemer, type TxOut } from '../ctx.ts';
import { I, dataEquals } from '../data.ts';
import { toHex } from '../hex.ts';
import type { Utxo } from '../koios.ts';
import { blake2b256, sign } from '../mldsa.ts';
import { load } from '../results.ts';
import { withUnits } from '../settle.ts';
import { toModel, type Plan } from '../tx.ts';
import { scriptAddress } from '../wallet.ts';
import { Stop, ZERO_UNITS, begin, change, findRef, fundingInput, isConfirmed, keyHashDatum, payTo, refuse, requireCollateral, runTx, type Env } from './common.ts';
import { OTHER_KEY } from './vault.ts';

export const ACCOUNT_LOVELACE = 5_000_000n;

/** Signs the plan's account message with sk and puts [pk, sig] in its withdrawal's redeemer. */
export function signAccount(plan: Plan, pk: Uint8Array, sk: Uint8Array): Plan {
  if (plan.withdrawal === undefined) throw new Error('an account transaction needs its withdrawal from account-verify');
  const sig = sign(sk, accountMessage(toModel(plan)));
  return { ...plan, withdrawal: { ...plan.withdrawal, redeemer: accountRedeemer(pk, sig) } };
}

export async function account(env: Env): Promise<void> {
  const { validToSlot } = await begin(env, 'account');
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
  if (isConfirmed('account:spend')) {
    env.log('account:spend: confirmed earlier, skipped');
    return;
  }

  const fundTx = load().steps.find((s) => s.step === 'account:fund')!.txHash;
  const funded = (await env.chain.utxosAt(address)).filter(
    (u) => toHex(u.ref.txId) === fundTx && u.out.datum !== undefined && dataEquals(u.out.datum, keyHashDatum(env)),
  );
  if (funded.length !== 3) throw new Stop(`account: ${funded.length} of the three outputs of account:fund (${fundTx}) are unspent at ${address}`, 1);

  /** The spend of all three outputs to the operator, unsigned (redeemer I 0), or without the withdrawal. */
  const unsigned = (fee: bigint, units: Parameters<typeof withUnits>[1], opts: { outputs?: TxOut[]; withdraw?: boolean } = {}): Plan =>
    withUnits(
      {
        inputs: funded.map((u: Utxo) => ({ utxo: u, script: { use: { script: accountSpend, ref: spendRef }, redeemer: I(0), units: ZERO_UNITS } })),
        outputs: opts.outputs ?? [payTo(env.operator, change(funded, [], fee))],
        fee,
        collateral,
        ...(opts.withdraw === false ? {} : { withdrawal: { use: { script: accountVerify, ref: verifyRef }, redeemer: I(0), units: ZERO_UNITS } }),
        validToSlot,
      },
      units,
    );
  const { pk, sk } = env.mldsa;
  const FEE = 2_500_000n;

  const flipped = signAccount(unsigned(FEE, []), pk, sk);
  const [, sig] = (flipped.withdrawal!.redeemer as { list: { bytes: Uint8Array }[] }).list;
  sig.bytes[100] ^= 1;
  await refuse(env, 'account-verify', 'flipped-bit', flipped);
  // A valid signature by another key: account-verify accepts it; account-spend refuses its key hash.
  await refuse(env, 'account-spend', 'other-key', signAccount(unsigned(FEE, []), OTHER_KEY.pk, OTHER_KEY.sk));
  // Signed with the change at its full amount; the transaction moves one lovelace of it to the fee.
  const signed = signAccount(unsigned(FEE, []), pk, sk);
  const changed = unsigned(FEE + 1n, [], { outputs: [payTo(env.operator, change(funded, [], FEE + 1n))] });
  await refuse(env, 'account-verify', 'output-changed', { ...changed, withdrawal: signed.withdrawal });
  await refuse(env, 'account-spend', 'no-withdrawal', unsigned(FEE, [], { withdraw: false }));

  await runTx(env, 'account:spend', async () => async (fee, units) => signAccount(unsigned(fee, units), pk, sk), 'mint', validToSlot);
}

/** The key hash of the other key, for the mint refusal. */
export const OTHER_KEY_HASH = blake2b256(OTHER_KEY.pk);
