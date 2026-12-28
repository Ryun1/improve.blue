import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { B } from '../../lib/src/data.ts';
import { fromHex, toHex } from '../../lib/src/hex.ts';
import { ENTRY } from '../src/entry.ts';
import { REPO_ROOT } from '../../lib/src/entry.ts';
import { blake2b256 } from '../../lib/src/hash.ts';
import { evalCases } from '../../lib/src/judge.ts';
import { PK_BYTES, SEED_BYTES, SIG_BYTES, keygen, sign, slhdsaKey, verify } from '../src/slhdsa.ts';

type Vector = { name: string; pk: string; sk: string | null; msg: string; sig: string; valid: boolean };
const official: { vectors: Vector[] } = JSON.parse(readFileSync(join(REPO_ROOT, 'challenges/plutus-slh-dsa/vectors/official.json'), 'utf8'));

const seed = Uint8Array.from({ length: SEED_BYTES }, (_, i) => i);
const msg = Uint8Array.from({ length: 32 }, (_, i) => 0x40 + i);
// One key and one signature for the tests below: SLH-DSA-128s signing takes over a second.
const key = keygen(seed);
const sig = sign(key.sk, msg);

test('every official vector verifies as the file says', () => {
  assert.equal(official.vectors.length, 6);
  for (const v of official.vectors) assert.equal(verify(fromHex(v.pk), fromHex(v.msg), fromHex(v.sig)), v.valid, v.name);
});

test('sign is deterministic, pure, with an empty context: it reproduces the ACVP deterministic vector tcId 159 byte for byte', () => {
  const v = official.vectors.find((x) => x.name === 'acvp-siggen-159')!;
  assert.equal(toHex(sign(fromHex(v.sk!), fromHex(v.msg))), v.sig);
  assert.equal(toHex(sign(key.sk, msg)), toHex(sig));
});

test('keys and signatures have the FIPS 205 sizes, and a seed of another length is refused', () => {
  assert.equal(key.pk.length, PK_BYTES);
  assert.equal(PK_BYTES, 32);
  assert.equal(sig.length, SIG_BYTES);
  assert.equal(SIG_BYTES, 7856);
  assert.throws(() => keygen(new Uint8Array(32)), /48/);
});

test('a signature made here is accepted by the record, and refused with one bit flipped', () => {
  assert.ok(verify(key.pk, msg, sig));
  const flipped = sig.slice();
  flipped[100] ^= 1;
  assert.ok(!verify(key.pk, msg, flipped));
  const results = evalCases(ENTRY, ENTRY.verifierHex, [
    { id: 'good', args: [B(key.pk), B(msg), B(sig)] },
    { id: 'flipped', args: [B(key.pk), B(msg), B(flipped)] },
  ]);
  assert.deepEqual(
    results.map((r) => [r.id, r.outcome]),
    [
      ['good', 'true'],
      ['flipped', 'false'],
    ],
  );
});

test('slhdsaKey creates slhdsa.seed (48 bytes, mode 0600) and returns the same key the second time', () => {
  const dir = mkdtempSync(join(tmpdir(), 'slhdsa-key-test-'));
  const saved = process.env.PQ_DEMO_KEYS;
  process.env.PQ_DEMO_KEYS = dir;
  try {
    const first = slhdsaKey();
    const file = join(dir, 'slhdsa.seed');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(readFileSync(file, 'utf8').trim().length, 2 * SEED_BYTES);
    const second = slhdsaKey();
    assert.deepEqual(second.pk, first.pk);
    assert.deepEqual(second.sk, first.sk);
    assert.deepEqual(first.keyHash, blake2b256(first.pk));
    assert.equal(first.pk.length, 32);
  } finally {
    if (saved === undefined) delete process.env.PQ_DEMO_KEYS;
    else process.env.PQ_DEMO_KEYS = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});
