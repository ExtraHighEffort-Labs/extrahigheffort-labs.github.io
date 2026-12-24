// Asking the server. Answers are kept, so a page that was seen before is there at once and is
// brought up to date behind it.

const root = globalThis.document?.documentElement;
/** '' for the real thing, '/demo' for the demo that lives next to it. */
export const base = root?.dataset.base ?? '';
const API = `${base}/api/v1`;

export class ApiError extends Error {
  constructor(message, { status = 0, code = null, field = null, ask = null } = {}) {
    super(message);
    Object.assign(this, { name: 'ApiError', status, code, field, ask });
  }
}

/** What to say when nothing answers at all. */
const GONE = 'CostWire does not answer. Is it still running?';

async function request(method, path, { body, signal } = {}) {
  let res;
  try {
    res = await fetch(`${API}${path}`, {
      method, signal, credentials: 'same-origin', cache: 'no-store',
      ...(method === 'GET' ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }),
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError(GONE, { code: 'offline' });
  }
  let answer;
  try {
    answer = await res.json();
  } catch {
    throw new ApiError(GONE, { status: res.status, code: 'offline' });
  }
  if (!res.ok) throw new ApiError(answer.error ?? `The server answered ${res.status}.`, { status: res.status, ...answer });
  return answer;
}

/** '/spend' + { group: 'project', project: ['a', 'b'], from: null } → '/spend?group=project&project=a&project=b' */
export function address(path, query = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) for (const one of [].concat(value ?? [])) if (one !== '' && one !== null && one !== undefined) search.append(key, one);
  const text = search.toString();
  return text ? `${path}?${text}` : path;
}

export const get = (path, options) => request('GET', path, options);
export const post = (path, body) => request('POST', path, { body });
export const patch = (path, body) => request('PATCH', path, { body });
export const remove = (path) => request('DELETE', path);
/** The address of a file to save. */
export const fileAddress = (path, query) => `${API}${address(path, query)}`;

// ---------- Kept answers ----------

const KEEP = 60;
const kept = new Map(); // address → { data, error, asked, waiting, watchers }
let round = 0;

const entryOf = (key) => {
  let entry = kept.get(key);
  if (!entry) kept.set(key, (entry = { data: undefined, error: null, round: -1, waiting: null, watchers: new Set() }));
  else {
    kept.delete(key); // to the end: what was used last is dropped last
    kept.set(key, entry);
  }
  if (kept.size > KEEP) for (const [old, e] of kept) if (kept.size > KEEP && !e.watchers.size && old !== key) kept.delete(old);
  return entry;
};
const tell = (entry) => { for (const watcher of entry.watchers) watcher(); };

/** The server is there again: whatever could not be asked meanwhile is asked now. */
function answered() {
  for (const [key, entry] of [...kept]) if (entry.error?.code === 'offline' && entry.watchers.size && !entry.waiting) load(key);
}

/** Ask again, unless somebody already is. */
function load(key) {
  const entry = entryOf(key);
  if (entry.waiting && entry.round === round) return entry.waiting;
  entry.round = round;
  const mine = round;
  const asked = get(key).then(
    (data) => {
      if (entry.round !== mine) return;
      const back = entry.error?.code === 'offline';
      Object.assign(entry, { data, error: null });
      if (back) answered();
    },
    (error) => {
      if (entry.round !== mine) return;
      entry.error = error;
      // The state is asked for again until it answers, and then everything else is too.
      if (error.code === 'offline' && key !== '/state') again('/state');
    },
  ).finally(() => {
    if (entry.waiting === asked) entry.waiting = null;
    tell(entry);
  });
  entry.waiting = asked;
  tell(entry);
  return asked;
}

/** @returns {() => void} stop watching */
export function watch(key, changed) {
  const entry = entryOf(key);
  entry.watchers.add(changed);
  if (entry.round !== round || entry.error) load(key);
  return () => entry.watchers.delete(changed);
}
export const peek = (key) => kept.get(key) ?? null;

/** Ask one question again, whoever is watching. */
export const again = (key) => {
  const entry = entryOf(key);
  if (!entry.waiting) entry.round = -1;
  return load(key);
};

/** Something changed: everything on screen is asked for again, the rest when it is next needed. */
export async function refresh() {
  round += 1;
  await Promise.all([...kept].filter(([, entry]) => entry.watchers.size).map(([key]) => load(key)));
}
/** Nothing kept is true any more: another access token, or a reset demo. */
export function forget() {
  for (const entry of kept.values()) Object.assign(entry, { data: undefined, error: null });
  return refresh();
}
