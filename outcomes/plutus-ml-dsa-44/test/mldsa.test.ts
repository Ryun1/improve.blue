import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { B } from '../../lib/src/data.ts';
import { fromHex, toHex } from '../../lib/src/hex.ts';
import { ENTRY } from '../src/entry.ts';
import { REPO_ROOT } from '../../lib/src/entry.ts';
import { blake2b224, blake2b256 } from '../../lib/src/hash.ts';
import { evalCases } from '../../lib/src/judge.ts';
import { PK_BYTES, SIG_BYTES, keygen, mldsaKey, sign, verify } from '../src/mldsa.ts';

const VERIFIER_HEX = ENTRY.verifierHex;

type Vector = { name: string; pk: string; msg: string; sig: string; valid: boolean };
const official: { vectors: Vector[] } = JSON.parse(
  readFileSync(join(REPO_ROOT, 'challenges/plutus-ml-dsa-44/vectors/official.json'), 'utf8'),
);

const seed = new Uint8Array(32);
seed[31] = 1;
const msg = Uint8Array.from({ length: 32 }, (_, i) => i);
const rnd = new Uint8Array(32).fill(7);

test('every official vector verifies as the file says', () => {
  assert.equal(official.vectors.length, 5);
  for (const v of official.vectors) {
    assert.equal(verify(fromHex(v.pk), fromHex(v.msg), fromHex(v.sig)), v.valid, v.name);
  }
});

test('keys and signatures have the FIPS 204 sizes', () => {
  const { pk } = keygen(seed);
  assert.equal(pk.length, PK_BYTES);
  assert.equal(sign(keygen(seed).sk, msg).length, SIG_BYTES);
});

test('a signature made here is accepted by the record, and refused with one bit flipped', () => {
  const { pk, sk } = keygen(seed);
  const sig = sign(sk, msg, rnd);
  assert.ok(verify(pk, msg, sig));
  const flipped = sig.slice();
  flipped[100] ^= 1;
  assert.ok(!verify(pk, msg, flipped));
  const results = evalCases(ENTRY, VERIFIER_HEX, [
    { id: 'good', args: [B(pk), B(msg), B(sig)] },
    { id: 'flipped', args: [B(pk), B(msg), B(flipped)] },
  ]);
  assert.deepEqual(results.map((r) => [r.id, r.outcome]), [['good', 'true'], ['flipped', 'false']]);
});

test('sign is deterministic given rnd and randomised without it', () => {
  const { sk } = keygen(seed);
  assert.equal(toHex(sign(sk, msg, rnd)), toHex(sign(sk, msg, rnd)));
  assert.notEqual(toHex(sign(sk, msg)), toHex(sign(sk, msg)));
});

test('blake2b digests match known values', () => {
  assert.equal(toHex(blake2b256(new Uint8Array())), '0e5751c026e543b2e8ab2eb06099daa1d1e5df47778f7787faab45cdf12fe3a8');
  assert.equal(toHex(blake2b224(new Uint8Array())), '836cc68931c2e4e3e838602eca1902591d216837bafddfe6f0c8cb07');
});

test('mldsaKey creates mldsa.seed with mode 0600 and returns the same key the second time', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mldsa-key-test-'));
  const saved = process.env.PQ_DEMO_KEYS;
  process.env.PQ_DEMO_KEYS = dir;
  try {
    const first = mldsaKey();
    assert.equal(statSync(join(dir, 'mldsa.seed')).mode & 0o777, 0o600);
    const second = mldsaKey();
    assert.deepEqual(second.pk, first.pk);
    assert.deepEqual(second.sk, first.sk);
    assert.deepEqual(first.keyHash, blake2b256(first.pk));
    assert.equal(first.pk.length, 1312);
  } finally {
    if (saved === undefined) delete process.env.PQ_DEMO_KEYS;
    else process.env.PQ_DEMO_KEYS = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});
