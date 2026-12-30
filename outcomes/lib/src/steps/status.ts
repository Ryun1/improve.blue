// status: the results file set beside the chain. It only reads, but demo.ts
// makes the entry's key before any step, this one too, if there is none.

import { checkContexts, contextFaults, contextsFile, loadContexts } from '../contexts.ts';
import { load, resultsFile } from '../results.ts';
import { rewardAddress } from '../wallet.ts';
import { type BoolEnv } from './bool.ts';
import { findCollateral, findRef, refText } from './common.ts';

export async function status(env: BoolEnv): Promise<void> {
  const { slot } = await env.chain.tip();
  const r = load(env.entry);
  env.log(`results: ${resultsFile(env.entry)}`);
  env.log(`${env.entry.network.name} tip slot ${slot}; operator ${env.operator}`);
  const utxos = await env.chain.utxosAt(env.operator);
  const total = utxos.reduce((a, u) => a + u.out.value.lovelace, 0n);
  const collateral = findCollateral(utxos);
  env.log(`operator: ${utxos.length} outputs, ${total} lovelace; collateral ${collateral ? refText(collateral) : 'none (run setup)'}`);
  for (const b of [env.scripts.vault, env.scripts.accountVerify, env.scripts.accountSpend]) {
    const ref = findRef(utxos, b);
    env.log(`  ${b.name}: reference script ${ref ? refText(ref) : 'not on chain'}`);
  }
  for (const b of [...(env.scripts.alwaysTrue ? [env.scripts.alwaysTrue] : []), env.scripts.accountVerify]) {
    const stake = rewardAddress(b.hash);
    env.log(`  ${b.name}: stake credential ${(await env.chain.isRegistered(stake)) ? 'registered' : 'not registered'} (${stake})`);
  }
  if (r.steps.length === 0) env.log('no transactions recorded');
  for (const s of r.steps) {
    let where = s.status === 'confirmed' ? `confirmed at slot ${s.slot}` : 'pending';
    if (s.status === 'pending') {
      const onChain = await env.chain.txOnChain(s.txHash);
      where += onChain ? `, on chain at slot ${onChain.slot} (the next step records it)` : `, not on chain (valid until slot ${s.validToSlot})`;
    }
    env.log(`${s.step}: ${where}; fee ${s.fee}; ${s.bytes} bytes; ${s.explorer}`);
  }
  for (const f of r.refusals) env.log(`refused ${f.contract}/${f.case}: local ${f.local}; ${f.ogmios.slice(0, 100)}`);
  if (env.requireContexts) {
    const file = contextsFile(env.entry);
    const check = checkContexts(env.entry, resultsFile(env.entry), file);
    const faults = contextFaults(check);
    const header = check.headerRefs.length > 0 ? ", but for the header's reference outputs:" : '';
    env.log(`contexts: ${file}: ${loadContexts(env.entry).length} rows, ${faults.length === 0 ? `complete for what is recorded${header}` : 'NOT right for what is recorded:'}`);
    for (const f of [...faults, ...check.headerRefs]) env.log(`contexts:   ${f}`);
    if (header !== '')
      env.log(
        "contexts:   The header of the results file lists other reference outputs than these refusals used. That can come from a passing answer of Koios that left them out: " +
          'any step run with --submit writes the header again, also one that is confirmed already. If it stays, the refusals are of another run',
      );
  }
}
