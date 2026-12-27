// An overview for a whole workspace or one project. Each number belongs to one currency.
// Missing rows stay unknown. The label on partial totals travels with the chart and table.
import { diffDays, eachDay, monthOf, monthStart, monthEnd } from '../engine/days.mjs';
import { Figures, total } from '../engine/figures.mjs';
import { sum } from '../engine/money.mjs';
import { isMoney } from '../engine/units.mjs';
import { margin } from '../engine/simulation.mjs';
import { providerName } from '../providers/index.mjs';
import { ask, mainUnit } from './query.mjs';
import { coverage, markUnknown } from './spend.mjs';
import { contribution, revenueBucket, revenueCells } from './revenue.mjs';
import { needCurrency } from './input.mjs';
import { opportunities } from './savings.mjs';
import { readRecord } from './finance-records.mjs';

const snapshot = (cost, revenue) => {
  const sales = revenue?.sales ?? null;
  const left = cost == null ? null : revenue?.contribution ?? null;
  return { cost, sales, fees: revenue?.fees ?? null, left, margin: margin(left, sales) };
};
function recorded(q, unit) {
  const { from, to, today } = q.period;
  const { projects, assignments } = q.book;
  const { currency, rates } = q.view;
  const { cells, unconverted } = revenueCells(q.app, { from, to, today, projects, assignments, currency, rates });
  const matches = (r) => !q.filter.project || q.filter.project.includes(r.project);
  const costs = q.cells.filter((c) => c.unit === unit);
  const sales = cells.filter((r) => !r.expected && r.unit === unit && matches(r));
  const cost = total(costs).units.get(unit)?.net ?? null;
  const group = revenueBucket();
  for (const r of sales) group.add(r);
  const partial = coverage(q).length > 0 || costs.some((c) => c.class === 'incomplete') ||
    q.book.unconverted.some(q.matches) || unconverted.some(matches);
  return { costs, sales, partial, summary: snapshot(cost, group.read(cost)) };
}

function series(q, data) {
  const { from, through, today } = q.period;
  const dateKey = (day) => data.monthly ? monthStart(day) : day;
  const rows = new Map();
  for (const day of eachDay(from, through)) {
    const key = dateKey(day);
    if (!rows.has(key)) rows.set(key, { day, costs: [], sales: [], gap: false, early: false, i: rows.size });
  }
  if (!rows.size) return [];
  for (const c of data.costs) rows.get(dateKey(c.day))?.costs.push(c);
  for (const r of data.sales) rows.get(dateKey(r.day))?.sales.push(r);
  markUnknown(q, [...rows.values()], (day) => rows.get(dateKey(day))?.i ?? rows.size - 1);
  const running = revenueBucket();
  const accumulated = new Figures();
  let any = false;
  let gap = false;
  return [...rows.values()].map((p) => {
    const daily = revenueBucket();
    const figures = new Figures();
    for (const c of p.costs) { figures.add(c); accumulated.add(c); any = true; }
    for (const r of p.sales) { daily.add(r); running.add(r); }
    const cost = p.costs.length ? figures.net : null;
    const soFar = any ? accumulated.net : null;
    const missing = p.gap || p.early || figures.classes.incomplete !== undefined;
    gap ||= missing;
    return { day: p.day, today: p.day === today, partial: missing, gap,
      daily: snapshot(cost, daily.read(cost)), running: snapshot(soFar, running.read(soFar)) };
  });
}

// Both sides of a money flow must balance down to the last billionth. A net loss
// is a funding gap, never additional sales. Avoid implying a mix when sales have reversals.
function flowFor({ sales, cost, fees, left }, ranking) {
  if (sales == null || sales <= 0n || left == null || cost < 0n || fees < 0n) return null;
  const sources = ranking.filter((p) => p.sales > 0n).sort((a, b) => a.sales > b.sales ? -1 : a.sales < b.sales ? 1 : 0);
  const detail = sum(sources.map((p) => p.sales)) === sales;
  const count = left < 0n ? 2 : 3;
  const incoming = detail ? sources.slice(0, sources.length > count ? count - 1 : count)
    .map(({ key, name, icon, color, sales: value }) => ({ key, name, icon, color, value, kind: 'project' })) : [{ name: 'Sales', value: sales, kind: 'sales' }];
  if (detail && incoming.length < sources.length) {
    incoming.push({ name: 'Other projects', value: sum(sources.slice(incoming.length).map((r) => r.sales)), kind: 'sales' });
  }
  if (left < 0n) incoming.push({ name: 'Shortfall', value: -left, kind: 'loss' });
  const outgoing = [
    { name: 'Contribution', value: left, kind: 'left' },
    { name: 'Expenses', value: cost, kind: 'cost' },
    { name: 'Payment fees', value: fees, kind: 'fees' },
  ].filter((r) => r.value > 0n);
  const combined = sum(incoming.map((r) => r.value));
  if (sum(outgoing.map((r) => r.value)) !== combined) return null;
  return { incoming, outgoing, total: combined };
}

export function dashboard(app, { unit: chosen, ...params } = {}) {
  const q = ask(app, params);
  const { period, book } = q;
  const money = contribution(app, params);
  const available = money.units.map((u) => u.unit).filter(isMoney);
  const preferred = mainUnit(q);
  const unit = chosen ? needCurrency(chosen) : available.includes(preferred) || q.view.currency ? preferred : available[0] ?? preferred;
  const data = recorded(q, unit);
  data.monthly = diffDays(period.from, period.through) >= 92;
  const previous = period.before ? recorded(ask(app, { ...period.before, project: params.project, currency: params.currency }), unit) : null;
  const compared = period.compare && period.compare.to !== period.through
    ? recorded(ask(app, { ...period.compare, project: params.project, currency: params.currency }), unit) : data;
  const byProvider = new Map();
  const byProject = new Map();
  const named = (id) => book.projects.get(id)?.uid ?? 'none';
  for (const c of data.costs) {
    const provider = c.provider ?? 'fixed';
    if (!byProvider.has(provider)) byProvider.set(provider, new Figures());
    byProvider.get(provider).add(c);
    const key = named(c.project);
    if (!byProject.has(key)) byProject.set(key, new Figures());
    byProject.get(key).add(c);
  }
  const services = [...byProvider].map(([key, f]) => ({ key, name: key === 'fixed' ? 'Fixed costs' : providerName(key), amount: f.net }))
    .sort((a, b) => a.amount > b.amount ? -1 : a.amount < b.amount ? 1 : 0);
  const earned = new Set(data.sales.filter((r) => r.type !== 'fee').map((r) => named(r.project)));
  const ranking = money.projects.flatMap(({ project, units }) => {
    const u = units.find((r) => r.unit === unit);
    if (!u || (!byProject.has(project.key) && !earned.has(project.key))) return [];
    return [{ ...project, ...snapshot(byProject.get(project.key)?.net ?? null, earned.has(project.key) ? u : null) }];
  }).sort((a, b) => a.left === b.left ? 0 : b.left === null || (a.left !== null && a.left > b.left) ? -1 : 1);
  const month = monthOf(period.from);
  const whole = period.from === monthStart(period.from) && period.to === monthEnd(period.from);
  const allocation = whole && !Array.isArray(params.project) && readRecord(app, 'usage', [unit, params.project ?? '', month].join('/'));
  const ideas = opportunities(app).ideas.filter((i) => !params.project || i.shares.some((s) => s.project === params.project && s.share === 1000000));
  const suggestions = ideas.filter((i) => i.unit === unit).sort((a, b) => a.monthly > b.monthly ? -1 : a.monthly < b.monthly ? 1 : 0);
  const u = money.units.find((r) => r.unit === unit);
  return { unit, available, period, view: q.view, summary: data.summary, partial: data.partial,
    sources: [...new Set(data.costs.map((c) => c.class))], prior: previous?.summary ?? null, compared: compared.summary,
    comparisonPartial: compared.partial || previous?.partial || !previous, monthly: data.monthly,
    points: series(q, data), ranking, flow: flowFor(data.summary, ranking), services, forecast: u?.forecastCost ?? null, breakEven: u?.breakEven?.sales ?? null,
    customer: allocation?.summary ? { ...allocation.summary, measure: allocation.measure, basis: allocation.basis } : null,
    opportunity: suggestions.length ? { name: suggestions[0].name, title: suggestions[0].title, monthly: suggestions[0].monthly, count: suggestions.length } : null };
}
