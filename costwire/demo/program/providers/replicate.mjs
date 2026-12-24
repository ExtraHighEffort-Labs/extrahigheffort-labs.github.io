// Replicate: how long models ran. Its API has no costs, prices or balance, so there are none here.

import { defineProvider } from './contract.mjs';
import { addDays, dayOf, maxDay, minDay } from '../engine/days.mjs';
import { ProviderError } from '../sync/http.mjs';
import { extras, LONG_ENOUGH } from '../sync/parts.mjs';

const API = 'https://api.replicate.com/v1';
const TOKENS = 'https://replicate.com/account/api-tokens';
const MAX_PAGES = 120; // of 100 runs each, one after the other

const get = (ctx, url, label, query) => ctx.http.json(url, {
  headers: { authorization: `Bearer ${ctx.credentials.token}` },
  query,
  label,
});

/** The name is all Replicate has to tell accounts apart: it gives no id. */
async function readIdentity(ctx) {
  const account = await get(ctx, `${API}/account`, 'Replicate account');
  if (!account?.username) throw new ProviderError('Replicate account: the answer has no username', { kind: 'bad_response' });
  return { id: account.username, label: account.name || account.username };
}

/** A list, newest first, page by page until `isEnough` says the rest is too old, or until time runs out. */
async function readList(ctx, path, label, { query, isEnough = () => false, stopAt = Infinity } = {}) {
  const items = [];
  let url = `${API}${path}`;
  for (let page = 0; page < MAX_PAGES && (page === 0 || Date.now() < stopAt); page++) {
    const json = await get(ctx, url, label, page ? undefined : query);
    if (!Array.isArray(json?.results)) throw new ProviderError(`${label}: the answer has no list`, { kind: 'bad_response' });
    items.push(...json.results);
    if (!json.next || isEnough(items.at(-1))) return { items, complete: true };
    url = json.next.replace(/^http:/, 'https:'); // some of its examples show a link that is not encrypted
  }
  return { items, complete: false };
}

function dayOfRun(run) {
  const ms = Date.parse(run?.created_at);
  return Number.isNaN(ms) ? undefined : dayOf(new Date(ms));
}

export default defineProvider({
  id: 'replicate',
  name: 'Replicate',
  category: 'ai',
  billing: 'prepaid',
  hosts: ['api.replicate.com'],
  credential: {
    type: 'API token',
    fields: [{ name: 'token', label: 'API token', env: 'REPLICATE_BILLING_TOKEN', placeholder: 'r8_…' }],
    create: TOKENS,
    revoke: TOKENS,
    steps: [
      'Create a token and name it CostWire, so you can disable it later without breaking your apps.',
      'Copy the token and paste it here.',
    ],
    needs: [{ permission: 'Any API token', why: 'Replicate has no read-only or billing-only tokens.' }],
    reads: ['Your runs: which model, when, how long and whether it worked', 'Deployments that are always on', 'Your account name'],
    power: 'full',
    warning: 'This is a normal Replicate token. Anyone who has it can run models and spend your credit, see your runs, and change or delete your models and deployments.',
    looksLike: (text) => /^r8_[A-Za-z0-9]{37}$/.test(text),
  },
  can: { spend: 'none', usage: 'seconds', splitBy: ['deployment', 'model'], balance: false, quota: false, historyDays: 400, identity: true },
  limits: [
    'Replicate does not give costs, prices or your credit through its API. CostWire shows how long your models ran, not what they cost. Add what you pay as a fixed cost.',
    'Run time does not always decide the price. Some models are billed by image, by second of video or by token.',
    'Deployments and most private models are billed for all the time they are online. The time they spend starting up and waiting is not in the list of runs.',
    'Replicate does not say which API token started a run, so runs are split by deployment and model only.',
  ],
  // A run counts on the day it was created and can end the day after. Every run is listed one by
  // one, which is a lot to read for figures that are not money, so it is done a few times a day.
  timing: { settleHours: 24, firstDays: 400, refreshDays: 3, minMinutes: 360, perSecond: 50 },
  checkedOn: '2026-12-22',
  docs: [
    'https://replicate.com/docs/reference/http',
    'https://api.replicate.com/openapi.json',
    'https://replicate.com/docs/topics/billing',
    'https://replicate.com/docs/topics/billing/prepaid-credit',
    'https://replicate.com/docs/topics/security/api-tokens',
    'https://replicate.com/docs/topics/predictions/rate-limits',
    'https://replicate.com/pricing',
  ],

  explain(err) {
    if (err?.status === 401) return 'Replicate does not accept this token. It may have been disabled. Replicate does that by itself when a token turns up in public.';
    if (err?.status === 429) return 'Replicate is slowing down requests from your account. It does that when your credit runs low, or when no payment method is saved. Try again in a few minutes.';
    return null;
  },

  async check(ctx) {
    return { identity: await readIdentity(ctx) };
  },

  async sync(ctx) {
    const { from, to } = ctx.range;
    const identity = await readIdentity(ctx);
    const until = { isEnough: (run) => dayOfRun(run) < from, stopAt: Date.now() + LONG_ENOUGH };
    const lists = [
      await readList(ctx, '/predictions', 'Replicate runs', { query: { created_after: `${from}T00:00:00Z` }, ...until }),
      await readList(ctx, '/trainings', 'Replicate trainings', until), // this list has no start date to ask for
    ];
    // A list that was cut off ends somewhere in a day. Of that day a part is known, of the days before nothing.
    const cuts = lists.filter((l) => !l.complete).map((l) => minDay(dayOfRun(l.items.at(-1)) ?? to, to));
    const start = cuts.reduce(maxDay, from);

    const sources = [];
    const entries = [];
    lists.forEach(({ items }, i) => {
      for (const run of items) {
        const day = dayOfRun(run);
        if (day < start || day > to) continue;
        const seconds = run.metrics?.predict_time;
        if (seconds == null && run.status !== 'succeeded') continue; // still running, or stopped before it began
        const name = run.deployment?.split('/').at(-1) || run.model; // in case the owner is in it, as in the name of a model
        const source = name ? { kind: run.deployment ? 'deployment' : 'model', id: name } : null;
        if (source) sources.push({ ...source, name });
        // Failed runs are kept apart: with a public model they are normally free.
        const item = [run.model, i === 1 && 'training', run.status === 'failed' && 'failed'].filter(Boolean).join(', ');
        entries.push({ day, source, item, unit: 'seconds', amount: seconds });
      }
    });

    const gaps = [];
    if (cuts.length) gaps.push({ what: start > from ? `days before ${start}, and a part of that day` : `part of ${start}`, why: 'You have more runs than CostWire reads in one go.' });
    const extra = extras(gaps, () => 'Replicate does not show your deployments to this token.');
    const deployments = await extra('deployments', () => readList(ctx, '/deployments', 'Replicate deployments'), { minor: false });
    const resources = (deployments?.items ?? [])
      .filter((d) => d.current_release?.configuration?.min_instances > 0)
      .map(({ owner, name, current_release: { configuration } }) => ({
        id: `${owner}/${name}`,
        name,
        kind: `Always-on deployment, ${configuration.min_instances} × ${configuration.hardware}`,
        state: 'running',
        perHour: null, // the price is on Replicate's website only
        source: { kind: 'deployment', id: name },
      }));

    return {
      identity,
      sources,
      entries,
      covered: cuts.length ? [{ from: start, to: start, state: 'partial', reason: 'truncated' }, { from: addDays(start, 1), to }].filter((c) => c.from <= c.to) : [{ from, to }],
      resources,
      gaps,
    };
  },
});
