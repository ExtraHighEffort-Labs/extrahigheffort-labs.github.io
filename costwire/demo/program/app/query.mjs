// Reading what someone asked for: a period, filters, how to count. The dashboard, the CLI and
// the reports all come through here, so "this month" means the same everywhere.

import { addDays, addMonths, dayOf, diffDays, isDay, minDay, monthEnd, monthStart } from '../engine/days.mjs';
import { METHODS } from '../engine/forecast.mjs';
import { matcher, total } from '../engine/figures.mjs';
import { currencyCode, isMoney } from '../engine/units.mjs';
import { providerName } from '../providers/index.mjs';
import { loadProjects } from '../store/book.mjs';
import { isProvider } from './accounts.mjs';
import { notFound, UserError } from './errors.mjs';
import { CLASS_NAMES, ENVIRONMENT_NAMES, KIND_NAMES } from './names.mjs';

const quarterStart = (day) => `${day.slice(0, 5)}${String(Math.floor((Number(day.slice(5, 7)) - 1) / 3) * 3 + 1).padStart(2, '0')}-01`;
const yearStart = (day) => `${day.slice(0, 4)}-01-01`;

/** How many months it is to the period before, when these days are a calendar year, quarter or month. Otherwise null. */
const stepOf = (from, to) => [[12, yearStart], [3, quarterStart], [1, monthStart]].find(([months, startOf]) => from === startOf(from) && to === addDays(addMonths(from, months), -1))?.[0] ?? null;

export const PERIODS = {
  __proto__: null, // what somebody asks for is looked up in here
  today: { name: 'Today', range: (t) => [t, t] },
  yesterday: { name: 'Yesterday', range: (t) => [addDays(t, -1), addDays(t, -1)] },
  '7d': { name: 'Last 7 days', range: (t) => [addDays(t, -6), t] },
  '30d': { name: 'Last 30 days', range: (t) => [addDays(t, -29), t] },
  '90d': { name: 'Last 90 days', range: (t) => [addDays(t, -89), t] },
  month: { name: 'This month', range: (t) => [monthStart(t), monthEnd(t)], step: 1 },
  last_month: { name: 'Last month', range: (t) => [addMonths(monthStart(t), -1), addDays(monthStart(t), -1)], step: 1 },
  quarter: { name: 'This quarter', range: (t) => [quarterStart(t), addDays(addMonths(quarterStart(t), 3), -1)], step: 3 },
  year: { name: 'This year', range: (t) => [`${t.slice(0, 4)}-01-01`, `${t.slice(0, 4)}-12-31`], step: 12 },
  last_year: { name: 'Last year', range: (t) => [`${Number(t.slice(0, 4)) - 1}-01-01`, `${Number(t.slice(0, 4)) - 1}-12-31`], step: 12 },
  '12m': { name: 'Last 12 months', range: (t) => [addMonths(monthStart(t), -11), monthEnd(t)], step: 12 },
};

/** The longest a question may reach. */
export const MAX_DAYS = 366 * 10;

/**
 * A period with everything that follows from it.
 *
 * @returns {{ id: string, name: string, from: string, to: string, through: string, current: boolean, daysLeft: number, before: { from: string, to: string }|null, compare: { from: string, to: string }|null }}
 *   through  the last day that has happened
 *   compare  the full days of this period that can be compared, and `before` the days to compare them with
 */
export function readPeriod(params, today) {
  let id = params.period || null;
  let from;
  let to;
  // Picking one of two would answer a question nobody asked.
  const said = [id && 'period', params.month && 'month', params.from ? 'from' : params.to && 'to'].filter(Boolean);
  if (said.length > 1) throw new UserError('Say which days in one way: a period, a month, or a first and a last day.', { field: said[1] });
  if (params.month) {
    from = `${params.month}-01`;
    if (!isDay(from)) throw new UserError('A month looks like 2026-12.', { field: 'month' });
    to = monthEnd(from);
    id = from === monthStart(today) ? 'month' : 'custom';
  } else if (params.from || params.to) {
    from = params.from ?? params.to;
    to = params.to ?? today;
    id = 'custom';
    if (!isDay(from) || !isDay(to)) throw new UserError('Dates look like 2026-12-31.', { field: !isDay(from) ? 'from' : 'to' });
    if (from > to) throw new UserError('The first day is after the last day.', { field: 'from' });
  } else {
    id ??= 'month';
    if (!PERIODS[id]) throw new UserError(`"${id}" is not a period CostWire knows.`, { field: 'period' });
    [from, to] = PERIODS[id].range(today);
  }
  if (diffDays(from, to) > MAX_DAYS) throw new UserError('Choose ten years or less.', { field: 'from' });

  const step = PERIODS[id]?.step ?? stepOf(from, to);
  const through = minDay(to, today);
  // Today is still running, so only finished days are compared.
  const last = through === today ? addDays(today, -1) : through;
  let compare = null;
  let before = null;
  if (from <= last) {
    compare = { from, to: last };
    if (step) {
      const start = addMonths(from, -step);
      const end = last === to ? addDays(from, -1) : minDay(addDays(start, diffDays(from, last)), addDays(from, -1));
      before = { from: start, to: end };
      // February is over before March is. Both sides have the same number of days all the same.
      if (last !== to) compare.to = addDays(from, diffDays(start, end));
    } else {
      const length = diffDays(from, last) + 1;
      before = { from: addDays(from, -length), to: addDays(from, -1) };
    }
  }
  return {
    id,
    name: id === 'custom' ? periodTitle({ from, to }) : PERIODS[id].name,
    from, to, through, today,
    current: from <= today && to >= today,
    daysLeft: to > today ? diffDays(today, to) : 0,
    compare, before,
  };
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthName = (day) => `${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;
export const longDay = (day) => `${MONTHS[Number(day.slice(5, 7)) - 1].slice(0, 3)} ${Number(day.slice(8, 10))}, ${day.slice(0, 4)}`;

/** 'Dec 3 to Dec 5, 2026', or one day. */
export function daysText(from, to) {
  if (from === to) return longDay(from);
  return `${from.slice(0, 4) === to.slice(0, 4) ? longDay(from).slice(0, -6) : longDay(from)} to ${longDay(to)}`;
}

/** A name that still means the same next year, for files and paper: 'December 2026', not 'This month'. */
export function periodTitle({ from, to }) {
  switch (stepOf(from, to)) {
    case 12: return from.slice(0, 4);
    case 3: return `Q${(Number(from.slice(5, 7)) + 2) / 3} ${from.slice(0, 4)}`;
    case 1: return monthName(from);
    default: return daysText(from, to);
  }
}

const many = (value) => (value === undefined || value === null || value === '' ? null : [].concat(value));

// What each filter takes, as [how it is called, how what people see becomes what the books use].
const idIn = (table, column) => ({ store }, id) => store.get(`SELECT id FROM ${table} WHERE ${column} = ?`, id)?.id;
const oneOf = (names) => (app, id) => (Object.hasOwn(names, id) ? id : undefined);
const or = (word, find) => (app, id) => (id === word ? null : find(app, id));
const FILTERS = {
  project: ['This project', or('none', (app, uid) => loadProjects(app.store).get(idIn('projects', 'uid')(app, uid))?.target)], // one that was merged is where it went
  account: ['This account', or('fixed', idIn('accounts', 'uid'))],
  expense: ['This fixed cost', idIn('expenses', 'uid')],
  provider: ['This provider', or('fixed', (app, id) => (isProvider(app.store, id) ? id : undefined))],
  source: ['This source', or('fixed', idIn('sources', 'id'))],
  environment: ['This environment', or('none', oneOf(ENVIRONMENT_NAMES))],
  class: ['This kind of amount', oneOf(CLASS_NAMES)],
  kind: ['This kind of charge', oneOf(KIND_NAMES)],
  unit: ['This unit', (app, unit) => currencyCode(unit) ?? unit],
};

/** What to narrow a question to. An id nobody knows is an error: an empty answer would read like "nothing was spent". */
export function readFilter(app, params) {
  const filter = {};
  for (const [name, [what, find]] of Object.entries(FILTERS)) {
    const wanted = many(params[name])?.map((id) => {
      const found = find(app, String(id));
      if (found === undefined) throw notFound(what, name);
      return found;
    });
    if (wanted) filter[name] = wanted;
  }
  return filter;
}

/** How amounts are counted: the user's settings, unless the question says otherwise. */
export function readView(app, params) {
  const settings = app.store.setting('view') ?? {};
  const method = params.method ?? settings.method ?? 'recent';
  if (!METHODS[method]) throw new UserError('The forecast method is recent or month.', { field: 'method' });
  const expenses = params.expenses ?? settings.expenses ?? 'charged';
  if (!['charged', 'spread'].includes(expenses)) throw new UserError('Fixed costs are counted as charged or spread.', { field: 'expenses' });
  const wanted = params.currency === 'none' ? null : params.currency ?? settings.currency ?? null;
  const currency = wanted ? currencyCode(wanted) : null;
  if (wanted && !currency) throw new UserError('Choose a currency code, like USD.', { field: 'currency' });
  return { method, expenses, currency, rates: settings.rates ?? 'ecb' };
}

/**
 * Everything a page or a report starts from: the period, its book, the filter, and the charges
 * that fit. Others read the same lists, so nobody may change them. What only some questions
 * need is worked out when they come to it.
 */
export function ask(app, params = {}) {
  const now = app.now();
  const period = readPeriod(params, dayOf(now));
  const view = readView(app, params);
  const filter = readFilter(app, params);
  const filtered = Object.keys(filter).length > 0;
  const matches = matcher(filter);
  const pick = filtered ? (cells) => cells.filter(matches) : (cells) => cells;
  const book = app.book({ from: period.from, to: period.to, now, ...view });
  const done = {};
  return {
    app, now, period, view, filter, filtered, matches, book,
    /** what was charged */
    get cells() { return (done.cells ??= pick(book.cells)); },
    /** the same with what is still to be expected */
    get forecast() { return (done.forecast ??= book.forecast === book.cells ? this.cells : pick(book.forecast)); },
    /** the book of the time before, if there is one to compare with, and what was charged then */
    get earlier() { return (done.earlier ??= period.before && app.book({ ...period.before, now, ...view })); },
    get before() { return (done.before ??= pick(this.earlier.cells)); },
  };
}

/** Money first, the unit with the most in it leading; then everything that is not money. */
export function orderUnits(totals, preferred = null) {
  const size = (unit) => {
    const { gross } = totals.units.get(unit);
    return gross < 0n ? -gross : gross;
  };
  return [...totals.units.keys()].sort((a, b) =>
    Number(isMoney(b)) - Number(isMoney(a))
    || Number(b === preferred) - Number(a === preferred)
    || (size(b) > size(a) ? 1 : size(b) < size(a) ? -1 : a.localeCompare(b)));
}

/** The unit a page leads with. It is the same for every question about a book. */
export function mainUnit({ view, book }) {
  if (view.currency) return view.currency;
  if (!leading.has(book)) leading.set(book, orderUnits(total(book.forecast.filter((c) => isMoney(c.unit))), 'USD')[0] ?? 'USD');
  return leading.get(book);
}
const leading = new WeakMap();

/** Amounts for an answer. Without a charge they are zero, or null when nobody knows whether there was one. */
export function figures(f, unknown = false) {
  if (f) return { gross: f.gross, credits: f.credits, net: f.net, classes: f.classes };
  const none = unknown ? null : 0n;
  return { gross: none, credits: none, net: none, classes: {} };
}

/** Names and links for everything a charge can be grouped by. */
export function naming(app, book) {
  const { store } = app;
  const sources = new Map();
  return {
    project(id) {
      if (id === null) return { key: 'none', name: 'Unassigned' };
      const p = book.projects.get(id);
      return p ? { key: p.uid, name: p.name, color: p.color, icon: p.icon, archived: p.status === 'archived' } : { key: 'none', name: 'Unassigned' };
    },
    account(id) {
      const a = book.accounts.get(id);
      return a ? { key: a.uid, name: a.name, provider: a.provider, providerName: providerName(a.provider), status: a.status } : { key: 'fixed', name: 'Fixed costs' };
    },
    provider: (id) => (id ? { key: id, name: providerName(id), provider: id } : { key: 'fixed', name: 'Fixed costs' }),
    source(id) {
      if (id === null) return { key: 'fixed', name: 'Fixed costs' };
      if (!sources.size) for (const s of store.all('SELECT id, account_id, kind, ref, name FROM sources')) sources.set(s.id, s);
      const s = sources.get(id);
      const account = book.accounts.get(s.account_id);
      return { key: String(id), name: s.kind === 'none' ? `${account.name}, not split` : s.name || s.ref, kind: s.kind, ref: s.ref, provider: account.provider, account: account.uid, accountName: account.name };
    },
    expense(id) {
      const e = book.expenses.find((x) => x.id === id);
      return { key: e?.uid ?? 'none', name: e?.name ?? 'Usage', category: e?.category };
    },
  };
}
