// Rebuilds contracts/build/ and its scripts.json: node contracts/build.ts
import { toHex } from '../src/hex.ts';
import { BUILD_DIR, buildContracts } from '../src/compose.ts';

for (const b of buildContracts(BUILD_DIR)) console.log(`${b.name}: ${b.bytes} bytes, hash ${toHex(b.hash)}`);
