// Builds the demo's contracts from their UPLC text: a wrapper is applied to
// the record verifier by splicing the two terms into one program, and a
// template's #{{NAME}} placeholders are filled with constants. The build
// order is fixed: account-spend holds account-verify's hash.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toHex } from './hex.ts';
import { O_ROOT, REPO_ROOT, VERIFIER_HEX, importUplc } from './judge.ts';
import { built, type Built } from './script.ts';

export const CONTRACTS_DIR: string = join(O_ROOT, 'contracts');
export const BUILD_DIR: string = join(CONTRACTS_DIR, 'build');
const WRAPPER_UPLC = join(REPO_ROOT, 'challenges/plutus-ml-dsa-44/judge/wrapper/wrapper.uplc');

/** sha256 of the record's hex digits (verifier/PROVENANCE.md). */
const RECORD_SHA256 = 'af024d52a1196cbf19ce8f2b0d2b58617aef2b447679e3e463db166384d6a616';

const hexDigits = (file: string): string => readFileSync(file, 'utf8').replace(/\s/g, '').toLowerCase();

/** The term of a `(program 1.1.0 <term>)` text, without `--` comments. */
function programTerm(text: string, what: string): string {
  const uncommented = text.replace(/--[^\n]*/g, '');
  const m = /^\s*\(program\s+1\.1\.0\s+([\s\S]*)\)\s*$/.exec(uncommented);
  if (!m) throw new Error(`${what} is not a (program 1.1.0 …) text`);
  return m[1];
}

/** Runs fn with a fresh temporary directory, removed afterwards. */
function inTempDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'pq-compose-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The verifier's term, decoded by aiken; it must be the record, and must re-encode to the same bytes. */
function verifierTerm(verifierHexFile: string): string {
  const digits = hexDigits(verifierHexFile);
  if (createHash('sha256').update(digits).digest('hex') !== RECORD_SHA256) {
    throw new Error(`${verifierHexFile} is not the record verifier (sha256 of its hex digits differs)`);
  }
  const r = spawnSync('aiken', ['uplc', 'decode', '--hex', verifierHexFile], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.error) throw new Error(`aiken uplc decode: ${r.error.message} (is aiken 1.1.21 on PATH?)`);
  if (r.status !== 0) throw new Error(`aiken uplc decode --hex ${verifierHexFile} exited ${r.status}: ${r.stderr}`);
  return inTempDir((dir) => {
    importUplc(writeText(join(dir, 'verifier.uplc'), r.stdout), join(dir, 'verifier.hex'));
    if (hexDigits(join(dir, 'verifier.hex')) !== digits) throw new Error('the decoded verifier does not re-encode to the record');
    return programTerm(r.stdout, 'the decoded verifier');
  });
}

function writeText(file: string, text: string): string {
  writeFileSync(file, text);
  return file;
}

/** Writes (program 1.1.0 [ <wrapper term> <verifier term> ]) as flat hex. */
export function applyToVerifier(wrapperUplcFile: string, outHexFile: string, verifierHexFile: string = VERIFIER_HEX): void {
  const wrapper = programTerm(readFileSync(wrapperUplcFile, 'utf8'), wrapperUplcFile);
  const verifier = verifierTerm(verifierHexFile);
  inTempDir((dir) => importUplc(writeText(join(dir, 'applied.uplc'), `(program 1.1.0 [ ${wrapper} ${verifier} ])`), outHexFile));
}

/** The template's text with each #{{NAME}} replaced by #<hex>; every placeholder and every constant must be used. */
export function withConstants(uplcTemplateFile: string, consts: Record<string, Uint8Array>): string {
  const text = readFileSync(uplcTemplateFile, 'utf8');
  const used = new Set<string>();
  const out = text.replace(/#\{\{([A-Z_]+)\}\}/g, (_, name: string) => {
    const value = consts[name];
    if (value === undefined) throw new Error(`${uplcTemplateFile}: no constant given for ${name}`);
    used.add(name);
    return `#${toHex(value)}`;
  });
  const unused = Object.keys(consts).filter((n) => !used.has(n));
  if (unused.length > 0) throw new Error(`${uplcTemplateFile}: no placeholder for ${unused.join(', ')}`);
  return out;
}

function importText(text: string, outHexFile: string): void {
  inTempDir((dir) => importUplc(writeText(join(dir, 'program.uplc'), text), outHexFile));
}

const contract = (name: string): string => join(CONTRACTS_DIR, `${name}.uplc`);
const readBuilt = (dir: string, name: string): Built => built(name, hexDigits(join(dir, `${name}.flat.hex`)));

/** Builds vault, account-verify, account-spend and always-true into outDir, with scripts.json. */
export function buildContracts(outDir: string): Built[] {
  mkdirSync(outDir, { recursive: true });
  const out = (name: string): string => join(outDir, `${name}.flat.hex`);
  applyToVerifier(WRAPPER_UPLC, out('vault'));
  applyToVerifier(contract('account-verify'), out('account-verify'));
  const verifyHash = readBuilt(outDir, 'account-verify').hash;
  importText(withConstants(contract('account-spend'), { VERIFY_HASH: verifyHash }), out('account-spend'));
  importText(readFileSync(contract('always-true'), 'utf8'), out('always-true'));
  const all = ['vault', 'account-verify', 'account-spend', 'always-true'].map((n) => readBuilt(outDir, n));
  const listed = all.map((b) => ({ name: b.name, hash: toHex(b.hash), bytes: b.bytes }));
  writeFileSync(join(outDir, 'scripts.json'), JSON.stringify(listed, null, 2) + '\n');
  return all;
}

/** The committed build, checked against scripts.json. */
export function builtScripts(): { vault: Built; accountVerify: Built; accountSpend: Built; alwaysTrue: Built } {
  const listed: { name: string; hash: string; bytes: number }[] = JSON.parse(readFileSync(join(BUILD_DIR, 'scripts.json'), 'utf8'));
  const get = (name: string): Built => {
    const b = readBuilt(BUILD_DIR, name);
    const entry = listed.find((e) => e.name === name);
    if (entry === undefined || entry.hash !== toHex(b.hash) || entry.bytes !== b.bytes) {
      throw new Error(`contracts/build/${name}.flat.hex does not match scripts.json: run node contracts/build.ts`);
    }
    return b;
  };
  return { vault: get('vault'), accountVerify: get('account-verify'), accountSpend: get('account-spend'), alwaysTrue: get('always-true') };
}

/** pq-mint for one 32-byte ML-DSA key hash, tied to the committed account-verify. */
export function buildMint(keyHash: Uint8Array): Built {
  if (keyHash.length !== 32) throw new Error(`pq-mint needs a 32-byte key hash, got ${keyHash.length} bytes`);
  const text = withConstants(contract('pq-mint'), { VERIFY_HASH: builtScripts().accountVerify.hash, KEY_HASH: keyHash });
  return inTempDir((dir) => {
    importText(text, join(dir, 'pq-mint.flat.hex'));
    return readBuilt(dir, 'pq-mint');
  });
}
