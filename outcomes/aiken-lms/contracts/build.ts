// Rebuilds contracts/build/ and its scripts.json: node contracts/build.ts
// The one contract is the vault: the challenge's judge/wrapper/wrapper.uplc
// (a stateful lock) applied to the record verifier.
import { ENTRY } from '../src/entry.ts';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { toHex } from '../../lib/src/hex.ts';
import { applyToVerifier, buildDir, readBuilt, wrapperUplc, writeScriptsJson } from '../../lib/src/compose.ts';

const dir = buildDir(ENTRY);
mkdirSync(dir, { recursive: true });
applyToVerifier(ENTRY, wrapperUplc(ENTRY), join(dir, 'vault.flat.hex'));
const vault = readBuilt(dir, 'vault');
writeScriptsJson(dir, [vault]);
console.log(`${vault.name}: ${vault.bytes} bytes, hash ${toHex(vault.hash)}`);
