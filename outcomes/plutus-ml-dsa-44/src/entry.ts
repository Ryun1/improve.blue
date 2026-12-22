// This entry, as outcomes/lib sees it: its programs and tests pass it to the
// library.

import { join, resolve } from 'node:path';
import type { Entry } from '../../lib/src/entry.ts';

const root = resolve(import.meta.dirname, '..');

export const ENTRY: Entry = {
  slug: 'plutus-ml-dsa-44',
  root,
  challenge: 'challenges/plutus-ml-dsa-44',
  verifierHex: join(root, 'verifier/program.flat.hex'),
  // sha256 of the record's hex digits (verifier/PROVENANCE.md).
  verifierSha256: 'af024d52a1196cbf19ce8f2b0d2b58617aef2b447679e3e463db166384d6a616',
  keyFile: 'mldsa.seed',
  keyField: 'mldsa',
  scheme: 'ML-DSA',
};
