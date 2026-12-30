import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildMint } from '../src/compose.ts';
import { checkContexts, contextsFile, loadContexts, recordContexts, type ContextCheck, type ContextRecord } from '../src/contexts.ts';
import { scriptContext } from '../src/ctx.ts';
import { C, I, decodeData, serialiseData, type Data } from '../src/data.ts';
import { blake2b256 } from '../src/hash.ts';
import { fromHex, toHex } from '../src/hex.ts';
import { evalCases } from '../src/judge.ts';
import { useFetch, type Utxo } from '../src/koios.ts';
import { load, resultsFile } from '../src/results.ts';
import type { Built } from '../src/script.ts';
import { planScripts } from '../src/settle.ts';
import { account } from '../src/steps/account.ts';
import { Stop } from '../src/steps/common.ts';
import { mint } from '../src/steps/mint.ts';
import { publish } from '../src/steps/publish.ts';
import { setup } from '../src/steps/setup.ts';
import { status } from '../src/steps/status.ts';
import { vault } from '../src/steps/vault.ts';
import { toModel, type Plan } from '../src/tx.ts';
import { keygen } from '../../plutus-ml-dsa-44/src/mldsa.ts';
import { SCHEME, entryScripts, type Env } from '../../plutus-ml-dsa-44/src/steps/common.ts';
import { addressFromBech32 } from '../src/wallet.ts';
import { ENTRY } from './entry.ts';
import { OPERATOR, simulateChain, type World } from './sim.ts';

const scratch = mkdtempSync(join(tmpdir(), 'contexts-test-'));
after(() => {
  rmSync(scratch, { recursive: true, force: true });
  useFetch(undefined);
});
let n = 0;
beforeEach(() => {
  process.env.PQ_DEMO_RESULTS = join(scratch, `r${n++}`, 'preprod.json');
});

const hexOf = (d: Data): string => toHex(serialiseData(d));
const row = (extra: Partial<ContextRecord> = {}): ContextRecord => ({
  id: 'vault:spend-1/spend#0',
  kind: 'accept',
  contract: 'vault',
  purpose: 'spend#0',
  context: hexOf(C(0, I(1), I(2))),
  outcome: 'unit',
  mem: 14_000_000,
  cpu: 8_300_000_000,
  ...extra,
});

test('the contexts file is contexts.json beside the results file, and empty until something is recorded', () => {
  assert.equal(contextsFile(ENTRY), join(dirname(process.env.PQ_DEMO_RESULTS!), 'contexts.json'));
  assert.deepEqual(loadContexts(ENTRY), []);
  assert.equal(existsSync(contextsFile(ENTRY)), false);
  delete process.env.PQ_DEMO_RESULTS;
  assert.equal(contextsFile(ENTRY), join(ENTRY.root, 'results/contexts.json'));
});

test('recorded contexts load back as they were, over several calls, and no temporary file stays', () => {
  const a = row();
  const b = row({ id: 'refusal/vault/flipped-bit/spend#0', kind: 'refuse', outcome: 'error', mem: 1, cpu: 2 });
  const c = row({ id: 'mint:token/mint#0', contract: 'pq-mint', purpose: 'mint#0' });
  recordContexts(ENTRY, [a, b]);
  recordContexts(ENTRY, [c]);
  assert.deepEqual(loadContexts(ENTRY), [a, b, c]);
  assert.deepEqual(readdirSync(dirname(contextsFile(ENTRY))), ['contexts.json']);
});

test('recording an id again replaces its row', () => {
  recordContexts(ENTRY, [row(), row({ id: 'vault:spend-2/spend#0' })]);
  const again = row({ context: hexOf(I(7)), mem: 5 });
  recordContexts(ENTRY, [again]);
  assert.deepEqual(loadContexts(ENTRY), [again, row({ id: 'vault:spend-2/spend#0' })]);
});

test('a context that is not the hex of one Data item is refused, and the file is left as it was', () => {
  recordContexts(ENTRY, [row()]);
  const before = readFileSync(contextsFile(ENTRY), 'utf8');
  const good = row().context;
  const bad = [
    ['nothing', ''],
    ['cut short', good.slice(0, -2)],
    ['bytes after it', `${good}00`],
    ['no hex', 'zz'],
    ['odd digits', good.slice(1)],
    ['upper case', good.toUpperCase()],
    ['a text string, which is no Data', '6161'],
    ['Data in another encoding than the evaluator is given', '980101'],
  ];
  for (const [what, context] of bad)
    assert.throws(() => recordContexts(ENTRY, [row({ id: 'vault:spend-2/spend#0' }), row({ id: 'x/spend#0', context })]), /x\/spend#0: its context is not/, what);
  assert.equal(readFileSync(contextsFile(ENTRY), 'utf8'), before);
});

test('a contexts file that is not a list is refused, not replaced', () => {
  recordContexts(ENTRY, [row()]);
  writeFileSync(contextsFile(ENTRY), '{}\n');
  assert.throws(() => recordContexts(ENTRY, [row()]), /contexts\.json is not a contexts file/);
  assert.equal(readFileSync(contextsFile(ENTRY), 'utf8'), '{}\n');
});

// ---- the steps, on the offline network of sim.ts ----

const KEY = (() => {
  const { pk, sk } = keygen(new Uint8Array(32).fill(3));
  return { pk, sk, keyHash: blake2b256(pk) };
})();
const SCRIPTS = entryScripts();
const own = { pq: KEY, scheme: SCHEME, scripts: SCRIPTS, mintFor: (keyHash: Uint8Array) => buildMint(keyHash, ENTRY), judgeVault: () => ({ from: 'fake', cases: [] }) };
const simulate = (submit: boolean, world?: World) => simulateChain<Env>({ entry: ENTRY, submit, world, pq: KEY }, (base) => ({ ...base, ...own }));

/** What a transaction's scripts must leave: each run's script, purpose and context, from the transaction itself. */
const expected = (prefix: string, kind: ContextRecord['kind'], plan: Plan, txId: string) =>
  planScripts(plan).map((s) => ({
    id: `${prefix}/${s.label}`,
    kind,
    contract: s.script.name,
    purpose: s.label,
    context: hexOf(scriptContext(toModel(ENTRY.network, plan, fromHex(txId)), s.purpose)),
    script: s.script,
  }));

test('every submitted transaction and every refusal leaves a row for each script it ran, as it was evaluated; a dry run leaves none', async () => {
  const steps: [string, (env: Env) => Promise<void>][] = [['setup', (env) => setup(env, 'publish')], ['publish', publish], ['vault', vault], ['account', account], ['mint', mint]];
  let world: World | undefined;
  const wanted: ReturnType<typeof expected> = [];
  for (const [name, step] of steps) {
    const before = loadContexts(ENTRY);
    const dry = simulate(false, world);
    await assert.rejects(step(dry.env), (e: Error) => e instanceof Stop && e.exitCode === 0, name);
    assert.deepEqual(loadContexts(ENTRY), before, `the dry run of ${name}`);
    if (name === 'setup') assert.equal(existsSync(contextsFile(ENTRY)), false);

    const refusalsBefore = load(ENTRY).refusals.length;
    const sim = simulate(true, dry.world);
    world = sim.world;
    await step(sim.env);
    const refused = sim.evaluated.filter((e) => !e.ok);
    const refusals = load(ENTRY).refusals.slice(refusalsBefore);
    assert.equal(refused.length, refusals.length);
    refusals.forEach((r, i) => wanted.push(...expected(`refusal/${r.contract}/${r.case}`, 'refuse', refused[i].plan, world!.byCbor.get(refused[i].cborHex)!.txId)));
    for (const s of sim.submitted) wanted.push(...expected(load(ENTRY).steps.find((x) => x.txHash === s.hash)!.step, 'accept', s.plan, s.hash));
  }

  const rows = loadContexts(ENTRY);
  const byId = <T extends { id: string }>(xs: T[]): T[] => [...xs].sort((a, b) => (a.id < b.id ? -1 : 1));
  assert.deepEqual(byId(rows).map(({ outcome, mem, cpu, ...r }) => r), byId(wanted).map(({ script, ...r }) => r));
  assert.equal(load(ENTRY).refusals.length, 9);
  // account:spend runs four scripts, and so does its refusal by another key: both have all four.
  for (const prefix of ['account:spend', 'refusal/account-spend/other-key'])
    assert.deepEqual(rows.filter((r) => r.id.startsWith(`${prefix}/`)).map((r) => r.purpose), ['spend#0', 'spend#1', 'spend#2', 'withdraw#0'], prefix);

  // The saved contexts, evaluated again, give the outcome and the units recorded with them.
  const flat = new Map<string, { script: Built; rows: ContextRecord[] }>();
  for (const w of wanted) {
    const at = flat.get(toHex(w.script.hash)) ?? { script: w.script, rows: [] };
    at.rows.push(rows.find((r) => r.id === w.id)!);
    flat.set(toHex(w.script.hash), at);
  }
  for (const [hash, { script, rows: of }] of flat) {
    const file = join(scratch, `${hash}.flat.hex`);
    writeFileSync(file, script.flatHex);
    for (const r of of) {
      const [e] = evalCases(ENTRY, file, [{ id: 'again', args: [decodeData(fromHex(r.context))] }]);
      assert.deepEqual([e.outcome, e.units], [r.outcome, { mem: r.mem, cpu: r.cpu }], r.id);
    }
  }

  // The rows of recorded transactions carry the units of the results file.
  for (const s of load(ENTRY).steps)
    for (const x of s.scripts) {
      const r = rows.find((y) => y.id === `${s.step}/${x.purpose}`)!;
      assert.deepEqual([r.contract, r.outcome, { mem: r.mem, cpu: r.cpu }], [x.name, 'unit', x.local]);
    }
  assert.ok(rows.filter((r) => r.kind === 'refuse' && r.id.split('/')[1] === r.contract).every((r) => r.outcome === 'error'));

  mkdirSync(COMPLETE);
  copyFileSync(resultsFile(ENTRY), join(COMPLETE, 'preprod.json'));
  copyFileSync(contextsFile(ENTRY), join(COMPLETE, 'contexts.json'));
  completeWorld = world!;
});

// ---- checkContexts, on the files of that run ----

const COMPLETE = join(scratch, 'complete');
/** The chain as that run left it. */
let completeWorld: World;
const NOTHING: ContextCheck = { missing: [], extra: [], duplicate: [], wrong: [], headerRefs: [] };
const completeRows = (): ContextRecord[] => JSON.parse(readFileSync(join(COMPLETE, 'contexts.json'), 'utf8'));
/** checkContexts on the run's results and these rows. */
function checked(rows: ContextRecord[]): ContextCheck {
  const file = join(scratch, `contexts-${n++}.json`);
  writeFileSync(file, JSON.stringify(rows));
  return checkContexts(ENTRY, join(COMPLETE, 'preprod.json'), file);
}

test('checkContexts finds nothing in a complete run, and everything missing without its contexts file', () => {
  assert.deepEqual(checkContexts(ENTRY, join(COMPLETE, 'preprod.json'), join(COMPLETE, 'contexts.json')), NOTHING);
  assert.deepEqual(checked(completeRows()), NOTHING);
  assert.deepEqual(checkContexts(ENTRY, join(scratch, 'no.json'), join(scratch, 'none.json')), NOTHING);
  const none = checkContexts(ENTRY, join(COMPLETE, 'preprod.json'), join(scratch, 'none.json'));
  assert.equal(none.missing.filter((m) => m.startsWith('refusal/')).length, 9);
  assert.deepEqual(
    none.missing.filter((m) => !m.startsWith('refusal/')),
    ['publish:register/publish#0', 'vault:spend-1/spend#0', 'vault:spend-2/spend#0', 'account:spend/spend#0', 'account:spend/spend#1', 'account:spend/spend#2', 'account:spend/withdraw#0', 'mint:token/mint#0', 'mint:token/withdraw#0'],
  );
});

test('checkContexts names any one row that is missing, a script beside the refused one included', () => {
  const rows = completeRows();
  for (const gone of rows) {
    const [, contract, name] = gone.id.split('/');
    const only = gone.kind === 'refuse' && rows.filter((r) => r.id.startsWith(`refusal/${contract}/${name}/`)).length === 1;
    const check = checked(rows.filter((r) => r !== gone));
    assert.deepEqual(check.missing, [only ? `refusal/${contract}/${name}` : gone.id], gone.id);
    assert.deepEqual([check.extra, check.duplicate], [[], []], gone.id);
  }
});

test('checkContexts names a row of no recorded step or refusal, a purpose its transaction does not have, and an id used twice', () => {
  const rows = completeRows();
  const [first] = rows;
  assert.deepEqual(checked([...rows, { ...first, id: 'smoke:withdraw/withdraw#0' }]), { ...NOTHING, extra: ['smoke:withdraw/withdraw#0'] });
  const refused = rows.find((r) => r.id === 'refusal/vault/flipped-bit/spend#0')!;
  for (const id of ['refusal/vault/flipped-bit/spend#1', 'refusal/vault/flipped/spend#0', 'refusal/vault/flipped-bit-2/spend#0'])
    assert.deepEqual(checked([...rows, { ...refused, id, purpose: id.split('/')[3] }]), { ...NOTHING, extra: [id] });
  assert.deepEqual(checked([...rows, first]), { ...NOTHING, duplicate: [first.id] });
});

test('checkContexts names a row that is not what the results file records', () => {
  const change = (id: string, to: Partial<ContextRecord>): ContextCheck => checked(completeRows().map((r) => (r.id === id ? { ...r, ...to } : r)));
  const spend = 'vault:spend-1/spend#0';
  const other = completeRows().find((r) => r.id === 'vault:spend-2/spend#0')!;
  for (const to of [{ mem: 1 }, { cpu: 1 }, { contract: 'account-spend' }, { kind: 'refuse' as const }, { outcome: 'error' as const }, { purpose: 'spend#1' }, { context: other.context }, { context: '9f' }]) {
    const c = change(spend, to);
    assert.deepEqual([c.missing, c.extra, c.duplicate, c.wrong.length], [[], [], [], 1], JSON.stringify(to).slice(0, 80));
    assert.ok(c.wrong[0].startsWith(`${spend}: `), c.wrong[0]);
  }
  const refusal = 'refusal/account-verify/flipped-bit/withdraw#0';
  assert.ok(change(refusal, { outcome: 'unit' }).wrong.length === 1);
  assert.ok(change(refusal, { kind: 'accept' }).wrong.length === 1);
});

test('checkContexts names every row of a contexts file of another run, whose ids are the same', async () => {
  // Another run up to its vault: the same keys and scripts, another output to pay with.
  const utxo = (index: number, lovelace: bigint): [string, Utxo] => [
    `${'f1'.repeat(32)}#${index}`,
    { ref: { txId: new Uint8Array(32).fill(0xf1), index }, out: { address: addressFromBech32(OPERATOR), value: { lovelace, assets: [] } }, address: OPERATOR },
  ];
  const world: World = { utxos: new Map([utxo(0, 9_000_000_000n), utxo(1, 10_000_000n)]), onChain: new Map(), byCbor: new Map(), registered: new Set() };
  for (const step of [publish, vault]) await step(simulate(true, world).env);
  const others = loadContexts(ENTRY);
  assert.deepEqual(checkContexts(ENTRY, resultsFile(ENTRY), contextsFile(ENTRY)), NOTHING);
  assert.equal(others.length, 1 + 2 + 4);
  for (const o of others) {
    const c = checked(completeRows().map((r) => (r.id === o.id ? o : r)));
    // Of a refused transaction only the reference scripts tell: the header lists other outputs.
    const [found, other, id] = o.kind === 'refuse' ? [c.headerRefs, c.wrong, o.id.replace(/\/[^/]*$/, '')] : [c.wrong, c.headerRefs, o.id];
    assert.deepEqual([c.missing, c.extra, c.duplicate, other, found.length], [[], [], [], [], 1], o.id);
    assert.ok(found[0].startsWith(`${id}: `), found[0]);
  }
});

/** A copy of the complete run's two files, as the run's own; `edit` changes the results file. */
function copyOfRun(edit: (r: any) => void = () => {}): void {
  const dir = join(scratch, `copy-${n++}`);
  mkdirSync(dir);
  process.env.PQ_DEMO_RESULTS = join(dir, 'preprod.json');
  const r = JSON.parse(readFileSync(join(COMPLETE, 'preprod.json'), 'utf8'));
  edit(r);
  writeFileSync(process.env.PQ_DEMO_RESULTS, JSON.stringify(r));
  copyFileSync(join(COMPLETE, 'contexts.json'), contextsFile(ENTRY));
}
const strict = (submit: boolean) => {
  const sim = simulate(submit, completeWorld);
  return { ...sim, env: { ...sim.env, requireContexts: true } };
};
const noRefs = (r: any): void => r.scripts.forEach((s: any) => (s.refUtxo = null));
const LATER: [string, (env: Env) => Promise<void>][] = [['account', account], ['publish', publish], ['mint', mint]];

test('one answer of Koios without the reference outputs neither changes the header nor stops a later step', async () => {
  for (const [name, step] of LATER) {
    copyOfRun();
    const { scripts } = load(ENTRY);
    assert.equal(scripts.filter((s) => s.refUtxo !== null).length, 3);
    const { env } = strict(true);
    const { utxosAt } = env.chain;
    let answers = 0;
    env.chain.utxosAt = async (address) => {
      const all = await utxosAt(address);
      return answers++ === 0 ? all.filter((u) => u.out.refScript === undefined) : all;
    };
    await account(env);
    assert.ok(answers > 0);
    assert.deepEqual(load(ENTRY).scripts, scripts, 'after that answer');
    await step(strict(true).env);
    assert.deepEqual(load(ENTRY).scripts, scripts, name);
    assert.deepEqual(checkContexts(ENTRY, resultsFile(ENTRY), contextsFile(ENTRY)), NOTHING, name);
  }
});

test('a header without its reference outputs stops no step, and the next submitting one writes them again', async () => {
  for (const [name, step] of LATER) {
    copyOfRun(noRefs);
    const c = checkContexts(ENTRY, resultsFile(ENTRY), contextsFile(ENTRY));
    assert.deepEqual({ ...c, headerRefs: [] }, NOTHING);
    assert.deepEqual(c.headerRefs.map((x) => x.split(': ')[0]).sort(), load(ENTRY).refusals.map((f) => `refusal/${f.contract}/${f.case}`).sort());
    await step(strict(false).env);
    await step(strict(true).env);
    assert.equal(load(ENTRY).scripts.filter((s) => s.refUtxo !== null).length, 3, name);
    assert.deepEqual(checkContexts(ENTRY, resultsFile(ENTRY), contextsFile(ENTRY)), NOTHING, name);
  }
});

test('a missing row, or one that is wrong for another reason, still stops a step, also beside such a header', async () => {
  const id = 'refusal/account-verify/flipped-bit/withdraw#0';
  const cases: [RegExp, (rows: ContextRecord[]) => ContextRecord[]][] = [
    [/missing: refusal\/account-verify\/flipped-bit/, (rows) => rows.filter((r) => r.id !== id)],
    [/wrong: refusal\/account-verify\/flipped-bit\/withdraw#0: its kind is accept/, (rows) => rows.map((r) => (r.id === id ? { ...r, kind: 'accept' } : r))],
  ];
  for (const [said, change] of cases)
    for (const edit of [undefined, noRefs]) {
      copyOfRun(edit);
      writeFileSync(contextsFile(ENTRY), JSON.stringify(change(completeRows())));
      for (const [name, step] of LATER)
        await assert.rejects(step(strict(true).env), (e: Error) => e instanceof Stop && e.exitCode === 1 && said.test(e.message) && !e.message.includes('reference'), name);
    }
});

test('status says how the contexts file stands, if the entry requires one, and nothing about it otherwise', async () => {
  const world: World = { utxos: new Map(), onChain: new Map(), byCbor: new Map(), registered: new Set() };
  const said = async (requireContexts?: boolean): Promise<string[]> => {
    const sim = simulate(false, world);
    await status({ ...sim.env, requireContexts });
    return sim.logs.filter((l) => l.startsWith('contexts'));
  };
  process.env.PQ_DEMO_RESULTS = join(COMPLETE, 'preprod.json');
  const count = completeRows().length;
  const file = contextsFile(ENTRY);
  assert.deepEqual(await said(), []);
  assert.deepEqual(await said(true), [`contexts: ${file}: ${count} rows, complete for what is recorded`]);
  const dir = join(scratch, 'one-gone');
  mkdirSync(dir);
  copyFileSync(process.env.PQ_DEMO_RESULTS, join(dir, 'preprod.json'));
  process.env.PQ_DEMO_RESULTS = join(dir, 'preprod.json');
  writeFileSync(contextsFile(ENTRY), JSON.stringify(completeRows().filter((r) => r.id !== 'mint:token/mint#0')));
  assert.deepEqual(await said(true), [`contexts: ${contextsFile(ENTRY)}: ${count - 1} rows, NOT right for what is recorded:`, 'contexts:   missing: mint:token/mint#0']);

  // The rows are all there: only the header differs, and that is what it says.
  copyOfRun(noRefs);
  const lines = await said(true);
  assert.equal(lines[0], `contexts: ${contextsFile(ENTRY)}: ${count} rows, complete for what is recorded, but for the header's reference outputs:`);
  assert.equal(lines.length, 1 + 9 + 1);
  assert.match(lines[1], /^contexts:   refusal\/vault\/flipped-bit: its transaction uses the reference scripts \[[0-9a-f]{64}#0\], and the header lists \[\]$/);
  assert.match(lines[10], /passing answer of Koios.*--submit/);
});
