// Plutus Data and its CBOR encoding, byte-identical to the `serialiseData`
// builtin: definite-length heads of minimal size; non-empty lists and
// constructor fields as indefinite-length arrays; byte strings longer than
// 64 bytes as indefinite-length strings of 64-byte chunks; integers outside
// 64 bits as bignums (tags 2 and 3); constructor tags 0-6 as CBOR tags
// 121-127, 7-127 as 1280-1400, others as tag 102 [tag, fields].

export type Data =
  | { constr: number; fields: Data[] }
  | { map: [Data, Data][] }
  | { list: Data[] }
  | { int: bigint }
  | { bytes: Uint8Array };

export const C = (tag: number, ...fields: Data[]): Data => ({ constr: tag, fields });
export const B = (b: Uint8Array): Data => ({ bytes: b });
export const I = (n: bigint | number): Data => ({ int: BigInt(n) });
export const L = (...xs: Data[]): Data => ({ list: xs });
export const M = (...entries: [Data, Data][]): Data => ({ map: entries });

const TWO_64 = 1n << 64n;

class Writer {
  private chunks: number[] = [];
  byte(b: number): void {
    this.chunks.push(b);
  }
  bytes(b: Uint8Array): void {
    for (const x of b) this.chunks.push(x);
  }
  head(major: number, n: bigint): void {
    const m = major << 5;
    if (n < 24n) this.byte(m | Number(n));
    else if (n < 0x100n) this.bytes(Uint8Array.of(m | 24, Number(n)));
    else if (n < 0x10000n) this.bytes(Uint8Array.of(m | 25, ...beBytes(n, 2)));
    else if (n < 0x100000000n) this.bytes(Uint8Array.of(m | 26, ...beBytes(n, 4)));
    else this.bytes(Uint8Array.of(m | 27, ...beBytes(n, 8)));
  }
  result(): Uint8Array {
    return Uint8Array.from(this.chunks);
  }
}

function beBytes(n: bigint, len: number): Uint8Array {
  const out = new Uint8Array(len);
  for (let i = len - 1; i >= 0; i--) {
    out[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return out;
}

/** Big-endian bytes of a non-negative integer, minimal (empty for 0). */
function magnitude(n: bigint): Uint8Array {
  const out: number[] = [];
  for (; n > 0n; n >>= 8n) out.unshift(Number(n & 0xffn));
  return Uint8Array.from(out);
}

function writeBytes(w: Writer, b: Uint8Array): void {
  if (b.length <= 64) {
    w.head(2, BigInt(b.length));
    w.bytes(b);
    return;
  }
  w.byte(0x5f);
  for (let i = 0; i < b.length; i += 64) writeBytes(w, b.subarray(i, i + 64));
  w.byte(0xff);
}

function writeInt(w: Writer, n: bigint): void {
  if (n >= 0n && n < TWO_64) w.head(0, n);
  else if (n < 0n && n >= -TWO_64) w.head(1, -1n - n);
  else if (n >= 0n) {
    w.head(6, 2n);
    writeBytes(w, magnitude(n));
  } else {
    w.head(6, 3n);
    writeBytes(w, magnitude(-1n - n));
  }
}

function writeList(w: Writer, xs: Data[]): void {
  if (xs.length === 0) {
    w.byte(0x80);
    return;
  }
  w.byte(0x9f);
  for (const x of xs) write(w, x);
  w.byte(0xff);
}

function write(w: Writer, d: Data): void {
  if ('constr' in d) {
    const t = d.constr;
    if (!Number.isInteger(t) || t < 0) throw new Error(`constructor tag ${t} is not a non-negative integer`);
    if (t <= 6) w.head(6, BigInt(121 + t));
    else if (t <= 127) w.head(6, BigInt(1280 + t - 7));
    else {
      w.head(6, 102n);
      w.head(4, 2n);
      writeInt(w, BigInt(t));
    }
    writeList(w, d.fields);
  } else if ('map' in d) {
    w.head(5, BigInt(d.map.length));
    for (const [k, v] of d.map) {
      write(w, k);
      write(w, v);
    }
  } else if ('list' in d) writeList(w, d.list);
  else if ('int' in d) writeInt(w, d.int);
  else writeBytes(w, d.bytes);
}

export function serialiseData(d: Data): Uint8Array {
  const w = new Writer();
  write(w, d);
  return w.result();
}

class Reader {
  pos = 0;
  readonly buf: Uint8Array;
  constructor(buf: Uint8Array) {
    this.buf = buf;
  }
  peek(): number {
    if (this.pos >= this.buf.length) throw new Error('CBOR ends early');
    return this.buf[this.pos];
  }
  byte(): number {
    const b = this.peek();
    this.pos++;
    return b;
  }
  take(n: number): Uint8Array {
    if (this.pos + n > this.buf.length) throw new Error('CBOR ends early');
    const out = this.buf.slice(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  /** A head: its major type and argument, or null for indefinite length. */
  head(): { major: number; arg: bigint | null } {
    const b = this.byte();
    const major = b >> 5;
    const info = b & 0x1f;
    if (info < 24) return { major, arg: BigInt(info) };
    if (info <= 27) {
      let n = 0n;
      for (const x of this.take(1 << (info - 24))) n = (n << 8n) | BigInt(x);
      return { major, arg: n };
    }
    if (info === 31) return { major, arg: null };
    throw new Error(`CBOR head 0x${b.toString(16)} is not used by Plutus Data`);
  }
  atBreak(): boolean {
    if (this.peek() !== 0xff) return false;
    this.pos++;
    return true;
  }
}

function readBytesBody(r: Reader, arg: bigint | null): Uint8Array {
  if (arg !== null) return r.take(Number(arg));
  const parts: Uint8Array[] = [];
  while (!r.atBreak()) {
    const h = r.head();
    if (h.major !== 2 || h.arg === null) throw new Error('indefinite byte string holds something other than a definite chunk');
    parts.push(r.take(Number(h.arg)));
  }
  return Uint8Array.from(parts.flatMap((p) => [...p]));
}

function readArray(r: Reader, arg: bigint | null): Data[] {
  const out: Data[] = [];
  if (arg === null) while (!r.atBreak()) out.push(read(r));
  else for (let i = 0n; i < arg; i++) out.push(read(r));
  return out;
}

function readListHead(r: Reader): Data[] {
  const h = r.head();
  if (h.major !== 4) throw new Error(`expected a CBOR array, got major type ${h.major}`);
  return readArray(r, h.arg);
}

function fromMagnitude(b: Uint8Array): bigint {
  let n = 0n;
  for (const x of b) n = (n << 8n) | BigInt(x);
  return n;
}

function read(r: Reader): Data {
  const { major, arg } = r.head();
  switch (major) {
    case 0:
      return { int: arg! };
    case 1:
      return { int: -1n - arg! };
    case 2:
      return { bytes: readBytesBody(r, arg) };
    case 4:
      return { list: readArray(r, arg) };
    case 5: {
      const entries: [Data, Data][] = [];
      if (arg === null) while (!r.atBreak()) entries.push([read(r), read(r)]);
      else for (let i = 0n; i < arg; i++) entries.push([read(r), read(r)]);
      return { map: entries };
    }
    case 6: {
      const tag = arg!;
      if (tag === 2n || tag === 3n) {
        const h = r.head();
        if (h.major !== 2) throw new Error('bignum tag without a byte string');
        const n = fromMagnitude(readBytesBody(r, h.arg));
        return { int: tag === 2n ? n : -1n - n };
      }
      if (tag >= 121n && tag <= 127n) return { constr: Number(tag - 121n), fields: readListHead(r) };
      if (tag >= 1280n && tag <= 1400n) return { constr: Number(tag - 1280n + 7n), fields: readListHead(r) };
      if (tag === 102n) {
        const pair = readListHead(r);
        if (pair.length !== 2 || !('int' in pair[0]) || !('list' in pair[1])) throw new Error('tag 102 is not [tag, fields]');
        return { constr: Number(pair[0].int), fields: pair[1].list };
      }
      throw new Error(`CBOR tag ${tag} is not Plutus Data`);
    }
    default:
      throw new Error(`CBOR major type ${major} is not Plutus Data`);
  }
}

/** Decodes one Data item; trailing bytes are an error. */
export function decodeData(cbor: Uint8Array): Data {
  const r = new Reader(cbor);
  const d = read(r);
  if (r.pos !== cbor.length) throw new Error(`${cbor.length - r.pos} bytes after the Data item`);
  return d;
}

export function dataEquals(a: Data, b: Data): boolean {
  if ('constr' in a) return 'constr' in b && a.constr === b.constr && listEquals(a.fields, b.fields);
  if ('map' in a)
    return 'map' in b && a.map.length === b.map.length && a.map.every(([k, v], i) => dataEquals(k, b.map[i][0]) && dataEquals(v, b.map[i][1]));
  if ('list' in a) return 'list' in b && listEquals(a.list, b.list);
  if ('int' in a) return 'int' in b && a.int === b.int;
  return 'bytes' in b && a.bytes.length === b.bytes.length && a.bytes.every((x, i) => x === b.bytes[i]);
}

function listEquals(a: Data[], b: Data[]): boolean {
  return a.length === b.length && a.every((x, i) => dataEquals(x, b[i]));
}
