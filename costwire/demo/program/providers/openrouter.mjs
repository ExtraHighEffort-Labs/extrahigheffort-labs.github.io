// OpenRouter: one analytics query gives the spend of every day, API key and model in US dollars.

import { defineProvider } from './contract.mjs';
import { endOf, isDay } from '../engine/days.mjs';
import { AmountError, parseAmount } from '../engine/money.mjs';
import { ProviderError, isRefusal, optional } from '../sync/http.mjs';
import { byDays, extras, inWords, isTooMuch, joined, readParts, tookTooLong, whoIs } from '../sync/parts.mjs';

const API = 'https://openrouter.ai/api/v1';
const KEYS_PAGE = 'https://openrouter.ai/settings/management-keys';
const MAX_ROWS = 10_000; // the most one query returns
const DAYS_AT_ONCE = 31; // up to 367 are allowed, but a long range may take OpenRouter too long to add up

const headers = ({ credentials }) => ({ authorization: `Bearer ${credentials.key}` });
const get = (ctx, path, label) => ctx.http.json(`${API}${path}`, { headers: headers(ctx), label });

/** Spend per day, key and model, up to the end of `to`. Today ends now, as in OpenRouter's examples. */
async function query(ctx, { from, to }, limit = MAX_ROWS) {
  const label = 'OpenRouter analytics';
  const json = await ctx.http.json(`${API}/analytics/query`, {
    method: 'POST',
    headers: headers(ctx),
    label,
    retry: (err) => from === to || !tookTooLong(err), // OpenRouter then says to ask for fewer days
    body: {
      metrics: ['credits_usage', 'byok_usage'],
      dimensions: ['api_key_id', 'model'],
      granularity: 'day',
      time_range: { start: `${from}T00:00:00Z`, end: new Date(Math.min(endOf(to), ctx.now)).toISOString() },
      limit,
    },
  });
  const rows = json?.data?.data;
  const truncated = json?.data?.metadata?.truncated;
  if (!Array.isArray(rows) || typeof truncated !== 'boolean') {
    throw new ProviderError(`${label}: the answer is not in the documented form`, { kind: 'bad_response' });
  }
  return { rows, truncated };
}

/** The same for some days. An answer that was cut off does not say where, so it only counts for a single day. */
async function readDays(ctx, days) {
  const answer = await query(ctx, days);
  if (answer.truncated && days.from !== days.to) throw new ProviderError('OpenRouter analytics: more lines than fit in one answer', { kind: 'bad_response', tooLarge: true });
  return answer;
}

/**
 * Rows name the key and carry no id. The key list has ids, but not those of deleted keys, so going
 * by id would move a key's history to another source the day it is deleted or replaced. OpenRouter
 * reports by name, so the name is the id.
 */
function sourceOf(name) {
  if (name === null || name === undefined || name === '') return null;
  if (name === 'Chatroom') return { kind: 'service', id: 'chatroom', name }; // chats on the website, no key
  return { kind: 'api_key', id: `name:${name}`, name: String(name) };
}

/** What was bought minus what was used. Grants are counted apart from bought credits. */
function creditsReading(data) {
  const left = (total, used) => parseAmount(total) - parseAmount(used);
  try {
    const paid = left(data?.total_credits, data?.total_usage);
    if (data.grant_credits === undefined) return { unit: 'USD', label: 'Credits', amount: paid };
    const granted = left(data.grant_credits, data.grant_usage);
    return { unit: 'USD', label: 'Credits', amount: paid + granted, parts: { toppedUp: paid, granted } };
  } catch (err) {
    if (!(err instanceof AmountError)) throw err;
    return { unit: 'USD', label: 'Credits', amount: err.value }; // still unreadable, so it is listed as such
  }
}

/** Credits bought and used. */
const readCredits = (ctx) => get(ctx, '/credits', 'OpenRouter credits');

const ONE_WORKSPACE = /scoped to a workspace/i;

/**
 * Why the key may not see the credits. A key of one workspace may ask for spend, but only gets that
 * of its workspace, which would pass for the spend of the whole account. It is told apart by what
 * OpenRouter says here, and turned away.
 */
function noCredits(err) {
  if (ONE_WORKSPACE.test(err.detail ?? '')) throw err;
  return err.kind === 'permission' ? 'This key has no Billing permission.' : err.message;
}

async function readAccount(ctx) {
  const json = await get(ctx, '/key', 'OpenRouter account');
  const id = json?.data?.organization_id ?? json?.data?.creator_user_id;
  return id ? { id } : null;
}

function explain(err) {
  const said = err?.detail ?? '';
  if (/only management keys/i.test(said)) return 'This is a normal OpenRouter key. Spend can only be read with a management key.';
  if (ONE_WORKSPACE.test(said)) return 'This key belongs to one workspace, so it cannot see the whole account. Create one for the organization or your personal account.';
  if (/does not have permission/i.test(said)) return 'This key is missing a permission. Spend needs Read Only on Analytics and on API keys.';
  if (/expired/i.test(said)) return 'This key has expired. Create a new one and paste it here.';
  return null;
}

export default defineProvider({
  id: 'openrouter',
  name: 'OpenRouter',
  category: 'ai',
  billing: 'prepaid',
  verified: 'live',
  hosts: ['openrouter.ai'],
  credential: {
    type: 'Management key',
    fields: [{ name: 'key', label: 'Management key', env: 'OPENROUTER_MANAGEMENT_KEY', placeholder: 'sk-or-v1-…' }],
    create: KEYS_PAGE,
    revoke: KEYS_PAGE,
    steps: [
      'Open the Management API Keys page and click New key. OpenRouter\'s Free plan has no management keys.',
      'Under Access level, choose Custom.',
      'Set Analytics, API keys and Billing to Read Only. Leave the rest on None.',
      'Create the key and paste it here. OpenRouter shows it only once.',
    ],
    needs: [
      { permission: 'Analytics: Read Only', why: 'Daily spend per key and model.' },
      { permission: 'API keys: Read Only', why: 'OpenRouter requires it to split spend by key.' },
      { permission: 'Billing: Read Only', optional: true, why: 'Your credit balance, and which account the key belongs to.' },
    ],
    reads: ['Daily spend per API key and model, with the names of your keys', 'Credit balance', 'Your account id'],
    power: 'read-only',
    warning: 'With these settings the key cannot run models, spend credits or change anything. Anyone who has it can see your spend, your balance and the names of your keys.',
    looksLike: (text) => /^sk-or-v1-[0-9a-f]{64}$/.test(text),
  },
  // One query may span 367 days.
  can: { spend: 'reported', splitBy: ['API key', 'model'], balance: true, quota: false, historyDays: 365, identity: true },
  limits: [
    'OpenRouter reports spend by key name. Keys with the same name are shown as one, and a key you rename starts a new line.',
    'The fee OpenRouter adds when you buy credits is not in any report, so your real cost is a little higher.',
    'What your own provider keys (BYOK) spend is shown but not added up, because that provider bills you for it.',
    'If OpenRouter gave you a grant, what it pays for still counts as spend. The daily figures do not show which part that is.',
    'Batch jobs can show up days after you sent them.',
  ],
  // Batches usually finish within a day, and at most four days later. OpenRouter names two limits,
  // 64 and 256 requests a minute. CostWire keeps to the lower one.
  timing: { settleHours: 24, firstDays: 365, refreshDays: 7, perSecond: 1 },
  checkedOn: '2026-12-22',
  docs: [
    'https://openrouter.ai/docs/api/api-reference/analytics/query-analytics-data',
    'https://openrouter.ai/docs/api/api-reference/credits/get-remaining-credits',
    'https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key',
    'https://openrouter.ai/docs/guides/overview/auth/fine-grained-management-keys',
    'https://openrouter.ai/docs/guides/overview/auth/management-api-keys',
    'https://openrouter.ai/docs/guides/overview/auth/byok',
    'https://github.com/OpenRouterTeam/skills',
  ],
  explain,

  async check(ctx) {
    await query(ctx, { from: ctx.range.to, to: ctx.range.to }, 1); // proves the two permissions spend depends on
    await readCredits(ctx).catch((err) => {
      if (!isRefusal(err)) throw err;
      noCredits(err);
    });
    const identity = await optional(() => readAccount(ctx));
    return { identity, warnings: identity ? [] : ['This key has no Billing permission, so CostWire cannot read your balance or tell which account the key belongs to.'] };
  },

  async sync(ctx) {
    const gaps = [];
    const identity = await whoIs(gaps, () => readAccount(ctx));
    const { parts, gaps: missing, unread } = await readParts(ctx, { split: byDays(DAYS_AT_ONCE), read: (days) => readDays(ctx, days), what: 'spend', tooMuch: isTooMuch });
    const cutOff = parts.filter((p) => p.answer.truncated);
    gaps.push(...missing);
    if (cutOff.length) gaps.push({ what: `part of the spend ${inWords(cutOff)}`, why: 'OpenRouter returns at most 10,000 lines at a time, and one day had more.' });

    const entries = [];
    for (const { from, to, answer: { rows } } of parts) {
      for (const row of rows) {
        const date = row.date__day ?? row.created_at__day; // the documentation says to expect either
        const day = typeof date === 'string' ? date.slice(0, 10) : null;
        if (isDay(day) && (day < from || day > to)) continue; // the midnight that ends the range
        const line = { day, source: sourceOf(row.api_key_id), item: row.model, unit: 'USD' };
        entries.push({ ...line, amount: row.credits_usage });
        if (row.byok_usage !== null) entries.push({ ...line, amount: row.byok_usage, kind: 'memo' });
      }
    }

    const credits = await extras(gaps, noCredits)('balance', () => readCredits(ctx));
    return {
      identity,
      sources: entries.map((e) => e.source).filter(Boolean),
      entries,
      covered: [...joined(parts.filter((p) => !p.answer.truncated)), ...cutOff.map(({ from, to }) => ({ from, to, state: 'partial', reason: 'truncated' }))],
      readings: credits ? [creditsReading(credits.data)] : [],
      gaps,
      unread,
    };
  },
});
