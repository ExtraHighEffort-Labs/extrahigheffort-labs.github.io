// MiniMax: three kinds of key, and each one opens something else.
//
//   Admin key                 daily costs per API key and model, and the balance
//   API key (sk-api-…)        the balance, so spend is worked out from how it moves
//   M Plan key (sk-cp-…)      how much of the plan is used

import { defineProvider } from './contract.mjs';
import { addDays, dayOf, startOf } from '../engine/days.mjs';
import { AmountError, parseAmount } from '../engine/money.mjs';
import { ProviderError } from '../sync/http.mjs';
import { byDays, readParts, whoIs } from '../sync/parts.mjs';

// Two platforms with separate accounts. Each bills in its own currency and time zone.
const REGIONS = {
  __proto__: null,
  global: { api: 'https://api.minimax.io', currency: 'USD', offset: 0 },
  cn: { api: 'https://api.minimax.cn', currency: 'CNY', offset: 8 * 3600 },
};
const KEYS_PAGE = 'https://platform.minimax.io/user-center/basic-information/interface-key';
const PAGE_DAYS = 31; // the most one page of daily costs holds
const BY_ITEM = ['fee_id', 'api_key_id'];
const BY_PRODUCT = ['product_id', 'api_key_id']; // input and output together, which makes fewer lines

// Codes MiniMax sends inside an answer that otherwise looks fine.
const FAILURES = { __proto__: null, 1002: 'rate_limit', 1003: 'permission', 1004: 'auth', 1016: 'auth', 2049: 'auth', 2057: 'permission', 2062: 'permission' };

const regionOf = ({ options }) => REGIONS[options.region ?? 'global'];

const typeOf = ({ credentials: { key } }) => (key.startsWith('sk-api-') ? 'api' : key.startsWith('sk-cp-') ? 'plan' : 'admin');

async function get(ctx, path, label, query) {
  const json = await ctx.http.json(`${regionOf(ctx).api}${path}`, { headers: { authorization: `Bearer ${ctx.credentials.key}` }, label, query });
  const { status_code: code = 0, status_msg: said } = json?.base_resp ?? {};
  if (code !== 0) {
    const detail = ctx.http.say(said);
    throw new ProviderError(`${label}: error ${code}, ${detail}`, { kind: FAILURES[code] ?? 'unavailable', detail, body: json });
  }
  return json;
}

// The balance of an API key is read the way MiniMax's own command-line tool reads it.
const readBalance = (ctx) => get(ctx, typeOf(ctx) === 'admin' ? '/v1/admin/balance' : '/account/query_balance', 'MiniMax balance');
const accountOf = (balance) => (balance?.group_id ? { id: balance.group_id } : null); // the workspace, only sent to an Admin key
const readPlan = (ctx) => get(ctx, '/backend/account/token_plan/remains_percent', 'MiniMax plan usage');

/** Daily costs of up to 31 days. The days MiniMax has not billed yet are left out of its answer. */
async function readCosts(ctx, { from, to }, groupBy) {
  const { offset } = regionOf(ctx);
  const midnight = (day) => startOf(day) / 1000 - offset;
  const query = {
    start_time: midnight(from),
    end_time: midnight(addDays(to, 1)),
    bucket_width: '1d',
    group_by: groupBy,
    limit: PAGE_DAYS,
  };
  const buckets = [];
  for (let page = 0; page < PAGE_DAYS; page++) {
    const json = await get(ctx, '/v1/admin/billing/costs', 'MiniMax costs', query);
    const readable = Array.isArray(json?.data) && json.data.every((b) => Number.isFinite(b?.start_time) && Array.isArray(b.results));
    if (!readable || (json.has_more && !json.next_page)) break;
    buckets.push(...json.data.map((b) => ({ day: dayOf(new Date((b.start_time + offset) * 1000)), results: b.results })));
    if (!json.has_more) return buckets;
    query.page = json.next_page;
  }
  throw new ProviderError('MiniMax costs: the answer is not in the documented form', { kind: 'bad_response' });
}

/** More than 10,000 lines on a page is this error. */
const isTooMany = (err) => err.body?.error?.code === 'invalid_param';

/** All daily costs: a page at a time and the newest first, because MiniMax allows five of them a minute. */
function readSpend(ctx) {
  let groupBy = BY_ITEM;
  return readParts(ctx, {
    split: byDays(PAGE_DAYS),
    atOnce: 1,
    tooMuch: (err) => err.tooLarge || isTooMany(err),
    read: async (days) => {
      try {
        return await readCosts(ctx, days, groupBy);
      } catch (err) {
        if (!isTooMany(err) || groupBy === BY_PRODUCT) throw err;
        groupBy = BY_PRODUCT;
        return readCosts(ctx, days, groupBy);
      }
    },
  });
}

/** List price, then what was taken off it. The three lines add up to the cash that was paid. */
function linesOf(row, day) {
  const line = {
    day,
    source: row.api_key_id ? { kind: 'api_key', id: row.api_key_id, name: row.api_key_name } : null,
    item: [row.product_id, row.usage_item_name].filter(Boolean).join(', ') || row.fee_name,
    unit: row.amount?.currency,
  };
  try {
    const { list_amount: list, discounted_amount: discounted, actual_amount: paid } = row.amount ?? {};
    const [a, b, c] = [list, discounted, paid].map((x) => parseAmount(x));
    return [{ ...line, amount: list }, { ...line, amount: b - a, kind: 'discount' }, { ...line, amount: c - b, kind: 'credit' }];
  } catch (err) {
    if (!(err instanceof AmountError)) throw err;
    return [{ ...line, amount: err.value }]; // still unreadable, so the day is marked as such
  }
}

/** Money that is really there: the overdraft MiniMax may allow is not counted. */
function balanceReading(data, currency) {
  const reading = { unit: data?.currency ?? currency, label: 'Balance' };
  try {
    const granted = parseAmount(data?.voucher_balance);
    const toppedUp = parseAmount(data?.cash_balance) - parseAmount(data?.owed_amount);
    return { ...reading, amount: granted + toppedUp, parts: { granted, toppedUp } };
  } catch (err) {
    if (!(err instanceof AmountError)) throw err;
    return { ...reading, amount: err.value };
  }
}

const percent = (text) => (/^\d+(\.\d+)?%$/.test(text ?? '') ? Number(text.slice(0, -1)) : NaN);

function planQuotas(json) {
  return (json?.model_remains ?? []).flatMap((pool) => [
    { name: 'interval', label: '5-hour limit', period: '5 hours', end: pool.end_time },
    { name: 'weekly', label: 'Weekly limit', period: 'week', end: pool.weekly_end_time },
  ]
    .filter(({ name }) => pool[`current_${name}_status`] !== 3) // 3: this plan has no such limit
    .map(({ name, label, period, end }) => ({
      id: `${pool.model_name}:${name}`,
      label,
      used: percent(pool[`current_${name}_used_percent`]),
      limit: percent(pool[`current_${name}_total_percent`]),
      unit: '%',
      period,
      resetsAt: end > 0 ? new Date(end).toISOString() : null,
      // Not what happens at 100%: on some plans a few models run on, and MiniMax uses Credits unless
      // that is turned off.
    })));
}

function explain(err) {
  if (err?.body?.error?.code === 'token_type_mismatch') return 'This is not an Admin key. CostWire also takes an API key (sk-api-…) or an M Plan key (sk-cp-…).';
  if (err?.body?.base_resp?.status_code === 2062) return 'MiniMax says there is no active M Plan for this key.';
  if (err?.kind === 'auth') return 'MiniMax does not accept this key. If it is from the mainland China platform, choose that platform.';
  return null;
}

export default defineProvider({
  id: 'minimax',
  name: 'MiniMax',
  category: 'ai',
  billing: 'prepaid',
  hosts: ['api.minimax.io', 'api.minimax.cn'],
  credential: {
    type: 'Admin key, API key or M Plan key',
    fields: [{ name: 'key', label: 'Key', env: 'MINIMAX_API_KEY', placeholder: 'sk-api-…', help: 'An Admin key shows daily costs. An API key shows the balance. An M Plan key shows plan usage.' }],
    create: KEYS_PAGE,
    revoke: KEYS_PAGE,
    steps: [
      'If MiniMax has opened the Admin API for your workspace, create an Admin key. It shows the most.',
      'If not, create a pay-as-you-go API key. It shows the balance.',
      'If you only use an M Plan, copy its API key from Plan Details.',
      'Paste the key here.',
    ],
    needs: [
      { permission: 'An Admin key', why: 'Daily costs per API key and model, and the balance.' },
      { permission: 'Or an API key', why: 'The balance. MiniMax has no read-only keys.' },
      { permission: 'Or an M Plan key', why: 'How much of the plan is used.' },
    ],
    reads: ['Daily costs per API key and model (Admin key)', 'Cash and voucher balance (Admin key or API key)', 'Plan usage (M Plan key)'],
    power: 'full',
    warning: 'Anyone who has your API key can run models and spend your balance. Anyone who has your Admin key can create such keys, and delete yours.',
    looksLike: (text) => /^sk-(api|cp)-[\w-]{20,}$/.test(text),
  },
  options: [{
    name: 'region', label: 'Platform', env: 'MINIMAX_REGION',
    choices: [{ value: 'global', label: 'Global (platform.minimax.io)' }, { value: 'cn', label: 'Mainland China (platform.minimax.cn)' }],
  }],
  can: { spend: 'reported', splitBy: ['API key', 'model'], balance: true, quota: true, historyDays: 366, identity: true },
  limits: [
    'Daily costs need an Admin key, and MiniMax gives those out by invitation for now. With an API key, spend is estimated from balance changes, so it starts with your first sync.',
    'Daily costs arrive a day late.',
    'Daily costs leave out plan usage, resource packs, manual corrections and refunds that are not for usage.',
    'An M Plan key shows how much of the plan is used, not what it costs. Add the price as a fixed cost, and Credits you buy on top of it as a one-time cost.',
    'When an M Plan reaches a limit, MiniMax uses your Credits unless you turned that off, and on some plans a few models still run after the 5-hour limit.',
    'MiniMax does not document how to read the balance with an API key. CostWire does it the way MiniMax’s own command-line tool does.',
    'Only an Admin key says which account it belongs to. CostWire asks when another key changes.',
  ],
  // Costs may be read five times a minute. A normal sync needs one or two pages. The first one
  // takes ten, so it waits up to a minute when MiniMax asks it to, and what does not fit is read on
  // the next one. That is quicker than spacing out every request of every sync.
  timing: { settleHours: 24, lagHours: 24, firstDays: 10 * PAGE_DAYS, refreshDays: PAGE_DAYS },
  checkedOn: '2026-12-22',
  docs: [
    'https://platform.minimax.io/docs/api-reference/admin/overview',
    'https://platform.minimax.io/docs/api-reference/admin/billing/costs',
    'https://platform.minimax.io/docs/api-reference/admin/account/balance',
    'https://platform.minimax.io/docs/m-plan/usage-rules',
    'https://platform.minimax.io/docs/m-plan/faq',
    'https://platform.minimax.cn/docs/api-reference/admin/overview',
    'https://github.com/MiniMax-AI/cli',
  ],
  explain,

  async check(ctx) {
    if (typeOf(ctx) === 'plan') {
      await readPlan(ctx);
      return { identity: null, warnings: ['This is an M Plan key. It shows how much of the plan is used, and no spend.'] };
    }
    const identity = accountOf(await readBalance(ctx));
    return { identity, warnings: typeOf(ctx) === 'admin' ? [] : ['This is an API key, so spend is estimated from the balance. Daily costs need an Admin key.'] };
  },

  async sync(ctx) {
    if (typeOf(ctx) === 'plan') {
      const quotas = planQuotas(await readPlan(ctx));
      const unread = !quotas.length || quotas.some((q) => Number.isNaN(q.used + q.limit));
      return { quotas, gaps: unread ? [{ what: 'plan usage', why: 'MiniMax answered without figures CostWire can read.' }] : [] };
    }

    const readingsOf = (balance) => [balanceReading(balance, regionOf(ctx).currency)];
    if (typeOf(ctx) === 'api') return { readings: readingsOf(await readBalance(ctx)), spendFromBalance: true };

    const gaps = [];
    let balance = null;
    const identity = await whoIs(gaps, async () => {
      balance = await readBalance(ctx);
      return accountOf(balance);
    });
    const { parts, gaps: missing, unread } = await readSpend(ctx);
    if (!balance) gaps.push({ what: 'balance', why: identity?.unread ? 'MiniMax did not say it this time.' : 'MiniMax does not let this key read it.', minor: true });
    const buckets = parts.flatMap((part) => part.answer);
    const entries = buckets.flatMap(({ day, results }) => results.flatMap((row) => linesOf(row, day)));
    return {
      identity,
      sources: entries.map((e) => e.source).filter(Boolean),
      entries,
      covered: buckets.map(({ day }) => ({ from: day, to: day })),
      unread,
      readings: balance ? readingsOf(balance) : [],
      gaps: [...gaps, ...missing],
    };
  },
});
