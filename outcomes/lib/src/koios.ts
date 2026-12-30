// Koios's public API of a test network: reading the chain, evaluating
// through its Ogmios proxy, and submitting. Every call names the network;
// its Koios is asked, or PQ_DEMO_KOIOS. `tip` refuses an answer of another
// network, and every step begins with it. `useFetch` swaps in a fake fetch
// for tests.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OutRef, TxOut } from './ctx.ts';
import { decodeData } from './data.ts';
import { fromHex, toHex } from './hex.ts';
import type { Units } from './judge.ts';
import type { Network } from './network.ts';
import { addressFromBech32 } from './wallet.ts';

export type Utxo = { ref: OutRef; out: TxOut; address: string /* bech32 */ };
export type Evaluated = { purpose: 'spend' | 'mint' | 'withdraw' | 'publish'; index: number; units: Units };
/** What Ogmios says of a transaction's scripts: the units of each, or its error. */
export type Evaluation = { ok: true; scripts: Evaluated[] } | { ok: false; error: string };
export type OnChain = { slot: number; fee: bigint; bytes: number; declared: Evaluated[] };

/** An answer of Koios that is not 2xx: which call, its HTTP status and the start of its body. */
export class KoiosError extends Error {
  readonly path: string;
  readonly status: number;
  constructor(path: string, status: number, body: string) {
    super(`Koios ${path} answered ${status}: ${body.slice(0, 500)}`);
    this.path = path;
    this.status = status;
  }
}

let fetcher: typeof fetch = (input, init) => fetch(input, init);
let pollMs = 5000;
/** The pause between tries of a call whose connection failed (at most the polling interval). */
const RETRY_MS = 1000;
let params = new Map<Network['name'], Promise<string>>();

/** Replaces fetch (undefined restores the real one) and the polling interval; clears the cached parameters. */
export function useFetch(f: typeof fetch | undefined, opts: { pollMs?: number } = {}): void {
  fetcher = f ?? ((input, init) => fetch(input, init));
  pollMs = opts.pollMs ?? 5000;
  params = new Map();
}

function base(network: Network): string {
  return process.env.PQ_DEMO_KOIOS ?? network.koios;
}

/** A Koios call's JSON. A status other than 2xx throws a KoiosError, unless `rpc` and the body is a JSON-RPC error (Koios gives Ogmios errors status 400). */
async function request(network: Network, path: string, init: { body?: unknown; raw?: Uint8Array; rpc?: boolean } = {}): Promise<any> {
  let req: RequestInit = { headers: { accept: 'application/json' } };
  if (init.raw !== undefined) req = { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/cbor' }, body: init.raw };
  else if (init.body !== undefined)
    req = { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(init.body) };
  // A connection the server closed while the process was busy (signing can
  // hold it for seconds) fails the next call before any answer. Calls that
  // change nothing are tried again, after a pause (a second, or the polling
  // interval if that is shorter, as in tests); a submission is not, since it
  // may have arrived.
  const tries = path === '/submittx' ? 1 : 3;
  let res: Response | undefined;
  let text = '';
  for (let attempt = 1; res === undefined; attempt++) {
    try {
      const r = await fetcher(`${base(network)}${path}`, req);
      text = await r.text();
      res = r;
    } catch (e) {
      if (attempt >= tries) throw e;
      await new Promise((r) => setTimeout(r, Math.min(RETRY_MS, pollMs)));
    }
  }
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  if (!res.ok && !(init.rpc && json?.error !== undefined)) throw new KoiosError(path, res.status, text);
  if (json === undefined) throw new Error(`Koios ${path} answered with something that is not JSON: ${text.slice(0, 200)}`);
  return json;
}

/** The network's tip. A tip whose block time is not Network.slotZero ahead of its slot is of another network, and an error. */
export async function tip(network: Network): Promise<{ slot: number; epoch: number; height: number }> {
  const [t] = await request(network, '/tip');
  if (t.block_time - t.abs_slot !== network.slotZero) throw new Error(`Koios at ${base(network)} is not ${network.name}: its tip is slot ${t.abs_slot} at ${t.block_time}`);
  return { slot: t.abs_slot, epoch: t.epoch_no, height: t.block_height };
}

/**
 * The unspent outputs at a testnet address, or with `txHash` only those of
 * that transaction. Outputs whose datum is given only by its hash, or does
 * not decode, are left out: the transaction model cannot describe them, and
 * anyone can put one at a script's address.
 */
export async function utxosAt(network: Network, address: string, txHash?: string): Promise<Utxo[]> {
  addressFromBech32(address);
  const rows: any[] = await request(network, '/address_utxos', { body: { _addresses: [address], _extended: true } });
  return rows
    .filter((r) => !r.is_spent && (r.datum_hash === null || r.inline_datum !== null) && (txHash === undefined || r.tx_hash === txHash))
    .map(toUtxo)
    .filter((u) => u !== undefined);
}

/** The output of one row, or undefined if its inline datum does not decode. */
function toUtxo(r: any): Utxo | undefined {
  const out: TxOut = {
    address: addressFromBech32(r.address),
    value: {
      lovelace: BigInt(r.value),
      assets: (r.asset_list ?? []).map((a: any) => ({ policy: fromHex(a.policy_id), name: fromHex(a.asset_name ?? ''), qty: BigInt(a.quantity) })),
    },
  };
  if (r.inline_datum)
    try {
      out.datum = decodeData(fromHex(r.inline_datum.bytes));
    } catch {
      return undefined;
    }
  if (r.reference_script) out.refScript = fromHex(r.reference_script.hash);
  return { ref: { txId: fromHex(r.tx_hash), index: r.tx_index }, out, address: r.address };
}

/** Whether a testnet stake address is registered (POST /account_info; Koios gives no row for one never registered). */
export async function isRegistered(network: Network, stakeAddress: string): Promise<boolean> {
  if (!/^stake_test1[02-9ac-hj-np-z]+$/.test(stakeAddress)) throw new Error(`${stakeAddress} is not a testnet stake address (stake_test1…)`);
  const rows: any[] = await request(network, '/account_info', { body: { _stake_addresses: [stakeAddress] } });
  return rows.some((r) => r.stake_address === stakeAddress && r.status === 'registered');
}

/** The network's /cli_protocol_params saved to a temporary file, fetched once per run. */
export function paramsFile(network: Network): Promise<string> {
  const known = params.get(network.name);
  if (known !== undefined) return known;
  const file = request(network, '/cli_protocol_params').then((p) => {
    if (typeof p?.protocolVersion?.major !== 'number') throw new Error('Koios /cli_protocol_params has no protocolVersion');
    const dir = mkdtempSync(join(tmpdir(), 'pq-params-'));
    process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, 'protocol-params.json');
    writeFileSync(file, JSON.stringify(p));
    return file;
  });
  params.set(network.name, file);
  return file;
}

const PURPOSES = ['spend', 'mint', 'withdraw', 'publish'] as const;

function purposeOf(p: string): Evaluated['purpose'] {
  const found = PURPOSES.find((x) => x === p);
  if (found === undefined) throw new Error(`script purpose ${p} is not one the demo uses`);
  return found;
}

/** Ogmios's evaluateTransaction on a transaction (signed or not), through Koios. */
export async function evaluate(network: Network, txCborHex: string): Promise<Evaluation> {
  const r = await request(network, '/ogmios', { rpc: true, body: { jsonrpc: '2.0', method: 'evaluateTransaction', params: { transaction: { cbor: txCborHex } } } });
  if (r.error !== undefined) return { ok: false, error: `Ogmios ${r.error.code}: ${r.error.message} ${JSON.stringify(r.error.data ?? null)}` };
  return {
    ok: true,
    scripts: r.result.map((s: any) => ({ purpose: purposeOf(s.validator.purpose), index: s.validator.index, units: { mem: s.budget.memory, cpu: s.budget.cpu } })),
  };
}

/** Submits a signed transaction; returns its hash. */
export async function submit(network: Network, txCborHex: string): Promise<string> {
  const hash = await request(network, '/submittx', { raw: fromHex(txCborHex) });
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) throw new Error(`Koios /submittx answered ${JSON.stringify(hash)}, not a transaction hash`);
  return hash;
}

/**
 * The transaction as it is on chain, or null if it is not there yet. `bytes`
 * is the size the ledger charges for and limits: the CBOR without its
 * one-byte validity flag (Koios's tx_size). `declared` are the redeemers'
 * execution units. A transaction whose scripts failed (collateral taken) is
 * an error.
 */
export async function txOnChain(network: Network, hash: string): Promise<OnChain | null> {
  const rows: any[] = await request(network, '/tx_cbor', { body: { _tx_hashes: [hash] } });
  const row = rows.find((r) => r.tx_hash === hash);
  if (row === undefined) return null;
  const cbor = fromHex(row.cbor);
  const tx = readCbor(cbor);
  if (!Array.isArray(tx) || tx.length !== 4) throw new Error(`transaction ${hash} is not [body, witnesses, isValid, auxiliary]`);
  const [body, wits, isValid] = tx;
  if (isValid !== true) throw new Error(`transaction ${hash} is on chain with its scripts failed: its collateral was taken`);
  const fee = field(body, 2n);
  if (typeof fee !== 'bigint') throw new Error(`transaction ${hash} has no fee`);
  return { slot: row.absolute_slot, fee, bytes: cbor.length - 1, declared: redeemers(field(wits, 5n)) };
}

const TAGS: Record<number, Evaluated['purpose']> = { 0: 'spend', 1: 'mint', 2: 'publish', 3: 'withdraw' };

/** Conway redeemers, as a map {[tag, index]: [data, [mem, steps]]} or the older list [[tag, index, data, [mem, steps]]]. */
function redeemers(r: Cbor | undefined): Evaluated[] {
  if (r === undefined) return [];
  const entries: Cbor[][] = r instanceof CborMap ? r.entries.map(([k, v]) => [...(k as Cbor[]), ...(v as Cbor[])]) : (r as Cbor[][]);
  return entries.map(([tag, index, , units]) => {
    const purpose = TAGS[Number(tag)];
    if (purpose === undefined) throw new Error(`redeemer tag ${tag} is not one the demo uses`);
    const [mem, cpu] = units as bigint[];
    return { purpose, index: Number(index), units: { mem: Number(mem), cpu: Number(cpu) } };
  });
}

function field(m: Cbor, key: bigint): Cbor | undefined {
  if (!(m instanceof CborMap)) throw new Error('expected a CBOR map');
  return m.entries.find(([k]) => k === key)?.[1];
}

async function poll<T>(what: string, timeoutMs: number, attempt: () => Promise<T | null | undefined>): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = await attempt();
    if (found !== null && found !== undefined) return found;
    if (Date.now() + pollMs > deadline) throw new Error(`${what} did not appear within ${timeoutMs} ms`);
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

export function awaitTx(network: Network, hash: string, timeoutMs = 300_000): Promise<OnChain> {
  return poll(`transaction ${hash}`, timeoutMs, () => txOnChain(network, hash));
}

export function awaitUtxo(network: Network, address: string, ref: OutRef, timeoutMs = 300_000): Promise<Utxo> {
  const id = toHex(ref.txId);
  return poll(`output ${id}#${ref.index} at ${address}`, timeoutMs, async () =>
    (await utxosAt(network, address, id)).find((u) => toHex(u.ref.txId) === id && u.ref.index === ref.index),
  );
}

// Just enough CBOR to read a transaction: integers as bigint, byte and text
// strings, arrays, maps (kept in order), tags (their content), true, false, null.
class CborMap {
  readonly entries: [Cbor, Cbor][];
  constructor(entries: [Cbor, Cbor][]) {
    this.entries = entries;
  }
}
type Cbor = bigint | Uint8Array | string | Cbor[] | CborMap | boolean | null;

function readCbor(buf: Uint8Array): Cbor {
  let pos = 0;
  const take = (n: number): Uint8Array => {
    if (pos + n > buf.length) throw new Error('CBOR ends early');
    return buf.subarray(pos, (pos += n));
  };
  const item = (): Cbor => {
    const b = take(1)[0];
    const major = b >> 5;
    const info = b & 0x1f;
    let arg: bigint | null = null;
    if (info < 24) arg = BigInt(info);
    else if (info <= 27) arg = take(1 << (info - 24)).reduce((n, x) => (n << 8n) | BigInt(x), 0n);
    else if (info !== 31 || major < 2 || major > 5) throw new Error(`CBOR head 0x${b.toString(16)} not handled`);
    const many = <T>(one: () => T): T[] => {
      const out: T[] = [];
      if (arg === null) while (buf[pos] !== 0xff) out.push(one());
      else for (let i = 0n; i < arg; i++) out.push(one());
      if (arg === null) pos++;
      return out;
    };
    switch (major) {
      case 0:
        return arg!;
      case 1:
        return -1n - arg!;
      case 2:
        return arg === null ? Uint8Array.from(many(() => item() as Uint8Array).flatMap((c) => [...c])) : take(Number(arg)).slice();
      case 3:
        return arg === null ? many(() => item() as string).join('') : new TextDecoder().decode(take(Number(arg)));
      case 4:
        return many(item);
      case 5:
        return new CborMap(many((): [Cbor, Cbor] => [item(), item()]));
      case 6:
        return item();
      default:
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22) return null;
        throw new Error(`CBOR simple value ${info} not handled`);
    }
  };
  const out = item();
  if (pos !== buf.length) throw new Error(`${buf.length - pos} bytes after the CBOR item`);
  return out;
}
