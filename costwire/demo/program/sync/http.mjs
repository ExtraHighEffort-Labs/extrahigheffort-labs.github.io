// The only way CostWire talks to a provider.
//
//   - A credential goes to the hosts its adapter names, and nowhere else. Redirects to another
//     host are refused, because custom key headers would travel with them.
//   - Every request has a time limit, every retry has a cap, and one signal stops them all.
//   - Neither an error nor an answer keeps a credential, whatever the provider echoes back.

import { setTimeout as sleep } from '../../node/timers-promises.js';

const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504, 529]);
const MAX_BYTES = 16 * 1024 * 1024; // of JSON, which takes several times as much memory once it is read
const MAX_TEXT_BYTES = 64 * 1024 * 1024; // of text that an adapter reads line by line
const MAX_REDIRECTS = 3;
/** The longest a provider's wish to wait is followed, in milliseconds. */
export const LONGEST_WAIT = 60_000;
// Two clocks that differ by less than this agree. An answer that took a while says an earlier time.
const SAME_TIME = 5 * 60_000;

export class ProviderError extends Error {
  /**
   * @param {string} message
   * @param {{ kind: string, status?: number, detail?: string|null, body?: any, retryAt?: string|null, tooLarge?: boolean }} info
   *   kind: auth | permission | not_found | rejected | rate_limit | unavailable | timeout |
   *         network | bad_response | blocked | cancelled
   *   tooLarge: the answer was cut off here, and one for fewer days may fit
   */
  constructor(message, { kind, status = 0, detail = null, body = null, retryAt = null, tooLarge = false }) {
    super(message);
    this.name = 'ProviderError';
    this.kind = kind;
    this.status = status;
    this.detail = detail;
    this.body = body;
    this.retryAt = retryAt;
    this.tooLarge = tooLarge;
  }
}

const kindOf = ({ status, headers }) => {
  // GitHub, for one, also says 403 when there were too many requests. Then the headers tell.
  if (status === 403 && (headers.has('retry-after') || headers.get('x-ratelimit-remaining') === '0')) return 'rate_limit';
  if (status === 401) return 'auth';
  if (status === 402 || status === 403) return 'permission';
  if (status === 404 || status === 410) return 'not_found';
  if (status === 429) return 'rate_limit';
  if (status >= 500) return 'unavailable';
  return 'rejected';
};

const HIDDEN = '[hidden]';
const closed = (text) => text.replace(/\s+/g, ' ');

/** A secret in every way it may come back: as it is, with its gaps closed, or written for an address, for JSON or as base64. */
const formsOf = (secret) => [...new Set([secret, closed(secret), encodeURIComponent(secret.toWellFormed()), JSON.stringify(secret).slice(1, -1), Buffer.from(secret).toString('base64'), Buffer.from(secret).toString('base64url')])];

/** Replace every secret in a text. Short values are left alone: they would match ordinary words. */
export function redactor(secrets) {
  const forms = secrets.filter((s) => typeof s === 'string').flatMap(formsOf).filter((form) => form.trim().length >= 6).sort((a, b) => b.length - a.length);
  return (text) => {
    let out = String(text ?? '');
    for (const form of forms) if (out.includes(form)) out = out.split(form).join(HIDDEN);
    return out;
  };
}

// Whoever wrote a message may have cut the key in it, and a piece this long is as good as the key.
// Shorter ones stay: all keys of a provider begin the same, and a message may say how.
const pieceOf = (secret) => Math.min(16, Math.max(10, Math.ceil((secret.length * 2) / 3)));
const LONGEST_MESSAGE = 8000; // the stack of an error included

/** The same for a message, without long pieces of a secret either. */
export function messageRedactor(secrets) {
  const hide = redactor(secrets);
  // A key file is left whole: it also names the account and its addresses, and a message has to be able to.
  const cut = () => secrets.filter((s) => typeof s === 'string' && !/^\s*\{/.test(s)).flatMap((s) => formsOf(s).map((form) => {
    const size = pieceOf(s);
    return { size, pieces: new Set(Array.from({ length: form.length - size + 1 }, (_, i) => form.slice(i, i + size))) };
  }));
  let known = null;
  return (text) => {
    const said = hide(text).slice(0, LONGEST_MESSAGE);
    known ??= cut();
    const secret = new Uint8Array(said.length);
    for (const { size, pieces } of known) for (let i = 0; i + size <= said.length; i++) if (pieces.has(said.slice(i, i + size))) secret.fill(1, i, i + size);
    let out = '';
    for (let i = 0; i < said.length; i++) out += !secret[i] ? said[i] : secret[i - 1] ? '' : HIDDEN;
    return out;
  };
}

/** The same lists and records without these values in any text, names of fields aside. */
export function withoutSecrets(value, secrets) {
  const hide = redactor(secrets);
  const clean = (x) => {
    if (typeof x === 'string') return hide(x);
    if (Array.isArray(x)) return x.map(clean);
    if (x && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype) return Object.fromEntries(Object.entries(x).map(([name, v]) => [name, clean(v)]));
    return x;
  };
  return clean(value);
}

/** Why there was no connection. A name that cannot be looked up nearly always means that nothing can. */
function unreachable(err) {
  const code = err?.cause?.code ?? err?.code ?? err?.message ?? 'network error';
  return ['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'ENETDOWN'].includes(code) ? `the server could not be reached. Is this computer online? (${code})` : `could not connect (${code})`;
}

/** Add query parameters; arrays become repeated keys, null and undefined are left out. */
export function withQuery(base, params = {}) {
  const url = new URL(base);
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    for (const v of [].concat(value)) url.searchParams.append(key, String(v));
  }
  return url;
}

// The provider's own words, from the usual places in an error body.
function messageIn(text) {
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    if (!text.startsWith('<')) return { body: null, detail: text };
    // A page in HTML says nothing useful. An error in XML, as AWS has them, has a code and a message.
    const [code, message] = ['Code', 'Message'].map((name) => new RegExp(`<${name}>([^<]+)</${name}>`).exec(text)?.[1] ?? null);
    return { body: code && { code }, detail: message };
  }
  const candidates = [
    body?.error?.message, body?.message, body?.error_description, body?.msg, typeof body?.error === 'string' ? body.error : null,
    body?.detail?.message, typeof body?.detail === 'string' ? body.detail : null, body?.errors?.[0]?.message,
    body?.base_resp?.status_msg, body?.Message, body?.title,
  ];
  return { body, detail: candidates.find((c) => typeof c === 'string' && c.trim()) ?? null };
}

/** One line of at most this many characters. What is secret goes before: a key cut in two is not found any more. */
const clip = (text, max) => {
  const line = closed(text).trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/**
 * How long the provider asks to wait: `Retry-After`, or `X-RateLimit-Reset` in seconds or as a
 * moment, or in words, like Replicate's "Your rate limit resets in ~30s."
 */
function waitAsked(response, detail, now) {
  const { headers } = response;
  const after = headers.get('retry-after');
  if (after) return Number.isFinite(Number(after)) ? Number(after) * 1000 : Date.parse(after) - now;
  if (kindOf(response) !== 'rate_limit') return 0;
  const reset = Number(headers.get('x-ratelimit-reset'));
  if (reset > 1e12) return reset - now;
  if (reset > 0) return reset > 1e9 ? reset * 1000 - now : reset * 1000;
  return Number(/\bresets in ~?(\d+)\s*s/i.exec(detail ?? '')?.[1] ?? 0) * 1000;
}

/**
 * @param {object} options
 * @param {string[]} options.hosts         hosts this credential may be sent to
 * @param {string[]} [options.secrets]     values that must never appear in an error
 * @param {string[]} [options.open]        those of them that name an account and may be saved, like a Client ID
 * @param {AbortSignal} [options.signal]   stops everything
 * @param {typeof fetch} [options.transport]
 * @param {number} [options.timeoutMs]     per attempt
 * @param {number} [options.attempts]      tries per request, the first included
 * @param {number} [options.maxWaitMs]     a request whose provider wants a longer wait is given up
 * @param {number|null} [options.perSecond] highest request rate, for providers that publish one
 * @param {(ms: number, signal?: AbortSignal) => Promise<void>} [options.wait]
 * @param {() => number} [options.clock]
 */
export function createHttp({
  hosts,
  secrets = [],
  open = [],
  signal,
  transport = globalThis.fetch,
  timeoutMs = 30_000,
  attempts = 4,
  maxWaitMs = LONGEST_WAIT,
  perSecond = null,
  wait = (ms, s) => sleep(ms, undefined, { signal: s }),
  clock = Date.now,
}) {
  const allowed = new Set(hosts);
  const hidden = [...secrets];
  let hide = messageRedactor(hidden);
  let nextSlot = 0;
  let count = 0;
  let off = null; // what the clock here has to be moved by to show the provider's time, once an answer gave it

  const fail = (label, message, info) => new ProviderError(hide(`${label}: ${message}`), info);
  const stopIfCancelled = (label) => {
    if (signal?.aborted) throw fail(label, signal.reason?.name === 'TimeoutError' ? 'took too long' : 'was canceled', { kind: signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled' });
  };

  async function once(url, init, label) {
    let target = url;
    for (let hop = 0; ; hop++) {
      if (target.protocol !== 'https:' || !allowed.has(target.host)) {
        throw fail(label, `${target.host} is not a host this connection may use`, { kind: 'blocked' });
      }
      count++;
      const limit = AbortSignal.timeout(timeoutMs);
      const response = await transport(target, {
        ...init,
        redirect: 'manual',
        signal: signal ? AbortSignal.any([signal, limit]) : limit,
      });
      const told = Date.parse(response.headers.get('date')) + 1000 * (Number(response.headers.get('age')) || 0);
      if (Number.isFinite(told)) off = told - clock();
      const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
      if (!location) return response;
      if (hop >= MAX_REDIRECTS || init.method !== 'GET') throw fail(label, 'redirected too many times', { kind: 'bad_response', status: response.status });
      target = new URL(location, target);
    }
  }

  async function read(response, label, most) {
    const tooLarge = () => fail(label, 'the answer is too large', { kind: 'bad_response', status: response.status, tooLarge: true });
    if (Number(response.headers.get('content-length')) > most) throw tooLarge();
    if (!response.body?.getReader) return response.text();
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > most) {
        await reader.cancel();
        throw tooLarge();
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  /**
   * `retry` may be a function of the error, for a question that is better asked in another way.
   *
   * Some providers ask to try again in the text of an answer and not in its status. `again` looks at
   * that text as JSON, and true means the same as a status 503.
   */
  async function request(url, { method = 'GET', headers = {}, query, body, label = 'Request', retry = true, most = MAX_BYTES, again = null } = {}) {
    const target = withQuery(url, query);
    const init = {
      method,
      headers: { accept: 'application/json', 'user-agent': 'CostWire', ...(body !== undefined && typeof body !== 'string' ? { 'content-type': 'application/json' } : {}), ...headers },
      ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
    };
    for (let attempt = 1; ; attempt++) {
      stopIfCancelled(label);
      if (perSecond) {
        const now = clock();
        const slot = Math.max(now, nextSlot);
        nextSlot = slot + 1000 / perSecond;
        if (slot > now) await wait(slot - now, signal);
      }

      let error;
      let mayHelp = true; // to ask once more
      let pause = 500 * 2 ** (attempt - 1) + Math.random() * 250;
      try {
        const response = await once(target, init, label);
        const text = await read(response, label, most);
        if (response.ok && !again) return { text, response };

        const { body: json, detail: said } = messageIn(text);
        const isAsked = Boolean(again?.(json));
        if (response.ok && !isAsked) return { text, response };
        const detail = said && clip(hide(said), 300);
        const kind = isAsked ? 'unavailable' : kindOf(response);
        let retryAt = null;
        const asked = waitAsked(response, said, clock() + (off ?? 0));
        if (asked > 0) {
          pause = asked;
          retryAt = new Date(clock() + asked).toISOString();
        }
        error = fail(label, [!response.ok && `HTTP ${response.status}`, detail].filter(Boolean).join(', '), { kind, status: response.status, detail, body: json, retryAt });
        mayHelp = (isAsked || kind === 'rate_limit' || RETRYABLE.has(response.status)) && response.headers.get('x-should-retry') !== 'false';
      } catch (err) {
        if (err instanceof ProviderError) throw err; // too large, or sent to another place: the next answer would be the same
        stopIfCancelled(label);
        error = err?.name === 'TimeoutError' || err?.name === 'AbortError'
          ? fail(label, `no answer within ${Math.round(timeoutMs / 1000)} seconds`, { kind: 'timeout' })
          : fail(label, unreachable(err), { kind: 'network' });
      }
      const mayRepeat = typeof retry === 'function' ? retry(error) : retry;
      if (!mayHelp || !mayRepeat || attempt >= attempts || pause > maxWaitMs) throw error;
      try {
        await wait(pause, signal);
      } catch {
        stopIfCancelled(label);
        throw error;
      }
    }
  }

  return {
    /** GET (or `method`) a JSON document. */
    async json(url, options = {}) {
      const { text } = await request(url, options);
      if (!text.trim()) return null;
      try {
        return JSON.parse(text);
      } catch {
        throw fail(options.label ?? 'Request', 'the answer is not JSON', { kind: 'bad_response' });
      }
    },
    /** The same, with the response headers: some account ids are only sent there. */
    async jsonWithHeaders(url, options = {}) {
      const { text, response } = await request(url, options);
      try {
        return { json: text.trim() ? JSON.parse(text) : null, headers: response.headers };
      } catch {
        throw fail(options.label ?? 'Request', 'the answer is not JSON', { kind: 'bad_response' });
      }
    },
    async text(url, options = {}) {
      return (await request(url, { most: MAX_TEXT_BYTES, ...options })).text;
    },
    /** Keep a value that was made from a key, such as an access token, out of every message too. */
    hide(value) {
      if (hidden.includes(value)) return;
      hidden.push(value);
      hide = messageRedactor(hidden);
    },
    /** What an adapter made of the answers, before it is saved: some providers call a key by the key itself. */
    clean: (answer) => withoutSecrets(answer, hidden.filter((value) => !open.includes(value))),
    /** A message, before anyone reads it: one line. */
    say: (text) => clip(hide(text), 600),
    /** Where an error came from, for the log. */
    trace: (err) => hide(err.stack ?? err.message),
    get requests() {
      return count;
    },
    /**
     * What to add to the time of this computer to get the provider's, in milliseconds: 0 when the
     * two agree, null when no answer said what time it is there.
     */
    get clockOff() {
      return off === null || Math.abs(off) > SAME_TIME ? off : 0;
    },
  };
}

/** Errors that mean "this key may not read that", as opposed to "something went wrong". */
export const isRefusal = (err) => err instanceof ProviderError && ['auth', 'permission', 'not_found', 'rejected'].includes(err.kind);

/** Errors that say nothing about the key: something went wrong, or there was no time left. Later it may work. */
export const isTrouble = (err) => err instanceof ProviderError && ['rate_limit', 'unavailable', 'timeout', 'network', 'bad_response'].includes(err.kind);

/**
 * Run a read that may be refused. A refusal gives null, anything else still fails. What is only nice
 * to have goes through `extras` in parts.mjs, and whose account it is through `whoIs`.
 */
export async function optional(read) {
  try {
    return await read();
  } catch (err) {
    if (isRefusal(err)) return null;
    throw err;
  }
}

/** Map with a limit on how many run at once. The first failure stops the rest. */
export async function mapLimit(list, limit, fn) {
  const out = new Array(list.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (next < list.length && !failed) {
      const i = next++;
      try {
        out[i] = await fn(list[i], i);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return out;
}
