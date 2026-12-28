// The steps on an offline preview (test/sim.ts): real transactions, real
// evaluation by the judge, the real signer on a throwaway keys directory;
// only Koios (and so Ogmios and submission) is faked. These pin the order
// in which leaves are used, that no leaf ever signs two messages (dry runs,
// re-runs and failures included), and the fee-first settling.

import { ENTRY } from '../src/entry.ts';
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KoiosError, useFetch } from '../../lib/src/koios.ts';
import { load } from '../../lib/src/results.ts';
import { execFee, sizeFee } from '../../lib/src/report.ts';
import { verify } from '../src/lms.ts';
import { STATE_FILE } from '../src/signer.ts';
import { Stop, type Env, type LeafRecord } from '../src/steps/common.ts';
import { ahead } from '../src/steps/ahead.ts';
import { close } from '../src/steps/close.ts';
import { lock } from '../src/steps/lock.ts';
import { publish } from '../src/steps/publish.ts';
import { setup } from '../src/steps/setup.ts';
import { spend } from '../src/steps/spend.ts';
import { status } from '../src/steps/status.ts';
import { fromHex } from '../../lib/src/hex.ts';
import { keysWithSeed, simulate, type Sim } from './sim.ts';

const scratch = mkdtempSync(join(tmpdir(), 'lms-steps-test-'));
after(() => {
  rmSync(scratch, { recursive: true, force: true });
  useFetch(undefined);
});
let n = 0;
let keys = '';
beforeEach(() => {
  n++;
  process.env.PQ_DEMO_RESULTS = join(scratch, `r${n}`, 'preview.json');
  keys = keysWithSeed(join(scratch, `keys${n}`));
});

const STEPS: [string, (env: Env) => Promise<void>][] = [
  ['setup', setup],
  ['publish', publish],
  ['lock', lock],
  ['spend', spend],
  ['ahead', ahead],
  ['close', close],
];
async function runAll(sim: Sim, upTo = 'close'): Promise<void> {
  for (const [name, step] of STEPS) {
    await step(sim.env);
    if (name === upTo) return;
  }
}

type State = { next: number; used: { q: number; msg: string }[] };
const state = (): State => JSON.parse(readFileSync(join(keys, STATE_FILE), 'utf8'));
const leafSteps = () => (load(ENTRY).steps as LeafRecord[]).filter((s) => s.leaf !== undefined).map((s) => [s.step, s.leaf]);
const refusalLeaves = () => (load(ENTRY).refusals as { case: string; leaf?: number }[]).map((r) => [r.case, r.leaf]);
/** Every leaf the state binds is bound once (the state's form), and every message the chain saw signed at a leaf is that leaf's bound message. */
function assertOneMessagePerLeaf(): void {
  const bound = new Map(state().used.map((u) => [u.q, u.msg]));
  assert.equal(bound.size, state().used.length);
  for (const s of load(ENTRY).steps as LeafRecord[]) if (s.leaf !== undefined) assert.equal(bound.get(s.leaf), s.message, s.step);
}

test('the whole demo: leaves 0 to 4, then 12 and 13, one message each; every spend fee first, within its declared units, as Ogmios counts them', async () => {
  const sim = simulate(keys, { submit: true });
  await runAll(sim);
  assert.deepEqual(load(ENTRY).steps.map((s) => [s.step, s.status]), [
    ['setup', 'confirmed'],
    ['publish', 'confirmed'],
    ['lock', 'confirmed'],
    ['spend:1', 'confirmed'],
    ['spend:2', 'confirmed'],
    ['spend:3', 'confirmed'],
    ['ahead:lock', 'confirmed'],
    ['ahead:spend', 'confirmed'],
    ['close', 'confirmed'],
  ]);
  assert.deepEqual(leafSteps(), [
    ['spend:1', 0],
    ['spend:2', 2],
    ['spend:3', 3],
    ['ahead:spend', 12],
    ['close', 13],
  ]);
  assert.deepEqual(refusalLeaves(), [
    ['flipped-bit', 0],
    ['outputs-changed', 0],
    ['replay', 0],
    ['wrong-counter', 1],
    ['leaf-behind-counter', 4],
  ]);
  assert.deepEqual(
    state().used.map((u) => u.q),
    [0, 1, 2, 3, 4, 12, 13],
  );
  assert.equal(state().next, 14);
  assertOneMessagePerLeaf();

  const pk = sim.env.pq.pk;
  for (const s of load(ENTRY).steps as LeafRecord[]) {
    if (s.leaf === undefined) continue;
    const [run] = s.scripts;
    assert.deepEqual(run.declared, sim.env.declared.units, s.step);
    assert.ok(run.local.mem <= run.declared.mem && run.local.cpu <= run.declared.cpu, s.step);
    assert.deepEqual(run.ogmios, run.local, s.step);
    // The fee is the minimum of the draft with the longest datum: at least the signed transaction's minimum, and at most a few bytes' worth over it.
    const fee = BigInt(s.fee);
    assert.ok(BigInt(s.minFee) <= fee && fee - BigInt(s.minFee) <= 44n * 4n, `${s.step}: fee ${fee}, minimum ${s.minFee}`);
    // The fee is the size fee, the declared units' fee and the reference script's (1,400 bytes at 15 lovelace a byte, the first tier).
    assert.ok(fee >= sizeFee(s.bytes) + execFee([run.declared]), s.step);
    // The submitted redeemer verifies at the recorded leaf over the recorded message.
    const sub = sim.submitted.find((x) => x.hash === s.txHash)!;
    const sig = (sub.plan.inputs[0].script!.redeemer as { bytes: Uint8Array }).bytes;
    assert.equal(verify(pk, fromHex(s.message), sig), s.leaf, s.step);
  }
  // The chain: lock A goes 10 tADA -> 3 spends paying 1 tADA each -> closed to the operator.
  const a = sim.submitted.filter((x) => ['spend:1', 'spend:2', 'spend:3', 'close'].includes(load(ENTRY).steps.find((s) => s.txHash === x.hash)!.step));
  assert.equal(a.length, 4);
  for (const x of a.slice(0, 3)) {
    assert.equal(x.plan.outputs[1].value.lovelace, 1_000_000n);
    assert.equal(x.plan.inputs[0].utxo.out.value.lovelace, x.plan.outputs[0].value.lovelace + 1_000_000n + x.plan.fee);
  }
  const closed = a[3].plan;
  assert.equal(closed.outputs.length, 1);
  assert.equal(closed.outputs[0].address.payment.kind, 'key');
  assert.equal(closed.outputs[0].value.lovelace, closed.inputs[0].utxo.out.value.lovelace - closed.fee);
  // Every refusal was refused by the local evaluation and by (fake) Ogmios, and nothing refused was submitted.
  assert.equal(load(ENTRY).refusals.length, 5);
  assert.ok(load(ENTRY).refusals.every((r) => r.local === 'error' && r.ogmios.startsWith('Ogmios 3010')));
  // The results file holds no seed and no state.
  const text = readFileSync(process.env.PQ_DEMO_RESULTS!, 'utf8');
  assert.ok(!text.includes(readFileSync(join(keys, 'lms.seed'), 'utf8').trim()));
  assert.ok(!text.includes('"used"'));
});

test('running every step again after the demo signs nothing, submits nothing and leaves the state as it was', async () => {
  const sim = simulate(keys, { submit: true });
  await runAll(sim);
  const before = readFileSync(join(keys, STATE_FILE), 'utf8');
  const results = readFileSync(process.env.PQ_DEMO_RESULTS!, 'utf8');
  const again = simulate(keys, { submit: true, world: sim.world });
  await runAll(again);
  assert.equal(again.submitted.length, 0);
  assert.equal(readFileSync(join(keys, STATE_FILE), 'utf8'), before);
  assert.equal(readFileSync(process.env.PQ_DEMO_RESULTS!, 'utf8'), results);
  // status prints the signer's next leaf, which is public, and neither the seed nor a bound message.
  again.logs.length = 0;
  await status(again.env);
  assert.ok(again.logs.includes('LMS signer: next leaf 14 of 1024'), again.logs.join('\n'));
  const printed = again.logs.join('\n');
  assert.ok(!printed.includes(readFileSync(join(keys, 'lms.seed'), 'utf8').trim()));
  for (const u of state().used) assert.ok(!printed.includes(u.msg), `leaf ${u.q}'s message`);
  assert.equal(readFileSync(join(keys, STATE_FILE), 'utf8'), before);
});

test('a dry run of spend signs spend:1 at leaf 0 and writes no results; the paid run then signs spend:1 at the same leaf with the same signature', async () => {
  const sim = simulate(keys, { submit: true });
  await runAll(sim, 'lock');
  const dry = simulate(keys, { submit: false, world: sim.world });
  dry.env.signWithOperator = () => assert.fail('a dry run signed with the operator key');
  const resultsBefore = readFileSync(process.env.PQ_DEMO_RESULTS!, 'utf8');
  await assert.rejects(spend(dry.env), (e: Error) => e instanceof Stop && e.exitCode === 0 && /dry run: spend:1 settled/.test(e.message));
  assert.equal(readFileSync(process.env.PQ_DEMO_RESULTS!, 'utf8'), resultsBefore);
  assert.deepEqual(state().used.map((u) => u.q), [0]);
  const dryMessage = state().used[0].msg;
  // flipped-bit and outputs-changed, then spend:1, were evaluated: two refused, one accepted.
  assert.deepEqual(dry.evaluated.map((x) => x.ok), [false, false, true]);
  const paid = simulate(keys, { submit: true, world: sim.world });
  await spend(paid.env);
  assert.deepEqual(leafSteps().slice(0, 1), [['spend:1', 0]]);
  assert.equal((load(ENTRY).steps as LeafRecord[]).find((s) => s.step === 'spend:1')!.message, dryMessage);
  assert.deepEqual(state().used.map((u) => u.q), [0, 1, 2, 3]);
});

test('spend:2 failing after its leaf is bound (Ogmios unreachable) and run again gets the same leaf and signature: no leaf is lost or reused', async () => {
  const sim = simulate(keys, { submit: true });
  await runAll(sim, 'lock');
  // Up to spend:1 and the two refusals before spend:2 (replay, wrong-counter: leaf 1); spend:2 is signed at leaf 2, then Ogmios fails.
  let evaluations = 0;
  const realEvaluate = sim.env.chain.evaluate;
  sim.env.chain.evaluate = async (cbor) => {
    evaluations++;
    // 1, 2: flipped-bit, outputs-changed; 3: spend:1; 4: replay; 5: wrong-counter; 6: spend:2.
    if (evaluations === 6) throw new Error('fetch failed');
    return realEvaluate(cbor);
  };
  await assert.rejects(spend(sim.env), /fetch failed/);
  assert.deepEqual(state().used.map((u) => u.q), [0, 1, 2]);
  const bound2 = state().used[2].msg;
  const again = simulate(keys, { submit: true, world: sim.world });
  await spend(again.env);
  assert.deepEqual(leafSteps(), [
    ['spend:1', 0],
    ['spend:2', 2],
    ['spend:3', 3],
  ]);
  assert.equal((load(ENTRY).steps as LeafRecord[]).find((s) => s.step === 'spend:2')!.message, bound2);
  assert.deepEqual(state().used.map((u) => u.q), [0, 1, 2, 3]);
  assertOneMessagePerLeaf();
});

test('a submission that may have reached the node keeps its pending record and leaf; the next run confirms it without signing again', async () => {
  const sim = simulate(keys, { submit: true });
  await runAll(sim, 'lock');
  sim.failNext = { submit: new Error('fetch failed'), reached: true };
  await assert.rejects(spend(sim.env), /fetch failed/);
  const [pending] = load(ENTRY).steps.filter((s) => s.status === 'pending') as LeafRecord[];
  assert.deepEqual([pending.step, pending.leaf], ['spend:1', 0]);
  const used = readFileSync(join(keys, STATE_FILE), 'utf8');
  // A dry run will not go past a pending record that is on chain.
  const dry = simulate(keys, { submit: false, world: sim.world });
  await assert.rejects(spend(dry.env), (e: Error) => e instanceof Stop && e.exitCode === 1 && /on chain .* but recorded as pending/.test(e.message));
  const again = simulate(keys, { submit: true, world: sim.world });
  await spend(again.env);
  assert.equal(again.submitted.some((x) => x.hash === pending.txHash), false);
  assert.deepEqual(leafSteps(), [
    ['spend:1', 0],
    ['spend:2', 2],
    ['spend:3', 3],
  ]);
  assert.equal(JSON.parse(used).next, 1);
  assertOneMessagePerLeaf();
});

test('a submission refused by the node clears its record; the leaf stays bound to that spend, and the next run signs the same spend at it again', async () => {
  const sim = simulate(keys, { submit: true });
  await runAll(sim, 'lock');
  sim.failNext = { submit: new KoiosError('/submittx', 400, '{"error":"BadInputsUTxO"}') };
  await assert.rejects(spend(sim.env), /refused on submission and its pending record cleared/);
  assert.deepEqual(load(ENTRY).steps.filter((s) => s.step.startsWith('spend')), []);
  const again = simulate(keys, { submit: true, world: sim.world });
  await spend(again.env);
  assert.deepEqual(leafSteps()[0], ['spend:1', 0]);
  assert.deepEqual(state().used.map((u) => u.q), [0, 1, 2, 3]);
});

test('a dry run of ahead with lock B on chain evaluates the leaf-behind refusal but does not skip; the paid run then refuses, skips and spends B', async () => {
  const sim = simulate(keys, { submit: true });
  await runAll(sim, 'spend');
  // Lock B made and confirmed, then stopped at the fee of B's spend, before anything is signed.
  sim.env.minFee = async () => {
    throw new Stop('stop after ahead:lock', 0);
  };
  await assert.rejects(ahead(sim.env), /stop after ahead:lock/);
  assert.equal(state().next, 4);
  const dry = simulate(keys, { submit: false, world: sim.world });
  await assert.rejects(ahead(dry.env), (e: Error) => e instanceof Stop && e.exitCode === 0 && /skips to lock B's counter 12 only once it is recorded/.test(e.message));
  assert.equal(state().next, 5); // leaf 4: the refusal's
  const paid = simulate(keys, { submit: true, world: sim.world });
  await ahead(paid.env);
  assert.deepEqual(state().used.map((u) => u.q), [0, 1, 2, 3, 4, 12]);
  assert.deepEqual(refusalLeaves().at(-1), ['leaf-behind-counter', 4]);
  assert.deepEqual(leafSteps().at(-1), ['ahead:spend', 12]);
});

test("ahead's refusal of a leaf behind the counter is made again when it was signed at the last leaf before the counter, in a run that did not record it", async () => {
  const sim = simulate(keys, { submit: true });
  await runAll(sim, 'spend');
  sim.env.minFee = async () => {
    throw new Stop('stop after ahead:lock', 0);
  };
  await assert.rejects(ahead(sim.env), /stop after ahead:lock/);
  // Leaves used elsewhere: the next one is the last before lock B's counter of 12.
  sim.env.signer.skipTo(11);
  const dry = simulate(keys, { submit: false, world: sim.world });
  await assert.rejects(ahead(dry.env), (e: Error) => e instanceof Stop && e.exitCode === 0 && /the refusal leaf-behind-counter evaluated/.test(e.message));
  assert.equal(state().next, 12); // no leaf before the counter is left, but leaf 11 is this refusal's
  const bound = state().used.at(-1);
  const paid = simulate(keys, { submit: true, world: sim.world });
  await ahead(paid.env);
  assert.deepEqual(refusalLeaves().at(-1), ['leaf-behind-counter', 11]);
  assert.deepEqual(state().used.find((u) => u.q === 11), bound);
  assert.deepEqual(leafSteps().at(-1), ['ahead:spend', 12]);
  assertOneMessagePerLeaf();
});

test('ahead stops when no leaf before the counter is left and none is bound to its refusal', async () => {
  const sim = simulate(keys, { submit: true });
  await runAll(sim, 'spend');
  sim.env.minFee = async () => {
    throw new Stop('stop after ahead:lock', 0);
  };
  await assert.rejects(ahead(sim.env), /stop after ahead:lock/);
  sim.env.signer.skipTo(12);
  const paid = simulate(keys, { submit: true, world: sim.world });
  await assert.rejects(ahead(paid.env), (e: Error) => e instanceof Stop && e.exitCode === 1 && /not behind lock B's counter 12/.test(e.message));
  assert.equal(state().next, 12);
});

test('a spend whose local units exceed the declared ones stops before anything is submitted', async () => {
  const sim = simulate(keys, { submit: true });
  await runAll(sim, 'lock');
  sim.env.declared = { ...sim.env.declared, units: { mem: 700_000, cpu: 300_000_000 } };
  await assert.rejects(spend(sim.env), /over the declared/);
  assert.equal(load(ENTRY).steps.filter((s) => s.step.startsWith('spend')).length, 0);
});

test('close waits for spend:3, and spend waits for the lock', async () => {
  const sim = simulate(keys, { submit: true });
  await runAll(sim, 'publish');
  await assert.rejects(spend(sim.env), (e: Error) => e instanceof Stop && e.exitCode === 1 && /lock is not confirmed/.test(e.message));
  await assert.rejects(close(sim.env), (e: Error) => e instanceof Stop && e.exitCode === 1 && /after spend:3/.test(e.message));
  assert.equal(existsSync(join(keys, STATE_FILE)), true);
  assert.equal(state().next, 0);
});
