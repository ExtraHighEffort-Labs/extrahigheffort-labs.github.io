// Fixed costs: everything that has no API to read. Hosting, domains, subscriptions, one-off
// purchases. What each one costs is kept with the day it started to cost that, so a price rise
// in June does not change what May cost.

import { addDays, dayOf, maxDay, monthEnd, monthStart } from '../engine/days.mjs';
import { charged, nextCharge, perMonth, perYear, spreadOut, stateOn, versionOn } from '../engine/schedule.mjs';
import { loadExpenses, loadProjects } from '../store/book.mjs';
import { notFound, UserError } from './errors.mjs';
import { cleanNote, cleanText, describeCadence, maybeDay, maybeEnvironment, needAmount, needCurrency, needDay, needText, oneOf, readCadence } from './input.mjs';
import { CATEGORY_NAMES } from './names.mjs';
import { readShares } from './projects.mjs';
import { longDay } from './query.mjs';

const find = (app, uid) => app.store.get('SELECT * FROM expenses WHERE uid = ?', String(uid ?? '')) ?? (() => { throw notFound('This cost'); })();
const stamp = (app) => app.now().toISOString();

function readForm(app, input, known = {}) {
  const has = (key) => input[key] !== undefined;
  const out = {};
  if (has('name') || !known.id) out.name = needText(input.name, 'name', 'The name');
  if (has('vendor')) out.vendor = cleanText(input.vendor, 120);
  if (has('category')) out.category = oneOf(Object.keys(CATEGORY_NAMES), input.category || 'other', 'category', 'Choose a category.');
  if (has('currency') || !known.id) out.unit = needCurrency(input.currency);
  if (has('period') || has('every') || !known.id) Object.assign(out, readCadence({ period: has('period') ? input.period : known.period, every: input.every ?? known.every }));
  if (has('startsOn') || !known.id) out.starts_on = maybeDay(input.startsOn, 'startsOn', 'The start') ?? dayOf(app.now());
  if (has('endsOn')) out.ends_on = maybeDay(input.endsOn, 'endsOn', 'The end');
  if (has('trialUntil')) out.trial_until = maybeDay(input.trialUntil, 'trialUntil', 'The end of the trial');
  if (has('environment')) out.environment = maybeEnvironment(input.environment);
  if (has('note')) out.note = cleanNote(input.note);
  const next = { ...known, ...out };
  if (!next.period) Object.assign(out, { ends_on: null, trial_until: null });
  else {
    if (next.ends_on && next.ends_on < next.starts_on) throw new UserError('It ends before it starts.', { field: 'endsOn' });
    if (next.trial_until && next.trial_until <= next.starts_on) throw new UserError('The trial ends before it starts. Enter the first day you pay for.', { field: 'trialUntil' });
  }
  return out;
}

function putShares(store, id, list) {
  const shares = readShares(store, list).filter((s) => s.project_id !== null);
  store.run('DELETE FROM expense_shares WHERE expense_id = ?', id);
  for (const s of shares) store.insert('expense_shares', { expense_id: id, project_id: s.project_id, share: s.share });
}

/**
 * @param {{ name: string, amount: string, currency: string, period?: string|null, every?: number, startsOn?: string,
 *   endsOn?: string|null, trialUntil?: string|null, vendor?: string, category?: string, environment?: string|null, note?: string,
 *   shares?: Array<{ project: string, share?: string|number }> }} input
 */
export function createExpense(app, input) {
  const { store } = app;
  const form = readForm(app, input);
  const amount = needAmount(input.amount);
  return store.write(() => {
    const uid = store.newId('exp');
    const id = store.insert('expenses', { uid, ...form, created_at: stamp(app), updated_at: stamp(app) });
    store.insert('expense_prices', { expense_id: id, from_day: form.starts_on, amount });
    if (input.shares) putShares(store, id, input.shares);
    return { expense: uid };
  });
}

/**
 * Change details. `amount` with `from` is a new price from that day on and leaves everything
 * before it as it was. `amount` alone corrects the price in force: neither the ones before it
 * nor one that is still to come.
 */
export function updateExpense(app, uid, input) {
  const { store } = app;
  const e = find(app, uid);
  const form = readForm(app, input, e);
  const amount = input.amount === undefined ? null : needAmount(input.amount);
  const from = maybeDay(input.from, 'from', 'The day of the new price');
  if (from && !{ ...e, ...form }.period) throw new UserError('Only a repeating cost can change its price from a day on.', { field: 'from' });
  if (from && from < (form.starts_on ?? e.starts_on)) throw new UserError('Choose a day after it started.', { field: 'from' });
  store.write(() => {
    store.update('expenses', e.id, { ...form, updated_at: stamp(app) });
    const prices = store.all('SELECT from_day FROM expense_prices WHERE expense_id = ? ORDER BY from_day', e.id).map((p) => p.from_day);
    const shown = e.period ? maxDay(dayOf(app.now()), e.starts_on) : e.starts_on;
    const inForce = Math.max(0, prices.findLastIndex((p) => p <= shown));
    // Starting earlier than before: the first price is the one it started with.
    if (form.starts_on && form.starts_on < prices[0]) {
      store.run('UPDATE expense_prices SET from_day = ? WHERE expense_id = ? AND from_day = ?', form.starts_on, e.id, prices[0]);
      prices[0] = form.starts_on;
    }
    if (amount !== null) store.run('INSERT INTO expense_prices (expense_id, from_day, amount) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET amount = excluded.amount', e.id, from ?? prices[inForce], amount);
    if (input.shares) putShares(store, e.id, input.shares);
  });
  return { expense: e.uid };
}

export function removePrice(app, uid, from) {
  const { store } = app;
  const e = find(app, uid);
  store.write(() => {
    if (store.get('SELECT COUNT(*) AS n FROM expense_prices WHERE expense_id = ?', e.id).n < 2) throw new UserError('A cost needs at least one price.');
    if (!store.run('DELETE FROM expense_prices WHERE expense_id = ? AND from_day = ?', e.id, needDay(from, 'from')).changes) throw notFound('This price');
  });
}

/** Stop charging from a day on, until a day or until it is resumed. */
export function pauseExpense(app, uid, { from, until = null } = {}) {
  const { store } = app;
  const e = find(app, uid);
  if (!e.period) throw new UserError('A one-time cost cannot be paused.');
  const start = maybeDay(from, 'from', 'The day') ?? dayOf(app.now());
  const end = maybeDay(until, 'until', 'The day it resumes');
  if (end && end <= start) throw new UserError('It resumes before it is paused.', { field: 'until' });
  store.write(() => {
    if (store.get('SELECT 1 AS yes FROM expense_pauses WHERE expense_id = ? AND (until_day IS NULL OR until_day > ?) AND from_day < ?', e.id, start, end ?? '9999-12-31')) throw new UserError('It is already paused then.', { field: 'from' });
    store.insert('expense_pauses', { expense_id: e.id, from_day: start, until_day: end });
  });
}

/** Charge again from a day on. With the day a pause begins on, it is as if there had been none. */
export function resumeExpense(app, uid, { on } = {}) {
  const { store } = app;
  const e = find(app, uid);
  const day = maybeDay(on, 'on', 'The day') ?? dayOf(app.now());
  const pause = store.get('SELECT * FROM expense_pauses WHERE expense_id = ? AND from_day <= ? AND (until_day IS NULL OR until_day > ?)', e.id, day, day);
  if (!pause) throw new UserError('It is not paused then.', { field: 'on' });
  store.write(() => {
    if (day === pause.from_day) store.run('DELETE FROM expense_pauses WHERE expense_id = ? AND from_day = ?', e.id, pause.from_day);
    else store.run('UPDATE expense_pauses SET until_day = ? WHERE expense_id = ? AND from_day = ?', day, e.id, pause.from_day);
  });
}

/** Cancel: no renewal after `on`. What was paid stays on record. */
export function cancelExpense(app, uid, { on } = {}) {
  const e = find(app, uid);
  if (!e.period) throw new UserError('A one-time cost cannot be canceled. Delete it if it was entered by mistake.');
  const day = maybeDay(on, 'on', 'The day') ?? dayOf(app.now());
  if (day < e.starts_on) throw new UserError(`It starts on ${longDay(e.starts_on)}. Choose a day from then on, or delete it.`, { field: 'on' });
  app.store.write(() => app.store.update('expenses', e.id, { ends_on: day, updated_at: stamp(app) }));
}

export function deleteExpense(app, uid) {
  const e = find(app, uid);
  app.store.write(() => app.store.run('DELETE FROM expenses WHERE id = ?', e.id));
}

/**
 * All fixed costs. Every amount says which of the two views it is in: `charged` is money that left
 * the bank this month and `due` what is still to leave it, `perMonth` is the same cost evened out.
 * The two views are never added together.
 */
export function listExpenses(app) {
  const today = dayOf(app.now());
  const projects = loadProjects(app.store);
  const [from, to] = [monthStart(today), monthEnd(today)];
  const sum = (list) => list.reduce((total, c) => total + c.amount, 0n);
  const totals = new Map();
  const expenses = loadExpenses(app.store).map((e) => {
    const state = stateOn(e, today);
    const { from: priceFrom, amount: price } = versionOn(e, e.period ? maxDay(today, e.startsOn) : e.startsOn);
    const month = { charged: sum(charged(e, from, today)), due: sum(charged(e, addDays(today, 1), to)), spread: sum(spreadOut(e, from, to)) };
    const steady = state === 'active' || state === 'trial';
    const t = totals.get(e.unit) ?? { unit: e.unit, charged: 0n, due: 0n, spread: 0n, perMonth: 0n, perYear: 0n, active: 0 };
    totals.set(e.unit, t);
    for (const key of ['charged', 'due', 'spread']) t[key] += month[key];
    if (state === 'active') {
      t.perMonth += perMonth(price, e);
      t.perYear += perYear(price, e);
      t.active++;
    }
    return {
      uid: e.uid, name: e.name, vendor: e.vendor, category: e.category, categoryName: CATEGORY_NAMES[e.category] ?? e.category,
      unit: e.unit, amount: price, period: e.period, every: e.period ? e.every : null, cadence: describeCadence(e),
      startsOn: e.startsOn, endsOn: e.endsOn, trialUntil: e.trialUntil, environment: e.environment, note: e.note, state,
      next: state === 'ended' ? null : nextCharge(e, today),
      perMonth: steady ? perMonth(price, e) : null, perYear: steady ? perYear(price, e) : null,
      month, paid: sum(charged(e, e.startsOn, today)),
      prices: e.prices, priceFrom, pauses: e.pauses,
      shares: e.shares.map((s) => ({ project: projects.get(s.project).uid, name: projects.get(s.project).name, share: s.share })),
    };
  });
  return { today, month: { from, to }, totals: [...totals.values()], expenses };
}

/** What is due in the next days, soonest first, trials about to become paid included. */
export function upcoming(app, { days = 30 } = {}) {
  const today = dayOf(app.now());
  const until = addDays(today, days);
  const out = [];
  for (const e of loadExpenses(app.store)) {
    for (const c of charged(e, today, until)) {
      out.push({
        expense: e.uid, name: e.name, day: c.day, amount: c.amount, unit: e.unit, cadence: describeCadence(e), period: e.period,
        kind: !e.period ? 'once' : e.trialUntil === c.day ? 'trial_ends' : e.startsOn === c.day ? 'starts' : 'renews',
      });
    }
  }
  return out.sort((a, b) => a.day.localeCompare(b.day) || a.name.localeCompare(b.name));
}
