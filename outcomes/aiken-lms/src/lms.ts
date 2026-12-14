// LMS (RFC 8554) with SHA-256, as the record verifier checks it: HSS with
// L = 1, LMS_SHA256_M32_H10 (1,024 leaves) and LMOTS_SHA256_N32_W4. The key
// is 60 bytes and a signature 2,512 bytes.
//
// Private keys are derived as in RFC 8554 Appendix A: from a 32-byte SEED
// and the 16-byte identifier I, x_q[i] = H(I || u32str(q) || u16str(i) ||
// u8str(0xff) || SEED). The randomizer C of the signature at leaf q is
// derived the same way, with i = 0xfffd (outside 0..p-1):
// C = H(I || u32str(q) || u16str(0xfffd) || u8str(0xff) || SEED), so a
// signature is a function of the seed, the leaf and the message alone.
//
// This module is pure: it knows nothing of which leaves have been used.
// signAt must never be called twice at one leaf with two messages; the
// stateful signer (signer.ts) is what guarantees that.
//
// verifyHss is a general HSS verifier for SHA-256 with n = m = 32 (any L,
// H5 to H25, W1 to W8), used to check this code against RFC 8554
// Appendix F; verify is the contract the record implements.

import { createHash } from 'node:crypto';

export const PK_BYTES = 60;
export const SIG_BYTES = 2512;
export const LEAVES = 1024;
export const LMS_SHA256_M32_H10 = 6;
export const LMOTS_SHA256_N32_W4 = 3;

const N = 32;
const D_PBLC = 0x8080;
const D_MESG = 0x8181;
const D_LEAF = 0x8282;
const D_INTR = 0x8383;
/** The i of the randomizer C in the Appendix A derivation; no chain has it. */
const C_INDEX = 0xfffd;

/** LMS typecode -> tree height (SHA-256, m = 32), RFC 8554 table 2. */
const LMS_HEIGHT: Record<number, number> = { 5: 5, 6: 10, 7: 15, 8: 20, 9: 25 };
/** LM-OTS typecode -> w and p (SHA-256, n = 32), RFC 8554 table 1. */
const OTS_PARAMS: Record<number, { w: number; p: number; ls: number }> = {
  1: { w: 1, p: 265, ls: 7 },
  2: { w: 2, p: 133, ls: 6 },
  3: { w: 4, p: 67, ls: 4 },
  4: { w: 8, p: 34, ls: 0 },
};

const H = 10;
const W4 = OTS_PARAMS[LMOTS_SHA256_N32_W4];

function sha256(...parts: Uint8Array[]): Uint8Array {
  const h = createHash('sha256');
  for (const p of parts) h.update(p);
  return new Uint8Array(h.digest());
}

export const u32 = (x: number): Uint8Array => Uint8Array.of(x >>> 24, (x >>> 16) & 0xff, (x >>> 8) & 0xff, x & 0xff);
const u16 = (x: number): Uint8Array => Uint8Array.of(x >>> 8, x & 0xff);
const u8 = (x: number): Uint8Array => Uint8Array.of(x);
const readU32 = (b: Uint8Array, at: number): number => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const equal = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** coef(S, i, w): the i-th w-bit digit of S, most significant first (RFC 8554 §3.1.3). */
function coef(s: Uint8Array, i: number, w: number): number {
  return ((1 << w) - 1) & (s[Math.floor((i * w) / 8)] >> (8 - (w * (i % (8 / w)) + w)));
}

/** The digits a chain is advanced by: Q's digits, then its checksum's (RFC 8554 §4.4). */
function digits(q: Uint8Array, w: number, p: number, ls: number): number[] {
  let sum = 0;
  for (let i = 0; i < (N * 8) / w; i++) sum += (1 << w) - 1 - coef(q, i, w);
  const withSum = concat(q, u16((sum << ls) & 0xffff));
  return Array.from({ length: p }, (_, i) => coef(withSum, i, w));
}

/** Advances a chain value from step `from` to step `to` (exclusive). */
function chain(I: Uint8Array, q: Uint8Array, i: number, value: Uint8Array, from: number, to: number): Uint8Array {
  let tmp = value;
  const ii = u16(i);
  for (let j = from; j < to; j++) tmp = sha256(I, q, ii, u8(j), tmp);
  return tmp;
}

/** A private LMS key (one tree): its SEED and identifier I, and the tree's nodes T[1..2^11 - 1]. */
export type LmsKey = { seed: Uint8Array; I: Uint8Array; nodes: Uint8Array[]; pk: Uint8Array };

/** x_q[i], Appendix A. */
function privateChain(key: { seed: Uint8Array; I: Uint8Array }, q: number, i: number): Uint8Array {
  return sha256(key.I, u32(q), u16(i), u8(0xff), key.seed);
}

/** The leaf's one-time public key K. */
function otsPublic(key: { seed: Uint8Array; I: Uint8Array }, q: number): Uint8Array {
  const qq = u32(q);
  const ys: Uint8Array[] = [];
  for (let i = 0; i < W4.p; i++) ys.push(chain(key.I, qq, i, privateChain(key, q, i), 0, (1 << W4.w) - 1));
  return sha256(key.I, qq, u16(D_PBLC), ...ys);
}

/**
 * The key of `LMS_SHA256_M32_H10` / `LMOTS_SHA256_N32_W4` for this SEED and
 * I: every node of its tree (about 1.1 million SHA-256 calls), and the
 * 60-byte HSS (L = 1) public key.
 */
export function keyFrom(seed: Uint8Array, I: Uint8Array): LmsKey {
  if (seed.length !== 32) throw new Error(`LMS SEED of ${seed.length} bytes, expected 32`);
  if (I.length !== 16) throw new Error(`LMS identifier I of ${I.length} bytes, expected 16`);
  const nodes: Uint8Array[] = new Array(2 << H);
  for (let q = 0; q < LEAVES; q++) {
    const r = LEAVES + q;
    nodes[r] = sha256(I, u32(r), u16(D_LEAF), otsPublic({ seed, I }, q));
  }
  for (let r = LEAVES - 1; r >= 1; r--) nodes[r] = sha256(I, u32(r), u16(D_INTR), nodes[2 * r], nodes[2 * r + 1]);
  const pk = concat(u32(1), u32(LMS_SHA256_M32_H10), u32(LMOTS_SHA256_N32_W4), I, nodes[1]);
  return { seed, I, nodes, pk };
}

/** The identifier I of the demo's key from a 32-byte seed: the first 16 bytes of SHA-256("aiken-lms I" || seed). Public. */
export function identifier(seed: Uint8Array): Uint8Array {
  if (seed.length !== 32) throw new Error(`LMS seed of ${seed.length} bytes, expected 32`);
  return sha256(new TextEncoder().encode('aiken-lms I'), seed).slice(0, 16);
}

/** The demo's key from a 32-byte seed: SEED is the seed, I is identifier(seed). */
export function keygen(seed: Uint8Array): LmsKey {
  return keyFrom(seed, identifier(seed));
}

/** The randomizer C of the signature at leaf q (see the file comment). */
export function randomizer(key: { seed: Uint8Array; I: Uint8Array }, q: number): Uint8Array {
  return sha256(key.I, u32(q), u16(C_INDEX), u8(0xff), key.seed);
}

/**
 * The LMS signature (without HSS's Nspk) of msg at leaf q, with randomizer
 * C (default: the derived one). Pure and deterministic. Never call it at
 * one leaf with two messages: use the signer.
 */
export function lmsSignAt(key: LmsKey, q: number, msg: Uint8Array, C: Uint8Array = randomizer(key, q)): Uint8Array {
  if (!Number.isInteger(q) || q < 0 || q >= LEAVES) throw new Error(`leaf ${q} is outside 0..${LEAVES - 1}`);
  const qq = u32(q);
  const Q = sha256(key.I, qq, u16(D_MESG), C, msg);
  const a = digits(Q, W4.w, W4.p, W4.ls);
  const ys = a.map((ai, i) => chain(key.I, qq, i, privateChain(key, q, i), 0, ai));
  const path: Uint8Array[] = [];
  for (let node = LEAVES + q, i = 0; i < H; i++, node >>= 1) path.push(key.nodes[node ^ 1]);
  return concat(qq, u32(LMOTS_SHA256_N32_W4), C, ...ys, u32(LMS_SHA256_M32_H10), ...path);
}

/** The HSS (L = 1) signature of msg at leaf q: u32str(Nspk = 0) || the LMS signature. 2,512 bytes. */
export function signAt(key: LmsKey, q: number, msg: Uint8Array): Uint8Array {
  return concat(u32(0), lmsSignAt(key, q, msg));
}

/**
 * RFC 8554 §5.4.2 (Algorithm 6a), for SHA-256 with n = m = 32: the leaf
 * index q if `sig` is a valid LMS signature of msg under the LMS public key
 * `pub` (type, OTS type, I, T[1]), else -1. `sig` must be exactly the
 * signature, with nothing after it.
 */
export function lmsVerify(pub: Uint8Array, msg: Uint8Array, sig: Uint8Array): number {
  if (pub.length !== 8 + 16 + N) return -1;
  const pubType = readU32(pub, 0);
  const pubOts = readU32(pub, 4);
  const h = LMS_HEIGHT[pubType];
  const ots = OTS_PARAMS[pubOts];
  if (h === undefined || ots === undefined) return -1;
  const I = pub.slice(8, 24);
  const T1 = pub.slice(24, 56);
  if (sig.length < 8) return -1;
  const q = readU32(sig, 0);
  if (readU32(sig, 4) !== pubOts) return -1;
  const otsLen = 4 + N + ots.p * N;
  if (sig.length !== 4 + otsLen + 4 + h * N) return -1;
  if (readU32(sig, 4 + otsLen) !== pubType) return -1;
  if (q >= 1 << h) return -1;
  const C = sig.slice(8, 8 + N);
  const qq = u32(q);
  const Q = sha256(I, qq, u16(D_MESG), C, msg);
  const a = digits(Q, ots.w, ots.p, ots.ls);
  const zs = a.map((ai, i) => chain(I, qq, i, sig.slice(8 + N + i * N, 8 + N + (i + 1) * N), ai, (1 << ots.w) - 1));
  const Kc = sha256(I, qq, u16(D_PBLC), ...zs);
  let node = (1 << h) + q;
  let tmp = sha256(I, u32(node), u16(D_LEAF), Kc);
  const pathAt = 4 + otsLen + 4;
  for (let i = 0; node > 1; i++, node >>= 1) {
    const sibling = sig.slice(pathAt + i * N, pathAt + (i + 1) * N);
    tmp = node & 1 ? sha256(I, u32(node >> 1), u16(D_INTR), sibling, tmp) : sha256(I, u32(node >> 1), u16(D_INTR), tmp, sibling);
  }
  return equal(tmp, T1) ? q : -1;
}

/** The length of the LMS signature at the start of `sig` (from its typecodes), or -1 if they are not known. */
function lmsSigLength(sig: Uint8Array): number {
  if (sig.length < 8) return -1;
  const ots = OTS_PARAMS[readU32(sig, 4)];
  if (ots === undefined) return -1;
  const otsLen = 4 + N + ots.p * N;
  if (sig.length < 4 + otsLen + 4) return -1;
  const h = LMS_HEIGHT[readU32(sig, 4 + otsLen)];
  return h === undefined ? -1 : 4 + otsLen + 4 + h * N;
}

/**
 * RFC 8554 §6.3 (HSS verification), SHA-256 with n = m = 32, any L: the
 * global leaf index (each level's q, shifted by the heights below it) of a
 * valid signature, else -1.
 */
export function verifyHss(pk: Uint8Array, msg: Uint8Array, sig: Uint8Array): number {
  if (pk.length < 4 || sig.length < 4) return -1;
  const L = readU32(pk, 0);
  const nspk = readU32(sig, 0);
  if (L < 1 || L > 8 || nspk + 1 !== L) return -1;
  let pub = pk.slice(4);
  let at = 4;
  let index = 0;
  for (let level = 0; level < nspk; level++) {
    const len = lmsSigLength(sig.slice(at));
    if (len < 0) return -1;
    const lmsSig = sig.slice(at, at + len);
    at += len;
    const next = sig.slice(at, at + 8 + 16 + N);
    at += 8 + 16 + N;
    const q = lmsVerify(pub, next, lmsSig);
    if (q < 0) return -1;
    const nextH = LMS_HEIGHT[readU32(next, 0)];
    if (nextH === undefined) return -1;
    index = (index + q) * 2 ** nextH;
    pub = next;
  }
  const q = lmsVerify(pub, msg, sig.slice(at));
  return q < 0 ? -1 : index + q;
}

/**
 * The record's contract: the leaf index q (0 to 1023) of a valid HSS L = 1,
 * LMS_SHA256_M32_H10, LMOTS_SHA256_N32_W4 signature of msg under pk, and -1
 * for anything else (another length, another parameter set, a wrong byte).
 */
export function verify(pk: Uint8Array, msg: Uint8Array, sig: Uint8Array): number {
  if (pk.length !== PK_BYTES || sig.length !== SIG_BYTES) return -1;
  if (readU32(pk, 0) !== 1 || readU32(pk, 4) !== LMS_SHA256_M32_H10 || readU32(pk, 8) !== LMOTS_SHA256_N32_W4) return -1;
  if (readU32(sig, 0) !== 0) return -1;
  return lmsVerify(pk.slice(4), msg, sig.slice(4));
}

/** The leaf index a signature claims (bytes 4..8), whether or not it is valid. */
export const claimedLeaf = (sig: Uint8Array): number => readU32(sig, 4);
