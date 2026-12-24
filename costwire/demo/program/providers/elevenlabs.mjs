// ElevenLabs: credits per day, API key and product, and how much of the plan is used. Workspaces
// billed by cost get money per day, API key and model instead.

import { defineProvider } from './contract.mjs';
import { endOf, isDay, minDay, startOf } from '../engine/days.mjs';
import { ProviderError, isRefusal } from '../sync/http.mjs';
import { byDays, joined, readParts } from '../sync/parts.mjs';

const API = 'https://api.elevenlabs.io/v1';
const KEYS_PAGE = 'https://elevenlabs.io/app/developers/api-keys';
const HISTORY = 400;
const DAYS_AT_ONCE = 100; // a large workspace has more keys and products than fit in one answer for all days
const KEY = 'hashed_xi_api_key'; // made from the key itself, so a new name does not change it

// Two reports that answer with the same kind of table. The first is for workspaces billed in
// credits. For days since a workspace moved to billing by cost it gives an error, and the second is
// for those.
const CREDITS = {
  path: '/workspace/analytics/query/usage-by-product-over-time',
  item: 'product_type',
  amountIn: ({ column_units: units }) => units.indexOf('credits'),
};
const COSTS = {
  path: '/workspace/analytics/usage',
  item: 'model',
  amountIn: ({ columns }) => columns.indexOf('total_cost'),
};

const request = ({ http, credentials }, path, label, more) => http.json(`${API}${path}`, { headers: { 'xi-api-key': credentials.key }, label, ...more });

/** The workspace, its plan and what it used. The answer also has a name and an email address, which are not kept. */
async function readAccount(ctx) {
  const user = await request(ctx, '/user', 'ElevenLabs account');
  return { identity: user?.workspace_id ? { id: user.workspace_id } : null, plan: user?.subscription };
}

/** One report as lines, per UTC day and API key. Columns are found by what they are, not by place. */
async function readReport(ctx, { path, item, amountIn }, { from, to }) {
  const label = 'ElevenLabs usage';
  const table = await request(ctx, path, label, {
    method: 'POST',
    body: {
      start_time: startOf(from),
      end_time: Math.min(endOf(to), ctx.now.getTime()),
      interval_seconds: 86_400,
      group_by: [KEY, item],
    },
  });
  const unknown = () => new ProviderError(`${label}: the answer is not in the documented form`, { kind: 'bad_response' });
  const { columns, column_types: types, column_units: units, rows } = table ?? {};
  if (![columns, types, units, rows].every(Array.isArray)) throw unknown();
  if (!rows.length) return [];

  const at = { day: types.indexOf('DateTime'), amount: amountIn(table), key: columns.indexOf(KEY), item: columns.indexOf(item) };
  if (Object.values(at).includes(-1)) throw unknown();
  const name = columns.findIndex((c) => /(label|name)$/.test(c)); // ElevenLabs adds a column like user_label for the name of the key
  return rows.map((row) => ({
    day: String(row[at.day]).slice(0, 10),
    source: row[at.key] ? { kind: 'api_key', id: row[at.key], name: row[name] } : null, // null: made on the website
    item: row[at.item],
    amount: row[at.amount],
    unit: units[at.amount],
  }));
}

// A missing permission comes as 401 or 403, with a code that says so. Any other refusal can mean
// that the report is for workspaces billed the other way.
const lacksPermission = (err) => /permission/i.test(`${err?.body?.detail?.code} ${err?.body?.detail?.status} ${err?.detail}`);
const isOtherReport = (err) => isRefusal(err) && !lacksPermission(err);

/** Usage from the report that speaks for these days, and the first day it speaks for. */
async function readDays(ctx, { from, to }) {
  try {
    return { entries: await readReport(ctx, CREDITS, { from, to }), first: from };
  } catch (err) {
    if (!isOtherReport(err)) throw err;
    const entries = await readReport(ctx, COSTS, { from, to }).catch((other) => {
      throw isOtherReport(other) ? err : other; // refused twice: the first refusal is the one that says why
    });
    if (from === to || await isBilledByCost(ctx, from)) return { entries, first: from };
    // The move to billing by cost was on one of these days, and what was used before it is not in this
    // report. It may list those days with a zero.
    return { entries, first: entries.filter((e) => isDay(e.day) && Number(e.amount) !== 0).map((e) => e.day).reduce((a, b) => minDay(a, b), to) };
  }
}

const isBilledByCost = (ctx, day) => readReport(ctx, CREDITS, { from: day, to: day }).then(() => false, (err) => {
  if (!isOtherReport(err)) throw err;
  return true;
});

/** All usage, with the days that were read. */
async function readUsage(ctx) {
  const { parts, gaps, unread } = await readParts(ctx, { what: 'usage', split: byDays(DAYS_AT_ONCE), read: (days) => readDays(ctx, days) });
  return {
    // The end of a question may or may not belong to it. Then there is a line for the next day, which is read with the days after it.
    entries: parts.flatMap(({ to, answer }) => answer.entries.filter(({ day }) => !isDay(day) || (day >= answer.first && day <= to))),
    covered: joined(parts.map(({ to, answer }) => ({ from: answer.first, to }))),
    gaps,
    unread,
  };
}

// The plan is worth showing even when the usage report is refused or cannot be understood.
const usageOnly = (err) => isRefusal(err) || err.kind === 'bad_response';

function explain(err) {
  if (lacksPermission(err)) return `This key is missing a permission.${err.detail ? ` ElevenLabs says: ${err.detail}` : ''}`;
  if (err?.kind === 'auth') return 'ElevenLabs does not accept this key. It may have been deleted, or it has expired.';
  return null;
}

export default defineProvider({
  id: 'elevenlabs',
  name: 'ElevenLabs',
  category: 'ai',
  billing: 'quota',
  verified: 'live',
  hosts: ['api.elevenlabs.io'],
  credential: {
    type: 'API key',
    fields: [{ name: 'key', label: 'API key', env: 'ELEVENLABS_BILLING_KEY', older: 'ELEVENLABS_API_KEY', placeholder: 'A key that can only read' }],
    create: KEYS_PAGE,
    revoke: KEYS_PAGE,
    steps: [
      'On the API keys page, create a key and keep it restricted. In a workspace with several members, an admin should do this.',
      'Allow reading for User and for Workspace, including workspace analytics if it is listed. Leave everything else off.',
      'Set a low credit limit as a second safety, and leave the key without an expiry date.',
      'Copy the key and paste it here. ElevenLabs shows it only once.',
    ],
    needs: [
      { permission: 'user_read', why: 'Which workspace the key belongs to, and how many credits of the plan are used.' },
      { permission: 'workspace_read', why: 'Credits per day and API key.' },
      { permission: 'workspace_analytics_full_read', why: 'The same. ElevenLabs does not document which of these two it takes, so CostWire tells you if one is missing.' },
    ],
    reads: ['Credits used and included in your plan', 'Credits or cost per day, API key and product, with the names of your keys', 'The id of your workspace'],
    power: 'limited',
    warning: 'Anyone who has this key can see your plan, your usage and the name and email address of your account, and any permission you add lets them do more, such as making audio on your credits.',
  },
  can: { spend: 'reported', usage: 'credits', splitBy: ['API key', 'product'], balance: false, quota: true, historyDays: HISTORY, identity: true },
  limits: [
    'On most plans ElevenLabs reports credits, not money. Add the price of your plan as a fixed cost.',
    'Usage beyond your plan is reported as one amount for the billing period. CostWire shows it as a note and does not add it to your spend.',
    'The balance of a pay-as-you-go account is not in the API, and neither is what you paid for it. Add each top-up as a one-time cost.',
    'If ElevenLabs bills several of your workspaces together (consolidated billing), connect only the billing workspace. Its figures already include the others.',
    'Workspaces with their data in the EU, India or Singapore have an address of their own, which CostWire does not read yet.',
    'ElevenLabs does not say whether the key of a member who is not an admin sees the usage of the whole workspace or only their own.',
    'ElevenLabs does not say how late usage can show up.',
  ],
  timing: { settleHours: 24, firstDays: HISTORY }, // no official figure for the delay
  checkedOn: '2026-12-22',
  docs: [
    'https://elevenlabs.io/docs/api-reference/analytics/workspace/usage',
    'https://elevenlabs.io/docs/api-reference/analytics/workspace/cost-usage',
    'https://elevenlabs.io/docs/api-reference/user/get',
    'https://elevenlabs.io/docs/overview/administration/workspaces/api-keys',
    'https://elevenlabs.io/docs/overview/administration/pay-as-you-go',
    'https://elevenlabs.io/docs/overview/administration/consolidated-billing',
    'https://elevenlabs.io/docs/eleven-api/resources/errors',
  ],
  explain,

  async check(ctx) {
    const { identity } = await readAccount(ctx);
    const warnings = [];
    try {
      await readUsage(ctx);
    } catch (err) {
      if (!usageOnly(err)) throw err;
      warnings.push(`This key can read your plan, but not your usage per day. ${explain(err) ?? err.message}`);
    }
    return { identity, warnings };
  },

  async sync(ctx) {
    const { identity, plan } = await readAccount(ctx);
    const gaps = [];
    const { character_count: used, character_limit: limit, next_character_count_reset_unix: reset, current_overage: extra } = plan ?? {};
    if (!Number.isFinite(used) || !Number.isFinite(limit)) gaps.push({ what: 'credits of the plan', why: 'ElevenLabs answered without the credits of your plan.' });

    let usage = null;
    try {
      usage = await readUsage(ctx);
      gaps.push(...usage.gaps);
    } catch (err) {
      if (!usageOnly(err)) throw err;
      gaps.push({ what: 'usage per day', why: explain(err) ?? err.message });
    }
    if (extra?.amount != null && Number(extra.amount) !== 0) {
      gaps.push({
        what: 'the cost of extra usage',
        why: `Usage beyond your plan has cost ${extra.amount} ${String(extra.currency).toUpperCase()} so far in this billing period. ElevenLabs does not say on which days, so it is not part of the spend shown.`,
      });
    }

    // Someone who turned on usage-based billing pays for more credits. For everyone else it ends
    // there, unless they have a pay-as-you-go balance, and that is not in the API.
    const after = plan?.can_extend_character_limit && plan.max_credit_limit_extension !== 0 ? 'billed' : undefined;

    const entries = usage?.entries ?? [];
    return {
      identity,
      sources: entries.map((e) => e.source).filter(Boolean),
      entries,
      covered: usage?.covered ?? [],
      unread: usage?.unread,
      // "Characters" is the old name. The numbers are credits.
      quotas: [{ id: 'credits', label: 'Credits', used, limit, unit: 'credits', period: 'billing period', resetsAt: reset > 0 ? new Date(reset * 1000).toISOString() : null, after }],
      gaps,
    };
  },
});
