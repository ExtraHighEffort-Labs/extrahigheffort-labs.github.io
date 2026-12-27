// Closed periods with explicit comparison windows. Commitments and savings are dated as of generation.
import { addDays, addMonths, dayOf, monthStart, weekStart } from '../engine/days.mjs';
import { oneOf } from './input.mjs';
import { calendar } from './calendar.mjs';
import { budgetPeriods } from './budgets.mjs';
import { opportunities } from './savings.mjs';
import { contribution } from './revenue.mjs';
import { ask } from './query.mjs';
import { financials, comparison } from './financials.mjs';
import { readRecord, putRecord } from './finance-records.mjs';
import { briefFile } from './brief-file.mjs';

export const cycles = ['week', 'month', 'quarter', 'year'];
export function previous(cycle, day) {
  oneOf(cycles, cycle, 'cycle');
  const months = { month: 1, quarter: 3, year: 12 }[cycle];
  const end = cycle === 'week' ? weekStart(day) : addMonths(monthStart(day), -((Number(day.slice(5, 7)) - 1) % months));
  return { from: months ? addMonths(end, -months) : addDays(end, -7), to: addDays(end, -1) };
}

export function brief(app, { cycle = 'month' } = {}) {
  const day = dayOf(app.now());
  const period = previous(cycle, day);
  const before = previous(cycle, period.from);
  const units = comparison(financials(app, period), financials(app, before));
  const money = contribution(app, { ...period, currency: 'none' });
  const q = ask(app, { ...period, currency: 'none' });
  const costs = new Set(q.cells.map((c) => q.book.projects.get(c.project)?.uid + '/' + c.unit));
  const projects = money.projects.filter((p) => p.hasRevenue && p.project.key !== 'none').flatMap((p) =>
    p.units.filter((u) => u.sales > 0n && costs.has(p.project.key + '/' + u.unit) && u.contribution !== null && units.find((r) => r.unit === u.unit)?.cost != null)
      .map((u) => ({ name: p.project.name, unit: u.unit, revenue: u.sales, cost: u.cost, profit: u.contribution })));
  projects.sort((a, b) => a.unit.localeCompare(b.unit) || (a.profit > b.profit ? -1 : a.profit < b.profit ? 1 : 0));
  const budgets = budgetPeriods(app, period).map(({ name, unit, amount, spent, state, unread, unconverted, window }) => ({
    name, unit, amount, spent: unread || unconverted.length ? null : spent, state, from: window.from, to: window.to,
  }));
  const activity = app.store.all("SELECT kind, first_seen AS day FROM alerts WHERE kind IN ('spike','step','revision') AND substr(first_seen,1,10) BETWEEN ? AND ? ORDER BY first_seen", period.from, period.to);
  const savings = opportunities(app).ideas.map(({ name, title, unit, monthly, annual, confidence }) => ({ name, title, unit, monthly, annual, confidence }));
  const { windows, next } = calendar(app);
  return { cycle, day, period, before, units, projects, budgets, savings, activity, windows, next };
}

export function generateDue(app) {
  if (app.readOnly || app.demo) return [];
  const created = [];
  for (const cycle of cycles) {
    const { to } = previous(cycle, dayOf(app.now()));
    const id = `${cycle}/${to}`;
    if (readRecord(app, 'brief', id)) continue;
    const r = brief(app, { cycle });
    app.store.write(() => {
      if (readRecord(app, 'brief', id)) return;
      putRecord(app, 'brief', id, r);
      created.push(id);
      const older = app.store.all("SELECT key FROM settings WHERE key GLOB ? ORDER BY key DESC LIMIT -1 OFFSET 12", `finance.v1.brief:${cycle}/*`);
      for (const { key } of older) app.store.setSetting(key, null);
    });
  }
  return created;
}

export function reportView(app, { cycle = 'month', saved } = {}) {
  const history = app.store.all("SELECT key FROM settings WHERE key GLOB 'finance.v1.brief:*' ORDER BY key DESC").map(({ key }) => key.split(':')[1]);
  if (saved) oneOf(history, saved, 'saved', 'Choose a saved report.');
  return { history, report: saved ? readRecord(app, 'brief', saved) : brief(app, { cycle }) };
}

export const exportBrief = (r, options) => briefFile(r, options);
