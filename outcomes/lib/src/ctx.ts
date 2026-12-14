// One model of a transaction, and the Plutus V3 ScriptContext the ledger
// builds from it (plutus-ledger-api V3, Conway ledger at protocol 9 or
// later), plus the messages the demo's contracts sign.
//
// Ordering follows the ledger: inputs and reference inputs by (txId, index);
// policies and token names bytewise ascending, ada first in an output's
// value and absent from the mint; withdrawals by credential, script
// credentials before key credentials; signatories bytewise; redeemers
// spend, mint, cert, reward, each by the index the ledger gives it. Datums
// are inline only, so TxInfo's datum map is empty; there are no votes,
// proposals or treasury fields.

import { B, C, I, L, M, dataEquals, serialiseData, type Data } from './data.ts';
import { blake2b256 } from './mldsa.ts';
import { toHex } from './hex.ts';

export type OutRef = { txId: Uint8Array; index: number };
export type Credential = { kind: 'key' | 'script'; hash: Uint8Array };
export type Address = { payment: Credential; stake?: Credential };
export type Asset = { policy: Uint8Array; name: Uint8Array; qty: bigint };
export type Value = { lovelace: bigint; assets: Asset[] };
/** datum is the inline datum; refScript is the hash of a reference script. */
export type TxOut = { address: Address; value: Value; datum?: Data; refScript?: Uint8Array };
export type TxIn = { ref: OutRef; resolved: TxOut };
export type Purpose =
  | { kind: 'spend'; ref: OutRef }
  | { kind: 'mint'; policy: Uint8Array }
  | { kind: 'reward'; cred: Credential }
  | { kind: 'cert'; index: number };
/** A stake registration: Conway's RegDepositCert with a deposit, the older RegCert without. */
export type Cert = { kind: 'regStake'; cred: Credential; deposit?: bigint };
export type TxModel = {
  inputs: TxIn[];
  refInputs: TxIn[];
  outputs: TxOut[];
  fee: bigint;
  mint: Asset[];
  certs: Cert[];
  withdrawals: { cred: Credential; amount: bigint }[];
  validFromMs?: number;
  validToMs?: number;
  signatories: Uint8Array[];
  redeemers: { purpose: Purpose; data: Data }[];
  txId: Uint8Array;
};

const NOTHING = C(1);
const just = (d: Data): Data => C(0, d);
const bool = (b: boolean): Data => C(b ? 1 : 0);

/** Bytewise lexicographic order, a proper prefix first. */
function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

function compareOutRefs(a: OutRef, b: OutRef): number {
  return compareBytes(a.txId, b.txId) || a.index - b.index;
}

/** The ledger's Credential order: ScriptHashObj is declared before KeyHashObj. */
function compareCredentials(a: Credential, b: Credential): number {
  if (a.kind !== b.kind) return a.kind === 'script' ? -1 : 1;
  return compareBytes(a.hash, b.hash);
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => compareBytes(a, b) === 0;

export function outRefData(r: OutRef): Data {
  return C(0, B(r.txId), I(r.index));
}

function credentialData(c: Credential): Data {
  return C(c.kind === 'key' ? 0 : 1, B(c.hash));
}

function addressData(a: Address): Data {
  return C(0, credentialData(a.payment), a.stake ? just(C(0, credentialData(a.stake))) : NOTHING);
}

/** Assets grouped by policy, policies and token names ascending; a repeated (policy, name) is an error. */
function groupAssets(assets: Asset[]): { policy: Uint8Array; tokens: Asset[] }[] {
  const byPolicy = new Map<string, { policy: Uint8Array; tokens: Asset[] }>();
  for (const a of assets) {
    const key = toHex(a.policy);
    const group = byPolicy.get(key) ?? { policy: a.policy, tokens: [] };
    if (group.tokens.some((t) => sameBytes(t.name, a.name))) throw new Error(`asset ${key}.${toHex(a.name)} given twice`);
    group.tokens.push(a);
    byPolicy.set(key, group);
  }
  const groups = [...byPolicy.values()].sort((x, y) => compareBytes(x.policy, y.policy));
  for (const g of groups) g.tokens.sort((x, y) => compareBytes(x.name, y.name));
  return groups;
}

/** Policy -> token name -> quantity. */
function assetEntries(assets: Asset[]): [Data, Data][] {
  return groupAssets(assets).map(({ policy, tokens }) => [B(policy), M(...tokens.map((t): [Data, Data] => [B(t.name), I(t.qty)]))]);
}

function valueData(v: Value): Data {
  const empty = new Uint8Array();
  return M([B(empty), M([B(empty), I(v.lovelace)])], ...assetEntries(v.assets));
}

export function txOutData(o: TxOut): Data {
  return C(
    0,
    addressData(o.address),
    valueData(o.value),
    o.datum === undefined ? C(0) : C(2, o.datum),
    o.refScript === undefined ? NOTHING : just(B(o.refScript)),
  );
}

function inputsData(ins: TxIn[]): Data {
  return L(...[...ins].sort((a, b) => compareOutRefs(a.ref, b.ref)).map((i) => C(0, outRefData(i.ref), txOutData(i.resolved))));
}

function certData(c: Cert): Data {
  return C(0, credentialData(c.cred), c.deposit === undefined ? NOTHING : just(I(c.deposit)));
}

function sortedWithdrawals(tx: TxModel): TxModel['withdrawals'] {
  return [...tx.withdrawals].sort((a, b) => compareCredentials(a.cred, b.cred));
}

/** Since protocol 9 the upper bound is open whether or not there is a lower bound. */
function validRangeData(fromMs?: number, toMs?: number): Data {
  const lower = fromMs === undefined ? C(0, C(0), bool(true)) : C(0, C(1, I(fromMs)), bool(true));
  const upper = toMs === undefined ? C(0, C(2), bool(true)) : C(0, C(1, I(toMs)), bool(false));
  return C(0, lower, upper);
}

function certAt(tx: TxModel, index: number): Cert {
  const cert = tx.certs[index];
  if (cert === undefined) throw new Error(`no certificate at index ${index}`);
  return cert;
}

/** ScriptPurpose: Minting 0, Spending 1, Rewarding 2, Certifying 3. */
function purposeData(tx: TxModel, p: Purpose): Data {
  switch (p.kind) {
    case 'mint':
      return C(0, B(p.policy));
    case 'spend':
      return C(1, outRefData(p.ref));
    case 'reward':
      return C(2, credentialData(p.cred));
    case 'cert':
      return C(3, I(p.index), certData(certAt(tx, p.index)));
  }
}

const KIND_ORDER: Record<Purpose['kind'], number> = { spend: 0, mint: 1, cert: 2, reward: 3 };

function indexIn<T>(xs: T[], found: (x: T) => boolean, what: string): number {
  const i = xs.findIndex(found);
  if (i < 0) throw new Error(`redeemer for ${what} that the transaction does not have`);
  return i;
}

/** The redeemer index the ledger gives a purpose: its position among the sorted inputs, policies, certificates or withdrawals. */
function redeemerIndex(tx: TxModel, p: Purpose): number {
  switch (p.kind) {
    case 'spend': {
      const refs = tx.inputs.map((i) => i.ref).sort(compareOutRefs);
      return indexIn(refs, (r) => compareOutRefs(r, p.ref) === 0, `input ${toHex(p.ref.txId)}#${p.ref.index}`);
    }
    case 'mint': {
      const policies = groupAssets(tx.mint).map((g) => g.policy);
      return indexIn(policies, (x) => sameBytes(x, p.policy), `policy ${toHex(p.policy)}`);
    }
    case 'cert':
      certAt(tx, p.index);
      return p.index;
    case 'reward':
      return indexIn(sortedWithdrawals(tx), (w) => compareCredentials(w.cred, p.cred) === 0, `withdrawal ${toHex(p.cred.hash)}`);
  }
}

function redeemersData(tx: TxModel): Data {
  const keyed = tx.redeemers.map((r) => ({ kind: KIND_ORDER[r.purpose.kind], index: redeemerIndex(tx, r.purpose), r }));
  keyed.sort((a, b) => a.kind - b.kind || a.index - b.index);
  return M(...keyed.map(({ r }): [Data, Data] => [purposeData(tx, r.purpose), r.data]));
}

/** The 16 Plutus V3 TxInfo fields, in order. */
export function txInfoFields(tx: TxModel): Data[] {
  return [
    inputsData(tx.inputs),
    inputsData(tx.refInputs),
    L(...tx.outputs.map(txOutData)),
    I(tx.fee),
    M(...assetEntries(tx.mint)),
    L(...tx.certs.map(certData)),
    M(...sortedWithdrawals(tx).map((w): [Data, Data] => [credentialData(w.cred), I(w.amount)])),
    validRangeData(tx.validFromMs, tx.validToMs),
    L(...[...tx.signatories].sort(compareBytes).map(B)),
    redeemersData(tx),
    M(),
    B(tx.txId),
    M(),
    L(),
    NOTHING,
    NOTHING,
  ];
}

/** ScriptInfo: MintingScript 0, SpendingScript 1 (with the input's datum), RewardingScript 2, CertifyingScript 3. */
function scriptInfoData(tx: TxModel, p: Purpose): Data {
  if (p.kind !== 'spend') return purposeData(tx, p);
  const input = tx.inputs.find((i) => compareOutRefs(i.ref, p.ref) === 0);
  if (input === undefined) throw new Error(`no input ${toHex(p.ref.txId)}#${p.ref.index}`);
  const datum = input.resolved.datum;
  return C(1, outRefData(p.ref), datum === undefined ? NOTHING : just(datum));
}

/** Constr 0 [txInfo, redeemer, scriptInfo], the context a script of this purpose is given. */
export function scriptContext(tx: TxModel, purpose: Purpose): Data {
  const key = purposeData(tx, purpose);
  const redeemer = tx.redeemers.find((r) => dataEquals(purposeData(tx, r.purpose), key));
  if (redeemer === undefined) throw new Error(`no redeemer for the ${purpose.kind} purpose`);
  return C(0, C(0, ...txInfoFields(tx)), redeemer.data, scriptInfoData(tx, purpose));
}

/** What a vault's key signs: blake2b_256(serialiseData(List [ownRef, List outputs])). */
export function vaultMessage(ownRef: OutRef, outputs: TxOut[]): Uint8Array {
  return blake2b256(serialiseData(L(outRefData(ownRef), L(...outputs.map(txOutData)))));
}

/** What an account's key signs: TxInfo fields 0-8 and 12-15, leaving out redeemers, datums and txId. */
export function accountMessage(tx: TxModel): Uint8Array {
  const f = txInfoFields(tx);
  return blake2b256(serialiseData(L(...f.slice(0, 9), ...f.slice(12, 16))));
}

export function accountRedeemer(pk: Uint8Array, sig: Uint8Array): Data {
  return L(B(pk), B(sig));
}

/** Rewarding (ScriptCredential hash), the purpose of a withdrawal from a script's reward account. */
export function rewardingPurposeData(scriptHash: Uint8Array): Data {
  return C(2, C(1, B(scriptHash)));
}
