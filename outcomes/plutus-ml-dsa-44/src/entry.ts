// This entry, as outcomes/lib sees it: its programs and tests pass it to the
// library.

import { join, resolve } from 'node:path';
import type { Entry } from '../../lib/src/entry.ts';
import { PREPROD } from '../../lib/src/network.ts';

const root = resolve(import.meta.dirname, '..');

export const ENTRY: Entry = {
  slug: 'plutus-ml-dsa-44',
  root,
  network: PREPROD,
  challenge: 'challenges/plutus-ml-dsa-44',
  verifierHex: join(root, 'verifier/program.flat.hex'),
  // sha256 of the record's hex digits (verifier/PROVENANCE.md).
  verifierSha256: '486802f069b4997fb59f54a355c519c37b44ca5fa61808d3559cec0b0a638322',
  keyFile: 'mldsa.seed',
  keyField: 'mldsa',
  scheme: 'ML-DSA',
};
