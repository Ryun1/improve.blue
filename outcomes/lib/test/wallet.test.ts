import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requireTools } from '../src/cli.ts';
import { addressFromBech32, addressToBech32, keysDir, operator, pqSeed, rewardAddress, scriptAddress } from '../src/wallet.ts';
import { fromHex, toHex } from '../src/hex.ts';
import { ENTRY } from './entry.ts';
import { throwawayKeys } from './keys.ts';

const scratch = mkdtempSync(join(tmpdir(), 'wallet-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
// Never the real keys directory, even in a test that fails before setting its own.
process.env.PQ_DEMO_KEYS = scratch;
let dirs = 0;
const freshDir = (): string => {
  const dir = join(scratch, String(dirs++));
  mkdirSync(dir);
  return dir;
};

const OPERATOR = 'addr_test1vq037qex5tvwqjpk2fr3tnhgr0ejhutnj0vm4jalt3p5zqcznlrj6';
const OPERATOR_KEY_HASH = '1f1f0326a2d8e04836524715cee81bf32bf17393d9bacbbf5c434103';
const ALWAYS_TRUE_HASH = '186e32faa80a26810392fda6d559c7ed4721a65ce1c9d4ef3e1c87b4';

test('requireTools names cardano-cli when it is not on PATH', () => {
  const saved = process.env.PATH;
  process.env.PATH = freshDir();
  try {
    assert.throws(() => requireTools(ENTRY), /cardano-cli/);
  } finally {
    process.env.PATH = saved;
  }
});

test('requireTools passes on this machine', () => {
  requireTools(ENTRY);
});

test('keysDir follows PQ_DEMO_KEYS', () => {
  const dir = freshDir();
  process.env.PQ_DEMO_KEYS = dir;
  assert.equal(keysDir(), dir);
});

test("pqSeed creates the entry's seed file with mode 0600, returns the same seed the second time, and refuses another length", () => {
  const dir = freshDir();
  process.env.PQ_DEMO_KEYS = dir;
  const first = pqSeed(ENTRY);
  assert.equal(first.length, 32);
  assert.equal(statSync(join(dir, ENTRY.keyFile)).mode & 0o777, 0o600);
  assert.deepEqual(pqSeed(ENTRY), first);
  const other = pqSeed(ENTRY, { file: 'other.seed', bytes: 48 });
  assert.equal(other.length, 48);
  assert.equal(statSync(join(dir, 'other.seed')).mode & 0o777, 0o600);
  assert.throws(() => pqSeed(ENTRY, { file: 'other.seed' }), /48 bytes, expected 32/);
});

test('operator reads the address and the key hash from a throwaway key', () => {
  const dir = throwawayKeys(freshDir());
  process.env.PQ_DEMO_KEYS = dir;
  const op = operator();
  assert.match(op.address, /^addr_test1v/);
  assert.equal(op.keyHash.length, 28);
  assert.deepEqual(addressFromBech32(op.address).payment, { kind: 'key', hash: op.keyHash });
  assert.equal(op.skeyFile, join(dir, 'operator.skey'));
  assert.equal(op.vkeyFile, join(dir, 'operator.vkey'));
});

test('operator refuses an address that is not a preview address', () => {
  const dir = throwawayKeys(freshDir());
  writeFileSync(join(dir, 'operator.addr'), 'addr1vyaxvaz5g79dmshaz8wrycr5jcl42aw8jxxlns9u90s9laqxkpq2z');
  process.env.PQ_DEMO_KEYS = dir;
  assert.throws(() => operator(), /addr_test/);
});

test('addresses round-trip through bech32', () => {
  const a = addressFromBech32(OPERATOR);
  assert.deepEqual(a, { payment: { kind: 'key', hash: fromHex(OPERATOR_KEY_HASH) } });
  assert.equal(addressToBech32(a), OPERATOR);
});

test('addressFromBech32 refuses mainnet and corrupted addresses', () => {
  assert.throws(() => addressFromBech32('addr1vyaxvaz5g79dmshaz8wrycr5jcl42aw8jxxlns9u90s9laqxkpq2z'), /preview/);
  assert.throws(() => addressFromBech32(OPERATOR.slice(0, -1) + 'q'), /checksum/);
});

test('scriptAddress and rewardAddress agree with cardano-cli', () => {
  const h = fromHex(ALWAYS_TRUE_HASH);
  // cardano-cli conway address build --payment-script-file always-true.json --testnet-magic 2
  assert.equal(scriptAddress(h), 'addr_test1wqvxuvh64q9zdqgrjt76d42eclk5wgdxtnsun4808cwg0dqxy2mj0');
  const both = scriptAddress(h, h);
  // cardano-cli conway address build --payment-script-file S --stake-script-file S --testnet-magic 2
  assert.equal(both, 'addr_test1xqvxuvh64q9zdqgrjt76d42eclk5wgdxtnsun4808cwg0dqcdce042q2y6qs8yha5m24n3ldgus6vh8pe82w70sus76qc9xghh');
  assert.deepEqual(addressFromBech32(both), { payment: { kind: 'script', hash: h }, stake: { kind: 'script', hash: h } });
  // cardano-cli conway stake-address build --stake-script-file always-true.json --testnet-magic 2
  assert.equal(rewardAddress(h), 'stake_test17qvxuvh64q9zdqgrjt76d42eclk5wgdxtnsun4808cwg0dqxv5r99');
  assert.equal(toHex(addressFromBech32(both).stake!.hash), ALWAYS_TRUE_HASH);
});
