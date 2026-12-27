// Money coming in, and what is left after the costs CostWire knows about.
//
// Optional: nothing here is shown until revenue is entered or a payment provider is connected.
// The result is called a contribution, not a profit, because payroll, taxes and anything else
// not tracked here are missing from it.
//
//   sales         = income − refunds − discounts − what is passed on (sellers, sales tax)
//   net revenue   = sales − payment fees
//   contribution  = net revenue − tracked costs (after credits)
//   margin        = contribution ÷ sales
//   break-even    = tracked costs × sales ÷ (sales − fees): the sales needed to cover them
//
// Costs that nobody could read are unknown, and with them what is left. Neither is ever zero for
// want of an answer.

import { divRound, fromParts, max, partsSql, split } from '../engine/money.mjs';
import { addDays, addMonths, dayOf, minDay, monthEnd, monthStart } from '../engine/days.mjs';
import { groupBy, total } from '../engine/figures.mjs';
import { charged, nextCharge, stateOn } from '../engine/schedule.mjs';
import { convert } from '../engine/fx.mjs';
import { sharesOn } from '../engine/attribution.mjs';
import { isMoney } from '../engine/units.mjs';
import { loadProjects, loadRates } from '../store/book.mjs';
import { notFound, UserError } from './errors.mjs';
import { cleanNote, describeCadence, maybeDay, needAmount, needCurrency, needDay, needText, oneOf, readCadence } from './input.mjs';
import { ask } from './query.mjs';
import { coverage, foreseenIn, markUnknown, unconvertedAhead, unknownIn } from './spend.mjs';

export const REVENUE_TYPES = { income: 'Income', refund: 'Refund', discount: 'Discount', passed_on: 'Passed on', fee: 'Payment fee' };
const TYPES = Object.keys(REVENUE_TYPES);
// Everything but the amount, which needs its own way of reading (see engine/money.mjs).
const find = (app, uid) => app.store.get('SELECT id, uid, project_id, name, type, unit, every, period, anchor, starts_on, ends_on, note FROM revenue WHERE uid = ?', String(uid ?? '')) ?? (() => { throw notFound('This entry'); })();

function readForm(app, input, known = null) {
  const has = (key) => input[key] !== undefined;
  const out = {};
  if (has('name') || !known) out.name = needText(input.name, 'name', 'The name');
  if (has('type') || !known) out.type = oneOf(TYPES, input.type ?? 'income', 'type', 'Choose income, refund, discount, passed on or fee.');
  if (has('currency') || !known) out.unit = needCurrency(input.currency);
  if (has('amount') || !known) out.amount = needAmount(input.amount);
  if (has('period') || has('every') || !known) Object.assign(out, readCadence({ period: has('period') ? input.period : known?.period, every: input.every ?? known?.every }));
  if (has('day') || !known) out.starts_on = maybeDay(input.day, 'day', 'The date') ?? dayOf(app.now());
  if (has('endsOn')) out.ends_on = maybeDay(input.endsOn, 'endsOn', 'The end');
  if (has('note')) out.note = cleanNote(input.note);
  if (has('project')) {
    const p = input.project && input.project !== 'none' ? app.store.get('SELECT id FROM projects WHERE uid = ?', String(input.project)) : null;
    if (input.project && input.project !== 'none' && !p) throw notFound('This project');
    out.project_id = p?.id ?? null;
  }
  const next = { ...known, ...out };
  if (!next.period) out.ends_on = null;
  else if (next.ends_on && next.ends_on < next.starts_on) throw new UserError('It ends before it starts.', { field: 'endsOn' });
  // Another first day or another rhythm: from now on the payments are counted from the first day.
  if (known?.anchor && !(next.starts_on === known.starts_on && sameRhythm(next, known))) out.anchor = null;
  return out;
}

const sameRhythm = (a, b) => a.period === b.period && (a.every ?? 1) === (b.every ?? 1);

export function createRevenue(app, input) {
  const form = readForm(app, input);
  const at = app.now().toISOString();
  const uid = app.store.newId('rev');
  app.store.write(() => app.store.insert('revenue', { uid, ...form, created_at: at, updated_at: at }));
  return { revenue: uid };
}

/**
 * `from` with a new amount keeps the old one for everything before that day: the entry ends there
 * and another one goes on, with the first payment that is due from then on. What was paid on the
 * 15th is still paid on the 15th, whichever day was chosen.
 */
export function updateRevenue(app, uid, input) {
  const { store } = app;
  const r = find(app, uid);
  const at = app.now().toISOString();
  if (input.from !== undefined && input.from !== null && input.from !== '') {
    const from = needDay(input.from, 'from');
    if (!r.period) throw new UserError('Only repeating revenue can change from a day on.', { field: 'from' });
    if (from <= r.starts_on) throw new UserError('Choose a day after it started.', { field: 'from' });
    const form = { ...r, ...readForm(app, { ...input, day: undefined }, r) };
    const anchor = sameRhythm(form, r) ? r.anchor ?? r.starts_on : null;
    const first = anchor ? nextCharge({ period: r.period, every: r.every ?? 1, startsOn: r.starts_on, anchor, prices: [] }, addDays(from, -1)).day : from;
    if (form.ends_on && form.ends_on < first) throw new UserError('Nothing is due any more from that day on.', { field: 'from' });
    const next = { uid: store.newId('rev'), project_id: form.project_id, name: form.name, type: form.type, unit: form.unit, amount: input.amount === undefined ? amountOf(store, r.id) : form.amount, every: form.every, period: form.period, anchor, starts_on: first, ends_on: form.ends_on, note: form.note, created_at: at, updated_at: at };
    store.write(() => {
      store.update('revenue', r.id, { ends_on: minDay(r.ends_on, addDays(from, -1)), updated_at: at });
      store.insert('revenue', next);
    });
    return { revenue: next.uid };
  }
  store.write(() => store.update('revenue', r.id, { ...readForm(app, input, r), updated_at: at }));
  return { revenue: r.uid };
}

const amountOf = (store, id) => {
  const row = store.get(`SELECT ${partsSql('amount')} FROM revenue WHERE id = ?`, id);
  return fromParts(row.whole, row.part);
};

export function deleteRevenue(app, uid) {
  const r = find(app, uid);
  app.store.write(() => app.store.run('DELETE FROM revenue WHERE id = ?', r.id));
}

export const loadRevenue = (store) =>
  store.all(`SELECT id, uid, project_id, name, type, unit, every, period, anchor, starts_on, ends_on, note, ${partsSql('amount')} FROM revenue ORDER BY starts_on DESC, id DESC`)
    .map(({ whole, part, ...r }) => {
      const amount = fromParts(whole, part);
      return { ...r, amount, schedule: { period: r.period, every: r.every ?? 1, anchor: r.anchor, startsOn: r.starts_on, endsOn: r.ends_on, prices: [{ from: r.starts_on, amount }] } };
    });

export function listRevenue(app) {
  const today = dayOf(app.now());
  const projects = loadProjects(app.store);
  return loadRevenue(app.store).map((r) => {
    const p = r.project_id === null ? null : projects.get(r.project_id);
    return {
      uid: r.uid, name: r.name, type: r.type, unit: r.unit, amount: r.amount, period: r.period, every: r.every, cadence: describeCadence(r),
      day: r.starts_on, endsOn: r.ends_on, note: r.note, state: stateOn(r.schedule, today), next: nextCharge(r.schedule, today),
      project: p ? { key: p.uid, name: p.name } : null,
    };
  });
}

/** Is there anything to show? */
export const hasRevenue = (store) => Boolean(store.get('SELECT 1 AS yes FROM revenue LIMIT 1') ?? store.get('SELECT 1 AS yes FROM revenue_days LIMIT 1'));

/** Money coming in per day, entry and project, in the same currency the costs are shown in. */
export function revenueCells(app, { from, to, today, projects, assignments, currency = null, rates = 'ecb' }) {
  const { store } = app;
  const cells = [];
  for (const r of loadRevenue(store)) {
    for (const c of charged(r.schedule, from, to)) {
      cells.push({ day: c.day, type: r.type, unit: r.unit, amount: c.amount, project: r.project_id === null ? null : projects.get(r.project_id)?.target ?? null, entry: r.uid, name: r.name, account: null, expected: c.day > today });
    }
  }
  const rows = store.all(`SELECT d.account_id, d.source_id, d.day, d.type, d.unit, ${partsSql('d.amount')} FROM revenue_days d WHERE d.day BETWEEN ? AND ? ORDER BY d.day, d.account_id, d.source_id, d.type, d.unit`, from, to);
  for (const row of rows) {
    const shares = sharesOn(row.day, assignments.own.get(row.source_id) ?? [], assignments.inherited.get(row.account_id) ?? []);
    const parts = split(fromParts(row.whole, row.part), shares.map((s) => s.share));
    shares.forEach((s, i) => {
      if (parts[i] !== 0n) cells.push({ day: row.day, type: row.type, unit: row.unit, amount: parts[i], project: s.project, entry: null, name: null, account: row.account_id, source: row.source_id, expected: false });
    });
  }
  if (!currency) return { cells, unconverted: [] };
  const table = loadRates(store, rates);
  const unconverted = [];
  const done = [];
  for (const c of cells) {
    if (c.unit === currency || !isMoney(c.unit)) done.push(c);
    else {
      const rate = table.find(c.unit, currency, c.day > today ? today : c.day);
      if (rate) done.push({ ...c, unit: currency, amount: convert(c.amount, rate.rate), original: { unit: c.unit, amount: c.amount, rateDay: rate.day } });
      else unconverted.push(c);
    }
  }
  return { cells: done, unconverted };
}

const WHOLE = 1_000_000n;
const empty = () => ({ income: 0n, refunds: 0n, discounts: 0n, passedOn: 0n, fees: 0n, scheduled: 0n });
const FIELD = { income: 'income', refund: 'refunds', discount: 'discounts', passed_on: 'passedOn', fee: 'fees' };

// Daily and running chart points have the same sale and fee rules as the ledger.
export function revenueBucket() {
  const amounts = empty();
  let seen = false;
  return {
    add(c) {
      if (!c.expected) {
        amounts[FIELD[c.type]] += c.amount;
        if (c.type !== 'fee') seen = true;
      }
    },
    read(cost) { return seen ? contributionOf(amounts, cost) : null; },
  };
}

/**
 * Sales, costs and what is left, for one currency. A cost of null is not known, and so is what is
 * left then. While a period runs, break-even is about all of it, with the costs expected by its end.
 */
export function contributionOf(money, cost, forecastCost = null) {
  const sales = money.income - money.refunds - money.discounts - money.passedOn;
  const net = sales - money.fees;
  const contribution = cost === null ? null : net - cost;
  return {
    ...money, sales, net, cost, forecastCost, contribution,
    margin: sales > 0n && contribution !== null ? Number(divRound(contribution * WHOLE, sales)) / 1e6 : null,
    breakEven: breakEvenOf(sales, money.fees, forecastCost ?? cost),
  };
}

/** The sales that cover the costs. Fees grow with sales, so more of them are needed than the costs come to. */
function breakEvenOf(sales, fees, toCover) {
  if (toCover === null || (sales > 0n && fees >= sales && toCover > 0n)) return null; // of such sales nothing is ever left
  // Without sales nobody knows how the fees will grow. The ones there are have to be earned as well.
  // Costs that were paid back can make up for sales that were, so this may be less than nothing.
  const needed = sales <= 0n ? toCover + fees : toCover <= 0n ? 0n : divRound(toCover * sales, sales - fees);
  return { sales: max(0n, needed), left: max(0n, needed - sales), feeRate: sales > 0n ? Number(divRound(fees * WHOLE, sales)) / 1e6 : 0 };
}

export const COUNTS = {
  included: ['Provider charges after credits', 'Fixed costs you entered', 'Income, refunds, discounts, money you pass on and payment fees, entered or read from a connected provider'],
  excluded: ['Payroll and contractors', 'Taxes', 'Anything you have not connected or entered'],
};

/** What is left after tracked costs in a period, in total and per project. */
export function contribution(app, params = {}) {
  const q = ask(app, params);
  const enabled = hasRevenue(app.store);
  const { book, period, filter } = q;
  const wanted = filter.project ? new Set(filter.project) : null;
  const { cells, unconverted } = revenueCells(app, { from: period.from, to: period.to, today: period.today, projects: book.projects, assignments: book.assignments, currency: q.view.currency, rates: q.view.rates });
  const money = new Map(); // project → unit → amounts
  const at = (project, unit) => {
    if (!money.has(project)) money.set(project, new Map());
    const units = money.get(project);
    if (!units.has(unit)) units.set(unit, empty());
    return units.get(unit);
  };
  for (const c of cells) {
    if (wanted && !wanted.has(c.project)) continue;
    const m = at(c.project, c.unit);
    if (c.expected) m.scheduled += c.type === 'income' ? c.amount : -c.amount;
    else m[FIELD[c.type]] += c.amount;
  }
  const all = new Map();
  for (const units of money.values()) {
    for (const [unit, m] of units) {
      if (!all.has(unit)) all.set(unit, empty());
      for (const key of Object.keys(m)) all.get(unit)[key] += m[key];
    }
  }
  const [everything, perProject] = [costsOf(q, () => null), costsOf(q, (c) => c.project)];
  // Every currency something came in, was spent or is expected in.
  const inUnits = (earned = new Map(), { units, costIn, aheadIn }) => [...new Set([...earned.keys(), ...units])].map((unit) => {
    const cost = costIn(unit);
    const forecastCost = aheadIn(unit);
    // A cost-only workspace has no sales evidence. A genuine zero (for example,
    // a sale fully refunded) still uses the usual contribution calculation.
    if (!enabled) return { unit, income: null, refunds: null, discounts: null, passedOn: null, fees: null,
      scheduled: null, sales: null, net: null, cost, forecastCost, contribution: null, margin: null, breakEven: null };
    return { unit, ...contributionOf(earned.get(unit) ?? empty(), cost, forecastCost) };
  });
  const size = (u) => enabled ? u.sales + (u.cost ?? u.forecastCost ?? 0n) : u.cost ?? u.forecastCost;
  const units = inUnits(all, everything.of(null)).sort((a, b) => (size(b) > size(a) ? 1 : size(b) < size(a) ? -1 : 0));
  const rows = [...new Set([...money.keys(), ...perProject.keys])].map((project) => {
    const p = project === null ? null : book.projects.get(project);
    return {
      project: p ? { key: p.uid, name: p.name, color: p.color, icon: p.icon } : { key: 'none', name: 'Unassigned' },
      hasRevenue: money.has(project), units: inUnits(money.get(project), perProject.of(project)),
    };
  });
  const main = units[0]?.unit;
  const left = (r) => r.units.find((u) => u.unit === main)?.contribution ?? 0n;
  rows.sort((a, b) => Number(b.hasRevenue) - Number(a.hasRevenue) || (left(b) > left(a) ? 1 : left(b) < left(a) ? -1 : a.project.name.localeCompare(b.project.name)));

  // What came in, what it cost and what it still will, in currencies without an exchange rate. It is in none of the figures above.
  const without = new Map();
  const leave = (unit, key, amount) => {
    if (!without.has(unit)) without.set(unit, { unit, amount: 0n, cost: 0n, costAhead: 0n });
    without.get(unit)[key] += amount;
  };
  for (const c of unconverted) if (!wanted || wanted.has(c.project)) leave(c.unit, 'amount', c.type === 'income' ? c.amount : -c.amount);
  for (const c of book.unconverted) if (q.matches(c)) leave(c.unit, 'cost', c.amount - c.covered);
  for (const { unit, net } of unconvertedAhead(q)) leave(unit, 'costAhead', net);
  return { period, view: q.view, enabled, units, projects: rows, coverage: coverage(q), unconverted: [...without.values()], counts: COUNTS };
}

/** What each group cost so far and will have cost in the end, per currency. Unknown is null. */
function costsOf(q, keyOf) {
  const [spent, ahead] = [q.cells, q.forecast].map((cells) => groupBy(cells.filter((c) => isMoney(c.unit)), keyOf));
  const isUnknown = unknownIn(q.forecast, q.book.accounts, q.period.today, keyOf);
  const isForeseen = foreseenIn(q, keyOf);
  return {
    keys: [...ahead.keys()],
    of(key) {
      const [now, later] = [spent, ahead].map((groups) => groups.get(key)?.units ?? new Map());
      return {
        units: [...later.keys()].filter((unit) => now.has(unit) || q.period.current || isUnknown(key, unit)),
        costIn: (unit) => now.get(unit)?.net ?? (isUnknown(key, unit) ? null : 0n),
        aheadIn: (unit) => (isForeseen(key) ? later.get(unit)?.net ?? 0n : null),
      };
    },
  };
}

const WHEN = new Set(['period', 'month', 'from', 'to']);

/**
 * What came in after fees and what it cost, for each of the last twelve months and each currency.
 * `ahead` is what the running month still expects: revenue that is due, and the forecast of costs.
 * `gap` and `early` mark a month whose costs are not fully known (see markUnknown).
 */
export function contributionByMonth(app, params = {}) {
  const enabled = hasRevenue(app.store);
  const rest = Object.fromEntries(Object.entries(params).filter(([key]) => !WHEN.has(key)));
  const q = ask(app, { ...rest, period: '12m' });
  const { book, period, filter } = q;
  const wanted = filter.project ? new Set(filter.project) : null;
  const { cells } = revenueCells(app, { from: period.from, to: period.to, today: period.today, projects: book.projects, assignments: book.assignments, currency: q.view.currency, rates: q.view.rates });
  const months = [];
  for (let day = period.from; day <= period.to; day = addMonths(day, 1)) months.push(day);
  const marks = months.map(() => ({ gap: false, early: false }));
  markUnknown(q, marks, (day) => months.indexOf(monthStart(day)));
  const units = new Map();
  const at = (unit, day) => {
    if (!units.has(unit)) units.set(unit, new Map(months.map((m, i) => [m, { day: m, to: monthEnd(m), net: 0n, cost: 0n, netAhead: 0n, costAhead: 0n, ...marks[i] }])));
    return units.get(unit).get(monthStart(day));
  };
  for (const c of cells) if (!wanted || wanted.has(c.project)) at(c.unit, c.day)[c.expected ? 'netAhead' : 'net'] += c.type === 'income' ? c.amount : -c.amount;
  const spent = (c) => c.amount - (c.covered ?? 0n);
  for (const c of q.cells) if (isMoney(c.unit)) at(c.unit, c.day).cost += spent(c);
  // What is still expected is asked for the running month alone, so its bar ends where its own page does.
  for (const c of ask(app, { ...rest, period: 'month' }).forecast) if (c.expected && isMoney(c.unit)) at(c.unit, c.day).costAhead += spent(c);
  const size = ({ points }) => points.reduce((sum, p) => sum + (enabled ? p.net + p.cost : p.cost), 0n);
  return [...units].map(([unit, points]) => ({
    unit, points: [...points.values()].map((p) => enabled ? p : { ...p, net: null, netAhead: null }),
  })).sort((a, b) => (size(b) > size(a) ? 1 : -1));
}
