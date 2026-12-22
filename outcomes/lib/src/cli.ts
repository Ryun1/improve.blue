// Runs cardano-cli, and checks that every tool the demo needs is installed.

import { spawnSync } from 'node:child_process';
import type { Entry } from './entry.ts';
import { judgeBin } from './judge.ts';

/** Runs cardano-cli with args and returns its stdout; a failure throws with its stderr. */
export function cli(args: string[], opts: { input?: string } = {}): string {
  const r = spawnSync('cardano-cli', args, { encoding: 'utf8', input: opts.input, maxBuffer: 1 << 26 });
  if (r.error) throw new Error(`cardano-cli could not be run: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`cardano-cli ${args.slice(0, 3).join(' ')} exited ${r.status}: ${r.stderr.trim()}`);
  return r.stdout;
}

/** The first line a tool prints for `--version`, or null if it cannot be run. */
function versionOf(cmd: string): string | null {
  const r = spawnSync(cmd, ['--version'], { encoding: 'utf8' });
  if (r.error || r.status !== 0) return null;
  return r.stdout.split('\n')[0];
}

/** Throws naming each missing tool and how to get it: cardano-cli 11.x, aiken and the judge binaries. */
export function requireTools(entry: Entry): void {
  const missing: string[] = [];
  const cardano = versionOf('cardano-cli');
  if (cardano === null) missing.push('cardano-cli is not on PATH: install cardano-cli 11.0.0.0');
  else if (!/^cardano-cli 11\./.test(cardano)) missing.push(`cardano-cli is "${cardano}", expected 11.x: install cardano-cli 11.0.0.0`);
  if (versionOf('aiken') === null) missing.push('aiken is not on PATH: install aiken 1.1.21');
  for (const name of ['uplc-judge', 'wrapper-cases'] as const) {
    try {
      judgeBin(entry, name);
    } catch (e) {
      missing.push((e as Error).message);
    }
  }
  if (missing.length > 0) throw new Error(`missing tools:\n- ${missing.join('\n- ')}`);
}
