// Who has the access token, and which browsers were let in with it.
//
// A browser gets a long random number, for 30 days or until it signs out. What is kept here is
// only what the token makes of that number. So a copy of the data lets nobody in, and a new
// token ends every session.

import { createHash, createHmac, randomBytes, timingSafeEqual } from '../../node/crypto.js';

export const SESSION_DAYS = 30;
const MOST = 100; // browsers at once; the oldest has to sign in again
// Guessing is slow: this many wrong tokens at once, and then one every few seconds. The same wrong
// token again is no guess: it is a program that was not told about the new one, and it must not
// keep everybody else out.
const WRONG_AT_ONCE = 10;
const WRONG_EVERY_MS = 3000;
const TELL_EVERY_MS = 60_000;

const digest = (text) => createHash('sha256').update(String(text)).digest();
const same = (a, b) => timingSafeEqual(digest(a), digest(b));

/** For a dashboard that writes nothing: everyone signs in again after a restart. */
const inMemory = () => {
  let kept = [];
  return { read: () => kept, write: (list) => { kept = list; } };
};

/**
 * @param {object} options
 * @param {string} options.token
 * @param {{ read: () => Array<{ seal: string, until: number }>, write: (list: object[]) => void }} [options.keep]
 * @param {() => number} [options.clock]
 * @param {(line: string) => void} [options.log]
 */
export function openSessions({ token, keep = inMemory(), clock = Date.now, log = () => {} }) {
  const seal = (id) => createHmac('sha256', token).update(`CostWire session ${id}`).digest('hex');
  const known = keep.read();
  let list = Array.isArray(known) ? known : [];
  const save = (next) => {
    list = next.filter((s) => s.until > clock()).slice(-MOST);
    keep.write(list);
  };

  const tried = new Set();
  let wrong = 0;
  let since = clock();
  let told = -Infinity;

  return {
    /** Is this the token? Null after too many wrong ones: then it is not even looked at. */
    isToken(given) {
      const text = String(given ?? '').trim();
      const mark = digest(text).toString('hex');
      if (tried.has(mark)) return false;
      const now = clock();
      wrong = Math.max(0, wrong - (now - since) / WRONG_EVERY_MS);
      since = now;
      if (wrong > WRONG_AT_ONCE - 1) return null;
      if (same(text, token)) return true;
      wrong++;
      tried.add(mark);
      if (tried.size > MOST) tried.delete(tried.values().next().value);
      if (now - told >= TELL_EVERY_MS) {
        told = now;
        log('Somebody asked for the dashboard with a wrong access token.');
      }
      return false;
    },
    start() {
      const id = randomBytes(32).toString('hex');
      save([...list, { seal: seal(id), until: clock() + SESSION_DAYS * 86_400_000 }]);
      return id;
    },
    has(id) {
      const wanted = seal(id);
      return list.some((s) => s.until > clock() && same(s.seal, wanted));
    },
    end(id) {
      const wanted = seal(id);
      if (list.some((s) => same(s.seal, wanted))) save(list.filter((s) => !same(s.seal, wanted)));
    },
  };
}
