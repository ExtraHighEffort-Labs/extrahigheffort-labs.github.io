// Budgets: how much of an amount is used, and whether the period will end inside it.
//
// The spend and forecast in a budget are the same numbers the rest of CostWire shows for that
// scope. For the time that is left:
//
//   due          plans and fixed costs still to come in this period
//   gone         what days that could not be read, and hours not reported yet, have probably cost
//   pace         expected usage per day from now on, after credits
//   available    what usage may still cost: remaining − due − gone
//   sustainable  the same per day: available ÷ days left

import { divRound, fromParts, max, partsSql } from '../engine/money.mjs';
import { addDays, dayOf, diffDays, eachDay, endOf, maxDay, minDay, periodAt, periodsIn } from '../engine/days.mjs';
import { Figures, matcher, total } from '../engine/figures.mjs';
import { unknownMs } from '../engine/coverage.mjs';
import { loadProjects } from '../store/book.mjs';
import { providerName } from '../providers/index.mjs';
import { isProvider } from './accounts.mjs';
import { notFound, UserError } from './errors.mjs';
import { cleanText, describeCadence, maybeDay, needAmount, needCurrency, oneOf, readCadence } from './input.mjs';
import { longDay, monthName, readView } from './query.mjs';
import { daysOf, isEarly } from './spend.mjs';

const SCOPES = ['all', 'project', 'provider', 'account'];
const DAY = 86_400_000n;
// Everything but the amount, which needs its own way of reading (see engine/money.mjs).
const find = (app, uid) => app.store.get('SELECT id, uid, name, scope, target, unit, every, period, anchor, basis, include_expenses, warn_at, status FROM budgets WHERE uid = ?', String(uid ?? '')) ?? (() => { throw notFound('This budget'); })();

function readTarget(store, scope, target) {
  if (scope === 'all') return { target: null, name: 'All spend' };
  if (scope === 'provider') {
    if (!isProvider(store, target)) throw new UserError('Choose the provider this budget is for.', { field: 'target' });
    return { target, name: providerName(target) };
  }
  const row = store.get(`SELECT uid, name FROM ${scope === 'project' ? 'projects' : 'accounts'} WHERE uid = ?`, String(target ?? ''));
  if (!row) throw new UserError(`Choose the ${scope} this budget is for.`, { field: 'target' });
  return { target: row.uid, name: row.name };
}

function readForm(app, input, known = null) {
  const has = (key) => input[key] !== undefined;
  const out = {};
  const scope = has('scope') || !known ? oneOf(SCOPES, input.scope ?? 'all', 'scope', 'Choose what the budget is for.') : known.scope;
  out.scope = scope;
  let name = known?.name;
  if (has('target') || has('scope') || !known) ({ target: out.target, name } = readTarget(app.store, scope, input.target));
  if (has('name') || !known) out.name = cleanText(input.name, 120) || name;
  if (has('amount') || !known) out.amount = needAmount(input.amount);
  if (has('currency') || !known) out.unit = needCurrency(input.currency);
  if (has('period') || has('every') || !known) {
    const cadence = readCadence({ period: has('period') ? input.period : known?.period ?? 'month', every: input.every ?? known?.every });
    if (!cadence.period) throw new UserError('Choose how long the budget lasts.', { field: 'period' });
    Object.assign(out, cadence);
  }
  // Weeks run from Monday, everything else from the first of the month, unless a day is given.
  const usual = (out.period ?? known?.period) === 'week' ? '2000-01-03' : '2000-01-01';
  if (has('startsOn') || !known) out.anchor = maybeDay(input.startsOn, 'startsOn', 'The first day of the period') ?? usual;
  else if (out.period && out.period !== known.period) out.anchor = usual;
  if (has('basis')) out.basis = oneOf(['net', 'gross'], input.basis, 'basis', 'A budget counts spend before or after credits.');
  if (has('includeExpenses')) out.include_expenses = input.includeExpenses ? 1 : 0;
  if (has('warnAt')) {
    const levels = [...new Set([].concat(input.warnAt).map(Number))].sort((a, b) => a - b);
    if (levels.length > 6 || levels.some((n) => !Number.isInteger(n) || n < 1 || n > 100)) throw new UserError('Warn at whole percentages from 1 to 100.', { field: 'warnAt' });
    out.warn_at = JSON.stringify(levels);
  }
  if (has('archived')) out.status = input.archived ? 'archived' : 'active';
  return out;
}

export function createBudget(app, input) {
  const form = readForm(app, input);
  const at = app.now().toISOString();
  const uid = app.store.newId('bud');
  app.store.write(() => app.store.insert('budgets', { uid, ...form, created_at: at, updated_at: at }));
  return { budget: uid };
}

export function updateBudget(app, uid, input) {
  const b = find(app, uid);
  const form = readForm(app, input, b);
  app.store.write(() => app.store.update('budgets', b.id, { ...form, updated_at: app.now().toISOString() }));
  return { budget: b.uid };
}

export function deleteBudget(app, uid) {
  const b = find(app, uid);
  app.store.write(() => app.store.run('DELETE FROM budgets WHERE id = ?', b.id));
}

const periodName = ({ start, end, unit, every }) => {
  if (unit === 'month' && every === 1 && start.endsWith('-01')) return monthName(start);
  if (unit === 'year' && every === 1 && start.endsWith('-01-01')) return start.slice(0, 4);
  return start === end ? longDay(start) : `${longDay(start)} to ${longDay(end)}`;
};

/** A part of an amount as a percentage with one decimal, rounded down so 99.96% never reads as 100. */
export const percentOf = (part, whole) => (whole > 0n ? Number((part * 1000n) / whole) / 10 : null);

/** Every budget with what it counts. One whose target was deleted has nothing left to count. */
function loadBudgets(app) {
  const { store } = app;
  const projects = loadProjects(store);
  const byUid = new Map([...projects.values()].map((p) => [p.uid, p]));
  const accounts = new Map(store.all('SELECT id, uid, name, provider FROM accounts').map((a) => [a.uid, a]));
  const scopes = {
    all: () => ({ filter: {}, target: null, paused: null }),
    project(uid) {
      const p = byUid.get(uid);
      // A merged project has no spend of its own any more, so its budget waits.
      return p && { filter: { project: [p.target] }, target: { key: p.uid, name: p.name, color: p.color, icon: p.icon }, paused: p.merged_into ? `Merged into ${projects.get(p.target).name}` : null };
    },
    account(uid) {
      const a = accounts.get(uid);
      return a && { filter: { account: [a.id] }, target: { key: a.uid, name: a.name, provider: a.provider }, paused: null };
    },
    provider: (id) => ({ filter: { provider: [id] }, target: { key: id, name: providerName(id), provider: id }, paused: null }),
  };
  const out = [];
  for (const row of store.all(`SELECT id, uid, name, scope, target, unit, every, period, anchor, basis, include_expenses, warn_at, status, created_at, updated_at, ${partsSql('amount')} FROM budgets ORDER BY id`)) {
    const scope = scopes[row.scope](row.target);
    if (!scope) continue;
    const inScope = matcher(scope.filter);
    const isMeant = (c) => inScope(c) && (row.include_expenses || c.kind !== 'fixed');
    const figure = (f) => (f ? (row.basis === 'gross' ? f.gross : f.net) : 0n);
    out.push({
      row, ...scope, amount: fromParts(row.whole, row.part), cadence: { unit: row.period, every: row.every, anchor: row.anchor },
      counts: (c) => c.unit === row.unit && isMeant(c), figure,
      /** What it should count and cannot, because there is no exchange rate for it. */
      leftOut: (cells) => [...total(cells.filter(isMeant)).units].map(([unit, f]) => ({ unit, net: figure(f) })).filter(({ net }) => net !== 0n),
    });
  }
  return out;
}

/**
 * The days of a period that are not fully known for the accounts a budget is about: the ones that
 * should have been read (`gaps`), and the ones before any of them was read or on which reading one
 * began (`early`). What was spent is a minimum then, and staying inside the budget is not certain.
 * An account that came later than another one is not waited for.
 */
function unknownDays(book, filter, { start, end }, today) {
  const asked = book.accountsFor(filter);
  const accounts = [...book.accounts.values()].filter((a) => asked.has(a.id));
  const gaps = new Set();
  const early = new Set();
  for (const a of accounts) {
    if (!a.since) continue;
    for (const g of daysOf(a, { from: maxDay(start, a.since), to: end, today }).gaps) for (const day of eachDay(g.from, g.to)) (isEarly(a, g) ? early : gaps).add(day);
  }
  const last = minDay(end, today);
  const first = accounts.map((a) => (a.begins ? start : a.since ?? '9999-12-31')).reduce(minDay, accounts.length ? '9999-12-31' : start);
  if (first > start && start <= last) for (const day of eachDay(start, minDay(last, addDays(first, -1)))) early.add(day);
  return { gaps, early: early.difference(gaps) };
}
const unreadIn = ({ gaps, early }) => gaps.size + early.size;

/**
 * What is expected of time that is over already. It is as good as spent, so it is not divided by
 * the time from now on. Of today it is the part between the last thing an account told and now.
 */
function expectedOfThePast(cells, { accounts, today, now, of }) {
  const ahead = endOf(today) - now.getTime();
  let sum = of(cells.filter((c) => c.day < today));
  for (const [id, mine] of Map.groupBy(cells.filter((c) => c.day === today), (c) => c.account)) {
    const a = accounts.get(id);
    const open = Math.max(ahead, unknownMs(a.records.get(today), today, { ...a, today }));
    if (open > ahead) sum += divRound(of(mine) * BigInt(Math.round(open - ahead)), BigInt(Math.round(open)));
  }
  return sum;
}

/** One budget in the period that is running, with the charges it counts. */
function standing(app, { row, target, paused, amount, cadence, filter, counts: matches, figure, leftOut }) {
  const now = app.now();
  const today = dayOf(now);
  const view = readView(app, {});
  const window = periodAt(cadence, today);
  const converted = view.currency === row.unit;
  const book = app.book({ from: window.start, to: window.end, now, ...view, currency: converted ? row.unit : null });
  const of = (cells) => figure(total(cells.filter(matches)).units.get(row.unit));
  const spent = of(book.cells);
  const forecast = of(book.forecast);
  const remaining = amount - spent;
  const msLeft = BigInt(Math.max(1, endOf(window.end) - now.getTime()));
  const [plans, usage] = [true, false].map((isDue) => book.forecast.filter((c) => c.expected && (c.kind === 'fixed' || c.due) === isDue));
  const due = of(plans);
  const gone = expectedOfThePast(usage, { accounts: book.accounts, today, now, of });
  const perDay = (left) => (left > 0n ? divRound(left * DAY, msLeft) : 0n);
  const warnAt = JSON.parse(row.warn_at);
  const passed = warnAt.filter((n) => spent * 100n >= amount * BigInt(n));
  const state = paused ? 'waiting' : spent > amount ? 'over' : forecast > amount ? 'projected' : passed.length ? 'warning' : 'ok';
  const unknown = unknownDays(book, filter, window, today);
  const budget = {
    uid: row.uid, name: row.name, scope: row.scope, target, unit: row.unit, amount, basis: row.basis, includeExpenses: Boolean(row.include_expenses), warnAt, converted,
    period: row.period, every: row.every, anchor: row.anchor, cadence: describeCadence({ period: row.period, every: row.every }),
    window: { from: window.start, to: window.end, name: periodName({ ...window, unit: row.period, every: row.every }), daysLeft: diffDays(today, window.end) },
    spent, forecast, remaining, over: forecast > amount ? forecast - amount : 0n, used: percentOf(spent, amount), expected: percentOf(forecast, amount),
    due, available: max(remaining - due - gone, 0n), pace: perDay(forecast - spent - due - gone), sustainable: perDay(remaining - due - gone),
    passed: passed.at(-1) ?? null, state, unread: unreadIn(unknown), unconverted: leftOut(book.unconverted), unconvertedAhead: leftOut(book.unconvertedAhead), note: paused, archived: row.status === 'archived',
  };
  return { budget, book, window, unknown };
}

const RANK = { over: 0, projected: 1, warning: 2, ok: 3, waiting: 4 };

/** Every active budget with where it stands. The ones most in need of attention come first. */
export function listBudgets(app, { archived = false } = {}) {
  return loadBudgets(app).filter(({ row }) => (row.status === 'archived') === archived).map((b) => standing(app, b).budget)
    .sort((a, b) => RANK[a.state] - RANK[b.state] || b.used - a.used);
}

/** One budget, its running period day by day, and how the periods before it ended. */
export function budgetPage(app, uid) {
  const loaded = loadBudgets(app).find(({ row }) => row.uid === String(uid ?? ''));
  if (!loaded) throw notFound('This budget');
  const { budget, book, window, unknown: { gaps, early } } = standing(app, loaded);
  const { counts, figure, row } = loaded;
  const today = dayOf(app.now());
  const byDay = (cells) => {
    const days = new Map();
    for (const c of cells) if (counts(c)) days.set(c.day, (days.get(c.day) ?? new Figures()).add(c));
    return (day) => figure(days.get(day));
  };
  const [spent, ahead] = [byDay(book.cells), byDay(book.forecast.filter((c) => c.expected))];
  // Up to twelve periods back. The report of the same name goes through the same function.
  let first = window.start;
  for (let i = 0; i < 12; i += 1) first = periodAt(loaded.cadence, addDays(first, -1)).start;
  return {
    budget,
    points: eachDay(window.start, window.end).map((day) => ({ day, to: day, net: spent(day), expectedNet: ahead(day), future: day > today, gap: gaps.has(day), early: early.has(day) })),
    earlier: budgetPeriods(app, { from: first, to: addDays(window.start, -1) }, row.uid).filter((p) => p.window.to < window.start).reverse(),
  };
}

/**
 * Every budget against each of its periods that touches a range, for reports. A period is
 * measured whole, so a budget per quarter in a report about December shows October to December.
 * A budget counts from the period it was made in until it was archived: before and after that
 * there was nothing to keep to.
 *
 * Budgets count as they do on their own pages, whatever the report around them asks for.
 *
 * @param {{ from: string, to: string }} range
 * @param {string} [only]  one budget instead of all
 */
export function budgetPeriods(app, { from, to }, only = null) {
  const view = readView(app, {});
  const now = app.now();
  const today = dayOf(now);
  const budgets = loadBudgets(app).filter(({ row }) => !only || row.uid === only).map((b) => ({
    ...b,
    windows: periodsIn(b.cadence, from, minDay(to, today)).filter((w) => w.end >= b.row.created_at.slice(0, 10) && (b.row.status !== 'archived' || w.start <= b.row.updated_at.slice(0, 10))),
  })).filter((b) => b.windows.length);
  if (!budgets.length) return [];
  const windows = budgets.flatMap((b) => b.windows);
  const range = { from: windows.map((w) => w.start).reduce(minDay), to: windows.map((w) => w.end).reduce(maxDay) };
  const books = new Map();
  const bookIn = (currency) => {
    if (!books.has(currency)) books.set(currency, app.book({ ...range, now, ...view, currency }));
    return books.get(currency);
  };
  return budgets.flatMap((loaded) => {
    const { row, target, amount, cadence, filter, counts, figure, leftOut, windows: list } = loaded;
    const book = bookIn(view.currency === row.unit ? row.unit : null);
    const byWindow = new Map(list.map((w) => [w.start, new Figures()]));
    const startOf = new Map();
    for (const c of book.cells) {
      if (!counts(c)) continue;
      if (!startOf.has(c.day)) startOf.set(c.day, periodAt(cadence, c.day).start);
      byWindow.get(startOf.get(c.day))?.add(c);
    }
    return list.map((w) => {
      // The period that is running has the numbers of its own page.
      const page = w.end >= today ? standing(app, loaded).budget : null;
      const spent = page ? page.spent : figure(byWindow.get(w.start));
      const unread = page ? page.unread : unreadIn(unknownDays(book, filter, w, today));
      const unconverted = page ? page.unconverted : leftOut(book.unconverted.filter((c) => c.day >= w.start && c.day <= w.end));
      const unconvertedAhead = page?.unconvertedAhead ?? [];
      return {
        uid: row.uid, name: row.name, scope: row.scope, target, unit: row.unit, basis: row.basis, includeExpenses: Boolean(row.include_expenses), archived: row.status === 'archived',
        window: { from: w.start, to: w.end, name: periodName({ ...w, unit: row.period, every: row.every }) },
        amount, spent, left: amount - spent, used: percentOf(spent, amount), forecast: page?.forecast ?? null, unread, unconverted, unconvertedAhead,
        state: spent > amount ? 'over' : page?.forecast > amount ? 'projected' : unread || unconverted.length || unconvertedAhead.length ? 'unsure' : page ? 'running' : 'kept',
      };
    });
  });
}
