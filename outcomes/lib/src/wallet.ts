// Keys and addresses on the test networks, where they are the same. The operator's key files are only ever
// named here, never read: cardano-cli reads the signing key when it signs.
// The entry's post-quantum key comes from a seed kept next to them, in the
// file the entry names (Entry.keyFile).

import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { cli } from './cli.ts';
import type { Address, Credential } from './ctx.ts';
import type { Entry } from './entry.ts';
import { fromHex, toHex } from './hex.ts';

/** Testnets share network id 0 in an address; the magic (Network.magic) is not in it. */
const TESTNET_ID = 0;

/** The keys directory: `PQ_DEMO_KEYS` if set, else ~/.config/improve-blue/preview-demo (the name is older than the runs on preprod; the keys serve both networks). Tests and trial runs point it at a throwaway directory. */
export function keysDir(): string {
  return process.env.PQ_DEMO_KEYS ?? join(homedir(), '.config/improve-blue/preview-demo');
}

export function operator(): { address: string; keyHash: Uint8Array; skeyFile: string; vkeyFile: string } {
  const dir = keysDir();
  const address = readFileSync(join(dir, 'operator.addr'), 'utf8').trim();
  if (!address.startsWith('addr_test')) throw new Error(`operator.addr in ${dir} is not a testnet address (addr_test…)`);
  const vkeyFile = join(dir, 'operator.vkey');
  const keyHash = fromHex(cli(['conway', 'address', 'key-hash', '--payment-verification-key-file', vkeyFile]).trim());
  const payment = addressFromBech32(address).payment;
  if (payment.kind !== 'key' || toHex(payment.hash) !== toHex(keyHash)) throw new Error(`operator.addr in ${dir} is not the address of operator.vkey`);
  return { address, keyHash, skeyFile: join(dir, 'operator.skey'), vkeyFile };
}

/**
 * The seed of the entry's post-quantum key: the hex in <keysDir>/<file>
 * (default: the entry's keyFile), created with `bytes` random bytes
 * (mode 0600) on first use. A seed of another length throws.
 */
export function pqSeed(entry: Entry, opts: { file?: string; bytes?: number } = {}): Uint8Array {
  const bytes = opts.bytes ?? 32;
  const seedFile = join(keysDir(), opts.file ?? entry.keyFile);
  if (!existsSync(seedFile)) writeFileSync(seedFile, toHex(randomBytes(bytes)) + '\n', { mode: 0o600, flag: 'wx' });
  const seed = fromHex(readFileSync(seedFile, 'utf8').trim());
  if (seed.length !== bytes) throw new Error(`${seedFile} holds a seed of ${seed.length} bytes, expected ${bytes}`);
  return seed;
}

/** A testnet address with a script payment credential and, optionally, a script stake credential. */
export function scriptAddress(payment: Uint8Array, stake?: Uint8Array): string {
  return addressToBech32({ payment: { kind: 'script', hash: payment }, stake: stake && { kind: 'script', hash: stake } });
}

/** The testnet reward address (stake_test…) of a script's stake credential. */
export function rewardAddress(scriptHash: Uint8Array): string {
  return bech32Encode('stake_test', Uint8Array.of(0xf0 | TESTNET_ID, ...hash28(scriptHash)));
}

// Shelley address headers: type in the high nibble, network id in the low one.
// 0 key/key, 1 script/key, 2 key/script, 3 script/script, 6 key, 7 script.
export function addressToBech32(a: Address): string {
  const p = a.payment.kind === 'script' ? 1 : 0;
  const type = a.stake === undefined ? 6 + p : p + (a.stake.kind === 'script' ? 2 : 0);
  const stake = a.stake === undefined ? [] : [...hash28(a.stake.hash)];
  return bech32Encode('addr_test', Uint8Array.of((type << 4) | TESTNET_ID, ...hash28(a.payment.hash), ...stake));
}

/** Decodes a testnet base or enterprise address; anything else (mainnet, pointer, Byron) throws. */
export function addressFromBech32(s: string): Address {
  const { hrp, bytes } = bech32Decode(s);
  if (hrp !== 'addr_test' || (bytes[0] & 0x0f) !== TESTNET_ID) throw new Error(`${s} is not a testnet address`);
  const type = bytes[0] >> 4;
  const cred = (script: boolean, at: number): Credential => ({ kind: script ? 'script' : 'key', hash: bytes.slice(at, at + 28) });
  if ((type === 6 || type === 7) && bytes.length === 29) return { payment: cred(type === 7, 1) };
  if (type <= 3 && bytes.length === 57) return { payment: cred((type & 1) === 1, 1), stake: cred((type & 2) === 2, 29) };
  throw new Error(`${s} is not a base or enterprise address`);
}

function hash28(h: Uint8Array): Uint8Array {
  if (h.length !== 28) throw new Error(`credential hash of ${h.length} bytes, expected 28`);
  return h;
}

// Bech32 (BIP 173), without the 90-character limit, as Cardano uses it.
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';

function polymod(values: number[]): number {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  return chk >>> 0;
}

function hrpExpand(hrp: string): number[] {
  const codes = [...hrp].map((c) => c.charCodeAt(0));
  return [...codes.map((c) => c >> 5), 0, ...codes.map((c) => c & 31)];
}

function convertBits(data: Iterable<number>, from: number, to: number, pad: boolean): number[] {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  for (const v of data) {
    acc = (acc << from) | v;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & ((1 << to) - 1));
    }
    acc &= (1 << bits) - 1;
  }
  if (pad && bits > 0) out.push((acc << (to - bits)) & ((1 << to) - 1));
  else if (!pad && (bits >= from || acc !== 0)) throw new Error('bech32 data has leftover bits');
  return out;
}

function bech32Encode(hrp: string, bytes: Uint8Array): string {
  const data = convertBits(bytes, 8, 5, true);
  const mod = polymod([...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = [0, 1, 2, 3, 4, 5].map((i) => (mod >>> (5 * (5 - i))) & 31);
  return `${hrp}1${[...data, ...checksum].map((d) => CHARSET[d]).join('')}`;
}

function bech32Decode(s: string): { hrp: string; bytes: Uint8Array } {
  if (s !== s.toLowerCase()) throw new Error(`${s} is not lowercase bech32`);
  const sep = s.lastIndexOf('1');
  if (sep < 1 || s.length - sep < 7) throw new Error(`${s} is not bech32`);
  const hrp = s.slice(0, sep);
  const data = [...s.slice(sep + 1)].map((c) => {
    const d = CHARSET.indexOf(c);
    if (d < 0) throw new Error(`${s} has a character that is not bech32: ${c}`);
    return d;
  });
  if (polymod([...hrpExpand(hrp), ...data]) !== 1) throw new Error(`${s} fails its bech32 checksum`);
  return { hrp, bytes: Uint8Array.from(convertBits(data.slice(0, -6), 5, 8, false)) };
}
