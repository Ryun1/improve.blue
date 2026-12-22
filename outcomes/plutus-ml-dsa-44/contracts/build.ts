// Rebuilds contracts/build/ and its scripts.json: node contracts/build.ts
import { ENTRY } from '../src/entry.ts';
import { toHex } from '../../lib/src/hex.ts';
import { buildContracts, buildDir } from '../../lib/src/compose.ts';

for (const b of buildContracts(ENTRY, buildDir(ENTRY), { alwaysTrue: true })) console.log(`${b.name}: ${b.bytes} bytes, hash ${toHex(b.hash)}`);
