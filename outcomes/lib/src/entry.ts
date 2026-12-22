// What an entry is. An entry is one directory under outcomes/ that puts one
// challenge's record to use; its src/entry.ts says where its files are and
// what its post-quantum key is called, and every function here that needs a
// path or a name of the entry takes that description.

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

let fallback: Entry | undefined;

/**
 * The entry that parseResults, renderResultsFile and buildMint take when
 * they are called without one: plutus-slh-dsa's report and its test still
 * do. Nothing else reads it.
 */
export function useDefaultEntry(e: Entry): Entry {
  fallback = e;
  return e;
}
export function defaultEntry(): Entry {
  if (fallback === undefined) throw new Error('no entry was given');
  return fallback;
}

/** A path inside the entry's challenge directory. */
export function challengePath(entry: Entry, ...parts: string[]): string {
  return join(REPO_ROOT, entry.challenge, ...parts);
}
