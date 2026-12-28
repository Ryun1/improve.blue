import { ENTRY } from '../src/entry.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { B, L, serialiseData, type Data } from '../../lib/src/data.ts';
import { challengePath } from '../../lib/src/entry.ts';
import { blake2b256 } from '../../lib/src/hash.ts';
import { fromHex } from '../../lib/src/hex.ts';
import { evalCases, judgeBin, wrapperCases } from '../../lib/src/judge.ts';
import { LEAVES, PK_BYTES, SIG_BYTES, claimedLeaf, keyFrom, keygen, lmsSignAt, randomizer, signAt, verify, verifyHss } from '../src/lms.ts';

const vectors: Record<string, string> = JSON.parse(readFileSync(challengePath(ENTRY, 'vectors/rfc8554-appendix-f.json'), 'utf8'));
const v = (name: string): Uint8Array => fromHex(vectors[name]);
const KEY = keygen(new Uint8Array(32).fill(7));
const msg = (s: string): Uint8Array => new TextEncoder().encode(s);

test('RFC 8554 Appendix F: test cases 1 and 2 verify, at global leaves 170 and 100', () => {
  assert.equal(verifyHss(v('tc1_pk'), v('tc1_msg'), v('tc1_sig')), 170);
  assert.equal(verifyHss(v('tc2_pk'), v('tc2_msg'), v('tc2_sig')), 100);
  const bad = v('tc2_sig');
  bad[100] ^= 1;
  assert.equal(verifyHss(v('tc2_pk'), v('tc2_msg'), bad), -1);
  assert.equal(verifyHss(v('tc1_pk'), v('tc2_msg'), v('tc1_sig')), -1);
});

test('RFC 8554 Appendix F, test case 2: the top tree (H10, W4) generated from its SEED and I has the published root and signs as published', () => {
  const priv = v('tc2_priv');
  const top = keyFrom(priv.slice(0, 32), priv.slice(32, 48));
  const pk = v('tc2_pk');
  // The HSS key has L = 2; the top tree's LMS public key follows it.
  assert.deepEqual(top.pk.slice(4), pk.slice(4));
  // The HSS signature: Nspk, the top LMS signature (of the bottom public key), the bottom public key, the bottom signature.
  const sig = v('tc2_sig');
  const topSig = sig.slice(4, 4 + 2508);
  const bottomPub = sig.slice(4 + 2508, 4 + 2508 + 56);
  const q = claimedLeaf(sig);
  assert.equal(q, 3);
  // With the published randomizer C, the signature is the published one byte for byte.
  assert.deepEqual(lmsSignAt(top, q, bottomPub, topSig.slice(8, 40)), topSig);
});

test('keys and signatures have the contract lengths, and a signature is a function of the seed, the leaf and the message', () => {
  assert.equal(KEY.pk.length, PK_BYTES);
  const s = signAt(KEY, 5, msg('a'));
  assert.equal(s.length, SIG_BYTES);
  assert.deepEqual(signAt(KEY, 5, msg('a')), s);
  assert.deepEqual(signAt(keygen(new Uint8Array(32).fill(7)), 5, msg('a')), s);
  assert.notDeepEqual(randomizer(KEY, 5), randomizer(KEY, 6));
  assert.notDeepEqual(signAt(KEY, 5, msg('b')), s);
  assert.notDeepEqual(keygen(new Uint8Array(32).fill(8)).pk, KEY.pk);
});

test('our signatures verify at their leaf, at the first and last leaves too, and a flipped bit or another message does not', () => {
  for (const q of [0, 1, 517, LEAVES - 1]) {
    const s = signAt(KEY, q, msg(`m${q}`));
    assert.equal(claimedLeaf(s), q);
    assert.equal(verify(KEY.pk, msg(`m${q}`), s), q);
    assert.equal(verifyHss(KEY.pk, msg(`m${q}`), s), q);
    assert.equal(verify(KEY.pk, msg(`n${q}`), s), -1);
    for (const at of [3, 7, 20, 100, 2200, 2500]) {
      const bad = s.slice();
      bad[at] ^= 1;
      assert.equal(verify(KEY.pk, msg(`m${q}`), bad), -1, `bit at byte ${at}, leaf ${q}`);
    }
  }
  assert.throws(() => signAt(KEY, LEAVES, msg('x')), /outside/);
  assert.throws(() => signAt(KEY, -1, msg('x')), /outside/);
});

test("the judge's 217 verify cases of seed 1 give the expected leaf or -1 under our verify", () => {
  const r = spawnSync(join(judgeBin(ENTRY, 'uplc-judge'), '../cases'), ['--seed', '1', '--set', 'verify', '--raw'], { encoding: 'utf8', maxBuffer: 1 << 26 });
  assert.equal(r.status, 0, r.stderr);
  const cases: { id: string; expect: number | string; pk: string; msg: string; sig: string }[] = JSON.parse(r.stdout).cases;
  assert.equal(cases.length, 217);
  let valid = 0;
  for (const c of cases) {
    const got = verify(fromHex(c.pk), fromHex(c.msg), fromHex(c.sig));
    const want = typeof c.expect === 'number' ? c.expect : -1;
    assert.equal(got, want, c.id);
    if (want >= 0) valid++;
  }
  assert.equal(valid, 23);
});

/** The fields of the judge's wrapper case: the datum's key and counter, the message the wrapper computes, the redeemer. */
function wrapperFields(ctx: Data): { pk: Uint8Array; next: bigint; msg: Uint8Array; sig: Uint8Array } {
  const [txInfo, redeemer, scriptInfo] = (ctx as { fields: Data[] }).fields;
  const [ownRef, datumMaybe] = (scriptInfo as { fields: Data[] }).fields;
  const datum = (datumMaybe as { fields: Data[] }).fields[0] as { fields: Data[] };
  const outputs = (txInfo as { fields: Data[] }).fields[2];
  return {
    pk: (datum.fields[0] as { bytes: Uint8Array }).bytes,
    next: (datum.fields[1] as { int: bigint }).int,
    msg: blake2b256(serialiseData(L(ownRef, outputs))),
    sig: (redeemer as { bytes: Uint8Array }).bytes,
  };
}

test("the judge's wrapper cases verify under our verify, at a leaf no earlier than their counter", () => {
  for (const seed of [1, 2]) {
    const cases = wrapperCases(ENTRY, seed);
    assert.equal(cases.length, 4);
    for (const c of cases) {
      const f = wrapperFields(c.args[0]);
      const q = verify(f.pk, f.msg, f.sig);
      assert.ok(q >= 0 && BigInt(q) >= f.next, `${c.id}: q ${q}, counter ${f.next}`);
    }
  }
});

test('the record returns the leaf index of our signatures through uplc-judge, and -1 for a flipped bit', () => {
  const cases: { id: string; args: Data[] }[] = [];
  const want: bigint[] = [];
  for (const q of [0, 1, 300, LEAVES - 1]) {
    const m = blake2b256(msg(`record ${q}`));
    const s = signAt(KEY, q, m);
    cases.push({ id: `ok-${q}`, args: [B(KEY.pk), B(m), B(s)] });
    want.push(BigInt(q));
    const bad = s.slice();
    bad[1000] ^= 0x10;
    cases.push({ id: `flipped-${q}`, args: [B(KEY.pk), B(m), B(bad)] });
    want.push(-1n);
  }
  const results = evalCases(ENTRY, ENTRY.verifierHex, cases);
  assert.deepEqual(
    results.map((r) => r.int),
    want,
  );
  // Within the judge's measured worst case for the record (856,612 mem, 477,526,170 steps in the wrapper).
  for (const r of results) assert.ok(r.units.mem < 900_000 && r.units.cpu < 500_000_000, `${r.id}: ${JSON.stringify(r.units)}`);
});
