// The vault: the challenge's wrapper (a stateful lock) applied to the
// record. A locked output carries the inline datum Constr 0 [B pk, I next];
// a spend's redeemer is B sig, an LMS signature at leaf q of
// blake2b_256(serialiseData(List [ownRef, List outputs])); the wrapper
// accepts it if the record returns q >= next (and q >= 0) and the first
// output's inline datum is Constr 0 [B pk, I (q + 1)]. It checks nothing
// else about the outputs: not the first output's address, not any value.
//
// Since the signed message covers the outputs, and the continuing output
// (or the only one) pays the fee out of the lock, a spend's outputs are a
// function of the leaf and the fee: a Shape. This module holds the shapes
// the demo uses and the plan of one vault spend; the steps fix the fee
// first and sign once (steps/common.ts).

import { vaultMessage, type Address, type OutRef, type TxOut } from '../../lib/src/ctx.ts';
import { B, C, I, type Data } from '../../lib/src/data.ts';
import type { Units } from '../../lib/src/judge.ts';
import type { Utxo } from '../../lib/src/koios.ts';
import { withUnits } from '../../lib/src/settle.ts';
import type { Built } from '../../lib/src/script.ts';
import type { Plan } from '../../lib/src/tx.ts';
import { LEAVES, SIG_BYTES } from './lms.ts';

/** What each spend of the chain pays the operator. */
export const PAYMENT_LOVELACE = 1_000_000n;
/** The leaf whose datum (I 1024) is the longest: the fee is computed with it, so it covers any leaf. */
export const PLACEHOLDER_LEAF = LEAVES - 1;
/** The fee written in the draft the fee is computed from (any fee of 65,536 lovelace or more is the same 5 bytes). */
export const DRAFT_FEE = 1_000_000n;
/** The redeemer of that draft: a signature of the right length. */
export const PLACEHOLDER_SIG = new Uint8Array(SIG_BYTES);

/** The lock's datum: Constr 0 [B pk, I next]. */
export const lockDatum = (pk: Uint8Array, next: number | bigint): Data => C(0, B(pk), I(next));

/** The key and counter of a lock's datum, or undefined if it is not one. */
export function readLockDatum(d: Data | undefined): { pk: Uint8Array; next: bigint } | undefined {
  if (d === undefined || !('constr' in d) || d.constr !== 0 || d.fields.length !== 2) return undefined;
  const [pk, next] = d.fields;
  if (!('bytes' in pk) || !('int' in next)) return undefined;
  return { pk: pk.bytes, next: next.int };
}

/** A spend's outputs for leaf q and fee. */
export type Shape = (q: number, fee: bigint) => TxOut[];

const lovelace = (u: Utxo): bigint => u.out.value.lovelace;

/** A spend of the chain: the lock continues at its address with the fee and the payment taken out and the counter at q + 1, and the operator is paid. */
export function chainShape(lock: Utxo, pk: Uint8Array, operator: Address): Shape {
  return (q, fee) => [
    { address: lock.out.address, value: { lovelace: lovelace(lock) - PAYMENT_LOVELACE - fee, assets: [] }, datum: lockDatum(pk, q + 1) },
    { address: operator, value: { lovelace: PAYMENT_LOVELACE, assets: [] } },
  ];
}

/** The refusal of a continuing datum that keeps the counter at q instead of q + 1. */
export function wrongCounterShape(lock: Utxo, pk: Uint8Array, operator: Address): Shape {
  const chain = chainShape(lock, pk, operator);
  return (q, fee) => {
    const [cont, pay] = chain(q, fee);
    return [{ ...cont, datum: lockDatum(pk, q) }, pay];
  };
}

/**
 * The last spend of a lock: one output, the lock's value less the fee, to
 * the operator's own address, carrying the datum the wrapper requires
 * (it checks the first output's datum, not where it goes).
 */
export function finalShape(lock: Utxo, pk: Uint8Array, operator: Address): Shape {
  return (q, fee) => [{ address: operator, value: { lovelace: lovelace(lock) - fee, assets: [] }, datum: lockDatum(pk, q + 1) }];
}

/** The message a spend of `lock` with these outputs signs. */
export const spendMessage = (lock: { ref: OutRef }, outputs: TxOut[]): Uint8Array => vaultMessage(lock.ref, outputs);

/** One vault spend: the lock (run from its reference script), the outputs, the redeemer B sig, the declared units. */
export function spendPlan(p: {
  lock: Utxo;
  vault: Built;
  ref: Utxo;
  collateral: Utxo;
  outputs: TxOut[];
  sig: Uint8Array;
  fee: bigint;
  units: Units;
  validToSlot: number;
}): Plan {
  return withUnits(
    {
      inputs: [{ utxo: p.lock, script: { use: { script: p.vault, ref: p.ref }, redeemer: B(p.sig), units: p.units } }],
      outputs: p.outputs,
      fee: p.fee,
      collateral: p.collateral,
      validToSlot: p.validToSlot,
    },
    [p.units],
  );
}
