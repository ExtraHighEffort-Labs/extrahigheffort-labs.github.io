// Runpod: what every Pod, Serverless endpoint, network volume and cluster cost per UTC day, the
// balance, the Pods that are running, and how much may be spent per hour. Runpod works out every
// amount.

import { addDays, dayOf, isDay, maxDay, minDay, MONTHLY } from '../engine/days.mjs';
import { abs, parseAmount, sum } from '../engine/money.mjs';
import { isRefusal, isTrouble, mapLimit, optional, ProviderError } from '../sync/http.mjs';
import { byPeriod, extras, inWords, isTooMuch, joined, readParts, whoIs } from '../sync/parts.mjs';
import { defineProvider } from './contract.mjs';

const API = 'https://api.runpod.io/v2';
const KEYS_PAGE = 'https://console.runpod.io/user/credentials';
const HISTORY = 365; // no limit is documented, so an old quarter that is refused is left out
const QUARTERLY = { ...MONTHLY, every: 3 }; // a report has no pages, and lists every Pod on every day
const PER_PAGE = 100; // Runpod refuses an answer that gets too large, and every Pod comes with all its settings
const MAX_PAGES = 50;
const CENT = 10_000_000n;
const HOUR = 3_600_000; // Runpod gives the time that was billed in milliseconds

// One report per kind of resource: the field with its id, the parts of its cost, and where its name
// is listed. `timed` are the parts that the billed time of a record is about, and `grows` a size that
// cannot get smaller. The workers of a Serverless endpoint can have GPUs with different prices, and the
// record does not say which, so its time is not used. Nor does Runpod say which public endpoint a cost
// was for.
const REPORTS = [
  { path: 'pods', kind: 'pod', id: 'podId', item: 'Pod', parts: { gpuAmount: 'Pod GPU', cpuAmount: 'Pod CPU', diskAmount: 'Pod disk' }, timed: ['gpuAmount', 'cpuAmount'], list: 'pods', called: 'Pods', scope: 'pods:read' },
  { path: 'serverless', kind: 'endpoint', id: 'serverlessId', item: 'Serverless', parts: { gpuAmount: 'Serverless GPU', cpuAmount: 'Serverless CPU', diskAmount: 'Serverless disk' }, list: 'endpoints', called: 'Serverless endpoints', scope: 'serverless:read' },
  { path: 'network-volumes', kind: 'volume', id: 'networkVolumeId', item: 'Network volume', parts: { standardAmount: 'Network volume', highPerformanceAmount: 'High-performance network volume' }, timed: ['standardAmount', 'highPerformanceAmount'], grows: 'diskSpaceBilledGb', list: 'networkVolumes', called: 'network volumes', scope: 'volumes:read' },
  { path: 'clusters', kind: 'cluster', id: 'clusterId', item: 'Cluster', parts: { gpuAmount: 'Cluster GPU', diskAmount: 'Cluster disk', networkingAmount: 'Cluster networking' }, list: 'clusters', called: 'clusters', scope: 'clusters:read' },
  { path: 'endpoints', item: 'Public endpoints', parts: {} },
];

const get = ({ http, credentials }, path, label, query) => http.json(`${API}${path}`, {
  headers: { authorization: `Bearer ${credentials.key}` },
  label: `Runpod ${label}`,
  query,
});

/**
 * Cost per day and resource, or of the whole account when no kind of resource is given. The answer
 * repeats for which days it is. When those are fewer than asked for, it says nothing about the rest.
 */
async function readReport(ctx, path, { from, to }) {
  const answer = await get(ctx, path ? `/billing/${path}` : '/billing', 'billing', {
    startTime: `${from}T00:00:00Z`,
    endTime: `${addDays(to, 1)}T00:00:00Z`, // not included
    bucketSize: 'day',
  });
  if (!Array.isArray(answer?.records)) throw new ProviderError('Runpod billing: the answer is not a billing report', { kind: 'bad_response' });
  const { startTime, endTime } = answer.metadata?.query ?? {};
  const [first, last] = [Date.parse(startTime), Date.parse(endTime) - 1].map((ms) => (Number.isFinite(ms) ? dayOf(new Date(ms)) : null));
  return {
    from: isDay(first) ? maxDay(from, first) : from,
    to: isDay(last) ? minDay(to, last) : to,
    records: answer.records.map((record) => ({ ...record, day: String(record?.startTime).slice(0, 10) })),
  };
}

/** All reports, for the days that every one of them answered for. */
async function readReports(ctx, days) {
  // Of what can grow, one more day: how large it was the day before. That day is not covered by this.
  const answers = await mapLimit([{ path: null }, ...REPORTS], 4, ({ path, grows }) => readReport(ctx, path, grows ? { ...days, from: addDays(days.from, -1) } : days));
  const from = answers.map((a) => a.from).reduce(maxDay);
  const to = answers.map((a) => a.to).reduce(minDay);
  const sizes = new Map(REPORTS.flatMap(({ id, grows }, i) => (grows ? answers[i + 1].records.map((r) => [`${r[id]}\n${r.day}`, r[grows]]) : [])));
  const [totals, ...reports] = answers.map((a) => a.records.filter(({ day }) => !(isDay(day) && (day < from || day > to))));
  return { from, to, totals, listed: reports.flatMap((records, i) => records.flatMap((record) => lines(record, REPORTS[i], sizes))) };
}

const readable = (value) => {
  try {
    return parseAmount(value);
  } catch {
    return null;
  }
};

/**
 * What a part of a record was billed for. The time is one number for the whole record, so it is only
 * that of a part when no other one it could be about cost anything. For a volume it says little
 * without the size, and Runpod gives the largest of the day. A volume never gets smaller, so one that
 * was as large the day before had that size all day. Of any other day it is not known.
 */
function usedBy(record, field, { id, timed = [], grows }, sizes) {
  if (!timed.includes(field) || timed.some((other) => other !== field && readable(record[other]) !== 0n)) return {};
  const hours = Number.isSafeInteger(record.timeBilledMs) ? record.timeBilledMs / HOUR : null;
  if (hours === null) return {};
  if (!grows) return { quantity: hours, measure: 'hours' };
  const size = record[grows];
  const before = isDay(record.day) ? sizes.get(`${record[id]}\n${addDays(record.day, -1)}`) : null;
  return Number.isSafeInteger(size) && size === before && Number.isInteger(hours) ? { quantity: size * hours, measure: 'GB hours' } : {};
}

/** A record as one line per part. If the parts are not the whole total, the total is the line. */
function lines(record, report, sizes) {
  const { kind, id, item, parts } = report;
  const split = Object.entries(parts).map(([field, name]) => ({ item: name, amount: record[field], ...usedBy(record, field, report, sizes) }));
  const [total, ...amounts] = [record.totalAmount, ...split.map((l) => l.amount)].map(readable);
  const whole = amounts.length > 0 && total !== null && !amounts.includes(null) && abs(sum(amounts) - total) < 1000n; // a millionth of a dollar
  return (whole ? split : [{ item, amount: record.totalAmount }])
    .filter(({ amount }) => amount !== 0)
    .map((line) => ({ day: record.day, source: record[id] ? { kind, id: record[id] } : null, unit: 'USD', ...line }));
}

/**
 * What the whole account was charged on finished days, beyond what the reports per resource list.
 * Runpod has no report for global volumes, and new products may not have one at first.
 */
function unlisted(totals, entries, today) {
  return totals.filter(({ day }) => day < today).flatMap(({ day, totalAmount }) => {
    const line = { day, source: null, item: 'Not listed by resource', unit: 'USD' };
    const total = readable(totalAmount);
    if (total === null) return [{ ...line, amount: totalAmount }]; // the contract rejects it: this day cannot be checked
    const listed = entries.filter((e) => e.day === day).map((e) => readable(e.amount));
    const rest = listed.includes(null) ? 0n : total - sum(listed);
    return rest >= CENT ? [{ ...line, amount: rest, class: 'allocated', basis: { rule: 'remainder', total: String(totalAmount) } }] : [];
  });
}

/** Finished days on which the reports per resource add up to more than the account was charged. */
function doubled(totals, entries, today) {
  return totals.filter(({ day }) => day < today).filter(({ day, totalAmount }) => {
    const total = readable(totalAmount);
    const listed = entries.filter((e) => e.day === day).map((e) => readable(e.amount));
    return total !== null && !listed.includes(null) && sum(listed) - total >= CENT;
  }).map(({ day }) => day);
}

/** Names, and for Pods what they are doing. `complete` is false when there are more than CostWire reads. */
async function readList(ctx, { path, list, called }, query) {
  const items = [];
  let cursor;
  for (let n = 0; n < MAX_PAGES; n++) {
    const page = await get(ctx, `/${path}`, called, { ...query, limit: PER_PAGE, cursor });
    items.push(...(page?.[list] ?? []));
    cursor = page?.pagination?.hasNextPage ? page.pagination.nextCursor : null;
    if (!cursor) return { items, complete: true };
  }
  return { items, complete: false };
}

const account = async (ctx) => {
  const who = await get(ctx, '/account', 'account');
  return who?.id ? { id: who.id, label: who.email } : null;
};

export default defineProvider({
  id: 'runpod',
  name: 'Runpod',
  category: 'cloud',
  billing: 'prepaid',
  hosts: ['api.runpod.io'],
  credential: {
    type: 'API key with read scopes',
    fields: [{ name: 'key', label: 'API key', env: 'RUNPOD_BILLING_KEY', placeholder: 'Key with billing:read and account:read' }],
    create: KEYS_PAGE,
    revoke: KEYS_PAGE,
    steps: [
      'Open the Credentials page, choose the API Keys tab and click Create API Key.',
      'Name it CostWire. If you can choose between All, Restricted and Read Only, choose Restricted. For the REST API, allow only billing:read and account:read. Leave everything else off.',
      'To see names instead of ids, also allow pods:read, serverless:read, volumes:read and clusters:read. Read the warning first.',
      'Click Create, click the new key to copy it, and paste it here.',
    ],
    needs: [
      { permission: 'billing:read', why: 'Daily cost and your balance.' },
      { permission: 'account:read', optional: true, why: 'Which account the key belongs to, so a new key carries on the same history. Also what you spend per hour, and how much you may.' },
      { permission: 'pods:read, serverless:read, volumes:read, clusters:read', optional: true, why: 'Names instead of ids, and which Pods are running.' },
    ],
    reads: ['Daily cost per Pod, endpoint, network volume and cluster', 'Balance', 'Account id and email address', 'Spending per hour and its limit', 'Names and running Pods, if you allow it'],
    power: 'read-only',
    warning: 'It cannot start, stop or change anything. With the scopes for names, anyone who has it can also read the logs and environment variables of your Pods, endpoints and clusters, which often hold other keys.',
  },
  can: { spend: 'reported', splitBy: ['Pod, endpoint, volume or cluster', 'GPU, CPU or disk'], counts: ['hours', 'GB hours'], balance: true, quota: true, historyDays: HISTORY, identity: true },
  limits: [
    'Pods and volumes you deleted before CostWire first saw them are shown by id: Runpod no longer lists their names.',
    'Public endpoints show as one line. Runpod does not say which model a cost was for.',
    'Runpod\'s API does not list when you added credit. Sales tax is charged when you buy credit, so it is not in these costs.',
    'If you pay for a usage tier, the part you do not use expires each month. It is not in these costs, so add only that part as a fixed cost. Runpod\'s API does not say whether the balance includes the monthly credit.',
    'When your balance reaches $0, Runpod stops your Pods and deletes the ones without a network volume, with their data.',
    'Runpod also limits how many GPUs run at once. Its API does not give that limit, so CostWire cannot warn you about it.',
    'In a team or an organization, an admin or billing member has to make the key. The key of anyone else is refused, or shows only their own usage.',
  ],
  // Billing runs every 5 minutes, and Runpod allows up to an hour for new costs to show.
  timing: { settleHours: 2, lagHours: 1, firstDays: HISTORY },
  checkedOn: '2026-12-22',
  docs: [
    'https://docs.runpod.io/api-reference-v2/billing/get-aggregated-billing-history',
    'https://docs.runpod.io/api-reference-v2/billing/get-pod-billing-history',
    'https://docs.runpod.io/api-reference-v2/billing/get-serverless-billing-history',
    'https://docs.runpod.io/api-reference-v2/billing/get-network-volume-billing-history',
    'https://docs.runpod.io/api-reference-v2/billing/get-the-account-balance',
    'https://docs.runpod.io/api-reference-v2/account/get-your-account',
    'https://docs.runpod.io/api-reference-v2/account/get-account-limits',
    'https://docs.runpod.io/api-reference-v2/rate-limits',
    'https://docs.runpod.io/accounts-billing/billing',
    'https://docs.runpod.io/accounts-billing/usage-tiers',
    'https://docs.runpod.io/organizations/orgs-billing',
    'https://docs.runpod.io/teams/roles-and-permissions',
    'https://docs.runpod.io/accounts-billing/cost-centers',
    'https://docs.runpod.io/get-started/credentials',
    'https://docs.runpod.io/storage/network-volumes',
  ],

  async check(ctx) {
    await readReport(ctx, null, { from: ctx.range.to, to: ctx.range.to }); // proves the key may read billing
    const identity = await optional(() => account(ctx));
    return { identity, warnings: identity ? [] : ['This key has no account:read, so CostWire cannot tell which account it belongs to.'] };
  },

  async sync(ctx) {
    const gaps = [];
    const identity = await whoIs(gaps, () => account(ctx));
    if (!identity) gaps.push({ what: 'account id and spending limit', why: 'This key has no account:read. A new key would start a new history.', minor: true });

    const { parts, gaps: missing, unread } = await readParts(ctx, {
      split: byPeriod(QUARTERLY),
      read: (days) => readReports(ctx, days),
      atOnce: 1, // it is six reports each time
      tooMuch: isTooMuch,
      refused: 'Runpod refused these days. It does not say how far back its figures go.',
    });
    gaps.push(...missing);
    const covered = parts.map(({ answer: { from, to } }) => ({ from, to })).filter(({ from, to }) => from <= to);
    const others = parts.flatMap(({ from, to, answer }) => (answer.from > answer.to ? [{ from, to }] : [{ from, to: addDays(answer.from, -1) }, { from: addDays(answer.to, 1), to }]))
      .filter(({ from, to }) => from <= to);
    if (others.length) gaps.push({ what: `costs ${inWords(others)}`, why: 'Runpod answered for fewer days than CostWire asked for.' });

    const entries = [];
    const twice = [];
    for (const { answer: { totals, listed } } of parts) {
      entries.push(...listed, ...unlisted(totals, listed, dayOf(ctx.now)));
      twice.push(...doubled(totals, listed, dayOf(ctx.now)));
    }
    if (twice.length) gaps.push({ what: `the total of ${twice.sort()[0]}${twice.length > 1 ? ` and ${twice.length - 1} more ${twice.length === 2 ? 'day' : 'days'}` : ''}`, why: 'What Runpod lists per resource adds up to more than its total for the whole account. Some of it may be counted twice.' });

    // An organization has no limit, and may have no balance. Then Runpod refuses, and nothing is missing.
    const extra = extras(gaps);
    const rate = identity && (await extra('spending limit', () => optional(() => get(ctx, '/account/limits', 'limits'))))?.spendRate;

    // Only resources with a cost: an unused one should not turn into an empty app.
    const usedOf = (kind) => [...new Set(entries.filter((e) => e.source?.kind === kind).map((e) => e.source.id))];
    const sources = [];
    const closed = []; // lists this key may not read
    let pods = [];
    for (const report of REPORTS.filter((r) => r.list)) {
      const used = usedOf(report.kind);
      const forPods = report.kind === 'pod';
      if (!used.length && !(forPods && usedOf('cluster').length)) continue; // the machines of a cluster are Pods too
      let list = [];
      let complete = true;
      try {
        ({ items: list, complete } = await readList(ctx, report, forPods ? { includeClusterPods: 'true' } : {}));
      } catch (err) {
        if (!isRefusal(err) && !isTrouble(err)) throw err;
        if (['auth', 'permission'].includes(err.kind)) closed.push(...(used.length ? [report] : []));
        else gaps.push({ what: `names of ${report.called}`, why: `They are shown by id. ${err.message}`, minor: true });
      }
      const names = new Map(list.map((x) => [x.id, x.name]));
      if (!complete && used.some((id) => !names.has(id))) gaps.push({ what: `names of ${report.called}`, why: `You have more than the ${(PER_PAGE * MAX_PAGES).toLocaleString('en-US')} that CostWire reads. The others are shown by id.`, minor: true });
      sources.push(...used.map((id) => ({ kind: report.kind, id, name: names.get(id) })));
      if (forPods) pods = list;
    }
    if (closed.length) gaps.push({ what: `names of ${closed.map((r) => r.called).join(', ')}`, why: `They are shown by id, because this key has no ${closed.map((r) => r.scope).join(', ')}.`, minor: true });

    const balance = await extra('balance', () => optional(() => get(ctx, '/billing/balance', 'balance')));

    return {
      identity,
      sources,
      entries,
      covered: joined(covered),
      // An account that pays by invoice does not run out, so its balance says nothing.
      readings: balance && balance.billingMode !== 'POSTPAID' ? [{ label: 'Balance', unit: 'USD', amount: balance.balanceAmount }] : [],
      // At this limit nothing new starts, but what runs keeps running, so it is not `after: 'stops'`.
      // An account without a limit gets null, and the contract leaves that out.
      quotas: rate ? [{ id: 'spend_rate', label: 'Spend rate', used: rate.current, limit: rate.limit, unit: 'USD', period: 'hour', spend: true, covers: 'spending per hour' }] : [],
      resources: pods.filter((p) => p.status !== 'TERMINATED').map((p) => {
        const running = p.status !== 'EXITED'; // a stopped Pod keeps its rate, but only its disk is billed
        return { id: p.id, name: p.name, kind: 'Pod', state: running ? 'running' : 'stopped', perHour: running && Number.isFinite(p.cost) ? String(p.cost) : null, unit: 'USD', source: p.cluster?.id ? { kind: 'cluster', id: p.cluster.id } : { kind: 'pod', id: p.id } };
      }),
      gaps,
      unread,
    };
  },

  explain(err) {
    if (err.status === 401) return 'Runpod did not accept this key. It may be deleted, switched off or not copied in full.';
    if (err.status === 403) return 'This key may not read billing. It needs the scope billing:read, and in a team or an organization its maker needs the admin or billing role.';
    return null;
  },
});
