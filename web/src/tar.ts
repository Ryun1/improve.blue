// A deterministic ustar writer: the same entries and mtime give the same bytes for the same input and Node build, in any order.
import { gzipSync } from "node:zlib";

export type TarEntry = { path: string; data: Uint8Array; mode: 0o644 | 0o755 };

const enc = new TextEncoder();

/** Splits a path into the ustar `prefix` and `name` fields (the name at most 100 bytes, the prefix at most 155). */
function split(path: string): { prefix: string; name: string } {
  if (path === "" || /[^\x20-\x7e]/.test(path)) throw new Error(`tar: ${path}: not printable ASCII`);
  if (path.length > 255) throw new Error(`tar: ${path}: longer than 255 bytes`);
  const parts = path.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) throw new Error(`tar: ${path}: empty, "." or ".." segment`);
  if (path.length <= 100) return { prefix: "", name: path };
  // The last "/" that leaves the name within 100 bytes and the prefix within 155.
  for (let i = path.length - 1; i > 0; i--) {
    if (path[i] === "/" && path.length - i - 1 <= 100 && i <= 155) return { prefix: path.slice(0, i), name: path.slice(i + 1) };
  }
  throw new Error(`tar: ${path}: will not split into a 155-byte prefix and a 100-byte name`);
}

function put(block: Uint8Array, off: number, s: string): void {
  block.set(enc.encode(s), off);
}

function octal(n: number, width: number): string {
  return n.toString(8).padStart(width - 1, "0") + "\0";
}

function header(prefix: string, name: string, size: number, mode: number, mtime: number): Uint8Array {
  const h = new Uint8Array(512);
  put(h, 0, name);
  put(h, 100, octal(mode, 8));
  put(h, 108, octal(0, 8));
  put(h, 116, octal(0, 8));
  put(h, 124, octal(size, 12));
  put(h, 136, octal(mtime, 12));
  put(h, 148, "        ");
  put(h, 156, "0");
  put(h, 257, "ustar\0");
  put(h, 263, "00");
  put(h, 345, prefix);
  let sum = 0;
  for (const b of h) sum += b;
  put(h, 148, sum.toString(8).padStart(6, "0") + "\0 ");
  return h;
}

/** Packs regular files (sorted by path; directories are implied) into a gzipped ustar archive, every entry stamped `mtime` (seconds). */
export function tarGz(entries: TarEntry[], mtime: number): Uint8Array {
  const sorted = [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const chunks: Uint8Array[] = [];
  let prev: string | undefined;
  for (const e of sorted) {
    const { prefix, name } = split(e.path);
    if (e.path === prev) throw new Error(`tar: ${e.path}: duplicate`);
    prev = e.path;
    chunks.push(header(prefix, name, e.data.length, e.mode, mtime), e.data);
    const pad = (512 - (e.data.length % 512)) % 512;
    if (pad) chunks.push(new Uint8Array(pad));
  }
  chunks.push(new Uint8Array(1024));
  const gz = new Uint8Array(gzipSync(Buffer.concat(chunks), { level: 9 }));
  gz.fill(0, 4, 8); // MTIME
  gz[9] = 255; // OS: unknown
  return gz;
}
