import '../src/entry.ts';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { toHex } from '../../lib/src/hex.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LEAVES, identifier, verify } from '../src/lms.ts';
import { LOCK_FILE, SEED_FILE, STATE_FILE, openSigner, type Signer } from '../src/signer.ts';

const scratch = mkdtempSync(join(tmpdir(), 'lms-signer-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
let n = 0;
/**
 * A keys directory with a fixed seed and a new state, as the first open of a
 * fresh directory leaves it (key generation is cached per seed, so the tests
 * do not each pay for it).
 */
function freshDir(seedByte = 0x11): string {
  const dir = join(scratch, `k${n++}`);
  mkdirSync(dir);
  const seed = new Uint8Array(32).fill(seedByte);
  writeFileSync(join(dir, SEED_FILE), toHex(seed) + '\n', { mode: 0o600 });
  writeFileSync(join(dir, STATE_FILE), JSON.stringify({ version: 1, keyId: toHex(identifier(seed)), next: 0, used: [] }), { mode: 0o600 });
  return dir;
}
const msg = (s: string): Uint8Array => new TextEncoder().encode(s);
const none = (): number[] => [];

function signerOn(dir: string, leaves: () => number[] = none, hooks = {}): Signer {
  return openSigner({ dir, resultsLeaves: leaves, ...hooks });
}

test('a new keys directory gets a seed and a state together, both mode 0600; the state holds no seed', () => {
  const dir = join(scratch, 'new');
  const s = openSigner({ dir, resultsLeaves: none });
  for (const f of [SEED_FILE, STATE_FILE]) {
    assert.ok(existsSync(join(dir, f)), f);
    assert.equal(statSync(join(dir, f)).mode & 0o777, 0o600, f);
  }
  const seedHex = readFileSync(join(dir, SEED_FILE), 'utf8').trim();
  assert.equal(seedHex.length, 64);
  assert.ok(!readFileSync(join(dir, STATE_FILE), 'utf8').includes(seedHex));
  assert.equal(s.next(), 0);
  assert.equal(s.pk.length, 60);
});

test('rule 1: the state is on disk, binding the leaf to the message, before the signature is returned', () => {
  const dir = freshDir();
  let seenOnDisk: unknown;
  const s = signerOn(dir, none, {
    afterPersist: () => {
      seenOnDisk = JSON.parse(readFileSync(join(dir, STATE_FILE), 'utf8'));
    },
  });
  const r = s.sign(msg('one'));
  assert.equal(r.q, 0);
  assert.deepEqual((seenOnDisk as { next: number }).next, 1);
  assert.equal((seenOnDisk as { used: { q: number }[] }).used.length, 1);
  assert.equal(verify(s.pk, msg('one'), r.sig), 0);
});

test('rule 1: a crash between persisting and returning leaves the leaf bound; asking again for that message returns the same signature, another takes the next leaf', () => {
  const dir = freshDir();
  const crashing = signerOn(dir, none, {
    afterPersist: () => {
      throw new Error('crash');
    },
  });
  assert.throws(() => crashing.sign(msg('m')), /crash/);
  const s = openSigner({ dir, resultsLeaves: none });
  const again = s.sign(msg('m'));
  assert.equal(again.q, 0);
  assert.equal(verify(s.pk, msg('m'), again.sig), 0);
  const other = s.sign(msg('other'));
  assert.equal(other.q, 1);
});

test('rule 1: a state write that fails leaves the signer as it was: no leaf bound in memory, next unchanged', () => {
  const dir = freshDir();
  const s = signerOn(dir);
  s.sign(msg('first'));
  const onDisk = readFileSync(join(dir, STATE_FILE), 'utf8');
  chmodSync(dir, 0o500); // the temporary state file cannot be made
  try {
    assert.throws(() => s.sign(msg('never bound')));
    assert.throws(() => s.skipTo(9));
  } finally {
    chmodSync(dir, 0o700);
  }
  assert.equal(readFileSync(join(dir, STATE_FILE), 'utf8'), onDisk);
  assert.equal(s.next(), 1);
  // The message whose write failed is not the last leaf's: asking again binds the next leaf, on disk.
  const again = s.sign(msg('never bound'));
  assert.equal(again.q, 1);
  assert.equal(JSON.parse(readFileSync(join(dir, STATE_FILE), 'utf8')).next, 2);
  assert.throws(() => s.published(1, msg('first')), /not bound/);
  assert.equal(s.sign(msg('first')).q, 2);
});

test('rule 2: the same message as the last leaf gets the same signature; any other message takes the next leaf', () => {
  const s = signerOn(freshDir());
  const a = s.sign(msg('a'));
  assert.deepEqual(s.sign(msg('a')), a);
  const b = s.sign(msg('b'));
  assert.equal(b.q, 1);
  // a is no longer the last leaf's message: it takes a new leaf (one message per leaf still holds).
  const a2 = s.sign(msg('a'));
  assert.equal(a2.q, 2);
  assert.equal(verify(s.pk, msg('a'), a2.sig), 2);
});

test('rule 2: signFor builds the message for the leaf it will use, and gives back the same signature while that message stays the same', () => {
  const s = signerOn(freshDir());
  const at = (tag: string) => (q: number) => msg(`${tag} datum ${q + 1}`);
  const first = s.signFor(at('x'));
  assert.equal(first.q, 0);
  assert.deepEqual(first.msg, msg('x datum 1'));
  assert.deepEqual(s.signFor(at('x')), first);
  const second = s.signFor(at('y'));
  assert.equal(second.q, 1);
  assert.deepEqual(second.msg, msg('y datum 2'));
  assert.equal(verify(s.pk, second.msg, second.sig), 1);
});

test('rule 3: never a leaf earlier than the state, never two messages at a leaf, across reopenings', () => {
  const dir = freshDir();
  const seen = new Map<number, string>();
  for (let round = 0; round < 4; round++) {
    const s = openSigner({ dir, resultsLeaves: none });
    for (const m of ['p', 'q', 'q', `r${round}`, 'p']) {
      const before = s.next();
      const { q } = s.sign(msg(m));
      assert.ok(q >= before - 1, `leaf ${q} with the state at ${before}`);
      if (seen.has(q)) assert.equal(seen.get(q), m, `leaf ${q} signed ${seen.get(q)} and ${m}`);
      seen.set(q, m);
    }
  }
  // Round 0 uses leaves 0 to 3; each later round starts with the last round's last message (p, same leaf) and uses three more.
  assert.equal(seen.size, 13);
});

test('rule 3: the signer refuses once the 1,024 leaves are used', () => {
  const s = signerOn(freshDir());
  s.skipTo(LEAVES - 1);
  assert.equal(s.sign(msg('last')).q, LEAVES - 1);
  assert.deepEqual(s.sign(msg('last')).q, LEAVES - 1);
  assert.throws(() => s.sign(msg('one more')), /all 1024 leaves.*used/);
  assert.throws(() => s.signFor(() => msg('one more')), /all 1024 leaves.*used/);
});

test('rule 3: a missing state with leaves in the results file is refused, and so is a seed without its state', () => {
  const dir = freshDir();
  rmSync(join(dir, STATE_FILE));
  assert.throws(() => openSigner({ dir, resultsLeaves: () => [0, 3] }), /lms\.state\.json is missing.*leaves up to 3/s);
  assert.throws(() => openSigner({ dir, resultsLeaves: none }), /lms\.state\.json is missing.*Restore it only from a copy written after this key's last signature.*dry runs included, plus a margin/s);
  assert.equal(existsSync(join(dir, STATE_FILE)), false);
  // No seed and no state, but the results file records leaves: no new key is made over them either.
  const empty = join(scratch, 'empty-with-leaves');
  assert.throws(() => openSigner({ dir: empty, resultsLeaves: () => [2] }), /results file records leaves.*or set PQ_DEMO_RESULTS to a new results file/s);
  assert.equal(existsSync(join(empty, SEED_FILE)), false);
});

test('rule 3: a state behind the results file (a restored backup) is refused', () => {
  const dir = freshDir();
  const s = signerOn(dir);
  s.sign(msg('a'));
  assert.throws(() => openSigner({ dir, resultsLeaves: () => [0, 4] }), /results file records leaf 4.*next leaf is 1/);
  assert.equal(openSigner({ dir, resultsLeaves: () => [0] }).next(), 1);
});

test("a state of another key, or one that is malformed, is refused", () => {
  const dir = freshDir(0x11);
  signerOn(dir).sign(msg('a'));
  const state = readFileSync(join(dir, STATE_FILE), 'utf8');
  const other = freshDir(0x22);
  writeFileSync(join(other, STATE_FILE), state);
  assert.throws(() => openSigner({ dir: other, resultsLeaves: none }), /another key/);
  const parsed = JSON.parse(state);
  for (const bad of [{ ...parsed, next: 0 }, { ...parsed, next: 1025 }, { ...parsed, used: [{ q: 0, msg: 'zz' }] }, { ...parsed, used: [parsed.used[0], parsed.used[0]] }]) {
    writeFileSync(join(dir, STATE_FILE), JSON.stringify(bad));
    assert.throws(() => openSigner({ dir, resultsLeaves: none }), /lms\.state\.json/);
  }
});

test('rule 4: skipTo moves forward only', () => {
  const s = signerOn(freshDir());
  s.sign(msg('a'));
  s.skipTo(9);
  assert.equal(s.next(), 9);
  assert.equal(s.sign(msg('b')).q, 9);
  assert.throws(() => s.skipTo(5), /forward only/);
  assert.throws(() => s.skipTo(10), /forward only/); // next is 10: skipping to it is no move
  assert.throws(() => s.skipTo(LEAVES + 1), /outside/);
  s.skipTo(11);
  assert.equal(s.sign(msg('c')).q, 11);
});

test('published gives back the signature of a leaf only for the message bound to it, and never takes a leaf', () => {
  const s = signerOn(freshDir());
  const a = s.sign(msg('a'));
  s.sign(msg('b'));
  assert.deepEqual(s.published(0, msg('a')), a.sig);
  assert.throws(() => s.published(0, msg('b')), /not bound/);
  assert.throws(() => s.published(5, msg('a')), /not bound/);
  assert.equal(s.next(), 2);
});

test('rule 5: nothing a signer prints or throws contains the seed or the state', () => {
  const dir = freshDir(0x33);
  const s = signerOn(dir);
  s.sign(msg('a'));
  const seedHex = readFileSync(join(dir, SEED_FILE), 'utf8').trim();
  const stateText = readFileSync(join(dir, STATE_FILE), 'utf8');
  const errors: string[] = [];
  for (const f of [() => s.skipTo(0), () => s.published(3, msg('a')), () => openSigner({ dir, resultsLeaves: () => [7] })])
    try {
      f();
    } catch (e) {
      errors.push((e as Error).message);
    }
  assert.equal(errors.length, 3);
  for (const e of errors) {
    assert.ok(!e.includes(seedHex));
    assert.ok(!e.includes(stateText.trim()));
  }
  assert.ok(!JSON.stringify(s).includes(seedHex));
  assert.ok(!String(s).includes(seedHex));
});

test('signFor with a lowest leaf does not give back a last leaf below it, and refuses while the next leaf is below it', () => {
  const s = signerOn(freshDir());
  const at = (q: number) => msg(`spend datum ${q + 1}`);
  const behind = s.signFor(at); // a leaf behind a counter of 5, as a refusal case
  assert.equal(behind.q, 0);
  assert.throws(() => s.signFor(at, { from: 5 }), /next leaf 1 is below 5: skip/);
  s.skipTo(5);
  const r = s.signFor(at, { from: 5 });
  assert.equal(r.q, 5);
  assert.deepEqual(r.msg, at(5));
  assert.deepEqual(s.signFor(at, { from: 5 }), r);
});

test('a second process is refused while one holds the signer of a keys directory; a lock left by a dead process is taken over', () => {
  const dir = freshDir();
  // The test runner that started this file is alive: its pid in the lock means another process is signing.
  writeFileSync(join(dir, LOCK_FILE), String(process.ppid));
  assert.throws(() => openSigner({ dir, resultsLeaves: none }), /another process \(pid \d+\) is using the LMS signer/);
  // An empty lock is one being made by another process: refused, and left in place.
  writeFileSync(join(dir, LOCK_FILE), '');
  assert.throws(() => openSigner({ dir, resultsLeaves: none }), /lms\.lock is empty: another process may be taking it/);
  assert.equal(readFileSync(join(dir, LOCK_FILE), 'utf8'), '');
  // A pid that is not running: the lock is stale, and this process takes it.
  writeFileSync(join(dir, LOCK_FILE), '999999');
  const s = openSigner({ dir, resultsLeaves: none });
  assert.equal(readFileSync(join(dir, LOCK_FILE), 'utf8'), String(process.pid));
  // The stale lock was renamed aside, checked and removed: nothing of it is left.
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith(`${LOCK_FILE}.`)), []);
  // The same process may open it again.
  assert.equal(openSigner({ dir, resultsLeaves: none }).next(), s.next());
});
