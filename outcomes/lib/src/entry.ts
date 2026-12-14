// The entry this process works for. An entry is one directory under
// outcomes/ that puts one challenge's record to use; it says once, at start,
// where its files are and what its post-quantum key is called, and every
// module here reads that description when it needs a path. Nothing here is
// read at import time, so an entry registers before it calls anything.

import { join, resolve } from 'node:path';

/** The repository's root directory. */
export const REPO_ROOT: string = resolve(import.meta.dirname, '../../..');
/** outcomes/lib: the library's own directory (its UPLC sources are in contracts/). */
export const LIB_ROOT: string = resolve(import.meta.dirname, '..');

export type Entry = {
  /** The entry's directory name under outcomes/, e.g. "plutus-ml-dsa-44". */
  slug: string;
  /** The entry's directory, absolute. Its results/, contracts/build/ and README.md are found from here. */
  root: string;
  /** The challenge's directory relative to the repository root, e.g. "challenges/plutus-ml-dsa-44": its judge binaries and wrapper are used. */
  challenge: string;
  /** The record verifier's flat hex file, absolute (normally <root>/verifier/program.flat.hex). */
  verifierHex: string;
  /** sha256 of the verifier's hex digits, lowercase, whitespace removed: a different verifier is refused when contracts are built. */
  verifierSha256: string;
  /** The seed file of the post-quantum key in the keys directory, e.g. "mldsa.seed". */
  keyFile: string;
  /** The field of the results file's header that holds that key's public half, e.g. "mldsa". */
  keyField: string;
  /** The key's scheme as the messages name it, e.g. "ML-DSA". */
  scheme: string;
};

let current: Entry | undefined;

/** Registers the entry for this process and returns it. Registering the same slug again is allowed; another slug throws. */
export function useEntry(e: Entry): Entry {
  if (current !== undefined && current.slug !== e.slug) throw new Error(`entry ${e.slug} registered, but ${current.slug} already is`);
  current = e;
  return e;
}

/** The registered entry; throws if none is. */
export function entry(): Entry {
  if (current === undefined) throw new Error('no entry registered: import the entry\'s src/entry.ts (which calls useEntry) first');
  return current;
}

/** A path inside the entry's challenge directory. */
export function challengePath(...parts: string[]): string {
  return join(REPO_ROOT, entry().challenge, ...parts);
}
