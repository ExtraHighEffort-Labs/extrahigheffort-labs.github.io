// The dashboard's server. A request passes the guard, then it is answered by the API or by a file
// of the page.

import { createServer } from '../../node/http.js';
import { promisify } from '../../node/util.js';
import { gzip } from '../../node/zlib.js';
import { fileProblem, UserError } from '../app/errors.mjs';
import { toJson } from '../app/json.mjs';
import { isDamage, storeProblem } from '../store/db.mjs';
import { Download, findRoute, readQuery } from './api.mjs';
import { HEADERS, localNames, pageHeaders } from './guard.mjs';
import { answerRunning } from './running.mjs';

const pack = promisify(gzip);
const API_HEADERS = { ...HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

/** Runs one task after another, whatever becomes of the one before. */
function inTurn() {
  let last = Promise.resolve();
  return (task) => (last = last.then(task, task));
}

async function sendJson(req, res, status, value, headers = {}) {
  let body = Buffer.from(toJson(value));
  const extra = {};
  if (body.length > 2048 && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) {
    body = await pack(body, { level: 4 });
    extra['content-encoding'] = 'gzip';
  }
  res.writeHead(status, { ...API_HEADERS, vary: 'accept-encoding', ...extra, ...headers, 'content-length': body.length });
  res.end(body);
}

/** Say no: with a status, a sentence and a code, as the guard has them. */
const sendNo = (req, res, [status, error, code]) => sendJson(req, res, status, { error, code }, status === 429 ? { 'retry-after': '3' } : {});

function sendFile(res, { name, type, body }) {
  const bytes = Buffer.from(body);
  res.writeHead(200, { ...API_HEADERS, 'content-type': type, 'content-disposition': `attachment; filename="${name}"`, 'content-length': bytes.length });
  res.end(bytes);
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw new UserError('This is too large to send.', { code: 'too_large', status: 413 });
    chunks.push(chunk);
  }
  if (!size) return {};
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new UserError('The request is not valid JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new UserError('Send a JSON object.');
  return body;
}

/** What to tell someone about an error, and with which status. Null when it is a mistake of ours. */
function explain(err) {
  if (err instanceof UserError) return { status: err.status, body: { error: err.message, code: err.code, ...(err.field ? { field: err.field } : {}), ...(err.ask ? { ask: err.ask } : {}) } };
  if (err.name === 'SecretError') return { status: 409, body: { error: err.message, code: 'keys' } };
  const text = storeProblem(err) ?? fileProblem(err, 'A file in the data folder');
  return text ? { status: err.code === 'readonly' ? 403 : 503, body: { error: text, code: 'storage' } } : null;
}

/**
 * @param {object} options
 * @param {object|null} options.app       the CostWire to serve (see app/context.mjs); null shows the demo only
 * @param {ReturnType<typeof import('./guard.mjs').openGuard>} options.guard
 * @param {ReturnType<typeof import('./files.mjs').openFiles>} options.files
 * @param {ReturnType<typeof import('../demo/demo.mjs').demoBox>|null} [options.demo]  shown under /demo/, next to the real thing
 * @param {string[]} [options.frames]  sites that may show the page inside theirs (see frameSites)
 * @param {() => object|null} [options.running]  what this run left in its data folder (see running.mjs)
 * @param {(err: Error) => void} [options.log]
 */
export function createHandler({ app, guard, files, demo = null, frames = [], running = () => null, log = () => {} }) {
  const alone = inTurn();
  const ofPage = pageHeaders(frames);

  async function answer(req, res) {
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    let url;
    try {
      url = new URL(req.url, 'http://dashboard');
    } catch {
      return sendJson(req, res, 400, { error: 'This address cannot be read.', code: 'invalid' });
    }
    const beside = Boolean(app && demo) && /^\/demo(\/|$)/.test(url.pathname);
    const inDemo = beside || !app;
    const path = beside ? url.pathname.slice(5) || '/' : url.pathname;
    const api = path.startsWith('/api/');
    const write = method !== 'GET';

    const refused = await guard.refusal(req, { api, write });
    if (refused) return sendNo(req, res, refused);
    if (!api) return page(req, res, path, write);

    const asked = beside ? null : answerRunning(running(), { path, method, headers: req.headers });
    if (asked) {
      if (asked.then) res.once('close', asked.then);
      return asked.status === 200 ? sendJson(req, res, 200, asked.body) : sendNo(req, res, [404, 'There is nothing at this address.', 'not_found']);
    }
    const target = inDemo ? demo.app : app;
    const signing = path === '/api/v1/session';
    // A read-only copy refuses every write before anything in it is looked at. Signing in changes nothing in it.
    if (write && target.readOnly && !signing) return sendJson(req, res, 403, { error: 'This CostWire is read-only.' });
    if (write && !String(req.headers['content-type']).startsWith('application/json')) return sendJson(req, res, 415, { error: 'Expected application/json' });
    if (signing) return session(req, res, method);
    const closed = guard.closed(req);
    if (closed) return sendNo(req, res, closed);

    if (inDemo && path === '/api/v1/demo/reset' && write) {
      demo.reset();
      return sendJson(req, res, 200, { ok: true });
    }
    const found = findRoute(method, path);
    if (!found) return sendJson(req, res, 404, { error: 'There is nothing at this address.', code: 'not_found' });
    if (!found.route) return sendJson(req, res, 405, { error: `This address does not answer ${req.method}.`, code: 'method' });
    const { route, values } = found;
    if (route.private && target.readOnly) return sendJson(req, res, 403, { error: 'A read-only CostWire does not show this.' });
    const query = readQuery(url.searchParams, route.query);
    const body = write ? await readBody(req, route.limit) : null;
    const run = async () => route.run({ app: target, query, body, ...values });
    const result = await (route.alone ? alone(run) : run());
    return result instanceof Download ? sendFile(res, result) : sendJson(req, res, 200, result ?? { ok: true });
  }

  async function session(req, res, method) {
    if (method === 'GET') {
      const closed = guard.closed(req);
      return closed?.[0] === 429 ? sendNo(req, res, closed) : sendJson(req, res, 200, { needsToken: guard.needsToken, signedIn: !closed });
    }
    if (method === 'DELETE') return sendJson(req, res, 200, { ok: true }, { 'set-cookie': guard.signOut(req) });
    if (method !== 'POST') return sendJson(req, res, 405, { error: `This address does not answer ${req.method}.`, code: 'method' });
    const { token } = await readBody(req, 4096);
    const { cookie, refused } = guard.signIn(token, req.headers['x-forwarded-proto'] === 'https');
    return refused ? sendNo(req, res, refused) : sendJson(req, res, 200, { ok: true }, { 'set-cookie': cookie });
  }

  function page(req, res, path, write) {
    if (write) return sendJson(req, res, 405, { error: `This address does not answer ${req.method}.`, code: 'method' });
    if (files.send(req, res, path === '/' ? '/index.html' : path, ofPage)) return undefined;
    // Every page of the dashboard is the same file: the address says what it shows.
    if (!/\.[a-z0-9]+$/i.test(path) && files.send(req, res, '/index.html', ofPage)) return undefined;
    res.writeHead(404, { ...HEADERS, 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return undefined;
  }

  return async (req, res) => {
    try {
      await answer(req, res);
    } catch (err) {
      const known = explain(err);
      if (!known) log(err);
      if (app && err.errcode && isDamage(err)) app.damaged = true; // every page then says how to go on
      if (res.headersSent) return res.destroy();
      const { status, body } = known ?? { status: 500, body: { error: 'Something went wrong inside CostWire. The window it runs in says more.', code: 'internal' } };
      await sendJson(req, res, status, body, status === 413 ? { connection: 'close' } : {}).catch(() => res.destroy());
    }
    return undefined;
  };
}

const bind = (server, port, host) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen({ port, host, exclusive: true, ipv6Only: host.includes(':') }, () => {
    server.off('error', reject);
    resolve();
  });
});

/** This computer and nobody else. */
const HERE = ['127.0.0.1', '::1'];
/** Whoever can reach the container. Which ones those are is up to how its port is published. */
export const CONTAINER = ['0.0.0.0', '::'];

/**
 * Listen on this computer only. `local` learns the names the dashboard then has.
 *
 * @param {object} options
 * @param {string[]} [options.addresses]  one of the old kind and one of the new kind
 * @returns {Promise<{ port: number, host: string, close: () => Promise<void> }>}
 */
export async function listen(handler, { port, local, addresses: [first, other] = HERE }) {
  const servers = [createServer(handler)];
  await bind(servers[0], port, first);
  const real = servers[0].address().port;
  for (const name of localNames(real)) local.add(name);

  // "localhost" is ::1 as well, and browsers try that one first.
  let host = 'localhost';
  const second = createServer(handler);
  try {
    await bind(second, real, other);
    servers.push(second);
  } catch (err) {
    if (err.code === 'EADDRINUSE') host = '127.0.0.1'; // another program answers there
  }
  return {
    port: real,
    host,
    async close() {
      await Promise.all(servers.map((server) => new Promise((resolve) => {
        const last = setTimeout(() => server.closeAllConnections(), 2000);
        server.close(() => {
          clearTimeout(last);
          resolve();
        });
        server.closeIdleConnections();
      })));
    },
  };
}
