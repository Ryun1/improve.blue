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
//    fails leaves the signer as it was. Before each write the signer checks
//    that it still holds the lock (rule 6) and that the state on disk is the
//    one it last read or wrote, and refuses otherwise: it never writes over
//    leaves another signer bound.
// 2. sign(msg): if a leaf is bound to exactly msg, the same signature at that
//    leaf again (signing is deterministic in the seed, the leaf and the
//    message, so this shows nothing new); otherwise the next leaf is bound
//    to msg, the state persisted, and only then is the signature made.
// 3. It never signs a new message at a leaf earlier than its state, never
//    two messages at one leaf, refuses when the 1,024 leaves are used up,
//    refuses a seed without a state (whatever the results file says: dry runs use leaves
//    and are not recorded there), refuses to make a new key where the
//    results file records leaves, and refuses a state behind the results
//    file (a restored backup).
// 4. skipTo(q) moves `next` forward only.
// 5. Neither the seed nor the state is printed, thrown or returned: errors
//    name leaves and files only.
// 6. One process at a time: opening the signer takes lms.lock (holding the
//    process id) in the keys directory, so two runs cannot both sign at the
//    same next leaf. The file is made with O_EXCL, which one process can do,
//    and removed by the process that made it when it exits. A lock whose
//    process is gone (killed, or the machine stopped) is not taken over: that
//    is a read, a removal and a new lock, and Node has no way to do them as
//    one (it has no flock), so a run could remove the lock of one that got
//    there first, and both would go on. It is refused, and the message says
//    which file to delete and when that is safe. So is a lock whose pid is
//    alive, which may since belong to another program: the message says how
//    to tell.

import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { join, resolve } from 'node:path';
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
   * continuing datum carries q + 1): the leaf `bound` gives, again, or else
   * the next leaf, bound to messageAt(next). With `from` (a lock's counter),
   * only a leaf from there on: a next leaf below it is refused (skipTo
   * first). With `below`, only a leaf before it.
   */
  signFor(messageAt: (q: number) => Uint8Array, opts?: LeafRange): { q: number; msg: Uint8Array; sig: Uint8Array };
  /** The latest used leaf in the range that is bound to exactly the message messageAt gives for it, or undefined. Takes no leaf. */
  bound(messageAt: (q: number) => Uint8Array, opts?: LeafRange): number | undefined;
  /** The signature already made at leaf q for msg (for a published signature); refuses unless q is bound to exactly msg. Takes no leaf. */
  published(q: number, msg: Uint8Array): Uint8Array;
  /** Rule 4: moves next forward to q (at most 1,024). */
  skipTo(q: number): void;
};

/** The leaves from `from` on (default 0) and before `below` (default all). */
export type LeafRange = { from?: number; below?: number };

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

/** The lock files this process made and has not released. */
const held = new Set<string>();

const readLock = (file: string): string | undefined => {
  try {
    return readFileSync(file, 'utf8').trim();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
};

/** Throws unless the lock this process made is still there and still its own (it is not once somebody deletes it during the run). */
function requireLock(file: string): void {
  if (!held.has(file) || readLock(file) !== String(process.pid))
    throw new Error(`${file} is no longer this run's: it was deleted or replaced while this run was using the signer. Nothing was signed; end every run that uses this keys directory, then run again`);
}

/** Releases this process's locks when it exits, also when a signal ends it. */
function releaseOnExit(): void {
  process.once('exit', () => {
    for (const file of held)
      try {
        if (readLock(file) === String(process.pid)) unlinkSync(file);
      } catch {
        // left for the next run to refuse
      }
  });
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const) process.once(signal, () => process.exit(code));
}

/** Rule 6: takes lms.lock for this process (released when it exits), or refuses, leaving the file as it is. */
function acquireLock(dir: string): string {
  const file = join(resolve(dir), LOCK_FILE);
  if (held.has(file)) {
    requireLock(file);
    return file;
  }
  let fd: number;
  try {
    fd = openSync(file, 'wx', 0o600);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    throw lockRefusal(dir, file, readLock(file));
  }
  if (held.size === 0) releaseOnExit();
  held.add(file);
  try {
    writeSync(fd, String(process.pid));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return file;
}

/** Why a lock that is there (holding `by`) is refused, and what to do. */
function lockRefusal(dir: string, file: string, by: string | undefined): Error {
  const twoSigners = 'two signers on one state could sign two messages at one leaf';
  const byHand = `If no other run uses this keys directory, on this machine or another, delete ${file} and run again; ${STATE_FILE} is not touched`;
  if (by === undefined) return new Error(`${file} was there a moment ago: another run of the signer of ${dir} has just ended. Run again`);
  // An empty lock is one another process has made and not yet written its pid into.
  if (by === '') return new Error(`${file} is empty: another process may be taking it. ${byHand}`);
  if (!/^[1-9][0-9]*$/.test(by)) return new Error(`${file} holds no process id. ${byHand}`);
  // A live pid proves nothing: after a crash and a reboot, or once pids wrap, it can be another program's.
  if (Number(by) !== process.pid && running(Number(by)))
    return new Error(
      `another run may be using the LMS signer of ${dir}: ${file} names pid ${by}, and pid ${by} is running; ${twoSigners}. See what it is with \`ps -p ${by} -o args=\`. ` +
        `If it is a run of this demo (node demo.ts), wait for it to end. If it is anything else, the lock is from a run that has ended, and its pid now belongs to another program. ${byHand}`,
    );
  return new Error(`${file} was left by a run that has ended (pid ${by}). It is not taken over: two runs doing that at once could both go on, and ${twoSigners}. ${byHand}`);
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
  }
  const lock = acquireLock(dir);
  // Looked at again under the lock: another run may have made the key since.
  if (!existsSync(seedFile) && !existsSync(stateFile)) {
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
  /** The state file's text as this signer last read or wrote it, and the state it holds. */
  let onDisk = readFileSync(stateFile, 'utf8');
  let state = parseState(onDisk, stateFile, keyId);
  if (maxRecorded >= state.next)
    throw new Error(`the results file records leaf ${maxRecorded}, but ${stateFile}'s next leaf is ${state.next}: the state is older than the results; it is left unchanged`);

  const key = keyOf(seed);
  /** Rule 1: writes the new state durably over the one this signer knows, and only then makes it the signer's. */
  const persist = (next: State): void => {
    requireLock(lock);
    if (!existsSync(stateFile) || readFileSync(stateFile, 'utf8') !== onDisk)
      throw new Error(`${stateFile} has changed since this run read it, so another signer may have bound leaves in it; it is left unchanged and nothing was signed. Run again to go on from it`);
    const text = JSON.stringify(next) + '\n';
    durableWrite(dir, STATE_FILE, text);
    onDisk = text;
    state = next;
  };
  const bound: Signer['bound'] = (messageAt, { from = 0, below = LEAVES } = {}) =>
    state.used.findLast((u) => u.q >= from && u.q < below && u.msg === toHex(messageAt(u.q)))?.q;

  const sign = (msg: Uint8Array): { q: number; sig: Uint8Array } => {
    const again = bound(() => msg);
    if (again !== undefined) return { q: again, sig: signAt(key, again, msg) };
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
    bound,
    signFor(messageAt, range = {}) {
      const { from = 0, below = LEAVES } = range;
      const again = bound(messageAt, range);
      if (again !== undefined) {
        const msg = messageAt(again);
        return { q: again, msg, sig: signer.published(again, msg) };
      }
      const q = state.next;
      if (q >= LEAVES) throw new Error(`all ${LEAVES} leaves of this LMS key are used; it can sign nothing new`);
      if (q < from) throw new Error(`the next leaf ${q} is below ${from}: skip to it first`);
      if (q >= below) throw new Error(`the next leaf ${q} is not below ${below}, and no leaf below it is bound to this message`);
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
