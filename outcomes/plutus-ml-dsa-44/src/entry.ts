// This entry, as outcomes/lib sees it. Every program and test of the entry
// imports this module before it calls the library.

import { join, resolve } from 'node:path';
import { useEntry } from '../../lib/src/entry.ts';

const root = resolve(import.meta.dirname, '..');

export const ENTRY = useEntry({
  slug: 'plutus-ml-dsa-44',
  root,
  challenge: 'challenges/plutus-ml-dsa-44',
  verifierHex: join(root, 'verifier/program.flat.hex'),
  // sha256 of the record's hex digits (verifier/PROVENANCE.md).
  verifierSha256: 'af024d52a1196cbf19ce8f2b0d2b58617aef2b447679e3e463db166384d6a616',
  keyFile: 'mldsa.seed',
  keyField: 'mldsa',
  scheme: 'ML-DSA',
});
