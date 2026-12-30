// What a run costs a wallet that has never been used on the network: every
// step from setup to mint on the simulated chain, where nothing is
// registered or published yet, paid from one output of FUNDING.

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkContexts, contextsFile } from '../../lib/src/contexts.ts';
import { blake2b256 } from '../../lib/src/hash.ts';
import { useFetch, type Utxo } from '../../lib/src/koios.ts';
import { tada } from '../../lib/src/report.ts';
import { load, resultsFile } from '../../lib/src/results.ts';
import { STAKE_DEPOSIT } from '../../lib/src/tx.ts';
import { addressFromBech32 } from '../../lib/src/wallet.ts';
import { account } from '../../lib/src/steps/account.ts';
import { mint } from '../../lib/src/steps/mint.ts';
import { publish } from '../../lib/src/steps/publish.ts';
import { setup } from '../../lib/src/steps/setup.ts';
import { vault } from '../../lib/src/steps/vault.ts';
import { OPERATOR, simulateChain, type World } from '../../lib/test/sim.ts';
import { ENTRY } from '../src/entry.ts';
import { keygen } from '../src/mldsa.ts';
import { smoke } from '../src/steps/smoke.ts';
import { demoEnv, type Env } from '../src/steps/common.ts';

const scratch = mkdtempSync(join(tmpdir(), 'mldsa-funding-test-'));
after(() => {
  rmSync(scratch, { recursive: true, force: true });
  useFetch(undefined);
});

/** All the wallet has: one output. README.md asks for more, for room. */
const FUNDING = 155_000_000n;
/** Fees, deposits, the reference-script outputs, and the token's output, in tADA. */
const FIGURES = ['10.638326', '4.000000', '99.522210', '1.038710'];

test('a run from nothing, setup to mint, works from one output of 155 tADA, and costs what README.md says', async (t) => {
  process.env.PQ_DEMO_RESULTS = join(scratch, 'preprod.json');
  // The same signatures on every run: a signature changes the units its verification takes, and so the fee, a little.
  let drawn = 0;
  t.mock.method(globalThis.crypto, 'getRandomValues', (a: Uint8Array) => a.fill(++drawn & 0xff));
  const { pk, sk } = keygen(new Uint8Array(32).fill(3));
  const pq = { pk, sk, keyHash: blake2b256(pk) };
  const first: Utxo = { ref: { txId: new Uint8Array(32).fill(0xf0), index: 0 }, out: { address: addressFromBech32(OPERATOR), value: { lovelace: FUNDING, assets: [] } }, address: OPERATOR };
  const world: World = { utxos: new Map([[`${'f0'.repeat(32)}#0`, first]]), onChain: new Map(), byCbor: new Map(), registered: new Set() };
  for (const step of [(e: Env) => setup(e, 'smoke'), smoke, publish, vault, account, mint]) {
    // demoEnv, as demo.ts has it: the checks of the scripts and the contexts are on.
    const sim = simulateChain<Env>({ entry: ENTRY, submit: true, world, pq }, (base) => ({ ...demoEnv(base, pq), judgeVault: () => ({ from: 'fake', cases: [] }) }));
    await step(sim.env);
  }

  const { network, magic, steps, refusals } = load(ENTRY);
  assert.deepEqual([network, magic], ['preprod', 1]);
  assert.deepEqual(
    steps.map((s) => s.step),
    ['setup', 'smoke:register', 'smoke:withdraw', 'publish:register', 'publish:vault-ref', 'publish:account-refs', 'vault:lock', 'vault:spend-1', 'vault:spend-2', 'account:fund', 'account:spend', 'mint:token'],
  );
  assert.ok(steps.every((s) => s.status === 'confirmed' && s.explorer === `https://preprod.cardanoscan.io/transaction/${s.txHash}`));
  assert.equal(refusals.length, 9);
  assert.deepEqual(checkContexts(ENTRY, resultsFile(ENTRY), contextsFile(ENTRY)), { missing: [], extra: [], duplicate: [], wrong: [], headerRefs: [] });

  const sum = (xs: bigint[]): bigint => xs.reduce((a, b) => a + b, 0n);
  const left = [...world.utxos.values()];
  assert.ok(left.every((u) => u.address === OPERATOR));
  const held = (which: (u: Utxo) => boolean): bigint => sum(left.filter(which).map((u) => u.out.value.lovelace));
  const fees = sum(steps.map((s) => BigInt(s.fee)));
  const deposits = STAKE_DEPOSIT * BigInt(world.registered.size);
  const references = held((u) => u.out.refScript !== undefined);
  const token = held((u) => u.out.value.assets.length > 0);
  const spendable = held((u) => u.out.refScript === undefined && u.out.value.assets.length === 0);
  assert.equal(fees + deposits + references + token + spendable, FUNDING);
  assert.deepEqual([fees, deposits, references, token].map(tada), FIGURES);

  // What README.md tells whoever replays the run.
  const readme = readFileSync(join(ENTRY.root, 'README.md'), 'utf8').replace(/\s+/g, ' ');
  const about = (l: bigint): string => (Number(l) / 1e6).toFixed(1);
  for (const said of [
    'in one payment of 200 tADA; 155 is enough',
    `the demo makes ${steps.length} transactions`,
    `about ${about(fees)} tADA in fees and ${Number(deposits) / 1e6} tADA in deposits`,
    `about ${about(references)} tADA in the three outputs that hold the reference scripts`,
  ])
    assert.ok(readme.includes(said), `README.md no longer says: ${said}`);
});
