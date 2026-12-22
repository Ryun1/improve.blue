// Builds an entry's contracts from their UPLC text: a wrapper is applied to
// the record verifier by splicing the two terms into one program, and a
// template's #{{NAME}} placeholders are filled with constants. The sources
// shared by entries whose verifier is `λpk. λmsg. λsig. bool` are in
// lib/contracts/; the vault is the challenge's own judge/wrapper/wrapper.uplc.
// The build order is fixed: account-spend holds account-verify's hash. The
// built scripts go to <entry>/contracts/build/, with scripts.json.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIB_ROOT, challengePath, defaultEntry, type Entry } from './entry.ts';
import { toHex } from './hex.ts';
import { importUplc } from './judge.ts';
import { built, type Built } from './script.ts';

/** The shared UPLC sources: account-verify, account-spend, pq-mint, always-true. */
export const CONTRACTS_DIR: string = join(LIB_ROOT, 'contracts');
/** The entry's build directory, <entry>/contracts/build. */
export const buildDir = (entry: Entry): string => join(entry.root, 'contracts/build');
/** The challenge's wrapper in UPLC text: the vault, once applied to the record. */
export const wrapperUplc = (entry: Entry): string => challengePath(entry, 'judge/wrapper/wrapper.uplc');

export const hexDigits = (file: string): string => readFileSync(file, 'utf8').replace(/\s/g, '').toLowerCase();

/** The term of a `(program 1.1.0 <term>)` text, without `--` comments. */
function programTerm(text: string, what: string): string {
  const uncommented = text.replace(/--[^\n]*/g, '');
  const m = /^\s*\(program\s+1\.1\.0\s+([\s\S]*)\)\s*$/.exec(uncommented);
  if (!m) throw new Error(`${what} is not a (program 1.1.0 …) text`);
  return m[1];
}

/** Runs fn with a fresh temporary directory, removed afterwards. */
export function inTempDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'pq-compose-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The verifier's term, decoded by aiken; it must be the record (Entry.verifierSha256), and must re-encode to the same bytes. */
function verifierTerm(entry: Entry, verifierHexFile: string): string {
  const digits = hexDigits(verifierHexFile);
  if (createHash('sha256').update(digits).digest('hex') !== entry.verifierSha256) {
    throw new Error(`${verifierHexFile} is not the record verifier (sha256 of its hex digits differs)`);
  }
  const r = spawnSync('aiken', ['uplc', 'decode', '--hex', verifierHexFile], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.error) throw new Error(`aiken uplc decode: ${r.error.message} (is aiken 1.1.21 on PATH?)`);
  if (r.status !== 0) throw new Error(`aiken uplc decode --hex ${verifierHexFile} exited ${r.status}: ${r.stderr}`);
  return inTempDir((dir) => {
    importUplc(entry, writeText(join(dir, 'verifier.uplc'), r.stdout), join(dir, 'verifier.hex'));
    if (hexDigits(join(dir, 'verifier.hex')) !== digits) throw new Error('the decoded verifier does not re-encode to the record');
    return programTerm(r.stdout, 'the decoded verifier');
  });
}

export function writeText(file: string, text: string): string {
  writeFileSync(file, text);
  return file;
}

/** Writes (program 1.1.0 [ <wrapper term> <verifier term> ]) as flat hex. */
export function applyToVerifier(entry: Entry, wrapperUplcFile: string, outHexFile: string, verifierHexFile: string = entry.verifierHex): void {
  const wrapper = programTerm(readFileSync(wrapperUplcFile, 'utf8'), wrapperUplcFile);
  const verifier = verifierTerm(entry, verifierHexFile);
  inTempDir((dir) => importUplc(entry, writeText(join(dir, 'applied.uplc'), `(program 1.1.0 [ ${wrapper} ${verifier} ])`), outHexFile));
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

/** Encodes UPLC program text to a flat hex file. */
export function importText(entry: Entry, text: string, outHexFile: string): void {
  inTempDir((dir) => importUplc(entry, writeText(join(dir, 'program.uplc'), text), outHexFile));
}

/** A shared UPLC source in lib/contracts/. */
export const contract = (name: string): string => join(CONTRACTS_DIR, `${name}.uplc`);
/** <dir>/<name>.flat.hex as a Built. */
export const readBuilt = (dir: string, name: string): Built => built(name, hexDigits(join(dir, `${name}.flat.hex`)));

/** Writes dir/scripts.json: name, hash and size of each script, in this order. */
export function writeScriptsJson(dir: string, scripts: Built[]): void {
  const listed = scripts.map((b) => ({ name: b.name, hash: toHex(b.hash), bytes: b.bytes }));
  writeFileSync(join(dir, 'scripts.json'), JSON.stringify(listed, null, 2) + '\n');
}

/**
 * Builds the bool-verifier set into outDir, with scripts.json: vault (the
 * challenge's wrapper applied to the record), account-verify, account-spend
 * and, if asked, always-true (a smoke test of the tooling).
 */
export function buildContracts(entry: Entry, outDir: string, opts: { alwaysTrue?: boolean } = {}): Built[] {
  mkdirSync(outDir, { recursive: true });
  const out = (name: string): string => join(outDir, `${name}.flat.hex`);
  applyToVerifier(entry, wrapperUplc(entry), out('vault'));
  applyToVerifier(entry, contract('account-verify'), out('account-verify'));
  const verifyHash = readBuilt(outDir, 'account-verify').hash;
  importText(entry, withConstants(contract('account-spend'), { VERIFY_HASH: verifyHash }), out('account-spend'));
  const names = ['vault', 'account-verify', 'account-spend'];
  if (opts.alwaysTrue) {
    importText(entry, readFileSync(contract('always-true'), 'utf8'), out('always-true'));
    names.push('always-true');
  }
  const all = names.map((n) => readBuilt(outDir, n));
  writeScriptsJson(outDir, all);
  return all;
}

/** One script of the entry's committed build, checked against its scripts.json. */
export function builtScript(entry: Entry, name: string): Built {
  const dir = buildDir(entry);
  const listed: { name: string; hash: string; bytes: number }[] = JSON.parse(readFileSync(join(dir, 'scripts.json'), 'utf8'));
  const b = readBuilt(dir, name);
  const found = listed.find((e) => e.name === name);
  if (found === undefined || found.hash !== toHex(b.hash) || found.bytes !== b.bytes) {
    throw new Error(`contracts/build/${name}.flat.hex does not match scripts.json: run node ${entry.slug}/contracts/build.ts`);
  }
  return b;
}

/** The committed bool-verifier set (see buildContracts), checked against scripts.json; alwaysTrue only if it was built. */
export function builtScripts(entry: Entry): { vault: Built; accountVerify: Built; accountSpend: Built; alwaysTrue?: Built } {
  const listed: { name: string }[] = JSON.parse(readFileSync(join(buildDir(entry), 'scripts.json'), 'utf8'));
  return {
    vault: builtScript(entry, 'vault'),
    accountVerify: builtScript(entry, 'account-verify'),
    accountSpend: builtScript(entry, 'account-spend'),
    ...(listed.some((e) => e.name === 'always-true') ? { alwaysTrue: builtScript(entry, 'always-true') } : {}),
  };
}

/** pq-mint for one 32-byte key hash (blake2b-256 of a public key), tied to the committed account-verify. */
export function buildMint(keyHash: Uint8Array, entry: Entry = defaultEntry()): Built {
  if (keyHash.length !== 32) throw new Error(`pq-mint needs a 32-byte key hash, got ${keyHash.length} bytes`);
  const text = withConstants(contract('pq-mint'), { VERIFY_HASH: builtScript(entry, 'account-verify').hash, KEY_HASH: keyHash });
  return inTempDir((dir) => {
    importText(entry, text, join(dir, 'pq-mint.flat.hex'));
    return readBuilt(dir, 'pq-mint');
  });
}
