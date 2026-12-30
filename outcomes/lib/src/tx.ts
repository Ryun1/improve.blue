// One Plan per transaction. From it come both the transaction cardano-cli
// builds (`buildUnsigned`) and the TxModel the script-context code reads
// (`toModel`), so that what is evaluated locally is what is submitted.
//
// Every script is Plutus V3. A ScriptUse with `ref` is run from that
// reference input; without it the script goes in the witness set. The
// operator's key pays: one key witness, no required signers.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cli } from './cli.ts';
import type { Asset, OutRef, TxIn, TxModel, TxOut } from './ctx.ts';
import { serialiseData, type Data } from './data.ts';
import { fromHex, toHex } from './hex.ts';
import type { Units } from './judge.ts';
import { paramsFile, type Utxo } from './koios.ts';
import type { Network } from './network.ts';
import { scriptHash, textEnvelope, type Built } from './script.ts';
import { addressToBech32, operator, rewardAddress } from './wallet.ts';

export type ScriptUse = { script: Built; ref?: Utxo }; // ref: the UTxO holding it as a reference script; absent = carried in the witness set
export type PlanOutput = TxOut & { refScriptFlatHex?: string }; // an output may publish a reference script
export type Plan = {
  inputs: { utxo: Utxo; script?: { use: ScriptUse; redeemer: Data; units: Units } }[];
  outputs: PlanOutput[];
  fee: bigint;
  collateral?: Utxo; // required when any script runs
  mint?: { use: ScriptUse; assets: { name: Uint8Array; qty: bigint }[]; redeemer: Data; units: Units };
  withdrawal?: { use: ScriptUse; redeemer: Data; units: Units }; // zero ada from the script's reward account
  certs?: { kind: 'regStake'; use: ScriptUse; redeemer: Data; units: Units }[];
  validToSlot?: number;
};

/** The deposit of a Conway stake registration on both networks (stakeAddressDeposit). */
export const STAKE_DEPOSIT = 2_000_000n;

/** The POSIX time of a slot in milliseconds, as a script context gives it. Not for a slot of preprod's Byron era. */
export function slotToMs(network: Network, slot: number): number {
  return (network.slotZero + slot) * 1000;
}

const refKey = (r: OutRef): string => `${toHex(r.txId)}#${r.index}`;
const compareRefs = (a: OutRef, b: OutRef): number => {
  const x = toHex(a.txId);
  const y = toHex(b.txId);
  return x < y ? -1 : x > y ? 1 : a.index - b.index;
};
const asIn = (u: Utxo): TxIn => ({ ref: u.ref, resolved: u.out });

/** Every script the plan runs, with what it is for. */
function scriptUses(plan: Plan): ScriptUse[] {
  return [
    ...plan.inputs.flatMap((i) => (i.script ? [i.script.use] : [])),
    ...(plan.mint ? [plan.mint.use] : []),
    ...(plan.withdrawal ? [plan.withdrawal.use] : []),
    ...(plan.certs ?? []).map((c) => c.use),
  ];
}

/** The distinct reference inputs, in ledger order. */
function refInputs(plan: Plan): Utxo[] {
  const byRef = new Map<string, Utxo>();
  for (const u of scriptUses(plan)) if (u.ref) byRef.set(refKey(u.ref.ref), u.ref);
  return [...byRef.values()].sort((a, b) => compareRefs(a.ref, b.ref));
}

function stripRefScript(o: PlanOutput): TxOut {
  const { refScriptFlatHex, ...out } = o;
  return refScriptFlatHex === undefined ? out : { ...out, refScript: scriptHash(refScriptFlatHex) };
}

/** The transaction as the script-context code sees it. txId defaults to 32 zero bytes. */
export function toModel(network: Network, plan: Plan, txId: Uint8Array = new Uint8Array(32)): TxModel {
  const inputs = plan.inputs.map((i) => asIn(i.utxo)).sort((a, b) => compareRefs(a.ref, b.ref));
  const mint: Asset[] = plan.mint ? plan.mint.assets.map((a) => ({ policy: plan.mint!.use.script.hash, name: a.name, qty: a.qty })) : [];
  const certs = (plan.certs ?? []).map((c) => ({ kind: c.kind, cred: { kind: 'script' as const, hash: c.use.script.hash }, deposit: STAKE_DEPOSIT }));
  const redeemers: TxModel['redeemers'] = [
    ...plan.inputs.flatMap((i) => (i.script ? [{ purpose: { kind: 'spend' as const, ref: i.utxo.ref }, data: i.script.redeemer }] : [])),
    ...(plan.mint ? [{ purpose: { kind: 'mint' as const, policy: plan.mint.use.script.hash }, data: plan.mint.redeemer }] : []),
    ...(plan.certs ?? []).map((c, index) => ({ purpose: { kind: 'cert' as const, index }, data: c.redeemer })),
    ...(plan.withdrawal
      ? [{ purpose: { kind: 'reward' as const, cred: { kind: 'script' as const, hash: plan.withdrawal.use.script.hash } }, data: plan.withdrawal.redeemer }]
      : []),
  ];
  return {
    inputs,
    refInputs: refInputs(plan).map(asIn),
    outputs: plan.outputs.map(stripRefScript),
    fee: plan.fee,
    mint,
    certs,
    withdrawals: plan.withdrawal ? [{ cred: { kind: 'script', hash: plan.withdrawal.use.script.hash }, amount: 0n }] : [],
    validToMs: plan.validToSlot === undefined ? undefined : slotToMs(network, plan.validToSlot),
    signatories: [],
    redeemers,
    txId,
  };
}

/** cardano-cli's VALUE syntax: "qty policy.name" per asset, joined by " + ". */
function assetsArg(assets: Asset[]): string[] {
  return assets.map((a) => `${a.qty} ${toHex(a.policy)}${a.name.length > 0 ? '.' + toHex(a.name) : ''}`);
}

function valueArg(lovelace: bigint, assets: Asset[]): string {
  return [String(lovelace), ...assetsArg(assets)].join(' + ');
}

const unitsArg = (u: Units): string => `(${u.cpu},${u.mem})`;

/** Writes the files cardano-cli reads and returns the build-raw arguments for the plan. */
function buildArgs(plan: Plan, dir: string, params: string, outFile: string): string[] {
  const uses = scriptUses(plan);
  if (uses.length > 0 && plan.collateral === undefined) throw new Error('the plan runs a script but has no collateral input');
  for (const u of uses)
    if (u.ref && (u.ref.out.refScript === undefined || toHex(u.ref.out.refScript) !== toHex(u.script.hash)))
      throw new Error(`reference input ${refKey(u.ref.ref)} does not hold ${u.script.name} (${toHex(u.script.hash)})`);
  let files = 0;
  const file = (contents: string | Uint8Array): string => {
    const f = join(dir, `f${files++}`);
    writeFileSync(f, contents);
    return f;
  };
  const scriptFile = (b: Built): string => file(JSON.stringify(textEnvelope(b.flatHex)));
  const cborFile = (d: Data): string => file(serialiseData(d));
  /** The witness flags of one script use; `prefix` is spending, mint, withdrawal or certificate. */
  const witness = (prefix: string, refFlag: string, inlineFlag: string, use: ScriptUse, redeemer: Data, units: Units, datum: boolean): string[] => {
    if (use.ref)
      return [
        refFlag,
        refKey(use.ref.ref),
        `--${prefix}-plutus-script-v3`,
        ...(datum ? [`--${prefix}-reference-tx-in-inline-datum-present`] : []),
        `--${prefix}-reference-tx-in-redeemer-cbor-file`,
        cborFile(redeemer),
        `--${prefix}-reference-tx-in-execution-units`,
        unitsArg(units),
      ];
    return [
      `--${inlineFlag}-script-file`,
      scriptFile(use.script),
      ...(datum ? [`--${inlineFlag}-inline-datum-present`] : []),
      `--${inlineFlag}-redeemer-cbor-file`,
      cborFile(redeemer),
      `--${inlineFlag}-execution-units`,
      unitsArg(units),
    ];
  };

  const args = ['conway', 'transaction', 'build-raw'];
  for (const i of plan.inputs) {
    args.push('--tx-in', refKey(i.utxo.ref));
    if (i.script) {
      const s = i.script;
      args.push(...witness('spending', '--spending-tx-in-reference', 'tx-in', s.use, s.redeemer, s.units, i.utxo.out.datum !== undefined));
    }
  }
  if (plan.collateral) args.push('--tx-in-collateral', refKey(plan.collateral.ref));
  for (const o of plan.outputs) {
    if (o.refScript !== undefined) throw new Error('an output publishes a reference script through refScriptFlatHex, not refScript');
    args.push('--tx-out', `${addressToBech32(o.address)}+${valueArg(o.value.lovelace, o.value.assets)}`);
    if (o.datum !== undefined) args.push('--tx-out-inline-datum-cbor-file', cborFile(o.datum));
    if (o.refScriptFlatHex !== undefined) args.push('--tx-out-reference-script-file', file(JSON.stringify(textEnvelope(o.refScriptFlatHex))));
  }
  if (plan.mint) {
    const m = plan.mint;
    const policy = m.use.script.hash;
    args.push('--mint', assetsArg(m.assets.map((a) => ({ policy, ...a }))).join(' + '));
    args.push(...witness('mint', '--mint-tx-in-reference', 'mint', m.use, m.redeemer, m.units, false));
    if (m.use.ref) args.push('--policy-id', toHex(policy));
  }
  if (plan.validToSlot !== undefined) args.push('--invalid-hereafter', String(plan.validToSlot));
  args.push('--fee', String(plan.fee));
  for (const c of plan.certs ?? []) {
    const cert = join(dir, `f${files++}`);
    cli([
      'conway', 'stake-address', 'registration-certificate',
      '--stake-script-file', scriptFile(c.use.script),
      '--key-reg-deposit-amt', String(STAKE_DEPOSIT),
      '--out-file', cert,
    ]);
    args.push('--certificate-file', cert, ...witness('certificate', '--certificate-tx-in-reference', 'certificate', c.use, c.redeemer, c.units, false));
  }
  if (plan.withdrawal) {
    const w = plan.withdrawal;
    args.push('--withdrawal', `${rewardAddress(w.use.script.hash)}+0`);
    args.push(...witness('withdrawal', '--withdrawal-tx-in-reference', 'withdrawal', w.use, w.redeemer, w.units, false));
  }
  args.push('--protocol-params-file', params, '--out-file', outFile);
  return args;
}

/** Runs fn with a fresh temporary directory, removed afterwards. */
function inTempDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'pq-tx-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Writes a transaction's CBOR as a text envelope cardano-cli reads. */
function txFile(dir: string, cborHex: string): string {
  const f = join(dir, 'tx.json');
  writeFileSync(f, JSON.stringify({ type: 'Tx ConwayEra', description: 'Ledger Cddl Format', cborHex }));
  return f;
}

function checkStakeDeposit(plan: Plan, params: string): void {
  if ((plan.certs ?? []).length === 0) return;
  const deposit = JSON.parse(readFileSync(params, 'utf8')).stakeAddressDeposit;
  if (BigInt(deposit) !== STAKE_DEPOSIT) throw new Error(`the network's stake deposit is ${deposit}, not ${STAKE_DEPOSIT}`);
}

/**
 * The unsigned transaction (`transaction build-raw`), its id, and `bytes`, the
 * size the ledger charges for: the CBOR without its one-byte validity flag.
 * Signing adds the operator's key witness to that.
 */
export async function buildUnsigned(network: Network, plan: Plan): Promise<{ cborHex: string; txId: Uint8Array; bytes: number }> {
  const params = await paramsFile(network);
  checkStakeDeposit(plan, params);
  return inTempDir((dir) => {
    const out = join(dir, 'tx.json');
    cli(buildArgs(plan, dir, params, out));
    const cborHex: string = JSON.parse(readFileSync(out, 'utf8')).cborHex;
    const txId = fromHex(cli(['conway', 'transaction', 'txid', '--tx-file', out, '--output-text']).trim());
    return { cborHex, txId, bytes: cborHex.length / 2 - 1 };
  });
}

/** Adds the operator's key witness, for the network's magic. cardano-cli reads the signing key; this code never does. */
export function signWithOperator(network: Network, cborHex: string): string {
  const { skeyFile } = operator();
  return inTempDir((dir) => {
    const out = join(dir, 'signed.json');
    cli(['conway', 'transaction', 'sign', '--tx-file', txFile(dir, cborHex), '--signing-key-file', skeyFile, '--testnet-magic', String(network.magic), '--out-file', out]);
    return JSON.parse(readFileSync(out, 'utf8')).cborHex;
  });
}

/** A script's serialised size, which the reference-script fee is charged on: its flat bytes in a CBOR byte string. */
function serialisedSize(b: Built): number {
  const n = b.bytes;
  return n + (n < 24 ? 1 : n < 0x100 ? 2 : n < 0x10000 ? 3 : 5);
}

/** The bytes of the reference scripts held by the reference and spent inputs, each UTxO once. */
function referenceScriptBytes(plan: Plan): number {
  const known = new Map(scriptUses(plan).map((u) => [toHex(u.script.hash), u.script]));
  const held = new Map<string, Utxo>();
  for (const u of [...refInputs(plan), ...plan.inputs.map((i) => i.utxo)]) if (u.out.refScript) held.set(refKey(u.ref), u);
  let total = 0;
  for (const u of held.values()) {
    const script = known.get(toHex(u.out.refScript!));
    if (script === undefined) throw new Error(`input ${refKey(u.ref)} holds a reference script the plan does not name, so its size is unknown`);
    total += serialisedSize(script);
  }
  return total;
}

/**
 * `calculate-min-fee` for the plan signed by the operator: its size (built
 * with a 5-byte fee, the size of any fee from 65,536 lovelace up), the
 * declared units, and the reference scripts' bytes.
 */
export async function minFee(network: Network, plan: Plan): Promise<bigint> {
  const params = await paramsFile(network);
  checkStakeDeposit(plan, params);
  return inTempDir((dir) => {
    const body = join(dir, 'tx.json');
    cli(buildArgs({ ...plan, fee: 0xffffffffn }, dir, params, body));
    const out = cli([
      'conway', 'transaction', 'calculate-min-fee',
      '--tx-body-file', body,
      '--protocol-params-file', params,
      '--witness-count', '1',
      '--reference-script-size', String(referenceScriptBytes(plan)),
      '--output-text',
    ]);
    const m = /^(\d+) Lovelace/.exec(out.trim());
    if (!m) throw new Error(`calculate-min-fee printed ${out}`);
    return BigInt(m[1]);
  });
}

/** `calculate-min-required-utxo` for one output, with its inline datum and reference script. */
export async function minLovelace(network: Network, out: PlanOutput): Promise<bigint> {
  const params = await paramsFile(network);
  return inTempDir((dir) => {
    const args = ['conway', 'transaction', 'calculate-min-required-utxo', '--protocol-params-file', params];
    args.push('--tx-out', `${addressToBech32(out.address)}+${valueArg(out.value.lovelace, out.value.assets)}`);
    if (out.datum !== undefined) {
      const f = join(dir, 'datum.cbor');
      writeFileSync(f, serialiseData(out.datum));
      args.push('--tx-out-inline-datum-cbor-file', f);
    }
    if (out.refScriptFlatHex !== undefined) {
      const f = join(dir, 'script.json');
      writeFileSync(f, JSON.stringify(textEnvelope(out.refScriptFlatHex)));
      args.push('--tx-out-reference-script-file', f);
    }
    const printed = cli(args).trim();
    const m = /^Coin (\d+)$/.exec(printed);
    if (!m) throw new Error(`calculate-min-required-utxo printed ${printed}`);
    return BigInt(m[1]);
  });
}
