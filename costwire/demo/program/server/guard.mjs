// Who may talk to the dashboard.
//
// CostWire only listens on this computer. That alone does not stop a web page in the same
// browser from sending requests here, so every request has to pass this:
//
//   Host             an address of this dashboard. Another site that points its own name at this
//                    computer (DNS rebinding) still sends its own name
//   Origin and       the dashboard's own page. Other sites, and other programs on localhost,
//   Sec-Fetch-Site   can neither change anything nor probe what is here
//   Content-Type     application/json on every write, which a form on another site cannot send
//   access token     only when COSTWIRE_ACCESS_TOKEN is set, for a dashboard behind a proxy or a
//                    computer that others use too
//
// A container has its own localhost, so there CostWire has to answer on every address the
// container has, and the port outside is one it cannot know. It then insists on a token.

import { openSessions, SESSION_DAYS } from './sessions.mjs';

const COOKIE = 'costwire_session';
const MIN_TOKEN = 16;
const EXAMPLE = 'a-long-random-text'; // the one in the guides

// Why somebody is refused: the status, the sentence and the code.
const ELSEWHERE = [403, 'Other websites cannot use this dashboard.', 'origin'];
const STRANGE_NAME = [403, "This dashboard only answers on localhost and this computer's Tailscale address.", 'host'];
const NO_TOKEN = [401, 'Enter the access token of this dashboard.', 'token'];
const WRONG_TOKEN = [401, 'This is not the access token.', 'token'];
const TOO_MANY = [429, 'There were too many wrong access tokens. Try again in a few seconds.', 'wait'];

const LOCALHOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/** The names a dashboard on this port has on its own computer. */
export const localNames = (port) => ['localhost', '127.0.0.1', '[::1]'].flatMap((name) => (port === 80 ? [name, `${name}:80`] : [`${name}:${port}`]));

export function checkToken(token) {
  const text = String(token ?? '').trim();
  if (!text) return null;
  if (text.length < MIN_TOKEN) throw new Error(`COSTWIRE_ACCESS_TOKEN is too short. Use at least ${MIN_TOKEN} characters.`);
  if (text === EXAMPLE || new Set(text).size < 6) throw new Error(`COSTWIRE_ACCESS_TOKEN is easy to guess. Use at least ${MIN_TOKEN} characters that nobody else would think of.`);
  return text;
}

/**
 * @param {object} options
 * @param {Set<string>} options.local       host:port of this computer; may grow after listening
 * @param {Set<string>} [options.extra]     names a reverse proxy answers on (DASHBOARD_HOSTS)
 * @param {(name: string) => Promise<boolean>} [options.tailnet]  is this our own Tailscale name?
 * @param {string|null} [options.token]
 * @param {boolean} [options.contained]     in a container: localhost, on whichever port it is published
 * @param {object} [options.keep]           where sessions are kept (see sessions.mjs); otherwise until the end of this run
 * @param {(line: string) => void} [options.log]
 */
export function openGuard({ local, extra = new Set(), tailnet = async () => false, token = null, contained = false, keep, log }) {
  const sessions = token ? openSessions({ token, keep, log }) : null;

  async function isOurs(host) {
    const name = String(host ?? '').toLowerCase();
    if (!name) return false;
    if (local.has(name) || (contained && LOCALHOST.test(name))) return true;
    const bare = name.replace(/:\d+$/, '');
    return extra.has(bare) || tailnet(bare);
  }

  async function fromOurs(origin, host) {
    try {
      const { host: from } = new URL(origin);
      // Another program on localhost is not us, and here only the port tells the two apart.
      if (contained && LOCALHOST.test(from)) return from === String(host).toLowerCase();
      return await isOurs(from);
    } catch {
      return false; // "null": a page without an origin of its own
    }
  }

  const sessionOf = (req) => new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]+)`).exec(req.headers.cookie ?? '')?.[1] ?? null;

  return {
    needsToken: Boolean(token),

    /** Why this request is refused before anything else is looked at, or null. */
    async refusal(req, { api, write }) {
      const { host, origin, 'sec-fetch-site': site } = req.headers;
      // Before the name is looked up: that can take a program, and a website must not start one.
      if ((api || write) && (site === 'cross-site' || site === 'same-site')) return ELSEWHERE;
      if (!(await isOurs(host))) return STRANGE_NAME;
      if ((api || write) && origin !== undefined && !(await fromOurs(origin, host))) return ELSEWHERE;
      return null;
    },

    /** Why this request gets no data, or null when it has the token or a session. */
    closed(req) {
      if (!token) return null;
      const [, bearer] = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '') ?? [];
      if (!bearer) return sessionOf(req) && sessions.has(sessionOf(req)) ? null : NO_TOKEN;
      const right = sessions.isToken(bearer);
      return right ? null : right === null ? TOO_MANY : NO_TOKEN;
    },

    /** Let a browser in: with a cookie when the token is right, or why not. */
    signIn(given, secure) {
      const right = sessions ? sessions.isToken(given) : false;
      if (!right) return { refused: right === null ? TOO_MANY : WRONG_TOKEN };
      return { cookie: `${COOKIE}=${sessions.start()}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86_400}${secure ? '; Secure' : ''}` };
    },
    /** End the session of this browser, and take its cookie back. */
    signOut(req) {
      if (sessionOf(req)) sessions?.end(sessionOf(req));
      return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
    },
  };
}

/** Sent with everything. The page loads nothing from anywhere else and cannot be framed, unless pageHeaders says where. */
export const HEADERS = {
  'content-security-policy': [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "font-src 'self'", "connect-src 'self'", "manifest-src 'self'",
    "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; '),
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
};

/**
 * The sites that may show the dashboard inside a page of theirs, from COSTWIRE_FRAME_SITES. Each is
 * a whole address, so that a slip never opens it to more than was meant.
 */
export function frameSites(value) {
  return String(value ?? '').split(',').map((site) => site.trim()).filter(Boolean).map((site) => {
    let url = null;
    try { url = new URL(site); } catch { /* said below */ }
    if (!url || url.protocol !== 'https:' || url.origin !== site.toLowerCase().replace(/\/$/, '') || site.includes('*')) throw new Error(`COSTWIRE_FRAME_SITES: "${site}" is not the address of a site. Write it like https://home.example.com, without a path.`);
    return url.origin;
  });
}

/** What is sent with the page itself. Data is never for a frame, whatever is set. */
export function pageHeaders(sites = []) {
  if (!sites.length) return HEADERS;
  const { 'x-frame-options': _, ...rest } = HEADERS; // it can only say "nobody" or "myself"
  return { ...rest, 'content-security-policy': HEADERS['content-security-policy'].replace("frame-ancestors 'none'", `frame-ancestors ${sites.join(' ')}`) };
}
