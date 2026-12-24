// fal.ai: what model calls and your own Serverless apps cost per day, and the credits that are left.

import { defineProvider } from './contract.mjs';
import { addDays, isDay } from '../engine/days.mjs';
import { AmountError, parseAmount } from '../engine/money.mjs';
import { optional, ProviderError } from '../sync/http.mjs';
import { byDays, inWords, joined, readParts, whoIs } from '../sync/parts.mjs';

const API = 'https://api.fal.ai/v1';
const KEYS = 'https://fal.ai/dashboard/keys';
const WEEK = 7; // fal does not say how much fits on a page, nor whether the newest days come first
const MOST_PAGES = 60; // of a single day, for one of the two reports
const FEW_PAGES = 20; // days that need more together are asked for in smaller stretches
const ENVIRONMENTS = new Set(['production', 'staging', 'development']);

const get = (ctx, path, label, query) => ctx.http.json(`${API}${path}`, {
  headers: { authorization: `Key ${ctx.credentials.key}` },
  query,
  label,
});

/** An answer with nothing in it, which may come without its list. With any other field it is a new kind of answer. */
const isEmpty = (json) => json?.next_cursor === null && json.has_more === false && Object.keys(json).length === 2;

/** The two usage reports, for model calls and for Serverless apps, differ only in their rows. */
async function readUsage(ctx, path, { from, to }, { expand, pages = from === to ? MOST_PAGES : FEW_PAGES }) {
  const label = path === '/models/usage' ? 'fal.ai usage' : 'fal.ai Serverless usage';
  const rows = [];
  let before = new Set(); // the rows of the page before
  let cursor;
  for (let page = 0; page < pages; page++) {
    const json = await get(ctx, path, label, {
      start: `${from}T00:00:00Z`,
      end: `${addDays(to, 1)}T00:00:00Z`, // up to, not including
      timeframe: 'day',
      timezone: 'UTC',
      bound_to_timeframe: 'false', // otherwise fal moves the end to the start of the next day
      expand,
      cursor,
    });
    const buckets = isEmpty(json) ? [] : json?.time_series;
    if (!Array.isArray(buckets) || !buckets.every((b) => Array.isArray(b?.results))) {
      throw new ProviderError(`${label}: the answer is not in the documented form`, { kind: 'bad_response' });
    }
    const here = new Set();
    for (const { bucket, results } of buckets) {
      const day = String(bucket ?? '').slice(0, 10);
      if (isDay(day) && (day < from || day > to)) continue;
      for (const row of results) {
        // When a new row arrives between two pages, the last one of a page comes again on the next.
        // Prices and discounts have rows of their own, so two that are the same are one.
        const text = JSON.stringify([bucket, row]);
        here.add(text);
        if (!before.has(text)) rows.push({ ...row, day });
      }
    }
    before = here;
    cursor = json.next_cursor;
    if (!cursor) return { rows, complete: true };
  }
  if (from !== to) throw new ProviderError(`${label}: more pages than CostWire reads at once`, { kind: 'bad_response', tooLarge: true });
  return { rows, complete: false };
}

const readAccount = (ctx) => get(ctx, '/account/billing', 'fal.ai credits', { expand: 'credits' });
const identityOf = (account) => (account?.username ? { id: account.username, label: account.username } : null);

/** fal names the key itself, so the list of keys is not needed. */
function callerOf({ auth_method_structured: caller }) {
  if (caller?.api_key_id) return { kind: 'api_key', id: caller.api_key_id, name: caller.detail };
  if (caller?.login_username) return { kind: 'user', id: caller.login_username, name: caller.login_username };
  return null; // signed in, but fal does not say who
}

/** A discount lowers the bill. One that cannot be read is passed on as it is, so it gets listed. */
function negative(value) {
  try {
    return -parseAmount(value);
  } catch (err) {
    if (!(err instanceof AmountError)) throw err;
    return value;
  }
}

function linesOf(row, source, item, used) {
  const line = { day: row.day, source, item, unit: row.currency };
  return [{ ...line, amount: row.cost_subtotal, ...used }, { ...line, kind: 'discount', amount: negative(row.cost_discount) }];
}

export default defineProvider({
  id: 'fal',
  name: 'fal.ai',
  category: 'ai',
  billing: 'prepaid',
  hosts: ['api.fal.ai'],
  credential: {
    type: 'API key',
    // Not FAL_KEY: that one runs models, and fal does not show the bill to it.
    fields: [{ name: 'key', label: 'API key', env: 'FAL_BILLING_KEY', placeholder: 'key id:secret' }],
    create: KEYS,
    revoke: KEYS,
    steps: [
      'If you use a team, select it at the top right first. Only its Admins can create keys. A team and your personal account are connected separately.',
      'Create a key with a custom list of permissions instead of a preset.',
      'Select billing:usage:read, auth:keys:read and account:users:read, and nothing else.',
      'Copy the whole key, with the colon in the middle, and paste it here.',
    ],
    needs: [
      { permission: 'billing:usage:read', why: 'What you used, what it cost and the credits that are left.' },
      { permission: 'auth:keys:read', why: 'fal asks for it to split spend by API key. It shows the names of your keys, not the keys themselves.' },
      { permission: 'account:users:read', why: 'fal asks for it in the same report, which can name the team member behind a call.' },
    ],
    reads: ['Daily cost per API key, model and Serverless app', 'Credits that are left', 'Your account name'],
    power: 'read-only',
    warning: 'Anyone who has this key can see what you spend, your credits, the names of your API keys and who is in your team. They cannot run models or change anything.',
    looksLike: (text) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}:[0-9a-f]{32}$/.test(text),
    problem: ({ key }) => (key.includes(':') ? null : 'This is only half of a fal key. Copy all of it: two parts with a colon in between.'),
  },
  options: [{
    name: 'invoiced', label: 'fal bills this account by invoice', env: 'FAL_INVOICED', kind: 'switch',
    help: 'Then credits can be zero without anything stopping, so it is no alarm.',
  }],
  can: { spend: 'reported', splitBy: ['API key', 'model', 'app'], counts: ['seconds'], balance: true, quota: false, historyDays: 400, identity: true },
  limits: [
    'fal calls these figures an estimate that may still change once it is invoiced. Taxes are only on the invoice.',
    'Dedicated GPU instances (fal Compute) are not in these reports.',
    'Free and bought credits are one balance at fal, so what you use from free credits counts as spend too.',
    'Credits you buy expire after 365 days. fal does not say through its API when yours do.',
    'fal locks an account when its credits fall below a threshold that its API does not give. Calls can stop before the credits shown here reach zero. If fal bills you by invoice, nothing stops: tell CostWire with the switch above.',
    'What you run on the fal website is not tied to an API key. It is shown under your user name, if fal gives one.',
  ],
  // fal calls these figures real-time and may correct them until they are on an invoice.
  timing: { settleHours: 24, firstDays: 400, refreshDays: 35 },
  checkedOn: '2026-12-22',
  docs: [
    'https://fal.ai/docs/platform-apis/v1/models/usage',
    'https://fal.ai/docs/platform-apis/v1/serverless/usage',
    'https://fal.ai/docs/platform-apis/v1/account/billing',
    'https://fal.ai/docs/platform-apis/v1/account/focus',
    'https://fal.ai/docs/documentation/model-apis/authentication/key-based',
    'https://fal.ai/docs/documentation/model-apis/faq',
  ],

  explain(err) {
    // The same answer as to a wrong key, for a key that is fine.
    if (err?.status === 401 && /locked/i.test(err.detail ?? '')) return 'fal.ai has locked this account, usually because its credits ran out. The key is fine. Add credits to unlock it.';
    if (err?.status === 401) return 'fal.ai does not accept this key. It may have expired or been deleted, or only part of it was copied.';
    if (err?.status === 403) return 'fal.ai does not show your spend to this key. Keys for running models cannot see it. Create one with the permissions billing:usage:read, auth:keys:read and account:users:read.';
    return null;
  },

  async check(ctx) {
    const { to } = ctx.range;
    await readUsage(ctx, '/models/usage', { from: to, to }, { expand: ['time_series', 'auth_method_structured'], pages: 1 });
    return { identity: identityOf(await optional(() => readAccount(ctx))) };
  },

  async sync(ctx) {
    const gaps = [];
    let account = null;
    const identity = await whoIs(gaps, async () => {
      account = await readAccount(ctx);
      return identityOf(account);
    });

    let showsApps = true; // what fal refuses for the newest days, it refuses for the others too
    const { parts, gaps: missing, unread } = await readParts(ctx, {
      split: byDays(WEEK),
      read: async (days) => {
        const models = await readUsage(ctx, '/models/usage', days, { expand: ['time_series', 'auth_method_structured'] });
        const apps = showsApps ? await optional(() => readUsage(ctx, '/serverless/usage', days, { expand: 'time_series' })) : null;
        showsApps = apps !== null;
        return { models, apps };
      },
    });
    const { whole = [], refused = [], truncated = [] } = Object.groupBy(parts, ({ answer: { models, apps } }) => (!apps ? 'refused' : models.complete && apps.complete ? 'whole' : 'truncated'));
    gaps.push(...missing);
    if (truncated.length) gaps.push({ what: `part of the costs ${inWords(truncated)}`, why: 'You have more usage than CostWire reads in one go.' });
    if (refused.length) gaps.push({ what: whole.length + truncated.length ? `Serverless apps ${inWords(refused)}` : 'Serverless apps', why: 'fal does not show what your own apps cost to this key.' });
    if (!account?.credits) gaps.push({ what: 'credits', why: identity?.unread ? 'fal did not say it this time.' : 'fal does not show your credits to this key.', minor: true });

    const sources = [];
    const entries = [];
    for (const row of parts.flatMap(({ answer }) => answer.models.rows)) {
      const source = callerOf(row);
      if (source) sources.push(source);
      entries.push(...linesOf(row, source, row.endpoint_id)); // no quantity: one model can have several prices
    }
    for (const row of parts.flatMap(({ answer }) => answer.apps?.rows ?? [])) {
      const source = row.app ? { kind: 'app', id: row.app, name: row.app } : null;
      if (source) sources.push({ ...source, environment: ENVIRONMENTS.has(row.environment) ? row.environment : undefined });
      const used = row.unit === 'second' ? { quantity: row.quantity, measure: 'seconds' } : {}; // the only unit fal documents here
      entries.push(...linesOf(row, source, `Serverless ${row.machine_type}${row.is_surge ? ', surge price' : ''}`, used));
    }

    const inPart = (reason) => ({ from, to }) => ({ from, to, state: 'partial', reason });
    return {
      identity,
      sources,
      entries,
      covered: [...joined(whole), ...joined(refused).map(inPart('refused')), ...joined(truncated).map(inPart('truncated'))],
      readings: account?.credits ? [{ unit: account.credits.currency, amount: account.credits.current_balance, label: 'Credits', after: ctx.options.invoiced === 'yes' ? 'billed' : 'stops' }] : [],
      gaps,
      unread,
    };
  },
});
