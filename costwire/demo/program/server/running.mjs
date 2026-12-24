// Which CostWire is using a data folder right now, so that `costwire stop` can ask it to finish
// and a second start can point at the first.
//
// A running one leaves a note in its data folder: its port, and a key made for this run. Only
// someone who can read that folder knows the key, so no web page and no other user of the
// computer can stop it.
//
// After a crash the note stays, and another program may answer on that port by now. So whoever
// answers first has to show that it knows the key, by what it makes of a random number. Only then
// is it told the key, and only then is its page opened.

import { createHmac, randomBytes, timingSafeEqual } from '../../node/crypto.js';
import { existsSync, readFileSync, rmSync } from '../../node/fs.js';
import path from '../../node/path.js';
import { writePrivate } from '../secrets/index.mjs';

const NAME = 'running.json';
const HEADER = 'x-costwire-key';
const QUESTION = 'x-costwire-question';
const ADDRESS = '/api/v1/running';

const answerTo = (key, question) => createHmac('sha256', key).update(`CostWire is running ${question}`).digest('hex');
const same = (a, b) => typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

const read = (dataDir) => {
  try {
    const note = JSON.parse(readFileSync(path.join(dataDir, NAME), 'utf8'));
    return Number.isInteger(note.port) && typeof note.key === 'string' ? note : null;
  } catch {
    return null;
  }
};

/**
 * Leave the note.
 *
 * @param {string} dataDir
 * @param {{ port: number, host: string, version: string }} about
 * @returns {{ isKey: (given: unknown) => boolean, answer: (question: string) => string, forget: () => void }}
 */
export function announce(dataDir, { port, host, version }) {
  const key = randomBytes(24).toString('hex');
  writePrivate(path.join(dataDir, NAME), `${JSON.stringify({ port, host, version, pid: process.pid, startedAt: new Date().toISOString(), key }, null, 2)}\n`);
  return {
    isKey: (given) => same(given, key),
    answer: (question) => answerTo(key, question),
    // Another one may have started on the same data since; its note stays.
    forget() {
      if (read(dataDir)?.key === key) rmSync(path.join(dataDir, NAME), { force: true });
    },
  };
}

const call = (note, method, headers, timeout) => fetch(`http://127.0.0.1:${note.port}${ADDRESS}`, { method, headers, redirect: 'error', signal: AbortSignal.timeout(timeout) });

/** The CostWire that is using this data folder, or null. A note left behind by a crash is not believed. */
export async function findRunning(dataDir) {
  const note = read(dataDir);
  if (!note) return null;
  const question = randomBytes(24).toString('hex');
  try {
    const { answer } = await (await call(note, 'GET', { [QUESTION]: question }, 2000)).json();
    return same(answer, answerTo(note.key, question)) ? { ...note, url: `http://${note.host === '127.0.0.1' ? note.host : 'localhost'}:${note.port}` } : null;
  } catch {
    return null;
  }
}

/** The one that left a note and does not answer, when a program with its number is still there. */
export function silent(dataDir) {
  const note = read(dataDir);
  if (!Number.isInteger(note?.pid) || note.pid <= 0) return null;
  try {
    process.kill(note.pid, 0); // asks, and ends nothing
    return note;
  } catch (err) {
    return err.code === 'EPERM' ? note : null;
  }
}

/** Ask it to finish and wait until it has. False when there was none, or when it did not. */
export async function stopRunning(dataDir, { patience = 15_000 } = {}) {
  const note = await findRunning(dataDir);
  if (!note) return { was: null, stopped: false };
  await call(note, 'DELETE', { [HEADER]: note.key, 'content-type': 'application/json' }, 5000).catch(() => {}); // it may be gone before it has answered
  for (const end = Date.now() + patience; Date.now() < end;) {
    if (!existsSync(path.join(dataDir, NAME))) return { was: note, stopped: true };
    await new Promise((resolve) => { setTimeout(resolve, 100); });
  }
  return { was: note, stopped: false };
}

/**
 * Answer those two requests. Null when the request is about something else.
 *
 * @param {{ isKey: Function, answer: Function, stop: () => void }|null} note
 * @returns {{ status: number, body?: object, then?: () => void }|null}
 */
export function answerRunning(note, { path: address, method, headers }) {
  if (address !== ADDRESS) return null;
  if (method === 'GET' && note && /^[0-9a-f]{48}$/.test(headers[QUESTION] ?? '')) return { status: 200, body: { answer: note.answer(headers[QUESTION]) } };
  if (method === 'DELETE' && note?.isKey(headers[HEADER])) return { status: 200, body: { ok: true }, then: note.stop };
  return { status: 404 };
}
