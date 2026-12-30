// This entry, as outcomes/lib sees it: its programs and tests pass it to the
// library.

import { join, resolve } from 'node:path';
import type { Entry } from '../../lib/src/entry.ts';
import { PREVIEW } from '../../lib/src/network.ts';

const root = resolve(import.meta.dirname, '..');

export const ENTRY: Entry = {
  slug: 'plutus-slh-dsa',
  root,
  network: PREVIEW,
  challenge: 'challenges/plutus-slh-dsa',
  verifierHex: join(root, 'verifier/program.flat.hex'),
  // sha256 of the record's hex digits (verifier/PROVENANCE.md).
  verifierSha256: '56537b6d1c3c88e01305459c2f07801e0b09f4257ea34c60d47799f09f97a27c',
  keyFile: 'slhdsa.seed',
  keyField: 'slhdsa',
  scheme: 'SLH-DSA',
};
