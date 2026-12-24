// Claude: what the organization's API usage cost, per API key, model and UTC day.
//
// The analytics report states the cost of every API key, so nothing here is divided or guessed.
// (The older cost_report endpoint stops at workspaces.) Usage without a key, from the Console
// playground or some Claude Code sign-ins, stays with its workspace. Amounts are after discounts
// and before credits. A Claude Enterprise organization has no API keys or workspaces: there the
// report is split by product, such as Claude Code.

import { parseAmount } from '../engine/money.mjs';
import { addDays, dayOf, isDay, maxDay, minDay } from '../engine/days.mjs';
import { optional, ProviderError } from '../sync/http.mjs';
import { byDays, extras, LONG_ENOUGH, readParts, whoIs } from '../sync/parts.mjs';
import { defineProvider } from './contract.mjs';

const API = 'https://api.anthropic.com/v1/organizations';
const BETA = { 'anthropic-beta': 'analytics-usage-cost-2026-08-24' };
const HISTORY = 365; // Claude's guide says 365, its API reference 456. That starts to matter in 2027
const FIRST_DAY = '2026-01-01'; // the report holds nothing older
const ENTERPRISE_KEYS = 'https://claude.ai/admin-settings/api-access';
const WINDOW = 31; // days one request may span
const MAX_PAGES = 50; // of names
const SETTLE_HOURS = 24;
const HOUR = 3_600_000;

// At most five, not counting the last two.
const SPLIT = ['model', 'service_tier', 'speed', 'cost_type', 'token_type'];
const splitFor = ({ credentials }) => [...(credentials.analyticsKey ? ['product'] : ['api_key_id', 'workspace_id']), ...SPLIT];

const get = ({ http, credentials }, path, label, query, headers) => http.json(`${API}${path}`, {
  headers: { authorization: `Bearer ${credentials.analyticsKey ?? credentials.key}`, 'anthropic-version': '2026-10-21', ...headers },
  label: `Claude ${label}`,
  query,
});

const midnight = (day) => `${day}T00:00:00Z`;

// Amounts are cents as text, with six decimals: "41280.000000" is $412.80. An unreadable one goes
// on as it is, so that the contract rejects it.
const dollars = (cents) => {
  try {
    return parseAmount(cents, { shift: -2 });
  } catch {
    return cents;
  }
};

const TOKENS = {
  __proto__: null,
  uncached_input_tokens: 'input',
  output_tokens: 'output',
  cache_read_input_tokens: 'cache reads',
  'cache_creation.ephemeral_5m_input_tokens': '5-minute cache writes',
  'cache_creation.ephemeral_1h_input_tokens': '1-hour cache writes',
};
const OTHER = { __proto__: null, web_search: 'Web search', code_execution: 'Code execution', session_usage: 'Managed agent session time' };

// 'claude-opus-5-5, output, batch'. A type Claude adds later shows under its own name.
function itemOf({ model, cost_type: type, token_type: token, service_tier: tier, speed }) {
  if (type && type !== 'tokens') return OTHER[type] ?? type;
  const extra = [tier, speed].filter((x) => x && x !== 'standard').map((x) => x.replaceAll('_', ' '));
  return [model === 'no-model' ? null : model, TOKENS[token] ?? token, ...extra].filter(Boolean).join(', ');
}

// 'claude_code' is Claude Code, and so on.
const PRODUCTS = { __proto__: null, claude_in_chrome: 'Claude in Chrome', chat_cowork_unified: 'Chat and Cowork unified' };
const productName = (id) => PRODUCTS[id] ?? id.split('_').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');

function sourceOf({ api_key_id: key, workspace_id: workspace, product }) {
  if (product) return { kind: 'product', id: product };
  if (key) return { kind: 'api_key', id: key };
  return workspace ? { kind: 'workspace', id: workspace } : null;
}

/** One row of the report as ledger lines: the charge, or the list price and the discount. */
function lines({ starting_at: start, group, cost }) {
  const line = { day: String(start).slice(0, 10), source: sourceOf(group), item: itemOf(group), unit: cost?.currency };
  const paid = dollars(cost?.amount);
  const price = dollars(cost?.list_amount);
  if (typeof paid !== 'bigint') return [{ ...line, amount: paid }];
  if (paid >= 0n && typeof price === 'bigint' && price > paid) {
    return [{ ...line, amount: price }, { ...line, amount: paid - price, kind: 'discount' }];
  }
  if (paid === 0n) return [];
  return [{ ...line, amount: paid, kind: paid < 0n ? 'adjustment' : 'usage' }];
}

/**
 * Every page of one window, newest day first, so whatever is missing is missing at the old end.
 * `stopped` says why it ended early: 'time' when it took too long, 'broken' when the answer
 * announces another page without saying which.
 */
async function readPages(ctx, { from, to }, stopAt) {
  const entries = [];
  const days = new Set(); // that have a row
  let page;
  for (;;) {
    const answer = await get(ctx, '/analytics/cost', 'costs', {
      starting_at: midnight(from),
      ending_at: midnight(addDays(to, 1)), // not included
      time_bucket_width: '1d',
      'group_by[]': splitFor(ctx),
      order_by: 'time',
      order: 'desc',
      limit: 1000,
      page,
    }, BETA);
    // An answer in another shape must not pass for days without spend.
    if (!Array.isArray(answer?.data) || !answer.data.every((row) => row?.group)) {
      throw new ProviderError('Claude costs: the answer is not a cost report', { kind: 'bad_response' });
    }
    for (const row of answer.data) {
      entries.push(...lines(row));
      const day = String(row.starting_at).slice(0, 10);
      if (isDay(day)) days.add(day);
    }
    const stopped = !answer.has_more ? null
      : !answer.next_page || answer.next_page === page ? 'broken'
        : Date.now() > stopAt ? 'time' : null;
    if (!answer.has_more || stopped) return { entries, days: [...days].sort(), stopped, refreshed: Date.parse(answer.data_refreshed_at) };
    page = answer.next_page;
  }
}

/** One window of the report: its charges, the days they cover, and what is missing. */
async function readWindow(ctx, window, stopAt, tries = 3) {
  try {
    const read = await readPages(ctx, window, stopAt);
    return { entries: read.entries, ...coverageOf(window, read, ctx.now) };
  } catch (err) {
    // 410: Claude refreshed its data halfway, and the pages have to be read from the start.
    if (err.status === 410 && tries > 1) return readWindow(ctx, window, stopAt, tries - 1);
    // A day ends at midnight, so reading today asks for a moment still to come. The docs do not
    // say whether that is allowed. If it is not, read up to yesterday.
    if (err.status === 400 && window.to === dayOf(ctx.now) && window.from < window.to) {
      return readWindow(ctx, { from: window.from, to: addDays(window.to, -1) }, stopAt, tries);
    }
    throw err;
  }
}

/**
 * Which days of a window are really known. A day Claude has not published yet has no rows, just
 * like a day without spend. The report says until when it goes, and that tells the two apart: what
 * is there for later days may be a part of them. Without that, it goes to the last day with a row.
 */
function coverageOf({ from, to }, { days, stopped, refreshed }, now) {
  const last = days.at(-1) ?? null;
  const seen = refreshed ? dayOf(new Date(refreshed)) : last;
  // Costs can take a day to arrive. A report that is further behind is late.
  const late = !seen || (seen <= to && (refreshed ? now - refreshed > 24 * HOUR : seen < to && seen <= dayOf(new Date(now - (24 + SETTLE_HOURS) * HOUR))));
  const gaps = [];
  if (late) gaps.push({ from: maxDay(seen, from), to, why: 'Claude has not published a report for these days.' });

  // Reading stopped in the middle of `cut`, so there it knows only some of the charges.
  const cut = stopped ? days[0] ?? to : null;
  if (stopped === 'broken') gaps.push({ from, to: cut, why: 'CostWire could not read the report to its end.' });

  const covered = [];
  const partial = (day, reason) => covered.push({ from: day, to: day, state: 'partial', reason });
  if (cut && days.length) partial(cut, 'truncated');
  const start = cut ? addDays(cut, 1) : from;
  const end = late ? addDays(seen ?? from, -1) : minDay(maxDay(seen, last), to);
  if (start <= end) covered.push({ from: start, to: end });
  if (late) for (const day of new Set([seen, ...days])) if (day >= start && day > end) partial(day, 'unpublished');
  return { covered, gaps, unread: stopped === 'time' ? { from, to: cut } : null };
}

/** What is missing, with neighboring windows that have the same problem taken together. */
function gapsOf(parts) {
  const gaps = [];
  for (const gap of parts.flatMap((p) => p.gaps)) {
    const before = gaps.at(-1);
    if (before?.why === gap.why && addDays(before.to, 1) === gap.from) before.to = gap.to;
    else gaps.push({ ...gap });
  }
  return gaps.map(({ from, to, why }) => ({ what: `costs from ${from} to ${to}`, why }));
}

async function namesOf(ctx, path, label, query) {
  const names = new Map();
  let after;
  for (let n = 0; n < MAX_PAGES; n++) {
    const page = await get(ctx, path, label, { limit: 1000, ...query, after_id: after });
    for (const x of page?.data ?? []) names.set(x.id, x.name);
    if (!page?.has_more || !page.last_id) break;
    after = page.last_id;
  }
  return names;
}

/** The organization behind the key, if it may read it. */
async function organization(ctx) {
  const org = await get(ctx, '/me', 'organization');
  return org?.id ? { id: org.id, label: org.name } : null;
}

export default defineProvider({
  id: 'anthropic',
  name: 'Claude',
  category: 'ai',
  billing: 'postpaid',
  verified: 'live',
  hosts: ['api.anthropic.com'],
  credential: {
    type: 'Admin key',
    fields: [{ name: 'key', label: 'Admin key', env: 'ANTHROPIC_ADMIN_KEY', placeholder: 'sk-ant-admin01-…' }],
    create: 'https://platform.claude.com/keys/admin-keys',
    revoke: 'https://platform.claude.com/keys/admin-keys',
    steps: [
      'Open the Admin keys page. You need the admin role in a Claude Console organization. An individual account has to set up an organization first.',
      'Create an admin key just for CostWire and pick when it expires. You can replace it later without losing history.',
      'Paste the key here. It starts with sk-ant-admin01-.',
    ],
    needs: [{ permission: 'Admin key', why: 'Costs need an Admin key, and Claude has no smaller permission to choose for one.' }],
    reads: ['Daily cost per API key, workspace and model', 'Names of API keys and workspaces', 'Organization name and id'],
    power: 'full',
    warning: 'This key cannot run Claude itself, but whoever has it can invite people who can, remove members and switch off your API keys.',
    looksLike: (text) => /^sk-ant-(admin|api)\d\d-[\w-]{16,}$/.test(text),
    problem: ({ key }) => (/^sk-ant-api01-/.test(key) ? 'This looks like an Analytics API key from claude.ai. Choose that kind of key first, then paste it.'
      : /^sk-ant-api/.test(key) ? 'This key is for calling Claude. Costs need an Admin key, which starts with sk-ant-admin01-.' : null),
    alternative: {
      type: 'Analytics API key (Claude Enterprise)',
      fields: [{ name: 'analyticsKey', label: 'Analytics API key', env: 'ANTHROPIC_ANALYTICS_KEY', placeholder: 'sk-ant-api01-…' }],
      create: ENTERPRISE_KEYS,
      revoke: ENTERPRISE_KEYS,
      steps: [
        'Sign in to claude.ai as the primary owner of your Claude Enterprise organization and open the API settings. Nobody else can create this key.',
        'Turn on the Analytics API. Then click Create key, name the key CostWire and select only read:analytics.',
        'Paste the key here. It starts with sk-ant-api01-.',
      ],
      needs: [{ permission: 'Scope: read:analytics', why: 'The only scope that opens the cost report. It cannot change anything.' }],
      reads: ['Daily cost per product and model', 'Organization name and id'],
      power: 'read-only',
      warning: 'Whoever has this key can see what your organization spends, and how much each of your people uses Claude. They cannot change anything.',
      problem: ({ analyticsKey: key }) => (/^sk-ant-admin/.test(key) ? 'This is an Admin key from the Claude Console. Choose Admin key first, then paste it.' : null),
    },
  },
  can: { spend: 'reported', splitBy: ['API key', 'workspace', 'model'], balance: false, quota: false, historyDays: HISTORY, identity: true },
  limits: [
    'Costs are before credits. Free credits and the monthly credits of a Max, Ultra or Team plan are not taken off, so add those as a credit. Claude has no API for the balance.',
    'The fee for a Priority Tier commitment is not in the report. Add it as a fixed cost.',
    'Usage without an API key, such as the Console playground or some Claude Code sign-ins, is shown under its workspace.',
    'Costs go back one year, and never before January 1, 2026.',
    'Costs usually arrive within 4 hours and can take a day. Claude mostly stops correcting them about a week after the month ends, but gives no fixed date.',
    'On Claude Enterprise, costs are split by product and model. If you pay per seat, the report has only your usage credits, so add the seats as a fixed cost.',
    'Organizations with HIPAA readiness turned on cannot use this report.',
    'Claude used through Amazon, Google Cloud or Microsoft is billed there and is not included.',
  ],
  timing: {
    settleHours: SETTLE_HOURS,
    lagHours: 4,
    firstDays: HISTORY,
    refreshDays: 40, // the first of a month mostly stops changing around the 7th of the next
    minMinutes: 60,
    perSecond: 1, // 60 a minute, which Claude may count per second
    timeoutMs: 60_000,
  },
  checkedOn: '2026-12-23',
  docs: [
    'https://platform.claude.com/docs/en/manage-claude/usage-cost-analytics-api',
    'https://platform.claude.com/docs/en/api/beta/organization/analytics/cost/list',
    'https://platform.claude.com/docs/en/manage-claude/analytics-api',
    'https://platform.claude.com/docs/en/manage-claude/admin-api-keys',
    'https://platform.claude.com/docs/en/manage-claude/enterprise-admin-api-key-scopes',
    'https://platform.claude.com/docs/en/api/organization/retrieve',
    'https://platform.claude.com/docs/en/api/organization/api_keys/list',
    'https://platform.claude.com/docs/en/api/organization/workspaces/list',
  ],

  async check(ctx) {
    const today = dayOf(ctx.now);
    await get(ctx, '/analytics/cost', 'costs', { starting_at: midnight(addDays(today, -1)), ending_at: midnight(today), limit: 1 }, BETA);
    const identity = await optional(() => organization(ctx));
    return { identity, warnings: identity ? [] : ['This key may not read the organization, so CostWire cannot tell which one it belongs to.'] };
  },

  async sync(ctx) {
    const { to } = ctx.range;
    const from = maxDay(ctx.range.from, maxDay(addDays(to, 1 - HISTORY), FIRST_DAY));
    const older = ctx.older?.to >= FIRST_DAY ? { from: maxDay(ctx.older.from, FIRST_DAY), to: ctx.older.to } : null;
    const gaps = [];

    const identity = await whoIs(gaps, () => organization(ctx));
    if (!identity) gaps.push({ what: 'organization', why: 'This key may not read it.', minor: true });

    // One window after the other: when there are many charges, the newest days should be done first.
    const stopAt = Date.now() + LONG_ENOUGH;
    const { parts, gaps: missing, unread } = await readParts({ range: { from, to }, older }, {
      split: byDays(WINDOW),
      cut: null,
      atOnce: 1,
      read: async (window, later) => {
        const answer = await readWindow(ctx, window, stopAt);
        if (answer.unread) later(answer.unread);
        return answer;
      },
    });
    const entries = parts.flatMap((p) => p.answer.entries);
    gaps.push(...gapsOf(parts.map((p) => p.answer)), ...missing);
    if (from > ctx.range.from) gaps.push({ what: `costs before ${from}`, why: 'The report goes back one year, and never before January 1, 2026.' });

    // Only what has a charge: an unused key should not turn into an empty app.
    const sources = [];
    const extra = extras(gaps, () => 'This key may not list them, so their ids are shown.');
    const addNames = async (kind, path, label, query) => {
      const ids = new Set(entries.filter((e) => e.source?.kind === kind).map((e) => e.source.id));
      const names = ids.size ? await extra(`names of ${label}`, () => namesOf(ctx, path, label, query)) : null;
      for (const id of ids) sources.push({ kind, id, name: names?.get(id) });
    };
    await addNames('api_key', '/api_keys', 'API keys');
    await addNames('workspace', '/workspaces', 'workspaces', { include_archived: true, include_default: true });
    for (const id of new Set(entries.filter((e) => e.source?.kind === 'product').map((e) => e.source.id))) sources.push({ kind: 'product', id, name: productName(id) });

    return { identity, sources, entries, gaps, covered: parts.flatMap((p) => p.answer.covered), unread };
  },

  explain(err) {
    if (/HIPAA/i.test(err.detail ?? '')) return 'Claude does not offer its cost report to organizations with HIPAA readiness turned on.';
    if (err.body?.error?.details?.error_code) return null; // a blocked IP address, for example: Claude's own words are clearer
    if (err.status === 401) return 'Claude did not accept this key. It may be mistyped, expired or deleted. Costs need an Admin key (sk-ant-admin…), or on Claude Enterprise an Analytics API key.';
    if (err.status === 403) return 'This key may not read costs. They need an Admin key (sk-ant-admin…), which only an admin of the organization can create. On Claude Enterprise they need a key with the scope read:analytics.';
    return null;
  },
});
