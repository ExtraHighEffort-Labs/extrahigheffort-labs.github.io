// Supabase: the invoices of one organization, each on the day it was issued.
//
// Supabase bills an organization once a month, and its API has no cost per day or per project. An
// invoice stays whole here: dividing it over days or projects would be a guess. What does have a
// project is the hourly price of its database, so that is listed next to it.

import { dayOf, diffDays, isDay, isMoment } from '../engine/days.mjs';
import { AmountError, abs, parseAmount, scale } from '../engine/money.mjs';
import { ProviderError, mapLimit } from '../sync/http.mjs';
import { extras } from '../sync/parts.mjs';
import { defineProvider } from './contract.mjs';

const API = 'https://api.supabase.com';
const TOKENS_PAGE = 'https://supabase.com/dashboard/account/tokens';
const HISTORY = 400;
const MAX_PAGES = 20;
const LONGEST = 60 * 86_400_000; // one question about usage may span 60 days
const PARTNERS = new Set(['aws_marketplace', 'vercel_marketplace']); // who can send the bill instead of Supabase

// Usage that is counted in the same unit as what the plan includes. Storage and disks are left
// out: they are added up in GB-hours, and Supabase does not say if the included amount is too.
const COUNTED = new Set(['egress', 'monthly_active_users', 'function_invocations', 'realtime_messages', 'realtime_peak_connections', 'image_transformations', 'logs_ingested', 'logs_queried']);

// What happens to usage past the included amount. 'billed_in_future' is neither: it is free for now.
const AFTER = { __proto__: null, billed: 'billed', fair_use: 'stops', service_restriction: 'stops' };

const get = ({ http, credentials }, path, label, query) => http.json(`${API}${path}`, {
  headers: { authorization: `Bearer ${credentials.token}` },
  label: `Supabase ${label}`,
  query,
});

/** The organization to read. When the token reaches several, only the user can say which one. */
async function readOrganization(ctx) {
  const all = await get(ctx, '/v1/organizations', 'organizations');
  if (!Array.isArray(all)) throw new ProviderError('Supabase organizations: the answer is not a list', { kind: 'bad_response' });
  const wanted = ctx.options.organization;
  const found = wanted ? all.filter((o) => o.slug === wanted || o.name === wanted) : all;
  if (found.length === 1) return found[0];
  const names = all.map((o) => `${o.name} (${o.slug})`).join(', ');
  const problem = !all.length ? 'This token cannot see any organization.'
    : !found.length ? `This token cannot see an organization called "${wanted}". It can see: ${names}.`
      : wanted ? `Several organizations are called "${wanted}". Enter the slug of the one you want: ${names}.`
        : `This token can see several organizations: ${names}. Enter the one you want under Organization.`;
  throw new ProviderError(problem, { kind: 'rejected' });
}

/**
 * Every page of a list. Each answer has the path of the next one. An invoice that is issued while
 * they are read moves the others along by one, so the same one can come twice.
 */
async function list(ctx, gaps, path, label, query) {
  const items = new Map();
  let next = path;
  for (let page = 0; next && page < MAX_PAGES; page++) {
    const answer = await get(ctx, next, label, page ? undefined : query);
    // An answer in another shape must not pass for an organization without invoices.
    if (!Array.isArray(answer?.data)) throw new ProviderError(`Supabase ${label}: the answer is not a list`, { kind: 'bad_response' });
    for (const item of answer.data) items.set(item.id ?? items.size, item);
    next = answer.links?.next;
  }
  if (next) gaps.push({ what: `some ${label}`, why: `Supabase has more than ${MAX_PAGES} pages of them.` });
  return [...items.values()];
}

/** An amount, or undefined when it cannot be read. */
function read(amount) {
  try {
    return parseAmount(amount);
  } catch (err) {
    if (!(err instanceof AmountError)) throw err;
    return undefined;
  }
}

/** Money taken off an invoice. An amount that cannot be read goes on as it is, and is rejected. */
const off = (amount) => { const taken = read(amount); return taken === undefined ? amount : -abs(taken); };

/** The UTC day of a moment. Supabase may write it with the offset of another time zone. */
const dayAt = (moment) => (isMoment(moment) ? dayOf(new Date(moment)) : String(moment).slice(0, 10));

/** How many days of the month two days are apart, when they count as the same one. Only the last days of a month can shift. */
function sameDayOfMonth(a, b) {
  const [one, other] = [Number(a.slice(8)), Number(b.slice(8))];
  const last = Math.max(one, other) >= 28;
  const apart = last ? Math.min(Math.abs(one - other), 31 - Math.abs(one - other)) : Math.abs(one - other);
  return apart <= (last ? 3 : 1) ? apart : null;
}

/**
 * The invoices that come every month. Supabase issues one on the day the billing cycle starts again.
 * Changing the plan moves that day, so an invoice with another one a month before or after it counts
 * as well. Any other was for something bought once, like credits. Those can be bought around the same
 * day, so only one invoice is the monthly one: the nearest to that day, or else the one that costs
 * about as much as in other months.
 */
function monthlyOnes(invoices, cycle) {
  if (cycle && diffDays(...cycle) > 31) return new Set();
  const aMonthApart = (a, b) => { const apart = Math.abs(diffDays(a, b)); return apart >= 27 && apart <= 32; };
  const found = invoices.filter((i) => isDay(i.day)).flatMap((invoice) => {
    const apart = (cycle && sameDayOfMonth(invoice.day, cycle[0]))
      ?? invoices.filter((other) => isDay(other.day) && aMonthApart(invoice.day, other.day)).map((other) => sameDayOfMonth(invoice.day, other.day)).find((days) => days !== null) ?? null;
    return apart === null ? [] : [{ invoice, apart, amount: Number(read(invoice.attributes.amount_due) ?? 0n) }];
  }).sort((a, b) => (a.invoice.day < b.invoice.day ? -1 : 1));
  if (!cycle && !found.length) return new Set(invoices); // nothing to go by: a plan is likelier than credits

  const groups = [];
  for (const one of found) {
    const before = groups.at(-1);
    if (before && diffDays(before[0].invoice.day, one.invoice.day) <= 3) before.push(one);
    else groups.push([one]);
  }
  const alone = groups.filter((group) => group.length === 1).flat();
  return new Set(groups.map((group) => {
    const far = (other) => Math.abs(diffDays(group[0].invoice.day, other.invoice.day));
    const usual = alone.length ? alone.reduce((a, b) => (far(b) < far(a) ? b : a)).amount : 0;
    return group.sort((a, b) => a.apart - b.apart || Math.abs(a.amount - usual) - Math.abs(b.amount - usual))[0].invoice;
  }));
}

/**
 * What was charged for an invoice. That is what is due: what prepaid credits, the balance of the
 * organization or a credit note covered is off it already. Supabase describes it as "left to pay",
 * though, so it might drop to nothing once an invoice is paid. A card that paid gives that away.
 * `total` is not used otherwise, because Supabase's reference and its own dashboard disagree on
 * whether credits and tax are in it.
 */
function chargeOf({ attributes: invoice }) {
  const [due, total, credits, notes] = [invoice.amount_due, invoice.total, invoice.prepaid_credits_applied, invoice.credit_notes_applied].map(read);
  if (invoice.status !== 'paid' || due !== 0n || total === undefined) return { amount: invoice.amount_due };
  const rest = total - abs(credits ?? 0n) - abs(notes ?? 0n);
  if (rest <= 0n) return { amount: due };
  return invoice.payment_details ? { amount: rest, doubt: 'card' } : { amount: due, doubt: 'balance' };
}

/** An invoice at what it cost. Credits and credit notes are only shown. */
function linesOf({ attributes: invoice, charge, day }, kind) {
  const line = { day, source: null, unit: 'USD' };
  return [
    { ...line, item: 'Invoice', amount: charge.amount, kind },
    { ...line, item: 'Refund', amount: off(invoice.amount_refunded), kind: 'refund' },
    { ...line, item: 'Paid with prepaid credits', amount: off(invoice.prepaid_credits_applied), kind: 'memo' },
    { ...line, item: 'Credit note', amount: off(invoice.credit_notes_applied), kind: 'memo' },
  ];
}

/** The plan: its billing cycle, the prices that apply now and what is included. */
async function readPlan(ctx, path) {
  const answer = await get(ctx, `${path}/billing/subscription`, 'plan');
  const plan = answer?.data?.attributes;
  const cycle = [plan?.billing_cycle?.start, plan?.billing_cycle?.end].map(dayAt);
  if (!Array.isArray(plan?.rates) || !cycle.every(isDay)) throw new ProviderError('Supabase plan: the answer has no prices or billing cycle', { kind: 'bad_response' });
  return { ...plan, cycle, rates: plan.rates.filter((r) => !(Date.parse(r.effective_to) <= ctx.now)) };
}

/** What the plan includes for the whole organization, and how much of it this billing cycle used. */
async function readIncluded(ctx, gaps, extra, path, { rates, billing_cycle: { start, end } }) {
  const included = rates.filter((r) => r.included?.scope === 'organization' && COUNTED.has(r.meter));
  if (!included.length) return [];
  if (ctx.now - Date.parse(start) > LONGEST) {
    gaps.push({ what: 'included usage', why: 'Your billing cycle is longer than the 60 days that Supabase adds up at once.', minor: true });
    return [];
  }
  const meters = [...new Set(included.map((r) => r.meter))];
  const window = { start_at: start, end_at: ctx.now.toISOString() };
  const used = new Map(await mapLimit(meters, 4, async (meter) => [meter, await extra(`included usage of ${meter.replaceAll('_', ' ')}`, async () => {
    const { quantity, variants } = (await get(ctx, `${path}/usage/meters/${meter}`, 'usage', window)).data.attributes.summary;
    return { quantity, variants };
  })]));
  return included.filter((r) => used.get(r.meter)).map((r) => {
    const { quantity, variants } = used.get(r.meter);
    const mine = r.variant ? variants.find((v) => v.variant === r.variant)?.quantity ?? 0 : quantity; // a variant nobody used is not listed
    return {
      id: `included:${r.meter}${r.variant ? `:${r.variant}` : ''}`,
      label: r.display_name,
      used: mine / r.unit.base_units,
      limit: r.included.quantity / r.unit.base_units,
      unit: r.unit.name,
      period: 'billing period',
      resetsAt: end,
      after: AFTER[r.overage_behaviour],
    };
  });
}

/** What an hour costs, less the discounts on this price. Those of a fixed amount are for a whole billing cycle. */
const perHour = ({ price, discounts }) => (discounts ?? []).filter((d) => d.type === 'percentage')
  .reduce((amount, { percent }) => scale(amount, 100_000_000_000n - parseAmount(percent), 100_000_000_000n), parseAmount(price.unit_price));

/** Every database and what it costs per hour at its size. A paused project costs no compute. */
async function readDatabases(ctx, gaps, path, rates) {
  const projects = await list(ctx, gaps, `${path}/projects`, 'projects', { 'page[size]': 100 });
  return projects.filter((p) => p.attributes.status !== 'REMOVED').flatMap(({ id, attributes: { name, status, databases } }) => databases.filter((d) => d.status !== 'REMOVED').map((d) => {
    const replica = d.type === 'READ_REPLICA';
    const running = status !== 'INACTIVE';
    const rate = rates.find((r) => r.meter === (replica ? 'replica_compute_hours' : 'compute_hours') && r.variant === d.infra_compute_size);
    const hourly = running && rate?.price?.model === 'unit' && rate.unit.base_units === 1;
    return {
      id: d.identifier,
      name,
      kind: replica ? 'read replica' : 'database',
      state: running ? 'running' : 'stopped',
      perHour: hourly ? perHour(rate) : null,
      unit: 'USD',
      source: { kind: 'project', id },
    };
  }));
}

export default defineProvider({
  id: 'supabase',
  name: 'Supabase',
  category: 'hosting',
  billing: 'postpaid',
  hosts: ['api.supabase.com'],
  credential: {
    type: 'Scoped access token',
    fields: [{ name: 'token', label: 'Access token', env: 'SUPABASE_BILLING_TOKEN', placeholder: 'sbp_fc…' }],
    create: TOKENS_PAGE,
    revoke: TOKENS_PAGE,
    steps: [
      'Open the access tokens page of your Supabase account and generate a new token.',
      'Scope it to the organization whose invoices you want to see.',
      'Set the permissions Organizations, Organization Billing And Invoices, and Organization projects to Read only. Leave everything else off.',
      'Create the token and paste it here. It should start with sbp_fc. Any other one has full access to your account.',
    ],
    needs: [
      { permission: 'Organizations: Read only', why: 'Which organization the token belongs to.' },
      { permission: 'Organization Billing And Invoices: Read only', why: 'Invoices, your plan, its prices and what you used of it.' },
      { permission: 'Organization projects: Read only', optional: true, why: 'The size of each database, for its price per hour. Invoices arrive without it.' },
    ],
    reads: ['Invoices', 'Plan, prices and included usage', 'Projects and the size of their databases', 'Organization name'],
    power: 'read-only',
    warning: 'With these permissions the token cannot change or buy anything, but anyone who has it can see your invoices, the brand and last four digits of your card, and the names of your projects.',
    looksLike: (text) => /^sbp_\w{20,}$/.test(text),
  },
  options: [{
    name: 'organization',
    label: 'Organization',
    env: 'SUPABASE_BILLING_ORG',
    placeholder: 'Name or slug',
    help: 'Only needed when the token can see more than one organization.',
  }],
  can: { spend: 'reported', splitBy: [], balance: false, quota: true, historyDays: HISTORY, identity: true },
  limits: [
    'Supabase reports no cost per project or per day. You see one amount per invoice, on the day it was issued.',
    'What you used since the last invoice is not in your spend yet. Supabase bills it on the next one, and a forecast expects that one to be as high as the last.',
    'Buying credits makes an invoice of its own, and CostWire counts it on that day. What those credits pay for later is not counted again.',
    'A refund is taken off on the day of the invoice it belongs to. Supabase does not say when it was made.',
    'Your credit balance and the upcoming invoice are not in Supabase\'s API.',
    'If AWS or Vercel bills you for Supabase, those invoices are shown but not added to your spend, because the same cost is on the other bill. Invoices you paid to Supabase by card still count.',
    'Supabase marks the billing part of its API as alpha, so it can change without notice.',
  ],
  // A year of invoices fits in one answer, so every sync reads all of them again. How long a new
  // one takes to show up is not published. The extra day is a margin.
  timing: { settleHours: 24, firstDays: HISTORY, refreshDays: HISTORY, minMinutes: 360, perSecond: 2 },
  checkedOn: '2026-12-22',
  docs: [
    'https://supabase.com/docs/reference/api/v2-list-organization-invoices',
    'https://supabase.com/docs/reference/api/v2-get-organization-billing-subscription',
    'https://supabase.com/docs/reference/api/v2-get-organization-usage-meter',
    'https://supabase.com/docs/reference/api/v2-list-organization-projects',
    'https://supabase.com/docs/reference/api/v1-list-all-organizations',
    'https://supabase.com/docs/reference/api/introduction',
    'https://supabase.com/docs/guides/platform/personal-access-tokens',
    'https://supabase.com/docs/guides/platform/your-monthly-invoice',
    'https://supabase.com/docs/guides/platform/credits',
    'https://supabase.com/docs/guides/platform/manage-your-usage/compute',
  ],

  async check(ctx) {
    const { slug, name } = await readOrganization(ctx);
    await get(ctx, `/v2/organizations/${slug}/billing/invoices`, 'invoices', { 'page[limit]': 1 });
    const scoped = ctx.credentials.token.startsWith('sbp_fc');
    return {
      identity: { id: slug, label: name },
      warnings: scoped ? [] : ['This token has full access to your Supabase account. CostWire only needs to read: create a scoped one, which starts with sbp_fc.'],
    };
  },

  async sync(ctx) {
    const { from, to } = ctx.range;
    const { slug, name } = await readOrganization(ctx);
    const path = `/v2/organizations/${slug}`;
    const gaps = [];
    const invoices = (await list(ctx, gaps, `${path}/billing/invoices`, 'invoices', { start_at: `${from}T00:00:00Z` }))
      .filter((i) => i.attributes.status !== 'void')
      .map((i) => ({ ...i, day: dayAt(i.attributes.invoice_date), charge: chargeOf(i) }))
      .filter(({ day }) => !isDay(day) || (day >= from && day <= to));
    let whole = !gaps.length;

    // Most of these parts are marked as alpha. If one changes shape, the invoices still count.
    const lenient = extras(gaps, (err) => (err.status === 403 ? 'This token may not read them.' : null));
    const extra = (what, get, options) => lenient(what, async () => {
      try {
        return await get();
      } catch (err) {
        if (!(err instanceof TypeError) && err.kind !== 'bad_response') throw err;
        throw new ProviderError('Supabase has changed this part of its API.', { kind: 'bad_response' });
      }
    }, options);

    // The same cost is on the bill of the partner. The plan says who sends the bill now, so an
    // earlier invoice that was paid to Supabase by card still counts.
    const byOthers = invoices.filter((i) => !i.attributes.payment_details);
    const plan = await extra('prices and included usage', () => readPlan(ctx, path), { later: () => { whole &&= !byOthers.length; } });
    const elsewhere = new Set(PARTNERS.has(plan?.billed_via) ? byOthers : []);
    if (!plan && byOthers.length) gaps.push({ what: 'who sends the bill', why: 'CostWire could not read your plan. If AWS or Vercel bills you for Supabase and you have connected that account too, this cost counts twice.' });

    const monthly = monthlyOnes(invoices, plan?.cycle);
    const doubted = (doubt) => invoices.filter((i) => i.charge.doubt === doubt && !elsewhere.has(i)).map((i) => i.day).sort().join(', ');
    if (doubted('card')) gaps.push({ what: `invoices of ${doubted('card')}`, why: 'Supabase says that nothing was due, but a card paid them. CostWire counts their total without credits. Please compare it with the invoices.' });
    if (doubted('balance')) gaps.push({ what: `invoices of ${doubted('balance')}`, why: 'They are paid and nothing was due, so the balance of your organization may have covered them. CostWire does not count them.' });

    return {
      identity: { id: slug, label: name },
      entries: invoices.flatMap((i) => {
        const lines = linesOf(i, monthly.has(i) || !isDay(i.day) ? 'fee' : 'purchase');
        return elsewhere.has(i) ? lines.map((line) => ({ ...line, kind: 'memo' })) : lines;
      }),
      covered: [{ from, to, ...(whole ? {} : { state: 'partial', reason: 'truncated' }) }],
      quotas: plan && await extra('included usage', () => readIncluded(ctx, gaps, extra, path, plan)),
      resources: await extra('projects', () => readDatabases(ctx, gaps, path, plan?.rates ?? [])),
      gaps,
    };
  },

  explain(err) {
    if (err.status === 401) return 'Supabase did not accept this token. Check that you copied all of it, and that it has not expired.';
    if (err.status === 403) return 'This token may not read invoices. It needs the permissions Organizations and Organization Billing And Invoices, both Read only, for your organization.';
    return null;
  },
});
