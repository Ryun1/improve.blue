// The preview demo: `node demo.ts <step> [--submit]`.
//
// Steps: status, setup, smoke, publish, vault, account, mint, and all (the
// six in that order). Without --submit a step is a dry run: it builds each
// transaction, signs its ML-DSA message, evaluates it locally and through
// Ogmios, prints what it would submit, and stops at the first transaction
// it could not submit. Nothing is signed with the operator's key, submitted
// or recorded; the only file it writes is the ML-DSA seed, on first use.
// With --submit, each transaction is signed with the operator's key,
// recorded as pending in results/preview.json, submitted and awaited.

import { requireTools } from './src/cli.ts';
import { buildMint, builtScripts } from './src/compose.ts';
import { REPO_ROOT, VERIFIER_HEX, evalCases, wrapperCases } from './src/judge.ts';
import * as koios from './src/koios.ts';
import type { JudgeVault } from './src/results.ts';
import { buildUnsigned, minLovelace, signWithOperator } from './src/tx.ts';
import { localUnits, settle } from './src/settle.ts';
import { Stop, type Env } from './src/steps/common.ts';
import { account } from './src/steps/account.ts';
import { mint } from './src/steps/mint.ts';
import { publish } from './src/steps/publish.ts';
import { setup } from './src/steps/setup.ts';
import { smoke } from './src/steps/smoke.ts';
import { status } from './src/steps/status.ts';
import { vault } from './src/steps/vault.ts';
import { mldsaKey, operator } from './src/wallet.ts';
import { join } from 'node:path';

const STEPS: Record<string, (env: Env) => Promise<void>> = { setup, smoke, publish, vault, account, mint };
const USAGE = `usage: node demo.ts <status|${Object.keys(STEPS).join('|')}|all> [--submit]`;

function judgeVault(): JudgeVault {
  const wrapper = join(REPO_ROOT, 'challenges/plutus-ml-dsa-44/judge/wrapper/wrapper.flat.hex');
  const cases = evalCases(VERIFIER_HEX, wrapperCases(1), { wrapperHexFile: wrapper });
  return {
    from: 'uplc-judge eval of the record in judge/wrapper/wrapper.flat.hex on wrapper-cases 1',
    cases: cases.map((c) => ({ id: c.id, outcome: c.outcome, units: c.units, feeLovelace: String((c.raw as { fee_lovelace: number }).fee_lovelace) })),
  };
}

function dryRunRefusal(what: string): never {
  throw new Error(`dry run: refusing to ${what}; pass --submit to do it`);
}

async function main(argv: string[]): Promise<number> {
  const submitting = argv.includes('--submit');
  const unknown = argv.filter((a) => a.startsWith('--') && a !== '--submit');
  const [name, ...rest] = argv.filter((a) => !a.startsWith('--'));
  if (name === undefined || rest.length > 0 || unknown.length > 0 || !(name === 'status' || name === 'all' || name in STEPS)) {
    console.error(USAGE);
    return 2;
  }
  requireTools();
  const env: Env = {
    submit: submitting,
    chain: {
      tip: koios.tip,
      utxosAt: koios.utxosAt,
      isRegistered: koios.isRegistered,
      txOnChain: koios.txOnChain,
      awaitTx: (hash) => koios.awaitTx(hash),
      evaluate: koios.evaluate,
      submit: submitting ? koios.submit : () => dryRunRefusal('submit'),
      awaitSpent: async (address, refs) => {
        for (let i = 0; i < 60; i++) {
          const listed = new Set((await koios.utxosAt(address)).map((u) => `${Buffer.from(u.ref.txId).toString('hex')}#${u.ref.index}`));
          if (!refs.some((r) => listed.has(r))) return;
          await new Promise((r) => setTimeout(r, 5000));
        }
        throw new Error(`Koios still lists ${refs.join(', ')} at ${address} as unspent after 5 minutes`);
      },
    },
    signWithOperator: submitting ? signWithOperator : () => dryRunRefusal('sign with the operator key'),
    settle: (draft) => settle(draft),
    build: buildUnsigned,
    localUnits,
    minLovelace,
    operator: operator().address,
    mldsa: mldsaKey(),
    scripts: builtScripts(),
    mintFor: buildMint,
    judgeVault,
    log: (line) => console.log(line),
  };
  try {
    if (name === 'status') await status(env);
    else for (const step of name === 'all' ? Object.keys(STEPS) : [name]) await STEPS[step](env);
    return 0;
  } catch (e) {
    if (e instanceof Stop) {
      console.log(e.message);
      return e.exitCode;
    }
    throw e;
  }
}

process.exitCode = await main(process.argv.slice(2));
