// xAI: what every API key cost per model and UTC day, the prepaid credit left, and top-ups.
// A management key belongs to one team, so one connection reads one team.

import { addDays, diffDays, isDay } from '../engine/days.mjs';
import { abs, min, parseAmount } from '../engine/money.mjs';
import { optional, ProviderError } from '../sync/http.mjs';
import { byPeriod, extras, readParts } from '../sync/parts.mjs';
import { defineProvider } from './contract.mjs';

const API = 'https://management-api.x.ai';
const KEYS_PAGE = 'https://console.x.ai/team/default/management-keys';
const HISTORY = 365; // no limit is documented, so an old month that is refused is left out
const MAX_PAGES = 20;
// SPEND is not here: the usage report has it, per day and key.
const EVENTS = { __proto__: null, PURCHASE: 'top_up', AUTO_PURCHASE: 'top_up', REFUND: 'refund', MANUAL: 'adjustment' };

const ask = ({ http, credentials }, path, label, options) => http.json(`${API}${path}`, {
  headers: { authorization: `Bearer ${credentials.key}` },
  label: `xAI ${label}`,
  ...options,
});

/** The team a management key was made for. xAI gives its id but not its name. */
async function readTeam(ctx) {
  const key = await ask(ctx, '/auth/management-keys/validation', 'key');
  const id = (key?.scope === 'SCOPE_TEAM' && key.scopeId) || key?.teamId; // teamId is the older field
  if (!id) throw new ProviderError('xAI key: this management key does not belong to a team', { kind: 'permission' });
  return { id };
}

/**
 * Cost per day, API key and model. An answer that hit xAI's row limit is not whole, so those days
 * are asked for again in two halves, down to a single day.
 */
async function readCosts(ctx, team, from, to) {
  const answer = await ask(ctx, `/v1/billing/teams/${team.id}/usage`, 'usage', {
    method: 'POST', // a report all the same: it changes nothing
    body: {
      analyticsRequest: {
        timeRange: { startTime: `${from} 00:00:00`, endTime: `${addDays(to, 1)} 00:00:00`, timezone: 'Etc/GMT' }, // the end is not included
        timeUnit: 'TIME_UNIT_DAY',
        values: [{ name: 'usd', aggregation: 'AGGREGATION_SUM' }],
        groupBy: ['api_key_id', 'description'],
        filters: [],
      },
    },
  });
  const series = answer?.timeSeries;
  if (!Array.isArray(series) || !series.every((s) => Array.isArray(s?.group) && Array.isArray(s.dataPoints))) {
    throw new ProviderError('xAI usage: the answer is not a usage report', { kind: 'bad_response' });
  }
  if (!answer.limitReached || from === to) return [{ from, to, series, complete: !answer.limitReached }];
  const middle = addDays(from, Math.floor(diffDays(from, to) / 2));
  return [...await readCosts(ctx, team, from, middle), ...await readCosts(ctx, team, addDays(middle, 1), to)];
}

/** The days of one key and model as ledger lines. Every day is listed, also those that cost nothing. */
function lines({ group, dataPoints }, { from, to }) {
  const item = group.at(-1);
  const key = group.length > 1 ? group[0] : null; // empty for use without an API key
  return dataPoints
    .map(({ timestamp, values }) => ({ day: String(timestamp).slice(0, 10), amount: values?.[0] }))
    .filter(({ day, amount }) => amount !== 0 && !(isDay(day) && (day < from || day > to)))
    .map((line) => ({ ...line, source: key ? { kind: 'api_key', id: key } : null, item, unit: 'USD' }));
}

/** Without a page size xAI sends all keys at once. A token in the answer means there are more. */
async function keyNames(ctx, team) {
  const names = new Map();
  let paginationToken;
  for (let n = 0; n < MAX_PAGES; n++) {
    const page = await ask(ctx, `/auth/teams/${team.id}/api-keys`, 'API keys', { query: { paginationToken } });
    for (const k of page?.apiKeys ?? []) names.set(k.apiKeyId, k.name || k.redactedApiKey);
    paginationToken = page?.paginationToken;
    if (!paginationToken || !page.apiKeys?.length) break;
  }
  return names;
}

// xAI writes credit as cents below zero: "-1000" is $10 left. What is not a number is passed on as
// it is, so that the contract lists it as unreadable.
const credit = (cents) => {
  try {
    return -parseAmount(cents, { shift: -2 });
  } catch {
    return cents;
  }
};

/**
 * What is left of the credit. xAI calls its total "currently available (excluding pending
 * charges)", and does not say whether this month's use is one of those. In this month's bill it
 * gives the credit there was before it and how much of that the bill has used. So the lower of the
 * two counts, until a real account shows which one is right.
 */
function creditLeft(total, bill) {
  const left = credit(total?.val);
  const before = credit(bill?.prepaidCredits?.val);
  const used = credit(bill?.prepaidCreditsUsed?.val);
  return [left, before, used].every((x) => typeof x === 'bigint') ? min(left, before - abs(used)) : left;
}

/** Top-ups, refunds and corrections. A purchase that is still being charged, or failed, added nothing. */
function creditEvents(changes) {
  return changes
    .filter((c) => EVENTS[c.changeOrigin] && !/^(TO|FAILED)_/.test(c.topupStatus))
    .map((c) => {
      const at = c.createTs ?? c.createTime;
      return { id: `${c.changeOrigin} ${c.invoiceId || at}`, at, kind: EVENTS[c.changeOrigin], amount: credit(c.amount?.val), unit: 'USD' };
    });
}

export default defineProvider({
  id: 'xai',
  name: 'xAI',
  category: 'ai',
  billing: 'prepaid',
  hosts: ['management-api.x.ai'],
  credential: {
    type: 'Management key',
    fields: [{ name: 'key', label: 'Management key', env: 'XAI_MANAGEMENT_KEY', placeholder: 'Not the key your app uses' }],
    create: KEYS_PAGE,
    revoke: KEYS_PAGE,
    steps: [
      'Open the Management Keys page in the console, under Settings. If you cannot see it, a team admin has to give you Management Keys permission.',
      'Create a management key, name it CostWire and choose its permissions: only those that read billing (usage, prepaid balance and invoice preview) and list API keys. Leave out everything that creates or changes keys, buys credit or sets limits.',
      'Copy the key and paste it here.',
    ],
    needs: [
      { permission: 'Billing: usage', why: 'The daily cost of each API key and model.' },
      { permission: 'Billing: prepaid balance and invoice preview', optional: true, why: 'Credit left and top-ups. The invoice preview says how much of the credit this month has used: without it, the credit shown can be too high by that much.' },
      { permission: 'List API keys', optional: true, why: 'The names of your API keys, which spend is split by. Without it they show as ids.' },
    ],
    reads: ['Daily cost per API key and model', 'Names of your API keys', 'Prepaid credit left, top-ups and refunds', 'Team id'],
    power: 'full',
    warning: 'What a management key can do depends on the permissions you pick. With all of them, anyone who has it can create API keys and run models on your credit, buy more credit with your saved card, and raise your spending limit.',
  },
  can: { spend: 'reported', splitBy: ['API key', 'model'], balance: true, quota: false, historyDays: HISTORY, identity: true },
  limits: [
    'One management key reads one team. Connect each team with its own key.',
    'Costs are what your use is worth. Tax and free credits are only on xAI\'s own invoices.',
    'xAI calls its credit total currently available, but does not say whether this month\'s use is already taken off. CostWire shows the lower of that and the credit from before this month less this month\'s use, so it can be too low.',
    'If your team pays by invoice, xAI refuses requests once it reaches its invoice limit. xAI does not say which of its figures counts toward that, so CostWire cannot warn you.',
    'Keys you deleted are shown by id. So are keys of other people when you are not a team admin.',
    'Grok plans, and Grok you use through Microsoft or Google Cloud, are billed separately and are not included.',
  ],
  timing: { settleHours: 24, firstDays: HISTORY }, // no official figure for the delay
  checkedOn: '2026-12-22',
  docs: [
    'https://docs.grok.com/developers/rest-api-reference/management/billing',
    'https://docs.grok.com/developers/rest-api-reference/management/auth',
    'https://docs.grok.com/developers/management-api-guide',
    'https://docs.grok.com/console/billing',
    'https://docs.grok.com/console/usage',
    'https://github.com/xai-org/xai-proto/blob/main/proto/xai/management_api/v1/billing.proto',
  ],

  async check(ctx) {
    const team = await readTeam(ctx);
    await readCosts(ctx, team, ctx.range.to, ctx.range.to); // proves the key may read billing
    return { identity: team };
  },

  async sync(ctx) {
    const team = await readTeam(ctx);
    const { parts, gaps, unread } = await readParts(ctx, {
      split: byPeriod(),
      read: (month) => readCosts(ctx, team, month.from, month.to),
      refused: 'xAI refuses these days. It does not say how far back its figures go.',
    });
    const read = parts.flatMap((p) => p.answer);
    const cut = read.filter((r) => !r.complete).map((r) => r.from);
    if (cut.length) gaps.push({ what: `part of the costs on ${cut.join(', ')}`, why: 'xAI cuts off a day with too many keys and models.' });

    const entries = read.flatMap((part) => part.series.flatMap((s) => lines(s, part)));
    // Only keys with a cost: an unused one should not turn into an empty app.
    const used = [...new Set(entries.filter((e) => e.source).map((e) => e.source.id))];
    const extra = extras(gaps, () => 'This management key may not read it.');
    const names = used.length ? await extra('names of API keys', () => keyNames(ctx, team)) : null;

    const billing = `/v1/billing/teams/${team.id}`;
    const balance = await extra('credit left and top-ups', () => ask(ctx, `${billing}/prepaid/balance`, 'credit'));
    const changes = balance?.changes ?? [];
    // A team that pays by invoice never had credit. That is not the same as credit that is used up.
    const month = changes.length ? await extra('credit left', async () => ({ bill: await optional(() => ask(ctx, `${billing}/postpaid/invoice/preview`, 'bill so far')) })) : null;
    if (month && !month.bill) gaps.push({ what: 'credit used this month', why: 'This management key may not read the invoice preview, so the credit shown can be too high by what you used this month.' });
    // Without credit a team stops, unless xAI may send it an invoice for the rest.
    const after = Number(month?.bill?.effectiveSpendingLimit) > 0 ? 'billed' : 'stops';

    return {
      identity: team,
      sources: used.map((id) => ({ kind: 'api_key', id, name: names?.get(id) })),
      entries,
      covered: read.map(({ from, to, complete }) => (complete ? { from, to } : { from, to, state: 'partial', reason: 'truncated' })),
      unread,
      readings: month ? [{ label: 'Credits', unit: 'USD', amount: creditLeft(balance.total, month.bill?.coreInvoice), after }] : [],
      events: creditEvents(changes),
      gaps,
    };
  },

  explain(err) {
    // xAI's list of errors has a wrong key under 400 as well, and the first request has nothing else to be wrong.
    if (err.status === 401 || (err.status === 400 && /^xAI key\b/.test(err.message))) return 'xAI did not accept this key. It needs a management key: the key your app uses to run models does not work here.';
    if (err.status === 403) return 'This management key may not read billing. Create one that can, or ask a team admin.';
    return null;
  },
});
