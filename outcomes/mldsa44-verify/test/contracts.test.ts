// The native scripts without the patched uplc. The challenge's judge does not
// know the builtin, so it encodes them with a builtin it knows in its place:
// in flat a builtin is a tag of seven bits, so nothing else changes.

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hexDigits, importText } from '../../lib/src/compose.ts';
import { B, type Data } from '../../lib/src/data.ts';
import { fromHex } from '../../lib/src/hex.ts';
import { evalCases } from '../../lib/src/judge.ts';
import { ENTRY } from '../../plutus-ml-dsa-44/src/entry.ts';
import { keygen, sign } from '../../plutus-ml-dsa-44/src/mldsa.ts';
import { loadBench } from '../src/bench.ts';
import { HOLDERS, around, nativeVerifier, program, wrongVerifiers } from '../src/contracts.ts';

const scratch = mkdtempSync(join(tmpdir(), 'native-contracts-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
const file = join(scratch, 'script.flat.hex');

const flat = (term: string): Uint8Array => {
  importText(ENTRY, program(term), file);
  return fromHex(hexDigits(file));
};
const bitsOf = (b: Uint8Array): string => [...b].map((x) => x.toString(2).padStart(8, '0')).join('');

/** The flat of a term that calls verifyMlDsaSignature once, tag 106. */
function nativeFlat(term: string): Uint8Array {
  assert.equal(term.split('verifyMlDsaSignature').length, 2);
  // Tags 52 and 53 differ in their last bit only, so that bit shows where the tag is.
  const [a, b] = ['verifyEcdsaSecp256k1Signature', 'verifySchnorrSecp256k1Signature'].map((name) => bitsOf(flat(term.replace('verifyMlDsaSignature', name))));
  const differ = [...a].flatMap((x, i) => (x === b[i] ? [] : [i]));
  assert.equal(a.length, b.length);
  assert.equal(differ.length, 1);
  const at = differ[0] - 6;
  assert.equal(a.slice(at - 4, at + 7), `0111${(52).toString(2).padStart(7, '0')}`);
  const out = a.slice(0, at) + (106).toString(2) + a.slice(at + 7);
  return Uint8Array.from(out.match(/.{8}/g)!, (x) => parseInt(x, 2));
}

test('the scripts that call the builtin have the sizes that bench.json gives them', () => {
  const { scripts } = loadBench();
  const size = (name: string): number => scripts.find((s) => s.name === name)!.builtin;
  assert.equal(nativeFlat(nativeVerifier()).length, size('verifier'));
  for (const name of HOLDERS) assert.equal(nativeFlat(around(name, nativeVerifier())).length, size(name), name);
});

test('the verifier adds the header of a key first and that of a signature last, and one wrong verifier has them the other way round', () => {
  const headers = (term: string): string[] => [...term.matchAll(/#([0-9a-f]+)/g)].map((m) => m[1]);
  assert.deepEqual(headers(nativeVerifier()), ['01000101', '01000102']);
  assert.deepEqual(headers(wrongVerifiers()['the two headers swapped']), ['01000102', '01000101']);
});

test('for a key or a signature of the wrong length the on-chain verifier says false', () => {
  const { pk, sk } = keygen(new Uint8Array(32).fill(7));
  const msg = new Uint8Array(32).fill(1);
  const sig = sign(sk, msg);
  const cut = (b: Uint8Array): Uint8Array => b.slice(0, -1);
  const long = (b: Uint8Array): Uint8Array => Uint8Array.from([...b, 0]);
  const cases: [string, Uint8Array[], string][] = [
    ['good', [pk, msg, sig], 'true'],
    ['key-short', [cut(pk), msg, sig], 'false'],
    ['key-long', [long(pk), msg, sig], 'false'],
    ['sig-short', [pk, msg, cut(sig)], 'false'],
    ['sig-long', [pk, msg, long(sig)], 'false'],
  ];
  for (const [id, args, want] of cases) assert.equal(evalCases(ENTRY, ENTRY.verifierHex, [{ id, args: args.map((a): Data => B(a)) }])[0].outcome, want, id);
});
