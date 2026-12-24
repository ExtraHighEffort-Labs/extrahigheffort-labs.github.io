// Deepgram: what every API key cost per day and product, the credit left, and credit purchases.
// A key belongs to one project, so one connection reads one project.

import { addDays, isDay, maxDay, minDay } from '../engine/days.mjs';
import { AmountError, parseAmount } from '../engine/money.mjs';
import { ProviderError } from '../sync/http.mjs';
import { byPeriod, extras, inWords, isTooMuch, joined, readParts } from '../sync/parts.mjs';
import { defineProvider } from './contract.mjs';

const API = 'https://api.deepgram.com/v1/projects';
const HISTORY = 365; // no limit is documented, so an old month that is refused is left out
const MAX_ORDERS = 1000; // the most Deepgram lists, and there is no second page

const get = ({ http, credentials }, path, label, query) => http.json(`${API}${path}`, {
  headers: { authorization: `Token ${credentials.key}` }, // Deepgram's own scheme, not Bearer
  label: `Deepgram ${label}`,
  query,
});

/** The project a key was made in. It cannot be used outside it. */
async function readProjects(ctx) {
  const { projects } = await get(ctx, '', 'projects') ?? {};
  if (!projects?.[0]?.project_id) throw new ProviderError('Deepgram projects: this key belongs to no project', { kind: 'bad_response' });
  return projects.map((p) => ({ id: p.project_id, label: p.name }));
}

/**
 * Cost per day, API key and product. The caller drops the rows outside [from, to]. The answer says
 * for which days it is. When it begins later than asked, it says nothing about the days before.
 */
async function readCosts(ctx, project, { from, to }) {
  const answer = await get(ctx, `/${project.id}/billing/breakdown`, 'billing', {
    start: from,
    end: minDay(addDays(to, 1), ctx.range.to), // not documented as included or not, so one day more
    grouping: ['accessor', 'line_item'],
  });
  // Every row says which days it is for. One that spans several cannot be put on a day.
  if (!Array.isArray(answer?.results) || !answer.results.every((r) => r?.grouping && (r.grouping.end ?? r.grouping.start) === r.grouping.start)) {
    throw new ProviderError('Deepgram billing: the answer is not a cost per day', { kind: 'bad_response' });
  }
  const start = String(answer.start ?? '').slice(0, 10);
  return { rows: answer.results, since: isDay(start) ? maxDay(from, start) : from };
}

/**
 * Outstanding balances, added up per unit. One that cannot be read makes the total unreadable.
 * Deepgram writes both "USD" and "usd".
 */
function creditsLeft(balances) {
  return [...Map.groupBy(balances, (b) => String(b.units).toLowerCase()).values()].map((list) => {
    const unit = list[0].units;
    let amount = 0n;
    for (const b of list) {
      try {
        amount += parseAmount(b.amount);
      } catch (err) {
        if (!(err instanceof AmountError)) throw err;
        return { label: 'Credits', unit, amount: b.amount };
      }
    }
    return { label: 'Credits', unit, amount };
  });
}

export default defineProvider({
  id: 'deepgram',
  name: 'Deepgram',
  category: 'ai',
  billing: 'prepaid',
  hosts: ['api.deepgram.com'],
  credential: {
    type: 'API key that may read billing',
    fields: [{ name: 'key', label: 'API key', env: 'DEEPGRAM_BILLING_KEY', placeholder: 'Key with the Admin role or billing:read' }],
    create: 'https://console.deepgram.com',
    revoke: 'https://console.deepgram.com',
    steps: [
      'In the Deepgram Console, choose your project, then Settings, API Keys, Create a New API Key.',
      'Under Permissions, choose Admin. If you do not see Permissions, open Advanced. A Member key may not read billing.',
      'Copy the key and paste it here. It is shown only once.',
      'Safer: the setup guide has one command that makes a key with read access only.',
    ],
    needs: [
      { permission: 'billing:read', why: 'Daily cost, credit left and purchases.' },
      { permission: 'project:read', why: 'The name and id of the project the key belongs to.' },
      { permission: 'keys:read', optional: true, why: 'The names of your API keys, which spend is split by. Without it they show as ids.' },
    ],
    reads: ['Daily cost per API key and product', 'Names of your API keys', 'Credit left and credit purchases', 'Project name and id'],
    power: 'full',
    warning: 'The Console only makes keys that can do more than read. Anyone who has an Admin key can run models on your credit, make more keys and remove people from the project.',
  },
  options: [{
    name: 'overage', label: 'Deepgram bills what goes beyond the credit', env: 'DEEPGRAM_OVERAGE', kind: 'switch',
    help: 'Turn this on for the Growth plan with a card on file, or with an overage agreement. An empty credit is then no alarm.',
  }],
  can: { spend: 'reported', splitBy: ['API key', 'product'], balance: true, quota: false, historyDays: HISTORY, identity: true },
  limits: [
    'One key reads one project. Connect each project with its own key.',
    'Deepgram does not say in which time zone its days are, or how late costs arrive. Yesterday can still go up.',
    'Free credit counts as spend when you use it. Deepgram does not say which credit paid for what.',
    'On the Growth plan with a card on file, Deepgram keeps working when the credit is used up and bills the rest every week at your rate plus 10%. Its API does not say which plan a project is on, so tell CostWire with the switch above.',
    'Credit can have an end date, as Growth and start-up credit do. CostWire shows what is left, not when it ends.',
    'API keys you deleted are shown by id: Deepgram only lists the names of keys that still exist.',
  ],
  timing: { settleHours: 24, firstDays: HISTORY }, // no official figure for the delay
  checkedOn: '2026-12-22',
  docs: [
    'https://developers.deepgram.com/reference/manage/billing/breakdown/get',
    'https://developers.deepgram.com/reference/manage/billing/list',
    'https://developers.deepgram.com/reference/manage/billing/purchases/get',
    'https://developers.deepgram.com/reference/manage/projects/list',
    'https://developers.deepgram.com/reference/manage/keys/list',
    'https://developers.deepgram.com/guides/deep-dives/working-with-roles',
    'https://developers.deepgram.com/docs/create-additional-api-keys',
    'https://developers.deepgram.com/docs/errors',
    'https://deepgram.com/pricing',
    'https://deepgram.com/terms',
  ],

  async check(ctx) {
    const [project] = await readProjects(ctx);
    await readCosts(ctx, project, ctx.range); // proves the key may read billing
    return { identity: project };
  },

  async sync(ctx) {
    const [project, ...others] = await readProjects(ctx);
    const { parts, gaps, unread } = await readParts(ctx, {
      split: byPeriod(),
      read: (days) => readCosts(ctx, project, days),
      tooMuch: isTooMuch,
      refused: 'Deepgram refused these days. It does not say how far back its figures go.',
    });
    const before = parts.filter((p) => p.answer.since > p.from).map(({ from, to, answer }) => ({ from, to: minDay(to, addDays(answer.since, -1)) }));
    if (before.length) gaps.push({ what: `costs ${inWords(before)}`, why: 'Deepgram\'s answer begins after these days.' });

    const entries = parts.flatMap(({ from, to, answer: { rows } }) => rows
      .filter(({ grouping: { start } }) => !(start < from || start > to))
      .map(({ dollars, grouping: { start, accessor, line_item: item } }) => ({
        day: start,
        source: accessor ? { kind: 'api_key', id: accessor } : null,
        item,
        amount: dollars,
        unit: 'USD',
      })));

    // Only keys with a cost: an unused one should not turn into an empty app.
    const used = [...new Set(entries.filter((e) => e.source).map((e) => e.source.id))];
    const whenAllowed = extras(gaps, () => 'This key may not read that. An Admin key can.');
    const extra = (what, path, label, query) => whenAllowed(what, () => get(ctx, `/${project.id}${path}`, label, query));
    const keys = used.length ? await extra('names of API keys', '/keys', 'API keys') : null;
    const names = new Map((keys?.api_keys ?? []).map(({ api_key: key }) => [key?.api_key_id, key?.comment]));

    const balances = (await extra('credit left', '/balances', 'balances'))?.balances;
    const orders = (await extra('credit purchases', '/purchases', 'purchases', { limit: MAX_ORDERS }))?.orders ?? [];
    if (orders.length >= MAX_ORDERS) gaps.push({ what: 'some credit purchases', why: 'Deepgram lists at most 1,000 of them.', minor: true });
    const readings = creditsLeft(balances ?? []);
    // Credit was bought or given and none of it is outstanding any more: it is used up.
    if (balances?.length === 0 && orders.length) readings.push({ label: 'Credits', unit: orders[0].units, amount: 0n });
    if (others.length) gaps.push({ what: `costs of ${others.map((p) => p.label ?? p.id).join(', ')}`, why: 'CostWire reads one project per key. Connect the others with a key of their own.' });

    return {
      identity: project,
      sources: used.map((id) => ({ kind: 'api_key', id, name: names.get(id) })),
      entries,
      covered: joined(parts.map(({ to, answer }) => ({ from: answer.since, to })).filter(({ from, to }) => from <= to)),
      readings: ctx.options.overage === 'yes' ? readings.map((r) => ({ ...r, after: 'billed' })) : readings,
      events: orders.map((o) => ({ id: o.order_id, at: o.created, kind: o.order_type === 'promotional' ? 'grant' : 'top_up', amount: o.amount, unit: o.units })),
      gaps,
      unread,
    };
  },

  explain(err) {
    if (err.status !== 401) return null;
    // Deepgram answers 401 both to an unknown key and to one without the right role.
    if (err.body?.err_code === 'INSUFFICIENT_PERMISSIONS') return 'This key may not read billing. It needs the Admin role, or the billing:read scope.';
    return 'Deepgram did not accept this key. It may be deleted, expired or not copied in full.';
  },
});
