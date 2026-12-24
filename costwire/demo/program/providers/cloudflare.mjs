// Cloudflare: what every product used on every day, the price of your plans, credit left, and the
// spending limits you set.
//
// Cloudflare keeps usage and plans apart. Usage comes per day, by billing cycle. Plans are paid in
// advance, so a plan counts on the day its current period began.

import { addDays, addMonths, countDays, isDay, maxDay, minDay, periodsIn } from '../engine/days.mjs';
import { AmountError, parseAmount } from '../engine/money.mjs';
import { isTrouble, ProviderError } from '../sync/http.mjs';
import { around, extras, joined, readParts } from '../sync/parts.mjs';
import { defineProvider } from './contract.mjs';

const API = 'https://api.cloudflare.com/client/v4';
const TOKENS_PAGE = 'https://dash.cloudflare.com/?to=/:account/settings/profile/api-tokens';
const HISTORY = 365;
const PER_PAGE = 50; // the most Cloudflare allows
const MAX_PAGES = 20;
const NO_REPORT = 'Cloudflare has no usage report for this account. It only makes one for pay-as-you-go accounts.';

// The states that say a period was billed, and those that say it was not. The one you cancel in is
// billed in full. Cloudflare lists more states and does not explain them.
const BILLED = new Set(['Paid', 'AwaitingPayment', 'Cancelled']);
const FREE = new Set(['Trial', 'Failed']);
// How often a plan is billed: the day it was billed n periods earlier, and how its price counts.
// A forecast expects a fee again a month later. A plan that is paid for longer is not back by then.
const PERIODS = {
  __proto__: null,
  weekly: { kind: 'fee', earlier: (day, n) => addDays(day, -7 * n) },
  monthly: { kind: 'fee', earlier: (day, n) => addMonths(day, -n) },
  quarterly: { kind: 'purchase', earlier: (day, n) => addMonths(day, -3 * n) },
  yearly: { kind: 'purchase', earlier: (day, n) => addMonths(day, -12 * n) },
};
const periodOf = (plan) => PERIODS[plan.frequency] ?? PERIODS.monthly; // Cloudflare's own default

// A spending limit blocks a product until its billing period ends. An alert only sends an email.
const AFTER = { __proto__: null, usage_block: 'stops', notification: 'notice' };
const LIMITED = { __proto__: null, workers: 'Workers', durable_objects: 'Durable Objects' };

const PARTIAL = { state: 'partial', reason: 'truncated' };
const dayIn = (moment) => String(moment).slice(0, 10); // all of Cloudflare's billing dates are in UTC

async function get({ http, credentials }, path, label, query) {
  const answer = await http.json(`${API}${path}`, { headers: { authorization: `Bearer ${credentials.token}` }, label: `Cloudflare ${label}`, query });
  if (!answer?.success) throw new ProviderError(`Cloudflare ${label}: ${http.say(answer?.errors?.[0]?.message ?? 'the answer is not what was expected')}`, { kind: 'bad_response' });
  return answer.result;
}

function listed(result, label) {
  if (!Array.isArray(result)) throw new ProviderError(`Cloudflare ${label}: the answer is not a list`, { kind: 'bad_response' });
  return result;
}

/** A list that comes in pages, up to a thousand items. `cut` is true when there are more. */
async function readAll(ctx, path, label) {
  const all = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const items = listed(await get(ctx, path, label, { page, per_page: PER_PAGE }) ?? [], label);
    all.push(...items);
    if (items.length < PER_PAGE) return { all, cut: false };
  }
  return { all, cut: true };
}

/** The account to read. When the token can see several, only the user can say which one. */
async function readAccount(ctx) {
  const wanted = ctx.options.account?.trim();
  if (wanted && !/^[0-9a-f]{32}$/.test(wanted)) {
    throw new ProviderError('That is not an account ID. It has 32 characters: 0 to 9 and a to f. To copy yours, search the Cloudflare dashboard for "Copy account ID".', { kind: 'rejected' });
  }
  const { all } = await readAll(ctx, '/accounts', 'accounts').catch((err) => {
    if (err.status !== 403) throw err;
    return { all: [] }; // the token may still be able to read billing
  });
  if (wanted) return { id: wanted, label: all.find((a) => a.id === wanted)?.name };
  if (all.length === 1) return { id: all[0].id, label: all[0].name };
  throw new ProviderError(all.length
    ? `This token can see several accounts: ${all.map((a) => `${a.name} (${a.id})`).join(', ')}. Enter the ID of the one you want under Account ID.`
    : 'Cloudflare does not say which account this token belongs to. Check that you copied all of it, or enter your account ID under Account ID.', { kind: 'rejected' });
}

/**
 * Usage charges by billing cycle, the days for which they are known, and those to ask for again.
 *
 * @returns {Promise<{ rows: object[], known: Array<{ from: string, to: string }>, unread: object|null }>}
 */
async function readUsage(ctx, id, gaps) {
  const { from, to } = ctx.range;
  const info = await get(ctx, `/accounts/${id}/billable-usage/info`, 'usage');
  if (!info?.covered) {
    gaps.push({ what: 'usage charges', why: NO_REPORT });
    return { rows: [], known: [], unread: null };
  }
  const subscriptions = listed(info.subscriptions, 'usage');
  if (!subscriptions.length) return { rows: [], known: [{ from, to }], unread: null }; // nothing here is billed by usage

  // Cloudflare only answers when the dates include the day a billing cycle begins, so every cycle
  // is asked for by its own dates. A replaced subscription can have another billing day, and a cycle
  // from the 31st begins earlier in a shorter month: then the cycle before is asked for with it.
  const newest = subscriptions.toSorted((a, b) => (a.start_timestamp > b.start_timestamp ? -1 : 1))[0];
  const anchor = dayIn(newest.billing_cycle_anchor_timestamp);
  if (!isDay(anchor)) throw new ProviderError('Cloudflare usage: the billing cycle has no date', { kind: 'bad_response' });
  const cycles = (first, last) => periodsIn({ unit: 'month', every: 1, anchor }, first, last);
  const billingDay = (s) => dayIn(s.billing_cycle_anchor_timestamp).slice(8);
  const own = anchor.slice(8) <= '28' && subscriptions.every((s) => billingDay(s) === billingDay(newest));

  const { parts, gaps: missing, unread } = await readParts(ctx, {
    cut: null, // CostWire asks for whole cycles
    split: (first, last) => cycles(first, last).map(({ start, end }) => ({ from: maxDay(start, first), to: minDay(end, last), start, end })),
    read: async ({ start, end }) => {
      // Whether the last day is part of the answer is not documented. One more is asked for, and
      // what belongs to the next cycle is left to it.
      const asked = { from: own ? start : cycles(addDays(start, -1), start)[0].start, to: minDay(addDays(end, 1), to) };
      return listed(await get(ctx, `/accounts/${id}/billable-usage`, 'usage', asked), 'usage').filter(between(start, end));
    },
  });
  gaps.push(...missing);

  // How long Cloudflare keeps usage is not documented. An empty answer for one of the last two
  // cycles means there was none. For an older one it can also mean that it is gone.
  const first = parts.findIndex((part) => part.answer.length > 0);
  const known = parts.slice(Math.max(0, Math.min(first < 0 ? parts.length : first, parts.length - 2)));
  return { rows: known.flatMap((part) => part.answer.filter(between(part.from, part.to))), known: joined(known), unread };
}

/** For rows of these days. One without a readable day stays: the contract rejects it, and it gets listed. */
const between = (from, to) => ({ ChargePeriodStart }) => {
  const day = dayIn(ChargePeriodStart);
  return !isDay(day) || (day >= from && day <= to);
};

// Without a quantity: Cloudflare does not say whether PricingQuantity has the free allowance in it,
// which BilledCost leaves out, and gives it in whole numbers. A price worked out from it could be wrong.
const usageLine = (row) => ({
  day: dayIn(row.ChargePeriodStart),
  // The domain when Cloudflare names one, otherwise the product family: Workers, R2.
  source: row.ZoneId ? { kind: 'domain', id: row.ZoneId, name: row.ZoneName }
    : row.ServiceFamilyName ? { kind: 'service', id: row.ServiceFamilyName, name: row.ServiceFamilyName } : null,
  item: row.ServiceName,
  amount: row.BilledCost,
  unit: row.BillingCurrency,
});

const feeLine = (plan) => ({
  day: dayIn(plan.current_period_start),
  source: plan.zone?.id ? { kind: 'domain', id: plan.zone.id, name: plan.zone.name } : null,
  item: plan.rate_plan?.public_name ?? 'Plan',
  amount: FREE.has(plan.state) ? 0 : plan.price, // 0 takes back a fee that was saved before the payment failed
  unit: 'USD', // Cloudflare gives the price in US dollars
  kind: periodOf(plan).kind,
});

/** The days between two dates on which a plan was billed for earlier periods. */
function billedBefore(plan, from, to) {
  const start = dayIn(plan.current_period_start);
  if (!isDay(start)) return [];
  const { earlier } = periodOf(plan);
  const days = [];
  for (let n = 1; earlier(start, n) >= from; n++) days.push(earlier(start, n));
  return days.filter((day) => day <= to);
}

/** Credit that Cloudflare gave the account and that is valid now. Most accounts have none. */
async function readCredit(ctx, id, gaps) {
  const credit = await get(ctx, `/accounts/${id}/billing/credits`, 'credit');
  if (!credit?.has_record || Date.parse(credit.valid_to) < ctx.now) return [];
  if (Date.parse(credit.valid_from) > ctx.now) {
    gaps.push({ what: 'credit', why: `It is valid from ${dayIn(credit.valid_from)} on, so it does not count yet.`, minor: true });
    return [];
  }
  let amount = credit.confirmed_balance_cents;
  try {
    amount = parseAmount(amount, { shift: -2 });
  } catch (err) {
    if (!(err instanceof AmountError)) throw err; // unreadable: it goes on as it is, and the contract rejects it
  }
  return [{ label: 'Credit', unit: credit.currency, amount }];
}

/** The spending limits and email alerts someone set for a product, and how much of each is used. */
async function readLimits(ctx, id, gaps) {
  const policies = listed(await get(ctx, `/accounts/${id}/billing/spend-policies`, 'spending limits').catch((err) => {
    if (err.kind !== 'not_found') throw err;
    return []; // this account cannot have them yet
  }), 'spending limits');
  const active = policies.filter((p) => p.enabled);
  // Without a current amount Cloudflare does not know what was used. That is not the same as nothing.
  const known = active.filter((p) => Number.isInteger(p.current_state?.balance_cents));
  if (known.length < active.length) gaps.push({ what: 'how much of a spending limit is used', why: 'Cloudflare does not say at the moment.', minor: true });
  return known.map((p) => ({
    id: `spend_policy:${p.id}`,
    label: p.name,
    used: p.current_state.balance_cents / 100,
    limit: p.threshold_cents / 100,
    unit: 'USD',
    period: 'billing period',
    resetsAt: p.current_state.billing_period_end,
    spend: true,
    covers: `spending on ${LIMITED[p.product_id] ?? p.product_id}`,
    after: AFTER[p.action],
  }));
}

export default defineProvider({
  id: 'cloudflare',
  name: 'Cloudflare',
  category: 'cloud',
  billing: 'postpaid',
  hosts: ['api.cloudflare.com'],
  credential: {
    type: 'API token with Billing: Read',
    fields: [{ name: 'token', label: 'API token', env: 'CLOUDFLARE_BILLING_TOKEN', placeholder: 'cfut_…' }],
    create: TOKENS_PAGE,
    revoke: TOKENS_PAGE,
    steps: [
      'Open the API tokens page in the Cloudflare dashboard and choose Create token.',
      'Name it CostWire. Choose Start from scratch, then Start with an Account policy, and pick the account you want to see.',
      'Set Billing to Read. Leave everything else off.',
      'Choose Continue to summary, then Create token, and paste it here. Cloudflare shows it only once.',
    ],
    needs: [{ permission: 'Account, Billing: Read', why: 'Daily usage charges, the plans you pay for, credit left and spending limits.' }],
    reads: ['Daily usage charges per product and domain', 'Your plans, their price and billing dates', 'Credit left, if Cloudflare gave you any', 'Spending limits and email alerts you set', 'Account name and id'],
    power: 'read-only',
    warning: 'It cannot change, buy or cancel anything. Someone who has it can read your invoices and your billing profile: name, address, phone number and payment details as Cloudflare shows them.',
    looksLike: (text) => /^cf[ua]t_[\w-]{40,}$/.test(text),
    problem: ({ token }) => (/^cfk_/.test(token ?? '') ? 'This is your Global API Key, which can do everything in your account. Create an API token that can only read billing.' : null),
  },
  options: [{
    name: 'account',
    label: 'Account ID',
    env: 'CLOUDFLARE_ACCOUNT_ID',
    placeholder: '32 characters',
    help: 'Only needed when the token can see more than one account.',
  }],
  can: { spend: 'reported', splitBy: ['domain', 'product'], balance: true, quota: true, historyDays: HISTORY, identity: true },
  limits: [
    'Usage is split by product, and by domain where Cloudflare names one. It does not say which Worker, bucket or database a cost was for.',
    'Cloudflare lists what a plan costs in its current period. It also keeps a billing history that this token can open, but CostWire does not read it yet, so plan fees from before you connected are missing. The days on which they were billed are marked as incomplete.',
    'If you change a plan halfway through a period, Cloudflare bills part of the price. CostWire shows the full price of the plan you have now.',
    'A plan in a state that Cloudflare does not explain, such as Provisioned, is not counted. CostWire says so when you have one.',
    'Costs are before sales tax and credit, so an invoice can be higher or lower. CostWire shows how much credit is left, but not which charges it paid.',
    'Domain names and AI Gateway credit are charged separately and may be missing.',
    'Cloudflare does not say how long it keeps usage. History starts with the first billing cycle that has any.',
    'Enterprise contracts have no usage report, so only plan prices are shown for them.',
    'Cloudflare still names its usage report an alpha version, so it may change.',
  ],
  // Usage is worked out once a day for the day before. 1,200 requests are allowed in five minutes.
  timing: { settleHours: 24, lagHours: 24, firstDays: HISTORY, minMinutes: 360, perSecond: 4 },
  checkedOn: '2026-12-22',
  docs: [
    'https://developers.cloudflare.com/api/billing/usage/',
    'https://developers.cloudflare.com/api/accounts/billing/history/methods/list/',
    'https://developers.cloudflare.com/api/accounts/subscriptions/',
    'https://developers.cloudflare.com/api/accounts/billing/methods/get-credits/',
    'https://developers.cloudflare.com/api/billing/spend-policies/methods/list/',
    'https://developers.cloudflare.com/billing/manage/spend-management/',
    'https://developers.cloudflare.com/billing/manage/billable-usage/',
    'https://developers.cloudflare.com/billing/understand/how-billing-works/',
    'https://developers.cloudflare.com/billing/understand/billing-permissions/',
    'https://developers.cloudflare.com/billing/manage/cancel-subscription/',
    'https://developers.cloudflare.com/fundamentals/api/reference/permissions/',
    'https://developers.cloudflare.com/fundamentals/api/reference/limits/',
  ],

  async check(ctx) {
    const account = await readAccount(ctx);
    const info = await get(ctx, `/accounts/${account.id}/billable-usage/info`, 'usage'); // proves the token may read billing
    return { identity: account, warnings: info?.covered ? [] : [NO_REPORT] };
  },

  async sync(ctx) {
    const { from, to } = ctx.range;
    const asked = [ctx.range, ...(ctx.older ? [ctx.older] : [])];
    const gaps = [];
    const account = await readAccount(ctx);
    const usage = await readUsage(ctx, account.id, gaps);

    // Without the plans, what was used still counts, and all days are read again for their fees.
    const { all, cut } = await readAll(ctx, `/accounts/${account.id}/subscriptions`, 'plans').catch((err) => {
      if (!isTrouble(err)) throw err;
      gaps.push({ what: 'plan fees', why: `${err.message}. CostWire tries again on the next sync.` });
      return { all: null };
    });
    // A line without a readable date goes on as it is: the contract rejects it.
    const wanted = (day) => !isDay(day) || asked.some((days) => day >= days.from && day <= days.to);
    const priced = (all ?? []).filter((p) => p.price !== 0);
    const plans = priced.filter((p) => BILLED.has(p.state));
    const fees = plans.map(feeLine).filter((fee) => wanted(fee.day));
    const unclear = priced.filter((p) => !BILLED.has(p.state) && !FREE.has(p.state) && wanted(dayIn(p.current_period_start)));
    for (const plan of unclear) {
      const { item, amount, day } = feeLine(plan);
      gaps.push({ what: `${item}, $${amount} from ${day}`, why: `Cloudflare lists this plan as "${plan.state}" and does not say whether it was billed, so CostWire does not count it.` });
    }

    const extra = extras(gaps, () => 'Cloudflare does not show this to the token.');
    const readings = await extra('credit left', () => readCredit(ctx, account.id, gaps)) ?? [];
    const quotas = await extra('spending limits', () => readLimits(ctx, account.id, gaps)) ?? [];

    // A plan can have been billed on a day for which usage is not known, or in periods Cloudflare
    // no longer lists. Those days are known in part. If an earlier sync read one in full, that stays.
    const since = usage.known[0]?.from ?? addDays(to, 1);
    const first = fees.map((fee) => fee.day).filter(isDay).reduce(minDay, since);
    const before = plans.flatMap((plan) => billedBefore(plan, first, to)).filter(wanted);
    const known = (day) => day < since || usage.known.some((days) => day >= days.from && day <= days.to);
    const inPart = [...before, ...unclear.map((plan) => dayIn(plan.current_period_start)), ...fees.map((fee) => fee.day).filter((day) => !known(day))];
    const covered = [
      { from: first, to: addDays(since, -1), ...PARTIAL },
      ...usage.known.map((days) => ({ ...days, ...(all && !cut ? {} : PARTIAL) })),
      ...inPart.filter(isDay).map((day) => ({ from: day, to: day, ...PARTIAL })),
    ].filter((c) => c.from <= c.to);
    if (cut) gaps.push({ what: 'some plans', why: 'This account has more than 1,000 plans.' });
    // Only worth saying on a first sync, which is the only one that reads back this far.
    if (before.length && countDays(from, to) > 92) gaps.push({ what: 'earlier plan fees', why: 'CostWire only sees what a plan costs now. The days on which it was billed before are marked as incomplete.' });

    const entries = [...usage.rows.map(usageLine), ...fees];
    return {
      identity: account,
      // Only domains and products with a cost: an unused one should not turn into an empty app.
      sources: entries.filter((e) => e.source && e.amount !== 0).map((e) => e.source),
      entries: [...entries, ...priced.filter((p) => FREE.has(p.state)).map(feeLine).filter((fee) => wanted(fee.day))],
      // A plan that has ended, and what one was billed for before, are not in the list any more.
      keeps: ['fee', 'purchase'],
      covered,
      unread: around([...(all ? [] : asked), ...(usage.unread ? [usage.unread] : [])]),
      readings,
      quotas,
      gaps,
    };
  },

  explain(err) {
    if (err.status === 401) return 'Cloudflare did not accept this token. It may have expired, been deleted or not been copied in full.';
    if (err.status === 403) return 'This token may not read billing for this account. It needs the permission Billing with access level Read.';
    return null;
  },
});
