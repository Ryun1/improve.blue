// Runs the demo's saved script contexts through the patched uplc of ../plutus/,
// with the contracts around the on-chain verifier and around the builtin:
//
//   node src/compare.ts UPLC [ARG...]           exits 1 unless it all holds and
//                                               gives results/bench.json again
//   node src/compare.ts --write UPLC [ARG...]   writes results/bench.json
//
// UPLC [ARG...] is the command that runs the tool, such as BIN/uplc or
// `docker run --rm -i uplc-mldsa44`: it is given everything on stdin. Needs
// `npm ci` in outcomes/.
//
// What must hold:
// 1. the tool has price.json's price;
// 2. the on-chain version gives every row's recorded outcome and units;
// 3. the builtin's version accepts and refuses the same rows, each refusal the
//    contract's own and for the same reason as on chain. A run that ends
//    because a builtin failed is not a refusal;
// 4. 3 finds fault with verifiers that are wrong on purpose, and one that always
//    says true changes just the refusals put down to the verifier's false.

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { builtScripts, programTerm } from '../../lib/src/compose.ts';
import type { ContextRecord } from '../../lib/src/contexts.ts';
import { decodeData, type Data } from '../../lib/src/data.ts';
import { fromHex, toHex } from '../../lib/src/hex.ts';
import { ENTRY } from '../../plutus-ml-dsa-44/src/entry.ts';
import { SCHEME } from '../../plutus-ml-dsa-44/src/steps/common.ts';
import { BENCH_FILE, benchOf, loadContextRows, loadDemo, renderBench, saidFalse, type Case, type Measured, type Ran } from './bench.ts';
import { HOLDERS, around, mintTerm, nativeVerifier, program, wrongVerifiers, type Holder } from './contracts.ts';
import { PRICE } from './price.ts';

/** The cost model of a Plutus V3 script at protocol version 11, which the demo's run and the challenge's judge used. */
const VARIANT = 'E';

type Exit = { status: number | null; stdout: string; stderr: string };
export type Tool = (input: string, ...args: string[]) => Exit;

export const toolOf =
  (command: string[]): Tool =>
  (input, ...args) => {
    const r = spawnSync(command[0], [...command.slice(1), ...args], { input, encoding: 'utf8', maxBuffer: 1 << 28, timeout: 600_000 });
    if (r.error) throw new Error(`${command.join(' ')}: ${r.error.message}`);
    return r;
  };

/** Data in uplc's textual form. */
export function dataText(d: Data): string {
  const all = (xs: Data[]): string => `[${xs.map(dataText).join(', ')}]`;
  if ('constr' in d) return `Constr ${d.constr} ${all(d.fields)}`;
  if ('map' in d) return `Map [${d.map.map(([k, v]) => `(${dataText(k)}, ${dataText(v)})`).join(', ')}]`;
  if ('list' in d) return `List ${all(d.list)}`;
  if ('int' in d) return `I ${d.int}`;
  return `B #${toHex(d.bytes)}`;
}

const BUDGET = String.raw`CPU budget: +(\d+)\nMemory budget: +(\d+)\n`;
const DIED = String.raw`An error has occurred:\n`;

/**
 * What an evaluation came to. "refused" is the script's own doing: an `error`
 * term, or a `case` that has no branch for the value. A builtin that failed is
 * "failed". Anything else the tool can do, such as crash, throws.
 */
export function ranOf({ status, stdout, stderr }: Exit): Ran {
  const value = new RegExp(String.raw`^([^]*)\n${BUDGET}""\n$`).exec(stdout);
  if (status === 0 && stderr === '' && value) return { outcome: value[1] === '(con unit ())' ? 'unit' : 'other', why: '', mem: Number(value[3]), cpu: Number(value[2]) };
  const budget = new RegExp(String.raw`^${BUDGET}(?:"([^]*)"\n)?$`).exec(stdout);
  if (status === 1 && budget) {
    const units = { mem: Number(budget[2]), cpu: Number(budget[1]) };
    const by = new RegExp(String.raw`^${DIED}The machine terminated because of an error, either from a built-in function or from an explicit use of 'error'\.\nCaused by: (\w+)\n$`).exec(stderr);
    if (by?.[1] === 'error') return { outcome: 'refused', why: 'error', ...units };
    if (by) return { outcome: 'failed', why: `${by[1]}: ${budget[3] ?? ''}`, ...units };
    const branch = new RegExp(String.raw`^${DIED}'case' over a value of a built-in type failed with\n([^\n]+)\nCaused by: `).exec(stderr);
    if (branch) return { outcome: 'refused', why: `case: ${branch[1]}`, ...units };
  }
  throw new Error(`uplc exited ${status}, with ${JSON.stringify(stdout.slice(0, 200))} and ${JSON.stringify(stderr.slice(0, 400))}`);
}

const evaluate = (tool: Tool, term: string, row: ContextRecord): Ran =>
  ranOf(tool(program(`[ ${term} (con data (${dataText(decodeData(fromHex(row.context)))})) ]`), 'evaluate', '-S', VARIANT, '--counting', '--trace-mode', 'Logs'));

function converted(tool: Tool, input: string, from: string, to: string): string {
  const r = tool(input, 'convert', '--if', from, '--of', to);
  if (r.status !== 0 || r.stderr !== '') throw new Error(`uplc convert to ${to} exited ${r.status}: ${r.stderr.slice(0, 400)}`);
  return r.stdout;
}

/** The bytes of flat of this term: what uplc calls hex is flat inside one CBOR byte string. */
function flatBytes(tool: Tool, term: string): number {
  const hex = converted(tool, program(term), 'textual', 'hex').trim();
  const [, head, body] = /^(4[0-9a-f]|5[0-7]|58..|59....)([0-9a-f]*)$/.exec(hex) ?? [];
  if (head === undefined) throw new Error(`not one CBOR byte string: ${hex.slice(0, 20)}`);
  const said = head.length > 2 ? parseInt(head.slice(2), 16) : parseInt(head, 16) - 0x40;
  if (body.length !== 2 * said) throw new Error(`a byte string of ${said} bytes holds ${body.length / 2}`);
  return said;
}

const cborHex = (flat: string): string => {
  const n = flat.length / 2;
  const head = n < 24 ? (0x40 + n).toString(16) : n < 256 ? `58${n.toString(16).padStart(2, '0')}` : `59${n.toString(16).padStart(4, '0')}`;
  return head + flat;
};

/** What the tool charges for the builtin. */
function pricedAt(tool: Tool): Pick<typeof PRICE, 'cpu_constant' | 'cpu_per_word' | 'memory'> {
  const r = tool('', 'dump-cost-model', '-S', VARIANT);
  if (r.status !== 0) throw new Error(`uplc dump-cost-model exited ${r.status}: ${r.stderr.slice(0, 400)}`);
  const model = JSON.parse(r.stdout);
  const of = (k: string): number => {
    const n = model[`verifyMlDsaSignature-${k}`];
    if (typeof n !== 'number') throw new Error('this uplc has no builtin verifyMlDsaSignature: is it the patched one?');
    return n;
  };
  return { cpu_constant: of('cpu-arguments-intercept'), cpu_per_word: of('cpu-arguments-slope'), memory: of('memory-arguments') };
}

const holds = (name: string): name is Holder => (HOLDERS as readonly string[]).includes(name);

/** Where the builtin's version of a row differs from the on-chain one: in whether it refuses, or in why. */
export function disagreements(cases: Case[]): string[] {
  return cases.flatMap(({ id, onchain: a, builtin: b }) => {
    const say = (r: Ran): string => (r.why === '' ? r.outcome : `${r.outcome} (${r.why})`);
    if (a.outcome !== 'unit' && a.outcome !== 'refused') return [`${id}: on chain it is ${say(a)}, which is neither accepted nor refused`];
    return a.outcome === b.outcome && a.why === b.why ? [] : [`${id}: ${say(a)} on chain, ${say(b)} with the builtin`];
  });
}

/** Every row, both ways. */
export function measure(tool: Tool, rows: ContextRecord[]): Measured {
  const { cpu_constant, cpu_per_word, memory } = PRICE;
  const [price, want] = [pricedAt(tool), { cpu_constant, cpu_per_word, memory }];
  if (JSON.stringify(price) !== JSON.stringify(want)) throw new Error(`this uplc was built with the price ${JSON.stringify(price)}, and price.json says ${JSON.stringify(want)}: build it again`);

  const { vault, accountVerify, accountSpend, alwaysTrue } = builtScripts(ENTRY);
  const demo = loadDemo();
  const onchain = new Map<string, string>();
  for (const b of [vault, accountVerify, accountSpend, alwaysTrue!]) onchain.set(b.name, programTerm(converted(tool, cborHex(b.flatHex), 'hex', 'textual'), b.name));
  const mints = { own: mintTerm(fromHex(demo.key!.keyHash)), other: mintTerm(SCHEME.otherKey.keyHash) };
  const termOf = (row: ContextRecord): string => {
    // The refused mint ran a policy made for the demo's second key.
    if (row.contract === 'pq-mint') return row.id === 'refusal/pq-mint/other-key-hash/mint#0' ? mints.other : mints.own;
    const term = onchain.get(row.contract);
    if (term === undefined) throw new Error(`${row.id} ran ${row.contract}, which is not a script of the demo`);
    return term;
  };
  const withVerifier = (row: ContextRecord, verifier: string, otherwise: Ran): Ran => (holds(row.contract) ? evaluate(tool, around(row.contract, verifier), row) : otherwise);

  const native = nativeVerifier();
  const cases = rows.map((row): Case => {
    const a = evaluate(tool, termOf(row), row);
    if ((a.outcome === 'unit' ? 'unit' : 'error') !== row.outcome || a.mem !== row.mem || a.cpu !== row.cpu)
      throw new Error(`${row.id}: ${JSON.stringify(a)} on chain, and the demo recorded ${row.outcome}, mem ${row.mem} and cpu ${row.cpu}`);
    return { id: row.id, kind: row.kind, contract: row.contract, onchain: a, builtin: withVerifier(row, native, a) };
  });
  const wrong = disagreements(cases);
  if (wrong.length > 0) throw new Error(`the two versions disagree:\n  ${wrong.join('\n  ')}`);

  for (const [name, verifier] of Object.entries(wrongVerifiers())) {
    const found = disagreements(cases.map((c, i) => ({ ...c, builtin: withVerifier(rows[i], verifier, c.onchain) })));
    if (found.length === 0) throw new Error(`the comparison finds nothing wrong with a verifier that is wrong on purpose (${name})`);
    const want = cases.filter(saidFalse).map((c) => c.id);
    if (name === 'always true' && JSON.stringify(found.map((f) => f.split(': ')[0])) !== JSON.stringify(want)) throw new Error(`a verifier that always says true should change just these rows: ${want.join(', ')}`);
    console.log(`a wrong verifier, ${name}: ${found.length} rows differ, as they should, the first ${found[0]}`);
  }

  const size = (term: string): number => flatBytes(tool, term);
  // The tool's own encoding of a script is the committed one, so its sizes are those a chain would see.
  for (const b of [vault, accountVerify]) if (size(onchain.get(b.name)!) !== b.bytes) throw new Error(`uplc makes ${b.name} ${size(onchain.get(b.name)!)} bytes, not ${b.bytes}`);
  const scripts = [
    { name: 'verifier', builtin: size(native) },
    ...HOLDERS.map((name) => ({ name, builtin: size(around(name, native)) })),
  ];
  return { price, scripts, cases };
}

function main(args: string[]): number {
  const write = args[0] === '--write';
  const command = write ? args.slice(1) : args;
  if (command.length === 0 || command[0].startsWith('-')) {
    console.error('usage: node src/compare.ts [--write] UPLC [ARG...]');
    return 2;
  }
  const text = renderBench(benchOf(measure(toolOf(command), loadContextRows())));
  if (write) writeFileSync(BENCH_FILE, text);
  else if (readFileSync(BENCH_FILE, 'utf8') !== text) {
    console.error('compare.ts: results/bench.json is not what this tool gives: run node src/compare.ts --write, then node src/report.ts, and look at the difference');
    return 1;
  }
  console.log(`compare.ts: every row agrees, and results/bench.json ${write ? 'is written' : 'is reproduced'}`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(`compare.ts: ${(e as Error).message}`);
    process.exitCode = 1;
  }
}
