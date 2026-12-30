// This entry, as outcomes/lib sees it: its programs and tests pass it to the
// library.

import { join, resolve } from 'node:path';
import type { Entry } from '../../lib/src/entry.ts';
import { PREVIEW } from '../../lib/src/network.ts';

const root = resolve(import.meta.dirname, '..');

export const ENTRY: Entry = {
  slug: 'aiken-lms',
  root,
  network: PREVIEW,
  challenge: 'challenges/aiken-lms',
  verifierHex: join(root, 'verifier/program.flat.hex'),
  // sha256 of the record's hex digits (verifier/PROVENANCE.md).
  verifierSha256: 'd810ee2e26d7c196a2246863bdf9029f509101c80d831428f4d19b292615346e',
  keyFile: 'lms.seed',
  keyField: 'lms',
  scheme: 'LMS',
};
