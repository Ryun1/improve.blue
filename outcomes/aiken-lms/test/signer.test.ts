import '../src/entry.ts';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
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
  assert.equal(s.sign(msg('first')).q, 0);
});

test('rule 2: a message a leaf is bound to gets the same signature, whatever was signed since and after reopening; any other message takes the next leaf', () => {
  const dir = freshDir();
  const s = signerOn(dir);
  const a = s.sign(msg('a'));
  assert.deepEqual(s.sign(msg('a')), a);
  const b = s.sign(msg('b'));
  assert.equal(b.q, 1);
  const c = s.sign(msg('c'));
  assert.equal(c.q, 2);
  const onDisk = readFileSync(join(dir, STATE_FILE), 'utf8');
  for (const again of [s, signerOn(dir)]) {
    assert.deepEqual(again.sign(msg('a')), a);
    assert.deepEqual(again.sign(msg('b')), b);
    assert.equal(again.next(), 3);
  }
  assert.equal(readFileSync(join(dir, STATE_FILE), 'utf8'), onDisk);
  assert.equal(verify(s.pk, msg('a'), a.sig), 0);
  // Nearly the same is not the same: a longer, a shorter and a one-bit-different message each take a leaf of their own.
  const m = msg('a message');
  assert.equal(s.sign(m).q, 3);
  const bit = m.slice();
  bit[8] ^= 1;
  assert.deepEqual([bit, m.slice(0, 8), new Uint8Array([...m, 0]), new Uint8Array(0)].map((x) => s.sign(x).q), [4, 5, 6, 7]);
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
  // Not only the last leaf: x's message is the one bound to leaf 0.
  assert.deepEqual(s.signFor(at('x')), first);
  assert.equal(s.next(), 2);
});

test('rule 3: never two messages at a leaf, and never a new message at a leaf earlier than the state, over random requests, reopenings, crashes and failed writes', () => {
  const dir = freshDir();
  // A fixed pseudo-random sequence (mulberry32), so a failure can be repeated.
  let x = 0x2f6e2b1;
  const random = (n: number): number => {
    x = (x + 0x6d2b79f5) | 0;
    let t = Math.imul(x ^ (x >>> 15), 1 | x);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
  const signedAt = new Map<number, string>();
  const leafOf = new Map<string, number>();
  const signed = (s: Signer, before: number, m: Uint8Array, q: number, sig: Uint8Array): void => {
    const text = toHex(m);
    assert.equal(verify(s.pk, m, sig), q);
    assert.equal(signedAt.get(q) ?? text, text, `leaf ${q} signed two messages`);
    if (!leafOf.has(text)) assert.ok(q >= before, `a new message at leaf ${q} with the state at ${before}`);
    signedAt.set(q, text);
    leafOf.set(text, q);
  };
  let crash = false;
  const open = (): Signer =>
    signerOn(dir, none, {
      afterPersist: () => {
        if (crash) throw new Error('crash');
      },
    });
  let s = open();
  for (let i = 0; i < 250; i++) {
    const before = s.next();
    const what = random(10);
    if (what === 0) s = open();
    else if (what === 1) s.skipTo(before + 1 + random(3));
    else if (what === 2) {
      // The state is written and the process dies before it signs: the leaf is that message's for good.
      crash = true;
      const m = msg(`m${random(40)}`);
      const known = JSON.parse(readFileSync(join(dir, STATE_FILE), 'utf8')).used.some((u: { msg: string }) => u.msg === toHex(m));
      if (known) s.sign(m);
      else {
        assert.throws(() => s.sign(m), /crash/);
        const { q } = JSON.parse(readFileSync(join(dir, STATE_FILE), 'utf8')).used.at(-1);
        assert.equal(signedAt.has(q), false);
        signedAt.set(q, toHex(m));
        leafOf.set(toHex(m), q);
      }
      crash = false;
      s = open();
    } else if (what === 3) {
      chmodSync(dir, 0o500);
      try {
        assert.throws(() => s.sign(msg(`failed ${i}`)));
      } finally {
        chmodSync(dir, 0o700);
      }
      assert.equal(s.next(), before);
    } else if (what < 7) {
      const m = msg(`m${random(40)}`);
      const { q, sig } = s.sign(m);
      signed(s, before, m, q, sig);
    } else {
      const tag = random(12);
      const from = random(2) * random(before + 1);
      const r = s.signFor((q) => msg(`spend ${tag} datum ${q + 1}`), { from });
      assert.ok(r.q >= from);
      assert.deepEqual(r.msg, msg(`spend ${tag} datum ${r.q + 1}`));
      signed(s, before, r.msg, r.q, r.sig);
    }
  }
  assert.ok(signedAt.size > 40, `only ${signedAt.size} leaves signed`);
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

test('rule 1: a state that changed on disk since the signer read it stops it before it writes or signs', () => {
  const dir = freshDir();
  const s = signerOn(dir);
  s.sign(msg('a'));
  // Another signer on the same directory binds leaf 1; this one still has it as its next.
  const other = signerOn(dir);
  assert.equal(other.sign(msg('theirs')).q, 1);
  const onDisk = readFileSync(join(dir, STATE_FILE), 'utf8');
  assert.equal(s.next(), 1);
  assert.throws(() => s.sign(msg('ours')), /lms\.state\.json has changed since this run read it.*nothing was signed/s);
  assert.throws(() => s.signFor((q) => msg(`ours ${q}`)), /has changed/);
  assert.throws(() => s.skipTo(9), /has changed/);
  assert.equal(readFileSync(join(dir, STATE_FILE), 'utf8'), onDisk);
  // A state that is gone is a change too.
  rmSync(join(dir, STATE_FILE));
  assert.throws(() => other.sign(msg('more')), /has changed/);
  assert.equal(existsSync(join(dir, STATE_FILE)), false);
});

test('rule 6: a signer whose lock is gone or is another run\'s binds no leaf', () => {
  const dir = freshDir();
  const s = signerOn(dir);
  s.sign(msg('a'));
  const onDisk = readFileSync(join(dir, STATE_FILE), 'utf8');
  for (const lock of [undefined, String(process.ppid)]) {
    if (lock === undefined) rmSync(join(dir, LOCK_FILE));
    else writeFileSync(join(dir, LOCK_FILE), lock);
    assert.throws(() => s.sign(msg('b')), /lms\.lock is no longer this run's/);
    assert.throws(() => openSigner({ dir, resultsLeaves: none }), /lms\.lock is no longer this run's/);
    assert.equal(readFileSync(join(dir, STATE_FILE), 'utf8'), onDisk);
  }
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

test('signFor below a leaf gives back only a leaf before it, and refuses when none is bound and the next leaf is not before it; bound says which leaf that is', () => {
  const s = signerOn(freshDir());
  const at = (q: number) => msg(`spend datum ${q + 1}`);
  s.skipTo(4);
  assert.equal(s.bound(at, { below: 5 }), undefined);
  const behind = s.signFor(at, { below: 5 });
  assert.equal(behind.q, 4);
  const past = s.signFor(at, { from: 5 });
  assert.equal(past.q, 5);
  assert.deepEqual(s.signFor(at, { below: 5 }), behind);
  assert.deepEqual([s.bound(at), s.bound(at, { below: 5 }), s.bound(at, { from: 5 }), s.bound(at, { from: 6 })], [5, 4, 5, undefined]);
  const onNext = s.next();
  assert.throws(() => s.signFor((q) => msg(`other ${q}`), { below: 5 }), /next leaf 6 is not below 5/);
  assert.equal(s.next(), onNext);
});

test('rule 6: a lock of a running process, an empty lock and a lock left by a dead process are each refused and left in place, saying what to do', () => {
  const dir = freshDir();
  const file = join(dir, LOCK_FILE);
  const refused = (held: string, why: RegExp): void => {
    writeFileSync(file, held);
    assert.throws(() => openSigner({ dir, resultsLeaves: none }), why);
    assert.equal(readFileSync(file, 'utf8'), held);
    assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith(`${LOCK_FILE}.`)), []);
  };
  // A live pid that is not this process's may be a run's, or, after a crash and a reboot, any program's (here the test
  // runner's): the refusal says how to tell and, if it is not a run, what to do.
  refused(
    String(process.ppid),
    new RegExp(
      `pid ${process.ppid} is running.*ps -p ${process.ppid} -o args=.*a run of this demo \\(node demo\\.ts\\), wait for it to end.*` +
        'anything else.*from a run that has ended.*If no other run uses this keys directory, on this machine or another, delete .*lms\\.lock and run again; lms\\.state\\.json is not touched',
      's',
    ),
  );
  refused('', /lms\.lock is empty: another process may be taking it/);
  const stale = /lms\.lock was left by a run that has ended \(pid \d+\).*If no other run uses this keys directory.*delete .*lms\.lock and run again/s;
  refused('999999', stale);
  // This process never took the lock, so its own pid in it is an earlier process's.
  refused(String(process.pid), stale);
  refused('not a pid', /lms\.lock holds no process id/);
  // Deleted by hand, as the message says: this process takes it, and may open the signer again.
  rmSync(file);
  const s = openSigner({ dir, resultsLeaves: none });
  assert.equal(readFileSync(file, 'utf8'), String(process.pid));
  assert.equal(openSigner({ dir, resultsLeaves: none }).next(), s.next());
});

/** A process that opens the signer of dir, prints `held` or the refusal, and keeps the signer until its input ends. */
function contender(dir: string): { said: Promise<string>; end: () => Promise<void>; child: ChildProcess } {
  const code = `
    await import(${JSON.stringify(new URL('../src/entry.ts', import.meta.url).href)});
    const { openSigner } = await import(${JSON.stringify(new URL('../src/signer.ts', import.meta.url).href)});
    try {
      openSigner({ dir: process.argv[1], resultsLeaves: () => [] });
      console.log('held');
    } catch (e) {
      console.log(e.message);
    }
    process.stdin.resume();
    process.stdin.on('end', () => process.exit(0));`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, dir], { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = new Promise<void>((r) => child.once('exit', () => r()));
  const said = new Promise<string>((r) => child.stdout!.once('data', (d) => r(String(d).trim())));
  return { said, child, end: () => (child.stdin!.end(), exited) };
}

test('rule 6: of several processes started at once exactly one gets the signer; with a dead run\'s lock there, none does', async () => {
  const free = freshDir();
  const dead = freshDir();
  writeFileSync(join(dead, LOCK_FILE), '999999');
  const all = [free, dead].map((dir) => [0, 1, 2, 3].map(() => contender(dir)));
  const said = await Promise.all(all.map((cs) => Promise.all(cs.map((c) => c.said))));
  await Promise.all(all.flat().map((c) => c.end()));
  assert.equal(said[0].filter((x) => x === 'held').length, 1, said[0].join('\n'));
  assert.equal(said[0].filter((x) => /may be using the LMS signer|is empty/.test(x)).length, 3, said[0].join('\n'));
  assert.ok(said[1].every((x) => /left by a run that has ended/.test(x)), said[1].join('\n'));
  // The holder released its lock when it exited; the dead run's is still there.
  assert.equal(existsSync(join(free, LOCK_FILE)), false);
  assert.equal(readFileSync(join(dead, LOCK_FILE), 'utf8'), '999999');
});

test('rule 6: a run ended by Ctrl-C or a TERM signal releases its lock', async () => {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    const dir = freshDir();
    const c = contender(dir);
    assert.equal(await c.said, 'held');
    assert.equal(readFileSync(join(dir, LOCK_FILE), 'utf8'), String(c.child.pid));
    const code = new Promise((r) => c.child.once('exit', (n) => r(n)));
    c.child.kill(signal);
    assert.equal(await code, signal === 'SIGINT' ? 130 : 143);
    assert.equal(existsSync(join(dir, LOCK_FILE)), false);
  }
});
