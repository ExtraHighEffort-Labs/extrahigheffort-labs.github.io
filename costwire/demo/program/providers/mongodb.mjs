// MongoDB Atlas: what every project and cluster cost on every day, from the lines of its invoices.
//
// Atlas adds to the invoice of the current month every day, so that one is read like the finished
// ones. Amounts are whole cents. Whether a discount is already taken off is not certain: the page
// about the report says it is, the description of the API says the amount is price times quantity.

import { dayOf, isDay, maxDay, minDay } from '../engine/days.mjs';
import { AmountError, parseAmount, sum } from '../engine/money.mjs';
import { mapLimit, ProviderError } from '../sync/http.mjs';
import { around, extras } from '../sync/parts.mjs';
import { defineProvider, isPriced } from './contract.mjs';

const API = 'https://cloud.mongodb.com/api';
const VERSION = 'application/vnd.atlas.2023-01-01+json';
const ACCOUNTS_PAGE = 'https://cloud.mongodb.com/go?l=https%3A%2F%2Fcloud.mongodb.com%2Fv2%23%2Forg%2F%3Corganization%3E%2Faccess%2FserviceAccounts';
const HISTORY = 365;
const PER_PAGE = 500; // the most Atlas allows
const MAX_PAGES = 10;
const LARGEST_INVOICE = 64 * 1024 * 1024; // of JSON. An invoice comes in one piece, however many lines it has
const DAY = 86_400_000;
const PARTIAL = { state: 'partial', reason: 'truncated' };

const dayIn = (moment) => String(moment).slice(0, 10); // Atlas writes every date in UTC

/** The last day of a period that ends at this moment, or null when the moment cannot be read. */
function lastDayOf(end) {
  const last = Date.parse(end) - 1;
  return Number.isFinite(last) ? dayOf(new Date(last)) : null;
}

/** The days an invoice is for, or null when Atlas does not say. */
function daysOf({ startDate, endDate }) {
  const days = { from: dayIn(startDate), to: lastDayOf(endDate) };
  return isDay(days.from) && isDay(days.to) && days.from <= days.to ? days : null;
}

/** Trade the client ID and secret for a token that works for an hour, and return a way to read. */
async function open({ http, credentials }) {
  const login = Buffer.from(`${credentials.clientId}:${credentials.clientSecret}`).toString('base64');
  http.hide(login);
  const answer = await http.json(`${API}/oauth/token`, {
    method: 'POST',
    headers: { authorization: `Basic ${login}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
    label: 'MongoDB Atlas sign-in',
  });
  const token = answer?.access_token;
  if (!token) throw new ProviderError('MongoDB Atlas sign-in: the answer has no token', { kind: 'bad_response' });
  http.hide(token);
  return (path, label, options) => http.json(`${API}/atlas/v2${path}`, { headers: { authorization: `Bearer ${token}`, accept: VERSION }, label: `MongoDB Atlas ${label}`, ...options });
}

/** A service account belongs to exactly one organization. */
async function readOrganization(get) {
  const { results } = await get('/orgs', 'organization') ?? {};
  const found = Array.isArray(results) ? results.find((o) => o.id && !o.isDeleted) : null;
  if (!found) throw new ProviderError('MongoDB Atlas organization: this service account belongs to none', { kind: 'bad_response' });
  return { id: found.id, label: found.name };
}

/** All invoices of the organization, newest first and without their lines. `cut`: there are more. */
async function listInvoices(get, organization) {
  const invoices = [];
  for (let pageNum = 1; pageNum <= MAX_PAGES; pageNum++) {
    const page = await get(`/orgs/${organization.id}/invoices`, 'invoices', { query: { viewLinkedInvoices: false, itemsPerPage: PER_PAGE, pageNum } });
    if (!Array.isArray(page?.results)) throw new ProviderError('MongoDB Atlas invoices: the answer is not a list', { kind: 'bad_response' });
    invoices.push(...page.results);
    if (page.results.length < PER_PAGE) return { invoices, cut: false };
  }
  return { invoices, cut: true };
}

async function readInvoice(get, organization, id, most) {
  const invoice = await get(`/orgs/${organization.id}/invoices/${id}`, 'invoice', { most });
  // One without charges may leave its lines out. One with charges may not.
  const lineItems = invoice?.lineItems ?? (invoice?.subtotalCents ? null : []);
  if (!invoice?.id || !Array.isArray(lineItems)) throw new ProviderError('MongoDB Atlas invoice: its lines are missing', { kind: 'bad_response' });
  return { ...invoice, lineItems };
}

/**
 * These invoices with their lines. Without the one of today nothing is known about this month, so
 * that one has to work. An older one that cannot be read leaves out its days, and nothing else.
 */
async function readInvoices(get, organization, heads, { gaps, today }) {
  const extra = extras(gaps);
  const missing = [];
  const again = [];
  const large = [];
  const read = async (head, most) => {
    try {
      return await readInvoice(get, organization, head.id, most);
    } catch (err) {
      if (err.tooLarge && !most) {
        large.push(head);
        return null;
      }
      const days = daysOf(head);
      if (!days || days.to >= today) throw err;
      missing.push({ ...days, updated: dayIn(head.updated) });
      return extra(`invoice from ${days.from} to ${days.to}`, () => Promise.reject(err), { minor: false, later: () => !err.tooLarge && again.push(days) });
    }
  };
  const invoices = await mapLimit(heads, 4, (head) => read(head));
  // One of these takes a lot of memory, so they are read one after the other.
  for (const head of large) invoices[heads.indexOf(head)] = await read(head, LARGEST_INVOICE);
  return { invoices: invoices.filter(Boolean), missing, again };
}

/** Cents as dollars. What cannot be read goes on as it is: the contract rejects it. */
function dollars(cents) {
  try {
    return parseAmount(cents, { shift: -2 });
  } catch (err) {
    if (!(err instanceof AmountError)) throw err;
    return cents;
  }
}
const negative = (amount) => (typeof amount === 'bigint' ? -amount : amount);
const minOf = (a, b) => (a < b ? a : b);

// Credit is a line below zero. A line that lasts longer than a day is a charge for a period, not
// for use on the day it starts.
const kindOf = (line) => {
  if (line.totalPriceCents < 0) return 'credit';
  return Date.parse(line.endDate) - Date.parse(line.startDate) > DAY ? 'fee' : 'usage';
};

// Atlas bills whole cents, so a small amount says little about the price of a unit.
const isCharged = ({ quantity, unitPriceDollars, totalPriceCents }) => isPriced({ quantity, price: unitPriceDollars, amount: Number(totalPriceCents) / 100 });
const itemOf = (line) => [line.sku, line.clusterName].filter(Boolean).join(', ');

// A payment that was undone. The same use has to be paid again in another way, so it still costs.
const UNDONE = new Set(['REFUNDED', 'PENDING_REVERSAL']);

/** Credit that MongoDB took off a finished invoice without a line of its own, below zero. */
function otherCredit({ statusName, creditsCents, lineItems }) {
  if (statusName === 'PENDING') return 0n;
  const listed = lineItems.map((line) => dollars(line.totalPriceCents)).filter((amount) => typeof amount === 'bigint' && amount < 0n);
  const all = negative(dollars(creditsCents ?? 0));
  return typeof all === 'bigint' ? minOf(0n, all - sum(listed)) : all;
}

/** Everything on an invoice: its lines, the sales tax, and money that came back. */
function entriesOf(invoice) {
  // What is on one line of CostWire has a quantity only if that is right for all of it.
  const lineOf = (line) => [dayIn(line.startDate), line.groupId, itemOf(line)].join('\n');
  const unclear = new Set(invoice.lineItems.filter((line) => !isCharged(line)).map(lineOf));
  const isCounted = (line) => kindOf(line) === 'usage' && !/support/i.test(line.sku) && !unclear.has(lineOf(line));
  const entries = invoice.lineItems.map((line) => ({
    day: dayIn(line.startDate),
    source: line.groupId ? { kind: 'project', id: line.groupId, name: line.groupName } : null,
    item: itemOf(line),
    amount: dollars(line.totalPriceCents),
    unit: 'USD',
    kind: kindOf(line),
    ...(isCounted(line) ? { quantity: line.quantity, measure: line.unit } : {}),
  }));
  // While the month runs, the tax still grows with it.
  if (invoice.statusName !== 'PENDING' && invoice.salesTaxCents != null) {
    entries.push({ day: lastDayOf(invoice.endDate), source: null, item: 'Sales tax', amount: dollars(invoice.salesTaxCents), unit: 'USD', kind: 'tax' });
  }
  const credit = otherCredit(invoice);
  if (credit !== 0n) entries.push({ day: lastDayOf(invoice.endDate), source: null, item: 'Credit', amount: credit, unit: 'USD', kind: 'credit' });
  // MongoDB dropped this invoice, and gave back what was already paid: it cost nothing. When it
  // was dropped says nothing about when it cost something, and Atlas may change that date again.
  if (invoice.statusName === 'FORGIVEN') {
    const known = entries.filter((e) => typeof e.amount === 'bigint');
    return [...entries, ...known.map((e) => ({ ...e, item: 'Forgiven by MongoDB', kind: 'refund', amount: -e.amount, quantity: null }))];
  }
  const undone = new Set((invoice.payments ?? []).filter((p) => UNDONE.has(p.statusName)).map((p) => p.id));
  const refunds = (invoice.refunds ?? []).map((r) => ({
    day: dayIn(r.created), source: null, unit: 'USD', amount: negative(dollars(r.amountCents)),
    ...(undone.has(r.paymentId) ? { item: 'Refund, to be paid in another way', kind: 'memo' } : { item: 'Refund', kind: 'refund' }),
  }));
  return [...entries, ...refunds];
}

export default defineProvider({
  id: 'mongodb',
  name: 'MongoDB Atlas',
  category: 'cloud',
  billing: 'postpaid',
  hosts: ['cloud.mongodb.com'],
  credential: {
    type: 'Service account with Organization Billing Viewer',
    fields: [
      { name: 'clientId', label: 'Client ID', env: 'MONGODB_BILLING_CLIENT_ID', secret: false, placeholder: 'mdb_sa_id_…' },
      { name: 'clientSecret', label: 'Client secret', env: 'MONGODB_BILLING_CLIENT_SECRET', placeholder: 'mdb_sa_sk_…', help: 'Atlas shows it once, when you create the service account.' },
    ],
    create: ACCOUNTS_PAGE,
    revoke: ACCOUNTS_PAGE,
    steps: [
      'In Atlas, open Applications under Identity & Access. You have to be an Organization Owner.',
      'Choose Add new, then Service Account. Name it CostWire and choose when the secret expires: after 365 days at most.',
      'Under Organization Permissions, choose only Organization Billing Viewer. Then choose Create.',
      'Copy the client ID and the client secret, and paste both here. The secret is shown only once.',
      'Back in Atlas, choose Add Access List Entry, then Use Current IP Address, then Save. Atlas only answers addresses on that list.',
    ],
    needs: [{ permission: 'Organization Billing Viewer', why: 'Reads your invoices, with a line per day, project and cluster.' }],
    reads: ['Invoices and their lines', 'Project and cluster names', 'Organization name and id'],
    power: 'read-only',
    warning: 'It can only read. Someone who has it can see your invoices, and the settings and members of your organization. It does not reach the data in your clusters.',
    looksLike: (text) => /^mdb_sa_(id_[0-9a-fA-F]{24}|sk_[\w-]{20,})$/.test(text),
    problem: ({ clientId }) => (/^mdb_sa_id_[0-9a-fA-F]{24}$/.test(clientId ?? '') ? null
      : 'This is not the client ID of a service account, which starts with mdb_sa_id_. An Atlas API key or a database user does not work here.'),
  },
  options: [{
    name: 'marketplace', label: 'Atlas is billed through AWS, Google Cloud, Azure or Vercel', env: 'MONGODB_MARKETPLACE', kind: 'switch',
    help: 'Turn this on if that bill is in CostWire too. The cost then counts once, on that bill, and here you still see what each project used.',
  }],
  can: { spend: 'reported', splitBy: ['project', 'cluster', 'service'], counts: ['units the provider names'], balance: false, quota: false, historyDays: HISTORY, identity: true },
  limits: [
    'Atlas adds most charges the day after. Data transfer, private endpoints and backups can take a few days longer. CostWire adds sales tax once the month is over.',
    'If you pay for Atlas through AWS, Google Cloud, Azure or Vercel, the same cost is on that bill too. If you connect both, turn on the switch above, or it counts twice.',
    'If you have a contract, what you really pay can be lower or higher than what you used, for example when you use less than a monthly commitment. The invoice MongoDB emails you has the amount.',
    'What a prepaid contract covers is taken off again as credit, and what you paid for the contract is not on these invoices. To see what your apps used, look at the amount before credits. One credit counts as one dollar.',
    'Atlas does not say through its API how much credit you have left.',
    'If your organization pays for linked organizations, connect each of them on its own.',
    'A client secret expires after a year at most. CostWire then stops reading until you paste a new one.',
  ],
  // Most charges are posted the day after. Some come "in the following days", which MongoDB does not
  // put a number on, so a day counts as final after three. A sync needs a few requests, far below
  // Atlas's limits.
  timing: { settleHours: 72, lagHours: 24, firstDays: HISTORY, minMinutes: 360 },
  checkedOn: '2026-12-22',
  docs: [
    'https://www.mongodb.com/docs/api/doc/atlas-admin-api-v2/operation/operation-getorginvoice',
    'https://www.mongodb.com/docs/api/doc/atlas-admin-api-v2/operation/operation-listorginvoices',
    'https://www.mongodb.com/docs/atlas/billing/invoices/',
    'https://www.mongodb.com/docs/atlas/billing/focus-report/',
    'https://www.mongodb.com/docs/atlas/billing/subscriptions/',
    'https://www.mongodb.com/docs/atlas/reference/faq/billing/',
    'https://www.mongodb.com/docs/atlas/configure-api-access/',
    'https://www.mongodb.com/docs/atlas/tutorial/rotate-service-account-secrets/',
    'https://www.mongodb.com/docs/atlas/api/service-accounts/generate-oauth2-token/',
    'https://www.mongodb.com/docs/atlas/reference/user-roles/',
    'https://www.mongodb.com/docs/atlas/reference/api-errors/',
    'https://www.mongodb.com/docs/atlas/api/api-rate-limit/',
  ],

  async check(ctx) {
    const get = await open(ctx);
    const organization = await readOrganization(get);
    await get(`/orgs/${organization.id}/invoices`, 'invoices', { query: { viewLinkedInvoices: false, itemsPerPage: 1 } }); // proves the role may read billing
    return { identity: organization };
  },

  async sync(ctx) {
    const { from, to } = ctx.range;
    const get = await open(ctx);
    const organization = await readOrganization(get);
    const { invoices, cut } = await listInvoices(get, organization);
    const gaps = cut ? [{ what: 'older invoices', why: 'CostWire reads the newest 5,000 invoices.' }] : [];
    // An invoice that was dropped lately cost nothing on the days it is for, however long ago they
    // are. Reading days again takes everything on them, so all of them from there on are read.
    const dropped = invoices.filter((i) => i.statusName === 'FORGIVEN' && (i.updated ?? to) >= from);
    const since = [ctx.older, ...dropped.map(daysOf)].filter(Boolean).map((days) => days.from).reduce(minDay, from);
    // A refund can come long after the month it is for, so an old invoice that changed counts too.
    const wanted = invoices.filter((i) => (lastDayOf(i.endDate) ?? to) >= since || (i.updated ?? to) >= since);
    const { invoices: read, missing, again } = await readInvoices(get, organization, wanted, { gaps, today: to });
    // Oldest first, so a project that was renamed ends up with the name it has now.
    const all = read.reverse().flatMap(entriesOf).filter(({ day }) => !isDay(day) || (day >= since && day <= to));
    const entries = ctx.options.marketplace === 'yes' ? all.map((e) => ({ ...e, kind: 'memo' })) : all;
    return {
      identity: organization,
      // Only projects with a cost: an unused one should not turn into an empty app.
      sources: entries.filter((e) => e.source && e.amount !== 0n).map((e) => e.source),
      entries,
      covered: [
        { from: since, to, ...(cut ? PARTIAL : {}) },
        // One from before these days was only wanted for a refund, which is as new as its last change.
        ...missing.map((days) => (days.to >= since ? { from: maxDay(days.from, since), to: days.to } : { from: days.updated, to: days.updated })).map((days) => ({ ...days, ...PARTIAL })),
      ],
      unread: around(again),
      gaps,
    };
  },

  explain(err) {
    const code = err.body?.errorCode ?? '';
    if (/WHITELIST|ACCESS_LIST|access list/i.test(`${code} ${err.detail ?? ''}`)) return 'Atlas does not answer this IP address. Add it to the access list of the service account.';
    // Atlas answers 401 to a missing role as well, not only to a wrong secret.
    if (code && [401, 403].includes(err.status)) return 'This service account may not read billing. In Atlas, give it the role Organization Billing Viewer.';
    if (/credentials/i.test(err.detail ?? '')) return 'Atlas did not accept this client ID and secret. The secret may have expired, or one of the two was not copied in full.';
    return null;
  },
});
