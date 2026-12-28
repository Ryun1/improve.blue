// Rebuilds contracts/build/ and its scripts.json: node contracts/build.ts
// (always-true is not built: this entry has no smoke step).
import { ENTRY } from '../src/entry.ts';
import { toHex } from '../../lib/src/hex.ts';
import { buildContracts, buildDir } from '../../lib/src/compose.ts';

for (const b of buildContracts(ENTRY, buildDir(ENTRY))) console.log(`${b.name}: ${b.bytes} bytes, hash ${toHex(b.hash)}`);
