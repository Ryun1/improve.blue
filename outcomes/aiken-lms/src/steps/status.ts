// status: the results file set beside the chain, and the signer's next leaf.
// It only reads and signs nothing, but demo.ts opens the signer before any
// step, this one too, which makes the LMS key and its state if there is none.

import { toHex } from '../../../lib/src/hex.ts';
import { load, resultsFile } from '../../../lib/src/results.ts';
import { scriptAddress } from '../../../lib/src/wallet.ts';
import { LEAVES } from '../lms.ts';
import { readLockDatum } from '../vault.ts';
import { findCollateral, findRef, refText, type Env, type LeafRecord } from './common.ts';

export async function status(env: Env): Promise<void> {
  const { slot } = await env.chain.tip();
  const r = load(env.entry);
  env.log(`results: ${resultsFile(env.entry)}`);
  env.log(`${env.entry.network.name} tip slot ${slot}; operator ${env.operator}`);
  const utxos = await env.chain.utxosAt(env.operator);
  const total = utxos.reduce((a, u) => a + u.out.value.lovelace, 0n);
  const collateral = findCollateral(utxos);
  env.log(`operator: ${utxos.length} outputs, ${total} lovelace; collateral ${collateral ? refText(collateral) : 'none (run setup)'}`);
  const ref = findRef(utxos, env.scripts.vault);
  env.log(`  vault: reference script ${ref ? refText(ref) : 'not on chain'}`);
  // The next leaf is public (every signature carries its leaf); the seed and the bound messages are never printed.
  env.log(`LMS signer: next leaf ${env.signer.next()} of ${LEAVES}`);
  const pk = toHex(env.pq.pk);
  const locks = (await env.chain.utxosAt(scriptAddress(env.scripts.vault.hash))).filter((u) => {
    const d = readLockDatum(u.out.datum);
    return d !== undefined && toHex(d.pk) === pk;
  });
  for (const u of locks) env.log(`  lock ${refText(u)}: ${u.out.value.lovelace} lovelace, counter ${readLockDatum(u.out.datum)!.next}`);
  if (locks.length === 0) env.log('  no lock of this key at the vault');
  if (r.steps.length === 0) env.log('no transactions recorded');
  for (const s of r.steps as (typeof r.steps[number] & Partial<LeafRecord>)[]) {
    let where = s.status === 'confirmed' ? `confirmed at slot ${s.slot}` : 'pending';
    if (s.status === 'pending') {
      const onChain = await env.chain.txOnChain(s.txHash);
      where += onChain ? `, on chain at slot ${onChain.slot} (the next step records it)` : `, not on chain (valid until slot ${s.validToSlot})`;
    }
    env.log(`${s.step}: ${where}${s.leaf === undefined ? '' : `; leaf ${s.leaf}`}; fee ${s.fee}; ${s.bytes} bytes; ${s.explorer}`);
  }
  for (const f of r.refusals as (typeof r.refusals[number] & { leaf?: number })[])
    env.log(`refused ${f.contract}/${f.case}${f.leaf === undefined ? '' : ` (leaf ${f.leaf})`}: local ${f.local}; ${f.ogmios.slice(0, 100)}`);
}
