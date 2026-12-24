// Vast.ai: what every rented GPU cost per day, the credit that is left and what runs right now.

import { addDays, dayOf, eachDay, endOf, startOf } from '../engine/days.mjs';
import { AmountError, abs, parseAmount, split, sum, toDecimal } from '../engine/money.mjs';
import { ProviderError, optional } from '../sync/http.mjs';
import { around, extras, readParts, whoIs } from '../sync/parts.mjs';
import { defineProvider } from './contract.mjs';

const API = 'https://console.vast.ai/api';
const KEYS_PAGE = 'https://cloud.vast.ai/manage-keys/';
const DAY = 86_400; // in seconds, like every date Vast.ai sends
const MAX_DAYS = 92; // a day can take a request of its own, and Vast.ai allows about one a second
const MAX_PAGES = 20; // of one list
const ITEMS = { __proto__: null, gpu: 'GPU', disk: 'Storage', bwd: 'Download', bwu: 'Upload', instance: 'Instance', volume: 'Volume' };
const ROUNDING = parseAmount('0.0005'); // Vast.ai rounds amounts to three decimals
const ONE = parseAmount(1);
const NICKEL = parseAmount('0.05');
const NOT_TOP_UPS = ['transfer', 'instance_prepay', 'paypal_manual', 'wise_manual']; // the last two are payouts to hosts

const isUnknownKey = (err) => err?.body?.msg === 'Invalid user key';

async function get(ctx, path, label, query) {
  try {
    return await ctx.http.json(`${API}${path}`, { headers: { authorization: `Bearer ${ctx.credentials.key}` }, label: `Vast.ai ${label}`, query });
  } catch (err) {
    if (isUnknownKey(err)) err.kind = 'auth'; // Vast.ai answers 404 to a key it does not know
    throw err;
  }
}

/** Every page of a list, up to `most`. The last one has no token for a next page. */
async function readAll(ctx, path, label, list, query, most = MAX_PAGES) {
  const rows = [];
  let token;
  for (let page = 0; page < most; page++) {
    const json = await get(ctx, path, label, { ...query, after_token: token });
    // An error can come with an empty list, which must not pass for "nothing was spent".
    if (json?.success === false || !Array.isArray(json?.[list])) {
      throw new ProviderError(`Vast.ai ${label}: the answer is not in the documented form`, { kind: 'bad_response' });
    }
    rows.push(...json[list]);
    token = json.next_token;
    if (!token) return { rows, complete: true };
  }
  return { rows, complete: false };
}

const tooMany = (what) => ({ what: `some ${what}`, why: `You have more ${what} than CostWire reads in one go.` });

/** Whole days, up to the last second of `to`. */
const between = (from, to) => ({ gte: startOf(from) / 1000, lte: endOf(to) / 1000 - 1 });

/** The amount, or null when it cannot be read. The contract then gets it as it was sent, and lists it. */
function exact(amount) {
  if (typeof amount === 'bigint') return amount;
  try {
    return parseAmount(amount);
  } catch (err) {
    if (!(err instanceof AmountError)) throw err;
    return null;
  }
}

/** Serverless workers come and go on their own, so their endpoint stands for all of them. */
function sourceOf({ source, metadata }) {
  const endpoint = metadata?.endpoint_id;
  if (endpoint) return { kind: 'endpoint', id: endpoint, name: `Endpoint ${endpoint}` };
  const [, kind, id] = /^(instance|volume)-(\w+)$/.exec(source ?? '') ?? [];
  return id ? { kind, id, name: metadata?.label || `${ITEMS[kind]} ${id}` } : null;
}

/** What a charge was for, if the parts add up to it. If they do not, only the total is certain. */
function partsOf(charge) {
  const parts = charge.items?.length ? charge.items : [charge];
  const amounts = parts.map((part) => exact(part.amount));
  const total = exact(charge.amount);
  if (total === null || amounts.includes(null)) return parts;
  return abs(total - sum(amounts)) <= ROUNDING * BigInt(parts.length + 1) ? parts : [charge];
}

/**
 * The days a charge covers, and the seconds on each. Vast.ai dates charges by the day and counts
 * the last one in: four days from November 1 end on November 4 at midnight, not on November 5.
 */
function daysOf(start, end, now) {
  if (!Number.isFinite(start) || !Number.isFinite(end)) return [];
  const first = Math.floor(start);
  const last = Math.max(first + 1, Math.min(end % DAY === 0 ? end + DAY : Math.ceil(end), now));
  const day = (seconds) => dayOf(new Date(seconds * 1000));
  return eachDay(day(first), day(last - 1)).map((d) => ({ day: d, seconds: Math.min(last, endOf(d) / 1000) - Math.max(first, startOf(d) / 1000) }));
}

const HOURS = /^(\d+(?:\.\d+)?) hours at \$(\d+(?:\.\d+)?)\/hour$/;

/**
 * The hours the GPU of an instance was charged for, which Vast.ai only writes into the text of the
 * charge. They count when they come to the amount, as far as three decimals can say: the text may be
 * about the whole rental and the amount about one day of it. When rounding can be more than half a
 * percent of the amount, it would look like another price.
 */
function hoursOf({ type, amount, description }) {
  const [, hours, price] = (type === 'gpu' && HOURS.exec(description)) || [];
  const [h, p, total] = [hours, price, amount].map(exact);
  if (h === null || p === null || total === null) return {};
  const rounding = ROUNDING * (ONE + h + p);
  return abs(h * p - total * ONE) <= rounding && rounding * 200n <= total * ONE ? { quantity: hours, measure: 'hours' } : {};
}

function linesOf(charge, now) {
  const source = sourceOf(charge);
  const timed = source?.kind === 'instance'; // the workers of an endpoint share its line and have different prices
  return partsOf(charge)
    .filter((part) => part.amount !== 0)
    .map(({ type, amount, description, start = charge.start, end = charge.end }) => ({
      source, item: ITEMS[type] ?? type, amount, description, used: timed ? hoursOf({ type, amount, description }) : {}, days: daysOf(start, end, now),
    }));
}

/** One entry per day. An amount for several days is divided by the time on each. */
function entriesOf({ source, item, amount, description, used, days }) {
  const entry = { source, item, unit: 'USD' };
  if (days.length < 2) return [{ ...entry, day: days[0]?.day, amount, ...used }];
  const seconds = days.map((d) => d.seconds);
  const total = exact(amount);
  const parts = total === null ? days.map(() => amount) : split(total, seconds);
  return days.map((d, i) => ({
    ...entry,
    day: d.day,
    amount: parts[i],
    class: 'allocated',
    basis: { rule: 'time_share', total: String(amount), measure: 'seconds', part: d.seconds, whole: seconds.reduce((a, b) => a + b), line: description },
  }));
}

async function readCharges(ctx, from, to) {
  const { rows, complete } = await readAll(ctx, '/v0/charges', 'charges', 'results', { select_filters: JSON.stringify({ day: between(from, to) }), limit: 500 });
  return { lines: rows.flatMap((charge) => linesOf(charge, Math.floor(ctx.now / 1000))), complete };
}

const worth = (list) => sum(list.map((x) => exact(x.amount) ?? 0n));

/** What an answer about several days says about `days`. A charge can reach past the days that were asked for. */
const on = (days, { lines, complete }) => ({ days, complete, entries: lines.flatMap(entriesOf).filter((e) => !e.day || days.includes(e.day)) });

/** What the answer about one day says: all of it is the cost of that day, also when a charge has the dates of the whole rental. */
const onlyOn = (day, { lines, complete }) => ({
  days: [day],
  complete,
  entries: lines.filter((l) => !l.days.length || l.days.some((d) => d.day === day)).map(({ source, item, amount, used, days }) => ({ source, item, unit: 'USD', day: days[0] && day, amount, ...used })),
});

const near = (found, total) => abs(found - total) * 4n <= abs(total) || abs(found - total) < NICKEL;

/**
 * Whether single days can be the cost of those days. Vast.ai does not say so in so many words, so
 * they are held against its total. Only what was asked for again is compared: everything else is the
 * same on both sides, and with enough of it a wrong answer would look small.
 */
function fits({ whole, long, days }, single) {
  const nameOf = ({ source, item }) => `${source?.kind} ${source?.id} ${item}`;
  const again = new Set(long.map(nameOf));
  const worthOf = (list) => worth(list.filter((x) => again.has(nameOf(x))));
  const found = worthOf(single.flatMap((s) => s.entries));
  const total = worthOf(whole.lines);
  // Days are missing. But the whole cost on every day would already be more than the total.
  if (!whole.complete || single.some((s) => !s.complete)) return found <= total || near(found, total);
  return near(found, total) || near(found, worthOf(on(days, whole).entries)); // a charge that began earlier can be in the total as a whole
}

/**
 * Charges for every day. Vast.ai adds up all the days of an instance, so one question is enough
 * while nothing ran for longer than a day. The days of a longer charge are asked for again one at a
 * time, newest first, and each gets the amount Vast.ai has for it. If those amounts cannot be right,
 * the total is divided by time instead.
 */
async function readSpend(ctx) {
  // With the day before, a rental that ended on the first day has two days to compare as well.
  const { parts, gaps, unread } = await readParts(ctx, { split: (from, to) => [{ from, to }], cut: null, read: ({ from, to }) => readCharges(ctx, addDays(from, -1), to) });
  const stretches = parts.map(({ from, to, answer: whole }) => {
    const days = eachDay(addDays(from, -1), to);
    const long = whole.lines.filter((l) => l.days.length > 1 && l.days.some(({ day }) => day >= from && day <= to));
    const shared = new Set(long.flatMap((l) => l.days.map((d) => d.day)));
    return { from, whole, long, days: days.filter((day) => !shared.has(day)), again: days.filter((day) => shared.has(day)) };
  });

  const again = [...new Set(stretches.flatMap((s) => s.again))].sort().reverse().map((day) => ({ from: day, to: day }));
  const single = await readParts({ range: ctx.range }, { split: () => again, cut: null, read: ({ from }) => readCharges(ctx, from, from) });
  const answers = new Map(single.parts.map(({ from, answer }) => [from, answer]));

  const read = [];
  let trusted = false;
  for (const s of stretches) {
    const days = [on(s.days, s.whole), ...s.again.map((day) => (answers.has(day) ? onlyOn(day, answers.get(day)) : { days: [], complete: false, entries: [] }))];
    const all = [...s.days, ...s.again].sort();
    const right = !s.again.length || fits({ ...s, days: all }, days);
    if (!right) {
      const known = s.long.every((l) => l.days[0].day >= all[0]);
      gaps.push({
        what: 'the cost of single days',
        why: `What Vast.ai reports for single days does not add up to its total. ${known ? 'The total is right, and rentals of more than a day are divided by time.' : 'Rentals of more than a day are divided by time, and so is what was before the days that were read. So the total can be off as well.'}`,
      });
    } else if (s.again.length) trusted = true;
    for (const part of right ? days : [on(all, s.whole)]) read.push({ ...part, days: part.days.filter((day) => day >= s.from), entries: part.entries.filter((e) => !e.day || e.day >= s.from) });
  }
  if (trusted) gaps.push(...single.gaps);
  if (read.some((p) => p.days.length && !p.complete)) gaps.push(tooMany('charges'));
  return { parts: read, gaps, unread: around([unread, trusted && single.unread].filter(Boolean)) };
}

/** `credit` is what can still be spent. `balance` goes below zero once more than that is spent. */
const balanceOf = ({ credit, balance }) => ({ unit: 'USD', label: 'Credit', amount: Number(balance) < 0 ? balance : credit ?? balance });

/** A top-up that was paid. Vast.ai writes what it took from your card as a negative amount. */
function topUpOf({ metadata, end, amount }) {
  const taken = exact(amount);
  return { id: metadata?.invoice_id, at: Number.isFinite(end) ? new Date(end * 1000).toISOString() : null, kind: 'top_up', amount: taken === null ? amount : -taken, unit: 'USD' };
}

const STARTING = new Set([null, undefined, 'created', 'loading', 'rebooting']);

/**
 * A stopped instance still pays for its disk, and a frozen one for its GPU as well. One whose
 * machine is offline pays nothing. A reserved instance has its price before the discount in
 * `dph_total`, and what it really costs one level down.
 */
function resourceOf({ id, label, actual_status: status, dph_total: list, storage_total_cost: storage, credit_discount: discount, instance }) {
  const active = status === 'running' || status === 'frozen';
  const reserved = discount > 0 && Number.isFinite(instance?.discountedTotalPerHour);
  const price = exact(active ? (reserved ? instance.discountedTotalPerHour : list) : status === 'offline' ? 0 : storage);
  return {
    id: String(id),
    name: label || `Instance ${id}`,
    kind: 'GPU instance',
    state: active || STARTING.has(status) ? 'running' : 'stopped',
    perHour: price === null ? null : toDecimal(price),
    unit: 'USD',
    source: { kind: 'instance', id: String(id) },
  };
}

// The answer also holds an email address and an SSH key, and perhaps an API key of the account:
// Vast.ai's own tool takes one out of it. Only the id and the credit are used.
const readUser = async (ctx) => (await get(ctx, '/v0/users/current', 'account')) ?? {};
const accountOf = (user) => (user?.id ? { id: String(user.id) } : null);

function explain(err) {
  if (/two.?factor/i.test(err?.detail ?? '')) return 'Your Vast.ai account uses two-factor login, and Vast.ai then refuses keys that were not unlocked with a code. The key is fine, and a new one will not help.';
  if (isUnknownKey(err)) return 'Vast.ai does not know this key. It may have been deleted or reset. Create a new one and paste it here.';
  if (err?.kind === 'auth' || err?.kind === 'permission') return 'Vast.ai refused. The key is wrong, or it has no billing_read permission.';
  return null;
}

export default defineProvider({
  id: 'vast',
  name: 'Vast.ai',
  category: 'cloud',
  billing: 'prepaid',
  hosts: ['console.vast.ai'],
  credential: {
    type: 'API key',
    fields: [{ name: 'key', label: 'API key', env: 'VAST_BILLING_KEY', older: 'VAST_API_KEY' }],
    create: KEYS_PAGE,
    revoke: KEYS_PAGE,
    steps: [
      'Open the Keys page and click +New in the API Keys section.',
      'A new key may do everything, so change that. Set Billing/Earning to Read. Set User and Instances to Read if you also want your credit and running instances. Set everything else to No Access.',
      'Click Create and paste the key here. Vast.ai shows it only once.',
    ],
    needs: [
      { permission: 'billing_read', why: 'What every instance and volume cost, and your top-ups.' },
      { permission: 'user_read', optional: true, why: 'Your credit, and which account the key belongs to. It also shows the names of the environment variables saved in your account, and perhaps their values.' },
      { permission: 'instance_read', optional: true, why: 'Which instances run right now and what they cost per hour. It also shows their logs, environment variables and login tokens.' },
    ],
    reads: ['Charges per day, instance and volume', 'Credit balance and account id', 'Paid top-ups', 'Running and stopped instances with their price per hour'],
    power: 'limited',
    warning: 'With these permissions the key cannot rent machines or spend credit. Anyone who has it can read your account and your instances, including logs, login tokens and the environment variables of an instance, which often hold other keys. With access to User, the answer may also contain an API key of your account. CostWire drops it, but someone else would not.',
  },
  can: { spend: 'reported', splitBy: ['instance', 'resource'], counts: ['hours'], balance: true, quota: false, historyDays: MAX_DAYS, identity: true },
  limits: [
    'Every rental has its own number, so renting again for the same app starts a new line. A label on the instance helps to tell them apart.',
    'Serverless endpoints are shown by number. A key that can read their names can also delete them.',
    'Money you lock into a reserved instance is not counted on the day you pay it. The instance is then paid from that money, so your credit lasts longer than shown here. The fee for ending one early comes out of your refund and may be missing.',
    'When your credit is used up, Vast.ai stops your instances. It then charges your saved card, or deletes the instances and their data if there is none.',
    'If your account uses two-factor login, Vast.ai may refuse to show its charges to any key.',
    'Refunds, transfers to other accounts and what you earn as a host are not shown.',
    'Vast.ai does not say when the charges of a day are complete. Yesterday can still change.',
  ],
  // Vast.ai refuses a request that arrives less than a second after the last one of its kind, so
  // CostWire leaves a little more. How late charges arrive is not documented. A day counts as final
  // one day after it ended.
  timing: { settleHours: 24, firstDays: MAX_DAYS, refreshDays: 7, perSecond: 0.8 },
  checkedOn: '2026-12-22',
  docs: [
    'https://docs.vast.ai/api-reference/billing/show-charges',
    'https://docs.vast.ai/api-reference/billing/show-invoices',
    'https://docs.vast.ai/api-reference/accounts/show-user',
    'https://docs.vast.ai/api-reference/accounts/show-subaccounts',
    'https://docs.vast.ai/api-reference/instances/show-instances',
    'https://docs.vast.ai/cli/reference/show-instances-v1',
    'https://docs.vast.ai/api-reference/permissions',
    'https://docs.vast.ai/api-reference/rate-limits-and-errors',
    'https://docs.vast.ai/guides/reference/api-keys',
    'https://docs.vast.ai/guides/reference/billing',
    'https://docs.vast.ai/guides/instances/choosing/reserved-instances',
    'https://docs.vast.ai/cli/two-factor-authentication',
    'https://github.com/vast-ai/vast-cli',
  ],
  explain,

  async check(ctx) {
    await readCharges(ctx, ctx.range.to, ctx.range.to);
    const user = await optional(() => readUser(ctx));
    return { identity: accountOf(user), warnings: user ? [] : ['This key has no user_read permission, so CostWire cannot show your credit or tell which account the key belongs to.'] };
  },

  async sync(ctx) {
    const { from, to } = ctx.range;
    const gaps = [];
    // None of these is needed for spend. The key itself is fine once it has read the charges.
    const extra = async (what, permission, read) => {
      const answer = await extras(gaps, (err) => (['auth', 'permission'].includes(err.kind) ? `This key has no ${permission} permission.` : null))(what, read);
      if (answer?.complete === false) gaps.push(tooMany(what));
      return answer;
    };

    let user = null;
    const identity = await whoIs(gaps, async () => {
      user = await readUser(ctx);
      return accountOf(user);
    });
    const { parts, gaps: missing, unread } = await readSpend(ctx);
    if (!user) gaps.push({ what: 'credit', why: identity?.unread ? 'Vast.ai did not say it this time.' : 'This key has no user_read permission.', minor: true });
    gaps.push(...missing);
    const entries = parts.flatMap((p) => p.entries);

    // One page, newest first: Vast.ai wants three seconds before the next one, and spend does not need it.
    const invoices = await extra('top-ups', 'billing_read', () => readAll(ctx, '/v1/invoices', 'invoices', 'results', {
      select_filters: JSON.stringify({ when: between(from, to), service: { notin: NOT_TOP_UPS } }), limit: 100,
    }, 1));
    // The full answer holds login tokens and environment variables. CostWire asks for these columns only.
    const instances = await extra('instances', 'instance_read', () => readAll(ctx, '/v1/instances', 'instances', 'instances', {
      select_cols: JSON.stringify(['id', 'label', 'actual_status', 'dph_total', 'storage_total_cost', 'credit_discount', 'instance']), limit: 25,
    }));

    return {
      identity,
      sources: entries.map((e) => e.source).filter(Boolean),
      entries,
      covered: parts.flatMap(({ days, complete }) => days.map((day) => ({ from: day, to: day, ...(complete ? {} : { state: 'partial', reason: 'truncated' }) }))),
      unread,
      readings: user ? [balanceOf(user)] : [],
      events: (invoices?.rows ?? []).filter((i) => i.type === 'credit' && i.end).map(topUpOf),
      resources: (instances?.rows ?? []).map(resourceOf),
      gaps,
    };
  },
});
