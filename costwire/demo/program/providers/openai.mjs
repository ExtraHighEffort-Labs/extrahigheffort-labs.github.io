// OpenAI: what the organization's API usage cost, per project, line item and UTC day.
//
// OpenAI states the cost of every project, so nothing here is divided or guessed. Costs it
// records for the whole organization, such as a Scale Tier purchase, have no project.

import { parseAmount, sum, toNumber } from '../engine/money.mjs';
import { addDays, addMonths, dayOf, endOf, maxDay, monthStart, startOf } from '../engine/days.mjs';
import { optional, ProviderError } from '../sync/http.mjs';
import { byDays, extras, readParts, whoIs } from '../sync/parts.mjs';
import { defineProvider } from './contract.mjs';

const API = 'https://api.openai.com/v1/organization';
const HISTORY = 365; // OpenAI shows costs for the past year
const DAYS_AT_ONCE = 60; // 180 is allowed, but every day lists every project and line item
const MAX_PAGES = 40;
const NO_ACCESS = 'This key may not read them. Check that it has read access to Organization Administration.';

const get = ({ http, credentials }, path, label, query) => http.json(`${API}${path}`, {
  headers: { authorization: `Bearer ${credentials.key}` },
  label: `OpenAI ${label}`,
  query,
});

/** The daily buckets from one day to another. `complete` is false when the pages broke off or did not end. */
async function readCosts(ctx, from, to) {
  const buckets = [];
  let page;
  for (let n = 0; n < MAX_PAGES; n++) {
    const answer = await get(ctx, '/costs', 'costs', {
      start_time: startOf(from) / 1000,
      end_time: endOf(to) / 1000, // not included
      bucket_width: '1d',
      group_by: ['project_id', 'line_item'],
      limit: DAYS_AT_ONCE,
      page,
    });
    // An answer in another shape must not pass for days without spend.
    if (!Array.isArray(answer?.data) || !answer.data.every((b) => Array.isArray(b?.results))) {
      throw new ProviderError('OpenAI costs: the answer is not a cost report', { kind: 'bad_response' });
    }
    buckets.push(...answer.data);
    if (!answer.has_more) return { buckets, complete: true };
    if (!answer.next_page || answer.next_page === page) break;
    page = answer.next_page;
  }
  return { buckets, complete: false };
}

const dayOfBucket = (b) => (Number.isFinite(b.start_time) ? dayOf(new Date(b.start_time * 1000)) : null);

const readable = (value) => {
  try {
    return parseAmount(value);
  } catch {
    return null;
  }
};

// The units OpenAI lists, in words. One it adds later is left out until it is known.
const MEASURES = {
  __proto__: null,
  tokens: 'tokens',
  '1000_tokens': 'thousand tokens',
  duration_seconds: 'seconds',
  duration_minutes: 'minutes',
  duration_hours: 'hours',
  gibibyte_hours: 'GiB hours',
  images: 'images',
  characters: 'characters',
};

/**
 * What a line item was charged for. Without a list price the amount may be after a discount, and
 * next to later days that would look like a higher price. A purchase of Scale Tier, which has no
 * project, counts capacity and not use. One line item can hold several prices, so what comes out is
 * the average price of a unit.
 */
const usedBy = ({ project_id: project, quantity, quantity_unit: unit }, price) => (project && price !== null ? { quantity, measure: MEASURES[unit] } : {});

/**
 * One result as ledger lines: the charge, or the list price and the discount when OpenAI gives
 * both (since December 17, 2026). An unreadable amount goes on as it is: the contract rejects it.
 */
function lines(result) {
  const { amount, list_amount: list } = result;
  const charge = { amount: amount?.value, unit: amount?.currency };
  const paid = readable(charge.amount);
  if (paid === null) return [charge];
  const price = list?.currency === charge.unit ? readable(list?.value) : null;
  const used = usedBy(result, price);
  if (paid >= 0n && price !== null && price > paid) {
    return [{ ...charge, ...used, amount: list.value }, { ...charge, amount: paid - price, kind: 'discount' }];
  }
  if (paid === 0n) return [];
  return [paid < 0n ? { ...charge, kind: 'adjustment' } : { ...charge, ...used }];
}

async function projectNames(ctx) {
  const names = new Map();
  let after;
  for (let n = 0; n < MAX_PAGES; n++) {
    const page = await get(ctx, '/projects', 'projects', { limit: 100, include_archived: true, after });
    for (const p of page?.data ?? []) names.set(p.id, p.name);
    after = page?.last_id ?? page?.data?.at(-1)?.id; // OpenAI may leave it out
    if (!page?.has_more || !after) break;
  }
  return names;
}

/** The organization behind the key. */
async function organization(ctx) {
  const org = await get(ctx, '', 'organization');
  return org?.id ? { id: org.id, label: org.title || org.name } : null;
}

/** The hard monthly limit in dollars; undefined when none is set. */
async function spendLimit(ctx) {
  try {
    const limit = await get(ctx, '/spend_limit', 'spend limit');
    return limit?.interval === 'month' && limit.currency === 'USD' ? limit.threshold_amount / 100 : undefined; // cents
  } catch (err) {
    if (err.status === 404) return undefined;
    throw err;
  }
}

/** Dollars charged from a day on; null when that cannot be told exactly. */
function spentSince(buckets, day) {
  const results = buckets.filter((b) => dayOfBucket(b) >= day).flatMap((b) => b.results);
  const paid = results.map((r) => (r.amount?.currency?.toUpperCase() === 'USD' ? readable(r.amount.value) : null));
  return paid.includes(null) ? null : toNumber(sum(paid));
}

export default defineProvider({
  id: 'openai',
  name: 'OpenAI',
  category: 'ai',
  billing: 'postpaid',
  verified: 'live',
  hosts: ['api.openai.com'],
  credential: {
    type: 'Admin key',
    fields: [{ name: 'key', label: 'Admin key', env: 'OPENAI_ADMIN_KEY', placeholder: 'sk-admin-…' }],
    create: 'https://platform.openai.com/settings/organization/admin-keys',
    revoke: 'https://platform.openai.com/settings/organization/admin-keys',
    steps: [
      'Open the Admin keys page. Only an owner of the organization can create one.',
      'Create a new admin key and choose its permissions: read access to the Usage API and to Organization Administration, nothing else.',
      'Paste the key here. It starts with sk-admin-.',
    ],
    needs: [
      { permission: 'Usage API: read', why: 'The daily cost of each project.' },
      { permission: 'Organization Administration: read', optional: true, why: 'Project names, the organization id and your monthly spend limit. Costs arrive without it, but projects show as ids.' },
    ],
    reads: ['Daily cost per project and line item', 'Project names', 'Organization name and id', 'Monthly spend limit'],
    power: 'read-only',
    warning: 'Made this way it can only read costs, projects and members, but an Admin key with every permission can create keys, add people and archive projects.',
    looksLike: (text) => /^sk-(admin|proj|svcacct)-[\w-]{16,}$/.test(text),
    problem: ({ key }) => (/^sk-(proj|svcacct)-/.test(key ?? '') ? 'This is a project key. Costs need an Admin key, which starts with sk-admin-.' : null),
  },
  can: { spend: 'reported', splitBy: ['project', 'line item'], counts: Object.values(MEASURES), balance: false, quota: true, historyDays: HISTORY, identity: true },
  limits: [
    'CostWire splits costs by OpenAI project, not by the API keys inside one. Give each app its own project.',
    'Costs that OpenAI records for the whole organization, such as a Scale Tier purchase, have no project.',
    'One line item can hold requests of several prices, such as standard and batch, and corrections, so its price per unit is an average.',
    'OpenAI has no API for your prepaid balance or free credits. Costs can be higher than what you paid when free credits cover part of them, such as the monthly API credits of a ChatGPT Pro or Business plan. Add those as a credit.',
    'CostWire shows the hard limit you set for the whole organization. OpenAI also has a monthly usage limit for your tier, and projects and keys can have limits of their own. Those are not shown.',
    'OpenAI does not say how late costs arrive, so CostWire treats the last two days as not final.',
    'One key reads one organization. ChatGPT plans, and OpenAI models you use through Amazon or Google Cloud, are billed separately and are not included.',
  ],
  // OpenAI gives no figure for the delay. Two days are CostWire's own margin.
  timing: { settleHours: 48, firstDays: HISTORY, timeoutMs: 60_000 },
  checkedOn: '2026-12-22',
  docs: [
    'https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/costs',
    'https://developers.openai.com/api/reference/resources/admin/subresources/organization/methods/retrieve',
    'https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/projects/methods/list',
    'https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/spend_limit/methods/retrieve',
    'https://help.openai.com/en/articles/10478918-reviewing-api-usage-and-costs',
    'https://help.openai.com/en/articles/9687866-admin-and-audit-logs-api-for-the-api-platform',
    'https://developers.openai.com/api/docs/guides/spend-limits',
    'https://developers.openai.com/api/docs/guides/chatgpt-api-credits',
    'https://github.com/openai/openai-openapi', // says what quantity and quantity_unit are
  ],

  async check(ctx) {
    const today = dayOf(ctx.now);
    await readCosts(ctx, today, today);
    const identity = await optional(() => organization(ctx));
    return { identity, warnings: identity ? [] : ['This key may not read the organization, so CostWire cannot tell which one it belongs to.'] };
  },

  async sync(ctx) {
    const { to } = ctx.range;
    const from = maxDay(ctx.range.from, addDays(to, -HISTORY));
    const gaps = [];
    const identity = await whoIs(gaps, () => organization(ctx));
    const { parts, gaps: missing, unread } = await readParts({ range: { from, to }, older: ctx.older }, {
      split: byDays(DAYS_AT_ONCE), atOnce: 2, read: (part) => readCosts(ctx, part.from, part.to),
    });
    gaps.push(...missing);
    if (from > ctx.range.from) gaps.push({ what: `costs before ${from}`, why: 'OpenAI only shows costs for the past year.' });
    if (!identity) gaps.push({ what: 'organization', why: NO_ACCESS, minor: true });

    const buckets = parts.flatMap((p) => p.answer.buckets);
    const covered = parts.flatMap(({ from: first, to: last, answer }) => {
      if (answer.complete) return [{ from: first, to: last }];
      const read = answer.buckets.map(dayOfBucket).filter(Boolean);
      gaps.push({ what: read.length ? `costs from ${addDays(read.at(-1), 1)} to ${last}` : `costs from ${first} to ${last}`, why: 'CostWire could not read the report to its end.' });
      return read.map((day) => ({ from: day, to: day }));
    });

    const entries = buckets.flatMap((b) => b.results.flatMap((r) => lines(r).map((line) => ({
      day: dayOfBucket(b),
      source: r.project_id ? { kind: 'project', id: r.project_id } : null,
      item: r.line_item,
      ...line,
    }))));
    // Only projects with a charge: an unused one should not turn into an empty app.
    const used = [...new Set(entries.filter((e) => e.source).map((e) => e.source.id))];

    const extra = extras(gaps, () => NO_ACCESS);
    const names = used.length ? await extra('project names', () => projectNames(ctx)) : null;
    const limit = await extra('spend limit', () => spendLimit(ctx));
    // OpenAI gives the limit, not how much of it is used. This month's costs are the closest figure.
    const month = monthStart(to);
    const known = from <= month && parts.filter((p) => p.to >= month).every((p) => p.answer.complete);
    const spent = limit && known ? spentSince(buckets, month) : null;

    return {
      identity,
      sources: used.map((id) => ({ kind: 'project', id, name: names?.get(id) })),
      entries,
      covered,
      unread,
      quotas: spent === null ? [] : [{ id: 'spend_limit', label: 'Monthly spend limit', used: spent, limit, unit: 'USD', period: 'month', resetsAt: `${addMonths(month, 1)}T00:00:00.000Z`, spend: true, after: 'stops' }],
      gaps,
    };
  },

  explain(err) {
    // A blocked IP address or country gets the same codes, and OpenAI's own words are clearer.
    if (/\bIP\b|\bcountry\b/i.test(err.detail ?? '')) return null;
    if (err.status === 401) return 'OpenAI did not accept this key. Check that you copied all of it, and that it is an Admin key (sk-admin-…).';
    if (err.status === 403) return 'This key may not read costs. It needs read access to the Usage API.';
    return null;
  },
});
