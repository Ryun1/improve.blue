// A free check of the script-context model against the ledger: builds one
// transaction (never signed, never submitted) that mints two tokens with
// the context probe as policy, registers the probe's stake credential, and
// withdraws zero from the always-true credential, with an upper validity
// bound and an output carrying tokens, an inline datum, a reference script
// and a stake credential. `settle` then evaluates it locally and through
// Ogmios. The probe accepts only if the context the ledger gives it hashes
// as the model's does (probe/context.uplc), and settle requires the units
// of every script to match. Run: node probe/context.ts (reads the chain and
// evaluates through Koios; spends nothing).

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ENTRY } from '../src/entry.ts';
import { scriptContext, txInfoFields, type Purpose, type TxModel } from '../../lib/src/ctx.ts';
import { B, I, L, serialiseData, type Data } from '../../lib/src/data.ts';
import { toHex } from '../../lib/src/hex.ts';
import { importUplc } from '../../lib/src/judge.ts';
import { tip, utxosAt } from '../../lib/src/koios.ts';
import { blake2b256 } from '../../lib/src/hash.ts';
import { built } from '../../lib/src/script.ts';
import { settle, withUnits } from '../../lib/src/settle.ts';
import { VALIDITY_SLOTS, ZERO_UNITS, change, fundingInput, payTo, requireCollateral } from '../../lib/src/steps/common.ts';
import { STAKE_DEPOSIT, minLovelace, toModel, type Plan, type PlanOutput } from '../../lib/src/tx.ts';
import { addressFromBech32, operator } from '../../lib/src/wallet.ts';
import { entryScripts } from '../src/steps/common.ts';

const dir = mkdtempSync(join(tmpdir(), 'pq-probe-'));
const hexFile = join(dir, 'probe.flat.hex');
importUplc(ENTRY, join(import.meta.dirname, 'context.uplc'), hexFile);
const probe = built('context-probe', readFileSync(hexFile, 'utf8').replace(/\s/g, ''));
rmSync(dir, { recursive: true, force: true });

/** What the probe expects as its redeemer under this purpose, from the model. */
function expected(model: TxModel, purpose: Purpose): Uint8Array {
  const ctx = scriptContext(model, purpose) as { fields: Data[] };
  const f = txInfoFields(model);
  const keys = (f[9] as { map: [Data, Data][] }).map.map(([k]) => k);
  return blake2b256(serialiseData(L(ctx.fields[2], L(...keys), ...f.slice(0, 9), f[10], ...f.slice(12))));
}

const op = operator().address;
const { alwaysTrue } = entryScripts();
const { network } = ENTRY;
const { slot } = await tip(network);
const utxos = await utxosAt(network, op);
const collateral = requireCollateral(utxos);
const funding = fundingInput(utxos);
const validToSlot = slot + VALIDITY_SLOTS;
const assets = [new TextEncoder().encode('b'), new TextEncoder().encode('aa')].map((name) => ({ name, qty: 1n }));
const bare: PlanOutput = {
  address: { payment: addressFromBech32(op).payment, stake: { kind: 'script', hash: alwaysTrue.hash } },
  value: { lovelace: 0n, assets: assets.map((a) => ({ policy: probe.hash, ...a })) },
  datum: I(42),
  refScriptFlatHex: alwaysTrue.flatHex,
};
const tokenOut: PlanOutput = { ...bare, value: { ...bare.value, lovelace: await minLovelace(network, bare) } };

const s = await settle(ENTRY, async (fee, units) => {
  const placeholder = B(new Uint8Array(32));
  const plan: Plan = withUnits(
    {
      inputs: [{ utxo: funding }],
      outputs: [tokenOut, payTo(op, change([funding], [tokenOut], fee, STAKE_DEPOSIT))],
      fee,
      collateral,
      mint: { use: { script: probe }, assets, redeemer: placeholder, units: ZERO_UNITS },
      certs: [{ kind: 'regStake', use: { script: probe }, redeemer: placeholder, units: ZERO_UNITS }],
      withdrawal: { use: { script: alwaysTrue }, redeemer: I(0), units: ZERO_UNITS },
      validToSlot,
    },
    units,
  );
  const model = toModel(network, plan);
  return {
    ...plan,
    mint: { ...plan.mint!, redeemer: B(expected(model, { kind: 'mint', policy: probe.hash })) },
    certs: [{ ...plan.certs![0], redeemer: B(expected(model, { kind: 'cert', index: 0 })) }],
  };
});
console.log(`context probe ${toHex(probe.hash)}: Ogmios accepts the unsigned transaction ${s.txId} (${s.bytes} bytes, fee ${s.fee}); units:`);
for (const r of s.scripts) console.log(`  ${r.name} ${r.purpose}: local mem ${r.local.mem} cpu ${r.local.cpu}; Ogmios mem ${r.ogmios.mem} cpu ${r.ogmios.cpu}`);
