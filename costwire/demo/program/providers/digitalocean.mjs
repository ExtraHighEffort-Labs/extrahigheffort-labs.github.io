// DigitalOcean: what every project cost on every day, before and after discounts and credits.
//
// The cost report splits a day by project or by product, never by both. CostWire asks for
// projects, because that is where people keep the parts of one app together.

import { addMonths, isDay, maxDay, monthStart } from '../engine/days.mjs';
import { AmountError, parseAmount, sum } from '../engine/money.mjs';
import { ProviderError, mapLimit, optional } from '../sync/http.mjs';
import { around, byDays, extras, readParts, whoIs } from '../sync/parts.mjs';
import { defineProvider } from './contract.mjs';

const API = 'https://api.digitalocean.com/v2';
const TOKENS_PAGE = 'https://cloud.digitalocean.com/account/api/tokens';
const FIRST_DAY = '2025-12-01'; // the report has nothing older
const WINDOW = 31; // the most days one request may ask for
const MAX_PAGES = 20;
const MAX_INVOICES = 100;
const RECENT = 45; // days read again on every sync
const NO_PROJECT = 'No project';
const PARTIAL = { state: 'partial', reason: 'truncated' };
const ENVIRONMENTS = { __proto__: null, Production: 'production', Staging: 'staging', Development: 'development' };

const get = ({ http, credentials }, path, label, query) => http.json(path.startsWith('https://') ? path : `${API}${path}`, {
  headers: { authorization: `Bearer ${credentials.token}` },
  label: `DigitalOcean ${label}`,
  query,
});

/** One period per day (or month), with an item for every project that cost something. */
async function readCosts(ctx, from, to, granularity = 'daily') {
  const json = await get(ctx, '/billing/my/costs', 'costs', { start_date: from, end_date: to, granularity, group_by: 'project' });
  // An answer in another shape must not pass for days without spend.
  if (!Array.isArray(json?.periods)) throw new ProviderError('DigitalOcean costs: the answer is not a cost report', { kind: 'bad_response' });
  return json.periods;
}

/** A day that lists no projects still has to say that it cost nothing. */
const itemsOf = (period) => (period.items?.length ? period.items : [{ gross: period.net_total, discount: '0', credit: '0' }]);

/** Every page of a list. DigitalOcean sends the address of the next one. */
async function list(ctx, gaps, path, key, label) {
  const items = [];
  let next = path;
  for (let page = 0; next && page < MAX_PAGES; page++) {
    const answer = await get(ctx, next, label, page ? undefined : { per_page: 200 });
    items.push(...(answer?.[key] ?? []));
    next = answer?.links?.pages?.next;
  }
  if (next) gaps.push({ what: `part of the ${label}`, why: `DigitalOcean has more than ${MAX_PAGES} pages of them.` });
  return items;
}

/**
 * Tax is on the invoices. Adding money to the inference balance makes an invoice of its own.
 *
 * @param {Array<{ from: string, to: string }>} asked  the days that are read
 * @returns {Promise<{ lines: object[], missing: object[], again: object[], whole: boolean }>}
 *   missing: days on which there may be tax that is not known. again: those worth another try.
 *   whole: the tax on every invoice is known
 */
async function readTax(ctx, gaps, extra, asked) {
  const missing = [];
  const again = [];
  const history = await extra('tax', () => list(ctx, gaps, '/customers/my/billing_history', 'billing_history', 'billing history'), { minor: false, later: () => again.push(...asked) });
  if (!history) return { lines: [], missing: asked, again, whole: false };

  const wanted = (day) => asked.some(({ from, to }) => day >= from && day <= to);
  const days = new Map(); // a list can name an invoice twice
  let nameless = 0;
  for (const { type, invoice_uuid: uuid, date } of history) {
    const day = String(date).slice(0, 10);
    if (type !== 'Invoice' || (isDay(day) && !wanted(day))) continue;
    if (isDay(day) && uuid) days.set(uuid, day);
    else {
      nameless++;
      if (isDay(day)) missing.push({ from: day, to: day });
    }
  }
  if (nameless) gaps.push({ what: `tax on ${nameless === 1 ? 'an invoice' : `${nameless} invoices`}`, why: 'DigitalOcean gives no number or no date for it.' });

  const invoices = [...days].sort(([, a], [, b]) => (a < b ? 1 : -1));
  const old = invoices.slice(MAX_INVOICES).map(([, day]) => ({ from: day, to: day }));
  if (old.length) gaps.push({ what: `tax up to ${old[0].to}`, why: `There are more than ${MAX_INVOICES} invoices. CostWire reads the newest.` });
  const lines = await mapLimit(invoices.slice(0, MAX_INVOICES), 4, async ([uuid, day]) => {
    const itsDay = { from: day, to: day };
    const summary = await extra(`tax on ${day}`, async () => await get(ctx, `/customers/my/invoices/${encodeURIComponent(uuid)}/summary`, 'invoice') ?? {}, { minor: false, later: () => again.push(itsDay) });
    if (!summary) missing.push(itsDay);
    return summary?.taxes ? { day, source: null, item: 'Tax', amount: summary.taxes.amount, unit: 'USD', kind: 'tax' } : null;
  });
  missing.push(...old);
  return { lines: lines.filter(Boolean), missing, again, whole: !nameless && !missing.length };
}

const INFERENCE_ONLY = 'inference and agents only';

/**
 * Money paid up front and promotional credit, which DigitalOcean keeps in separate pots. One of
 * them, the Inference and Agents balance, pays for nothing else. When everything is used up,
 * DigitalOcean stops inference and agents, and bills the rest. So an empty balance is an alarm for
 * someone who has paid for inference, and only for them.
 */
function balanceOf({ account_prepaid_balance: general, trial_credit: promotional, wallets }, paidIn) {
  const reading = { unit: 'USD', label: 'Prepaid balance and credit' };
  try {
    const inference = sum((wallets ?? []).map((w) => parseAmount(w.balance)));
    const granted = promotional ? parseAmount(promotional.balance) : 0n;
    const toppedUp = parseAmount(general) + inference;
    const amount = toppedUp + granted;
    const stops = inference > 0n || paidIn || (wallets ?? []).some((w) => w.blocked_products?.length);
    const pays = inference > 0n ? (inference === amount ? INFERENCE_ONLY : 'all products, part of it only for inference and agents') : stops && amount <= 0n ? INFERENCE_ONLY : null;
    const until = granted > 0n && String(promotional.expires_at ?? '').slice(0, 10);
    return { ...reading, ...(isDay(until) ? { label: `${reading.label} (credit expires from ${until})` } : {}), amount, parts: { toppedUp, granted }, pays, after: stops ? 'stops' : 'billed' };
  } catch (err) {
    if (!(err instanceof AmountError)) throw err;
    return { ...reading, amount: err.value }; // still unreadable, so it is listed as such
  }
}

/**
 * Alerts on everything the account spends. They measure this month after discounts and credits.
 * For an organization, an alert on a single team looks the same but measures something else, so
 * without a team behind the token none of them can be compared with anything.
 */
async function readAlerts(ctx, gaps, today, team) {
  const answer = await get(ctx, '/billing/my/spend_alerts', 'spend alerts');
  const alerts = (answer?.spend_alerts ?? []).filter((a) => a.scope?.type === 'account');
  if (!alerts.length) return [];
  if (!team) {
    gaps.push({ what: 'spend alerts', why: 'DigitalOcean only says what an alert watches when the token belongs to one team and may read the account.', minor: true });
    return [];
  }
  const [month] = await readCosts(ctx, monthStart(today), today, 'monthly');
  return alerts.map((a) => ({
    id: `spend_alert:${a.id}`,
    label: a.name ?? 'Spend alert',
    used: Number(month?.net_total || NaN),
    limit: Number(a.threshold_amount || NaN),
    unit: 'USD',
    period: 'month',
    resetsAt: `${addMonths(monthStart(today), 1)}T00:00:00.000Z`,
    spend: true,
    after: 'notice',
  }));
}

/**
 * The team behind the token. Nothing when it has none, like the token of an organization: then
 * DigitalOcean only names the person who made it, and one person can have several organizations.
 */
async function readTeam(ctx) {
  const team = (await get(ctx, '/account', 'account'))?.account?.team;
  return team?.uuid ? { id: team.uuid, label: team.name } : {};
}

export default defineProvider({
  id: 'digitalocean',
  name: 'DigitalOcean',
  category: 'cloud',
  billing: 'postpaid',
  hosts: ['api.digitalocean.com'],
  credential: {
    type: 'Personal access token',
    fields: [{ name: 'token', label: 'Personal access token', env: 'DIGITALOCEAN_BILLING_TOKEN', placeholder: 'dop_v1_…' }],
    create: TOKENS_PAGE,
    revoke: TOKENS_PAGE,
    steps: [
      'In the DigitalOcean control panel, open API and click Generate New Token. An owner of the team can grant all three permissions. A biller or billing viewer can read costs, but may not see projects.',
      'If your team belongs to an organization and you want all of its teams, create the token on the API tab of the organization instead.',
      'Choose Custom Scopes and pick billing:read, account:read and project:read. Leave everything else off.',
      'Generate the token and paste it here. DigitalOcean shows it only once, and it stops working on the expiration date you choose.',
    ],
    needs: [
      { permission: 'billing:read', why: 'Daily costs, tax, prepaid balances and spend alerts.' },
      { permission: 'account:read', optional: true, why: 'Which team the token belongs to, so a new token continues the same history.' },
      { permission: 'project:read', optional: true, why: 'The id and environment of each project. Costs arrive without it, under the project name.' },
    ],
    reads: ['Daily cost per project', 'Tax on your invoices', 'Prepaid balances, promotional credit and top-ups', 'Spend alerts', 'Project names and environments', 'Team name and id'],
    power: 'read-only',
    warning: 'With these scopes the token cannot change or buy anything. Anyone who has it can see what you spend, your invoices with your name, email and billing address, the brand, last four digits and expiry date of your card or your PayPal address, and the names of your projects.',
    looksLike: (text) => /^dop_v1_[0-9a-f]{64}$/.test(text),
  },
  can: { spend: 'reported', splitBy: ['project'], balance: true, quota: true, historyDays: 400, identity: true },
  limits: [
    'DigitalOcean splits a day by project or by product, not by both. CostWire reads projects, so it cannot say which products a project spent on.',
    'There is nothing from before December 1, 2025. New costs show up the day after, and a month stays an estimate until its invoice is out.',
    'Costs name the project and carry no id. A project that was renamed or deleted before you connected shows up as a second one under its old name.',
    'Tax has no project and lands on the day of the invoice.',
    'Refunds and corrections in your billing history are not counted.',
    'DigitalOcean may count money you added to the Inference and Agents balance as credit. What you pay from it can then look free.',
    'Only inference and agents are paid from the Inference and Agents balance, so CostWire does not say how long it lasts. When all balances and credits are used up, DigitalOcean stops inference and agents and bills everything else.',
    'Promotional credit expires. CostWire shows the first date, but not how much ends on it.',
    'A spend alert on the whole account only sends email. DigitalOcean keeps charging after it is reached. For an organization, CostWire does not show them: DigitalOcean does not say which ones are for a single team.',
    'Alerts on a single product or model access key are not shown. One on a model access key can stop that key.',
  ],
  // "Costs appear the day after you use a service", and stay estimates until the invoice on the 1st.
  timing: { settleHours: 24, lagHours: 24, firstDays: 400, refreshDays: RECENT, perSecond: 4 },
  checkedOn: '2026-12-22',
  docs: [
    'https://docs.digitalocean.com/reference/api/reference/billing/',
    'https://docs.digitalocean.com/reference/api/reference/projects/',
    'https://docs.digitalocean.com/reference/api/reference/account/',
    'https://docs.digitalocean.com/reference/api/create-personal-access-token/',
    'https://docs.digitalocean.com/reference/api/scopes/',
    'https://docs.digitalocean.com/platform/billing/insights/',
    'https://docs.digitalocean.com/platform/billing/pay-bills/',
    'https://docs.digitalocean.com/platform/billing/spend-alerts/',
    'https://docs.digitalocean.com/platform/billing/manage-spend-alerts-api/',
    'https://docs.digitalocean.com/platform/billing/signup-credit/',
    'https://docs.digitalocean.com/products/inference/how-to/manage-serverless-inference-prepayment/',
    'https://docs.digitalocean.com/platform/organizations/how-to/manage-billing/',
  ],

  async check(ctx) {
    await readCosts(ctx, ctx.range.to, ctx.range.to);
    const team = await optional(() => readTeam(ctx));
    if (team?.id) return { identity: team, warnings: [] };
    return { identity: null, warnings: [team
      ? 'This token belongs to no single team, so DigitalOcean does not say whose costs these are. When you replace it, CostWire asks whether it is still the same account.'
      : 'This token has no account:read scope, so CostWire cannot tell which team it belongs to.'] };
  },

  async sync(ctx) {
    const { to } = ctx.range;
    const gaps = [];
    const team = await whoIs(gaps, () => readTeam(ctx));
    const { parts, gaps: late, unread } = await readParts({ range: { from: maxDay(ctx.range.from, FIRST_DAY), to }, older: ctx.older }, {
      split: byDays(WINDOW), read: (part) => readCosts(ctx, part.from, part.to),
    });
    gaps.push(...late);
    const periods = parts.flatMap((part) => part.answer);
    const extra = extras(gaps, (err) => (err.status === 403 ? 'This token may not read them.' : null));

    const names = [...new Set(periods.flatMap(itemsOf).map((i) => i.name))].filter((name) => name && name !== NO_PROJECT);
    const known = names.length ? await extra('project ids and environments', () => list(ctx, gaps, '/projects', 'projects', 'projects')) : null;
    const projects = new Map((known ?? []).map((p) => [p.name, p]));
    // A project that is not in the list was renamed or deleted, or the list could not be read. Then
    // its name is all there is, and CostWire may know it from before.
    const sourceOf = (name) => {
      const project = projects.get(name);
      return project ? { kind: 'project', id: project.id, name, environment: ENVIRONMENTS[project.environment] } : { kind: 'project', id: name, name, byName: true };
    };

    const entries = periods.flatMap((period) => itemsOf(period).flatMap((i) => {
      const line = { day: period.period_start, source: names.includes(i.name) ? sourceOf(i.name) : null, item: 'All products', unit: 'USD' };
      return [
        { ...line, amount: i.gross },
        { ...line, amount: i.discount, kind: 'discount' }, // sent as negative amounts
        { ...line, amount: i.credit, kind: 'credit' },
      ];
    }));
    const asked = parts.map((part) => ({ from: part.from, to: part.to }));
    const tax = await readTax(ctx, gaps, extra, asked);

    const money = await extra('prepaid balances', () => get(ctx, '/billing/my/wallets', 'prepaid balances'));
    const deposits = [];
    for (const { type } of money?.wallets ?? []) {
      deposits.push(...await extra('top-ups', () => list(ctx, gaps, `/billing/my/wallets/${encodeURIComponent(type)}/deposits`, 'deposits', 'top-ups')) ?? []);
    }

    const topUps = deposits.filter((d) => d.status === 'completed');
    const quotas = await extra('spend alerts', () => readAlerts(ctx, gaps, to, team?.id)) ?? [];

    return {
      identity: team,
      sources: names.map(sourceOf),
      entries: [...entries, ...tax.lines],
      keeps: tax.whole ? [] : ['tax'],
      covered: [...asked, ...tax.missing.map((days) => ({ ...days, ...PARTIAL }))],
      unread: around([...tax.again, ...(unread ? [unread] : [])]),
      readings: money ? [balanceOf(money, topUps.length > 0)] : [],
      events: topUps.map((d) => ({ id: d.id, at: d.completed_at, kind: 'top_up', amount: d.amount, unit: 'USD' })),
      quotas,
      gaps,
    };
  },

  explain(err) {
    if (err.status === 401) return 'DigitalOcean did not accept this token. Check that you copied all of it, and that it has not expired.';
    if (err.status === 403) return 'This token may not read costs. It needs the billing:read scope, and its creator has to be an owner, biller or billing viewer of the team.';
    return null;
  },
});
