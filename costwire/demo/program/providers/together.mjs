// Together AI: the organization's bill as line items per UTC day, with the project behind each
// inference charge. Together works out every amount. It does not return the credit balance.

import { addDays, dayOf, isDay, minDay, monthOf } from '../engine/days.mjs';
import { parseAmount } from '../engine/money.mjs';
import { ProviderError } from '../sync/http.mjs';
import { byPeriod, extras, joined, readParts, whoIs } from '../sync/parts.mjs';
import { defineProvider } from './contract.mjs';

const API = 'https://api.together.ai';
const KEYS_PAGE = `${API}/settings/organization/~current/api-keys`;
const HISTORY = 365; // no limit is documented, so an old month that is refused is left out
const MAX_PAGES = 20;
const WRONG_KEY = 'This is a project key. The bill needs an organization key, which starts with tgo_v1_.';

const get = ({ http, credentials }, path, label, query) => http.json(`${API}${path}`, {
  headers: { authorization: `Bearer ${credentials.key}` },
  label: `Together AI ${label}`,
  query,
});

/** One page of a month's bill. A window is a day; days without usage are not listed. */
async function readPage(ctx, month, query) {
  const page = await get(ctx, '/v1/org/billing/usage', 'usage', {
    month,
    granularity: 'day',
    prorate_fixed_spend: true, // a reservation counts on every day it covers, not on one
    ...query,
  });
  if (!Array.isArray(page?.data) || !page.data.every((w) => Array.isArray(w?.line_items))) {
    throw new ProviderError('Together AI usage: the answer is not a usage report', { kind: 'bad_response' });
  }
  return page;
}

async function readMonth(ctx, month) {
  const windows = [];
  let after;
  for (let n = 0; n < MAX_PAGES; n++) {
    const { data, currency, next_cursor: next } = await readPage(ctx, month, { limit: 100, after });
    windows.push(...data.map((w) => ({ ...w, currency })));
    if (!next) return { windows, complete: true };
    after = next;
  }
  return { windows, complete: false };
}

/** The product, then what sets its price, such as the model. Which of those there are varies. */
function itemOf({ product_name: product, pricing_dimensions: dimensions }) {
  const names = Object.entries(dimensions ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)).map(([, name]) => name);
  return [product, ...names].filter(Boolean).join(', ');
}

/** A line item as ledger lines: the charge, and the free credit that paid for it. */
function lines(line) {
  const charge = { item: itemOf(line), amount: line.cost, kind: line.type === 'fixed' ? 'fee' : 'usage' };
  // Together counts in "the product's native unit" and does not name it. The product mostly does.
  const used = line.type === 'usage' ? { ...charge, quantity: line.quantity, measure: 'units' } : charge;
  // PREPAID and POSTPAID credit is money the organization paid or will pay. Only CREDIT is free.
  if (line.applied_credit?.type !== 'CREDIT') return [used];
  try {
    return [used, { ...charge, kind: 'credit', amount: -parseAmount(line.cost) }];
  } catch {
    return [used]; // unreadable: the contract rejects the charge itself
  }
}

const whoAmI = (ctx) => get(ctx, '/v3/whoami', 'account');

/** The organization behind the key. A project key gets an answer here too, so it is turned away. */
function organizationOf(who) {
  if (who?.type === 'project_api_key') throw new ProviderError(WRONG_KEY, { kind: 'permission' });
  return who?.organization?.id ? { id: who.organization.id, label: who.organization.name } : null;
}

async function projectNames(ctx) {
  const names = new Map();
  let after;
  for (let n = 0; n < MAX_PAGES; n++) {
    const page = await get(ctx, '/v1/projects', 'projects', { limit: 100, after });
    for (const p of page?.data ?? []) names.set(p.id, p.name);
    if (!page?.next_cursor) break;
    after = page.next_cursor;
  }
  return names;
}

export default defineProvider({
  id: 'together',
  name: 'Together AI',
  category: 'ai',
  billing: 'prepaid',
  hosts: ['api.together.ai'],
  credential: {
    type: 'Organization API key',
    fields: [{ name: 'key', label: 'Organization API key', env: 'TOGETHER_ORG_API_KEY', placeholder: 'tgo_v1_…' }],
    create: KEYS_PAGE,
    revoke: KEYS_PAGE,
    steps: [
      'Open the Organization API Keys page. Only an organization admin can, and only after a first credit purchase.',
      'Click Create key and name it CostWire.',
      'Copy the key and paste it here. It starts with tgo_v1_ and is shown only once.',
    ],
    needs: [{ permission: 'Organization API key', why: 'The bill of the whole organization. Project keys are refused.' }],
    reads: ['Daily charges per project and product', 'Project names', 'Organization name and id'],
    power: 'limited',
    warning: 'It cannot run models or reach what is in your projects. Anyone who has it can read your whole bill, and Together says these keys are for managing the organization without listing what else they can do.',
    looksLike: (text) => /^tg[op]_v1_[\w-]{16,}$/.test(text),
    problem: ({ key }) => (/^tgp_v1_/.test(key ?? '') ? WRONG_KEY : null),
  },
  can: { spend: 'reported', splitBy: ['project', 'product'], counts: ['units'], balance: false, quota: false, historyDays: HISTORY, identity: true },
  limits: [
    'Today is not shown. CostWire reads Together\'s figures per day, and those end yesterday (UTC).',
    'Your credit balance is only on Together\'s website. The API does not return it, so CostWire cannot warn you before it reaches $0, when Together refuses requests.',
    'Charges that belong to no project, such as reservations and model storage, are shown for the whole account.',
    'Spend is split by project, not by API key: Together gives the id of a key but not its name.',
  ],
  // The current month runs up to an hour behind and earlier months up to 24 hours. Asked per day,
  // Together answers up to yesterday, so reading more often brings nothing.
  timing: { settleHours: 24, lagHours: 1, firstDays: HISTORY, minMinutes: 180 },
  checkedOn: '2026-12-22',
  docs: [
    'https://docs.together.ai/reference/org-billing-usage',
    'https://docs.together.ai/reference/whoami',
    'https://docs.together.ai/reference/projects-list',
    'https://docs.together.ai/docs/administration/api-keys',
    'https://docs.together.ai/docs/administration/cost-tracking',
    'https://docs.together.ai/docs/administration/credits',
    'https://docs.together.ai/docs/administration/billing',
  ],

  async check(ctx) {
    const identity = organizationOf(await whoAmI(ctx));
    await readPage(ctx, monthOf(ctx.range.to), { limit: 1 }); // proves the key may read the bill
    return { identity };
  },

  async sync(ctx) {
    const gaps = [];
    const who = await whoIs(gaps, () => whoAmI(ctx));
    const identity = who?.unread ? who : organizationOf(who);

    const range = { from: ctx.range.from, to: minDay(ctx.range.to, addDays(dayOf(ctx.now), -1)) };
    const { parts, gaps: missing, unread } = await readParts({ range, older: ctx.older }, {
      split: byPeriod(),
      cut: null, // Together only answers for a whole month
      read: ({ from }) => readMonth(ctx, monthOf(from)),
      what: 'usage',
      refused: 'Together refused these days. It does not say how far back its figures go.',
    });
    const cutOff = parts.filter((p) => !p.answer.complete);
    gaps.push(...missing);
    if (cutOff.length) gaps.push({ what: `part of ${cutOff.map((p) => monthOf(p.from)).join(', ')}`, why: `Together sent more than ${MAX_PAGES} pages for a month.` });

    const entries = [];
    for (const { from, to, answer: { windows } } of parts) {
      for (const { date: day, currency: unit, line_items: items } of windows) {
        if (isDay(day) && (day < from || day > to)) continue;
        for (const line of items) {
          const project = line.attributes?.project_id;
          const source = project ? { kind: 'project', id: project } : null;
          entries.push(...lines(line).map((l) => ({ day, source, unit, ...l })));
        }
      }
    }

    // Only projects with a charge: an unused one should not turn into an empty app.
    const used = [...new Set(entries.filter((e) => e.source).map((e) => e.source.id))];
    const extra = extras(gaps, () => 'Together does not list your projects for this key, so they are shown by id.');
    const names = used.length ? await extra('project names', () => projectNames(ctx)) : null;

    return {
      identity,
      sources: used.map((id) => ({ kind: 'project', id, name: names?.get(id) })),
      entries,
      covered: [...joined(parts.filter((p) => p.answer.complete)), ...cutOff.map(({ from, to }) => ({ from, to, state: 'partial', reason: 'truncated' }))],
      gaps,
      unread,
    };
  },

  explain(err) {
    if (err.status === 401) return 'Together did not accept this key. It may be revoked, expired or not copied in full.';
    if (err.status === 403) return 'This key may not read the bill. It needs an organization key, which starts with tgo_v1_.';
    return null;
  },
});
