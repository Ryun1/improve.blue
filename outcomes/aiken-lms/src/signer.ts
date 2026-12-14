// The stateful LMS signer. An LMS leaf is a one-time key: two messages
// signed at one leaf let anyone forge at that leaf. So the signer keeps, in
// the keys directory beside the seed (lms.seed), a state (lms.state.json):
// the first leaf it has not used (`next`) and, for every leaf it has used,
// the message that leaf is bound to. Its rules:
//
// 1. The state is written to a temporary file, flushed to disk, renamed over
//    the old one, and the directory flushed, before a signature is returned.
//    The flushes are Node's fsync; on macOS, Node (libuv) makes that an
//    F_FULLFSYNC, which also empties the drive's write cache. The signer's
//    state in memory changes only after the write returns: a write that
//    fails leaves the signer as it was.
// 2. sign(msg): if the last leaf used is bound to exactly msg, the same
//    signature again (signing is deterministic in the seed, the leaf and the
//    message); otherwise the next leaf is bound to msg, the state persisted,
//    and only then is the signature made.
// 3. It never signs at a leaf earlier than its state, never two messages at
//    one leaf, refuses when the 1,024 leaves are used up, refuses a seed
//    without a state (whatever the results file says: dry runs use leaves
//    and are not recorded there), refuses to make a new key where the
//    results file records leaves, and refuses a state behind the results
//    file (a restored backup).
// 4. skipTo(q) moves `next` forward only.
// 5. Neither the seed nor the state is printed, thrown or returned: errors
//    name leaves and files only.
// 6. One process at a time: opening the signer takes lms.lock (holding the
//    process id) in the keys directory, so two runs cannot both sign at the
//    same next leaf. A lock whose process is gone is taken over: it is
//    first renamed aside (atomic), and taken over only if what was renamed
//    is the lock of that dead process, so two processes finding one stale
//    lock cannot both take it.

import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { fromHex, toHex } from '../../lib/src/hex.ts';
import { blake2b256 } from '../../lib/src/hash.ts';
import { LEAVES, identifier, keygen, signAt, type LmsKey } from './lms.ts';

export const SEED_FILE = 'lms.seed';
export const STATE_FILE = 'lms.state.json';
export const LOCK_FILE = 'lms.lock';

type State = { version: 1; keyId: string; next: number; used: { q: number; msg: string }[] };

export type Signer = {
  /** The 60-byte public key and its blake2b-256 hash. */
  readonly pk: Uint8Array;
  readonly keyHash: Uint8Array;
  /** The first leaf not used yet (1,024 when all are). */
  next(): number;
  /** Rule 2. */
  sign(msg: Uint8Array): { q: number; sig: Uint8Array };
  /**
   * For a message that names the leaf it is signed at (the vault's
   * continuing datum carries q + 1): the last leaf again if messageAt gives
   * that leaf's bound message, otherwise the next leaf, bound to
   * messageAt(next). With `from` (a lock's counter), only a leaf from
   * there on: a last leaf below it is not given back, and a next leaf below
   * it is refused (skipTo first).
   */
  signFor(messageAt: (q: number) => Uint8Array, opts?: { from?: number }): { q: number; msg: Uint8Array; sig: Uint8Array };
  /** The signature already made at leaf q for msg (for a published signature); refuses unless q is bound to exactly msg. Takes no leaf. */
  published(q: number, msg: Uint8Array): Uint8Array;
  /** Rule 4: moves next forward to q (at most 1,024). */
  skipTo(q: number): void;
};

export type SignerOptions = {
  /** The keys directory. */
  dir: string;
  /** The leaves the results file records (steps and refusals). */
  resultsLeaves: () => number[];
  /** Tests only: runs after the state is on disk and before the signature is made. */
  afterPersist?: () => void;
};

const keys = new Map<string, LmsKey>();
/** Key generation (about a second) once per seed in a process. The map is never exposed. */
function keyOf(seed: Uint8Array): LmsKey {
  const id = toHex(blake2b256(seed));
  let k = keys.get(id);
  if (k === undefined) {
    k = keygen(seed);
    keys.set(id, k);
  }
  return k;
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** Writes the file, flushes it, renames it into place and flushes the directory (on macOS each flush is an F_FULLFSYNC: see rule 1). Mode 0600. */
function durableWrite(dir: string, name: string, text: string): void {
  const tmp = join(dir, `${name}.tmp`);
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, join(dir, name));
  const d = openSync(dir, 'r');
  try {
    fsyncSync(d);
  } finally {
    closeSync(d);
  }
}

const running = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const inUse = (dir: string, pid: string): Error =>
  new Error(`another process (pid ${pid}) is using the LMS signer of ${dir}: two signers on one state could sign two messages at one leaf. Wait for it to end`);

/** Rule 6: takes lms.lock for this process (released when it exits), or refuses while another running process holds it. */
function acquireLock(dir: string): void {
  const file = join(dir, LOCK_FILE);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(file, 'wx', 0o600);
      try {
        writeSync(fd, String(process.pid));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      process.once('exit', () => {
        try {
          if (readFileSync(file, 'utf8') === String(process.pid)) unlinkSync(file);
        } catch {
          // already gone
        }
      });
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      let held: string;
      try {
        held = readFileSync(file, 'utf8').trim();
      } catch (e2) {
        if ((e2 as NodeJS.ErrnoException).code === 'ENOENT') continue; // released meanwhile: try again
        throw e2;
      }
      // An empty lock is one another process has made and not yet written its pid into.
      if (held === '') throw new Error(`${file} is empty: another process may be taking it. If no other run is using this keys directory, delete it`);
      const pid = Number(held);
      if (pid === process.pid) return;
      if (Number.isInteger(pid) && pid > 0 && running(pid)) throw inUse(dir, held);
      // Its process is gone. Rename the lock aside, which is atomic, and check
      // that what moved is still that dead process's lock: another process
      // may have taken it over and written its own since it was read.
      const aside = join(dir, `${LOCK_FILE}.stale.${process.pid}.${toHex(randomBytes(4))}`);
      try {
        renameSync(file, aside);
      } catch (e2) {
        if ((e2 as NodeJS.ErrnoException).code === 'ENOENT') continue; // taken away already: try again
        throw e2;
      }
      const moved = readFileSync(aside, 'utf8').trim();
      if (moved !== held) {
        // A live process's lock: put it back and refuse. (link does not
        // overwrite: if a third process made a lock meanwhile, that one stays.)
        try {
          linkSync(aside, file);
        } catch {
          // a third process's lock is in place
        }
        unlinkSync(aside);
        throw inUse(dir, moved);
      }
      unlinkSync(aside);
    }
  }
  throw new Error(`could not take ${file}`);
}

function parseState(text: string, file: string, keyId: string): State {
  const bad = (why: string): Error => new Error(`${file} is not a usable signer state (${why}); it is left unchanged`);
  let s: State;
  try {
    s = JSON.parse(text);
  } catch {
    throw bad('not JSON');
  }
  if (s.version !== 1) throw bad('unknown version');
  if (s.keyId !== keyId) throw new Error(`${file} is the state of another key (its identifier is not this seed's); it is left unchanged`);
  if (!Number.isInteger(s.next) || s.next < 0 || s.next > LEAVES) throw bad('next is not a leaf count');
  if (!Array.isArray(s.used)) throw bad('used is not a list');
  let prev = -1;
  for (const u of s.used) {
    if (!Number.isInteger(u.q) || u.q <= prev || u.q >= s.next) throw bad('used leaves are not increasing and below next');
    if (typeof u.msg !== 'string' || !/^([0-9a-f]{2})*$/.test(u.msg)) throw bad('a message is not hex');
    prev = u.q;
  }
  return s;
}

/**
 * The signer of the keys directory `dir`. With neither lms.seed nor
 * lms.state.json there, makes both (a new key, from 32 random bytes),
 * unless the results file records leaves.
 */
export function openSigner(opts: SignerOptions): Signer {
  const { dir } = opts;
  const seedFile = join(dir, SEED_FILE);
  const stateFile = join(dir, STATE_FILE);
  const recorded = opts.resultsLeaves();
  const maxRecorded = recorded.length === 0 ? -1 : Math.max(...recorded);

  if (!existsSync(seedFile)) {
    if (existsSync(stateFile)) throw new Error(`${stateFile} exists but ${seedFile} does not: the state belongs to a key that is not here`);
    if (maxRecorded >= 0)
      throw new Error(
        `there is no ${SEED_FILE} in ${dir}, but the results file records leaves (up to ${maxRecorded}) of an LMS key: that key's seed and state are needed, ` +
          `or set PQ_DEMO_RESULTS to a new results file to run with a new key`,
      );
    mkdirSync(dir, { recursive: true });
    const seed = randomBytes(32);
    const fd = openSync(seedFile, 'wx', 0o600);
    try {
      writeSync(fd, toHex(seed) + '\n');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    durableWrite(dir, STATE_FILE, JSON.stringify({ version: 1, keyId: toHex(identifier(seed)), next: 0, used: [] }) + '\n');
  }
  acquireLock(dir);
  const seed = fromHex(readFileSync(seedFile, 'utf8').trim());
  if (seed.length !== 32) throw new Error(`${seedFile} holds a seed of ${seed.length} bytes, expected 32`);
  if (!existsSync(stateFile))
    throw new Error(
      `${stateFile} is missing beside ${seedFile}. The state records which leaves of this one-time key were used (by dry runs too), ` +
        (maxRecorded >= 0 ? `and the results file records leaves up to ${maxRecorded}. ` : 'and without it no leaf is safe to use. ') +
        `Restore it only from a copy written after this key's last signature. If in doubt, write it by hand with "next" above any leaf ` +
        `this key could have signed at, dry runs included, plus a margin: ` +
        `{"version":1,"keyId":"<the hex of the key's identifier I, bytes 12 to 28 of the public key>","next":<leaf>,"used":[]}`,
    );
  const keyId = toHex(identifier(seed));
  let state = parseState(readFileSync(stateFile, 'utf8'), stateFile, keyId);
  if (maxRecorded >= state.next)
    throw new Error(`the results file records leaf ${maxRecorded}, but ${stateFile}'s next leaf is ${state.next}: the state is older than the results; it is left unchanged`);

  const key = keyOf(seed);
  /** Rule 1: writes the new state durably, and only then makes it the signer's. */
  const persist = (next: State): void => {
    durableWrite(dir, STATE_FILE, JSON.stringify(next) + '\n');
    state = next;
  };
  const last = (): { q: number; msg: Uint8Array } | undefined => {
    const u = state.used[state.used.length - 1];
    return u === undefined ? undefined : { q: u.q, msg: fromHex(u.msg) };
  };

  const sign = (msg: Uint8Array): { q: number; sig: Uint8Array } => {
    const l = last();
    if (l !== undefined && sameBytes(l.msg, msg)) return { q: l.q, sig: signAt(key, l.q, msg) };
    const q = state.next;
    if (q >= LEAVES) throw new Error(`all ${LEAVES} leaves of this LMS key are used; it can sign nothing new`);
    persist({ ...state, next: q + 1, used: [...state.used, { q, msg: toHex(msg) }] });
    opts.afterPersist?.();
    return { q, sig: signAt(key, q, msg) };
  };

  const signer: Signer = {
    pk: key.pk,
    keyHash: blake2b256(key.pk),
    next: () => state.next,
    sign,
    signFor(messageAt, { from = 0 } = {}) {
      const l = last();
      if (l !== undefined && l.q >= from && sameBytes(messageAt(l.q), l.msg)) return { q: l.q, msg: l.msg, sig: signAt(key, l.q, l.msg) };
      if (state.next >= LEAVES) throw new Error(`all ${LEAVES} leaves of this LMS key are used; it can sign nothing new`);
      if (state.next < from) throw new Error(`the next leaf ${state.next} is below ${from}: skip to it first`);
      const q = state.next;
      const msg = messageAt(q);
      const r = sign(msg);
      if (r.q !== q) throw new Error(`the message for leaf ${q} is the one bound to leaf ${r.q}; nothing new was signed`);
      return { q, msg, sig: r.sig };
    },
    published(q, msg) {
      const u = state.used.find((x) => x.q === q);
      if (u === undefined || u.msg !== toHex(msg)) throw new Error(`leaf ${q} is not bound to this message, so it has no published signature of it`);
      return signAt(key, q, msg);
    },
    skipTo(q) {
      if (!Number.isInteger(q) || q < 0 || q > LEAVES) throw new Error(`leaf ${q} is outside 0..${LEAVES}`);
      if (q <= state.next) throw new Error(`skipTo moves forward only: leaf ${q} is not after the next leaf ${state.next}`);
      persist({ ...state, next: q });
    },
  };
  return signer;
}
