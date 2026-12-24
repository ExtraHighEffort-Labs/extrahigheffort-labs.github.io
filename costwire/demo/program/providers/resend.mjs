// Resend: how much of the email allowance is used, and how many emails each domain sent. It does
// not report money.

import { defineProvider } from './contract.mjs';
import { addDays, isDay, maxDay, minDay } from '../engine/days.mjs';
import { ProviderError, isRefusal } from '../sync/http.mjs';

const API = 'https://api.resend.com';
const KEYS_PAGE = 'https://resend.com/api-keys';
const HISTORY = 30; // days Resend keeps its figures, except on Enterprise plans

async function get({ http, credentials }, path, label, query) {
  try {
    return await http.json(`${API}${path}`, { headers: { authorization: `Bearer ${credentials.key}` }, query, label });
  } catch (err) {
    // For a deleted key Resend answers 400, which usually means a mistake in the request.
    if (err.status === 400 && /API key is invalid/i.test(err.detail ?? '')) err.kind = 'auth';
    throw err;
  }
}

const readUsage = (ctx) => get(ctx, '/usage', 'Resend usage');

/** Emails sent per UTC day and domain, and the first day Resend answered for: older ones than it keeps are cut off. */
async function readEmails(ctx, from, to) {
  const label = 'Resend emails';
  const json = await get(ctx, '/emails/metrics', label, {
    start_date: `${from}T00:00:00Z`,
    end_date: `${to}T23:59:59Z`, // Resend reads a time in the future as now
    granularity: 'daily',
    metrics: 'sent',
    dimensions: 'period,domain',
  });
  if (!Array.isArray(json?.data)) throw new ProviderError(`${label}: the answer is not in the documented form`, { kind: 'bad_response' });
  const entries = json.data.map((row) => ({
    day: String(row.period).slice(0, 10),
    source: row.domain_id ? { kind: 'domain', id: row.domain_id, name: row.domain_name } : null,
    item: 'Emails sent',
    amount: row.sent,
    unit: 'emails',
  }));
  const start = String(json.start_date).slice(0, 10);
  const first = entries.map((e) => e.day).filter(isDay).reduce((a, b) => minDay(a, b), to);
  return { entries, from: isDay(start) ? minDay(maxDay(from, start), first) : from };
}

/**
 * The monthly allowance, and the daily one. Only free accounts have a daily limit, and for them
 * sending stops. A paid plan can go on for a price, but Resend does not say whether that is turned
 * on. More emails than the plan has are no proof: received ones count too, and are kept from you.
 */
function quotasOf(emails) {
  const free = emails?.daily?.limit != null;
  const quota = (id, label, period, part) => ({
    id, label, used: part?.used, limit: part?.limit, unit: 'emails', period, resetsAt: part?.resets_at ?? null,
    after: free ? 'stops' : undefined,
  });
  const monthly = quota('monthly', 'Emails this month', 'month', emails?.monthly);
  return free ? [monthly, quota('daily', 'Emails today', 'day', emails.daily)] : [monthly];
}

function explain(err) {
  const said = err?.detail ?? '';
  if (/restricted to only send/i.test(said)) return 'This is a Sending access key. CostWire needs a key with Full access to read usage.';
  if (/API key is invalid/i.test(said)) return 'Resend does not know this key. Check that you copied all of it and that it was not deleted.';
  if (/not active|is suspended/i.test(said)) return 'Resend has switched this key off. Look it up on the API keys page, or create a new one.';
  return null;
}

export default defineProvider({
  id: 'resend',
  name: 'Resend',
  category: 'messaging',
  billing: 'quota',
  verified: 'live',
  hosts: ['api.resend.com'],
  credential: {
    type: 'API key with Full access',
    fields: [{ name: 'key', label: 'API key', env: 'RESEND_API_KEY', placeholder: 're_…' }],
    create: KEYS_PAGE,
    revoke: KEYS_PAGE,
    steps: [
      'On the API keys page, click Create API Key.',
      'Give it a name of its own, such as CostWire, so you can delete it without breaking an app.',
      'Choose Full access. A Sending access key cannot read usage.',
      'Copy the key and paste it here. Resend shows it only once.',
    ],
    needs: [{ permission: 'Full access', why: 'Resend has two kinds of key, and the other one can only send email.' }],
    reads: ['How much of your monthly and daily email allowance is used', 'Emails sent per day and domain'],
    power: 'full',
    warning: 'Anyone who has this key can send email from your domains, read the emails you sent and received, delete your domains and contacts, and create more keys.',
    looksLike: (text) => /^re_[A-Za-z0-9]{8}_[A-Za-z0-9]{24}$/.test(text),
  },
  can: { spend: 'none', usage: 'emails', splitBy: ['domain'], balance: false, quota: true, historyDays: HISTORY, identity: false },
  limits: [
    'Resend does not report money. CostWire shows emails, so add the price of your plan as a fixed cost. Automation runs, extra inboxes, extra domains and marketing plans can cost extra too.',
    'If your plan lets you send more than it includes, Resend bills the extra emails, up to the limit on your Usage page (by default five times the allowance). Then sending stops. Its API does not say how much that costs.',
    'The allowance also counts every extra recipient and the emails you receive. Broadcasts are the other way round: they are in the emails per domain, but not in the allowance.',
    'On the Free, Pro and Scale plans Resend keeps these figures for 30 days, and CostWire never asks for more. It keeps what it has read before that.',
    'Resend does not say which team a key belongs to, so CostWire asks when a key changes.',
  ],
  // Answers can be 15 minutes old. The ten requests a second Resend allows are shared with the apps
  // that send your email, so CostWire leaves them most.
  timing: { settleHours: 1, lagHours: 0.25, firstDays: HISTORY, refreshDays: 7, minMinutes: 15, perSecond: 2 },
  checkedOn: '2026-12-22',
  docs: [
    'https://resend.com/docs/api-reference/usage/retrieve-usage',
    'https://resend.com/docs/api-reference/emails/get-metrics',
    'https://resend.com/docs/knowledge-base/account-quotas-and-limits',
    'https://resend.com/docs/dashboard/api-keys/permissions',
    'https://resend.com/docs/api-reference/errors',
  ],
  explain,

  async check(ctx) {
    await readUsage(ctx);
    return { identity: null };
  },

  async sync(ctx) {
    const { emails } = await readUsage(ctx) ?? {};
    const quotas = quotasOf(emails);
    const gaps = [];
    if (!Number.isFinite(quotas[0].used) || !Number.isFinite(quotas[0].limit)) gaps.push({ what: 'email allowance', why: 'Resend answered without a monthly allowance.' });

    const { to } = ctx.range;
    const from = maxDay(ctx.range.from, addDays(to, 1 - HISTORY)); // before that, no figures does not mean no emails
    let sent = null;
    try {
      sent = await readEmails(ctx, from, to);
    } catch (err) {
      if (!isRefusal(err)) throw err;
      gaps.push({ what: 'emails per domain', why: explain(err) ?? `Resend refused to show the emails per domain. ${err.message}` });
    }

    const entries = sent?.entries ?? [];
    return {
      sources: entries.map((e) => e.source).filter(Boolean),
      entries,
      covered: sent ? [{ from: sent.from, to }] : [],
      quotas,
      gaps,
    };
  },
});
