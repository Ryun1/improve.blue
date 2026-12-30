// A throwaway operator key for tests, made with cardano-cli in a temporary
// directory. Tests never touch the real keys directory.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cli } from '../src/cli.ts';

/** Writes operator.skey, operator.vkey and operator.addr (of the test networks) into dir and returns dir. */
export function throwawayKeys(dir: string): string {
  const vkey = join(dir, 'operator.vkey');
  cli(['conway', 'address', 'key-gen', '--verification-key-file', vkey, '--signing-key-file', join(dir, 'operator.skey')]);
  const address = cli(['conway', 'address', 'build', '--payment-verification-key-file', vkey, '--testnet-magic', '2']).trim();
  writeFileSync(join(dir, 'operator.addr'), address);
  return dir;
}
