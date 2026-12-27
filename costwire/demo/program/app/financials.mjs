// The narrow public financial view, built from the same book as the revenue and spend pages.
import { total } from '../engine/figures.mjs';
import { margin } from '../engine/simulation.mjs';
import { ask } from './query.mjs';
import { coverage } from './spend.mjs';
import { contribution, revenueCells } from './revenue.mjs';

export function financials(app, period, project = undefined) {
  const params = { ...period, project, currency: 'none' };
  const q = ask(app, params);
  const charges = total(q.cells).units;
  const sales = revenueCells(app, { ...q.period, projects: q.book.projects, assignments: q.book.assignments }).cells;
  const known = new Set(sales.filter((r) => !r.expected && r.type !== 'fee' && (!project || q.filter.project.includes(r.project))).map((r) => r.unit));
  const gap = coverage(q).length > 0;
  return contribution(app, params).units.map((u) => {
    const f = charges.get(u.unit);
    const partial = gap || f?.classes.incomplete !== undefined;
    const cost = partial ? null : f?.net ?? null;
    const revenue = known.has(u.unit) ? u.sales : null;
    const profit = revenue === null || cost === null ? null : u.net - cost;
    return { unit: u.unit, revenue, fees: revenue === null ? null : u.fees, cost, profit, margin: margin(profit, revenue),
      partial, recorded: f?.net ?? null, classes: f?.classes ?? {} };
  });
}

export function comparison(now, before) {
  return now.map((r) => {
    const prior = before.find((u) => u.unit === r.unit);
    const delta = (key) => r[key] == null || prior?.[key] == null ? null : r[key] - prior[key];
    return { ...r, costChange: delta('cost'), salesChange: delta('revenue'), profitChange: delta('profit') };
  });
}
