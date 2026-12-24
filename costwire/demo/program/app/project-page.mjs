// The list of projects, and everything about one of them on one page.

import { loadProjects } from '../store/book.mjs';
import { total } from '../engine/figures.mjs';
import { isMoney } from '../engine/units.mjs';
import { PROVIDERS, providerName } from '../providers/index.mjs';
import { openAlerts } from './alerts.mjs';
import { listBudgets } from './budgets.mjs';
import { listExpenses } from './expenses.mjs';
import { findProject, suggestions } from './projects.mjs';
import { ask, orderUnits } from './query.mjs';
import { contribution, hasRevenue } from './revenue.mjs';
import { rowsBy, spend } from './spend.mjs';

const face = (p) => ({ key: p.uid, name: p.name, color: p.color, icon: p.icon });

/** Every project with its figures for a period, the ones without spend included. */
export function listProjects(app, params = {}) {
  const { store } = app;
  const s = spend(app, { ...params, group: 'project' });
  const all = loadProjects(store);
  const rows = new Map(s.rows.map((r) => [r.key, r]));
  const sources = new Map();
  for (const { id, n } of store.all('SELECT project_id AS id, COUNT(*) AS n FROM assignments WHERE project_id IS NOT NULL GROUP BY project_id')) {
    const { target } = all.get(id);
    sources.set(target, (sources.get(target) ?? 0) + n);
  }
  // The most urgent budget comes first, and of several a project has it is the one to show here.
  const budgets = new Map();
  for (const b of listBudgets(app)) if (b.scope === 'project' && !budgets.has(b.target.key)) budgets.set(b.target.key, b);
  const money = hasRevenue(store) ? new Map(contribution(app, params).projects.map((p) => [p.project.key, p.units])) : null;
  const projects = [...all.values()].filter((p) => !p.merged_into).map((p) => ({
    ...face(p), description: p.description, status: p.status, origin: p.origin, createdAt: p.created_at,
    includes: [...all.values()].filter((o) => o.merged_into && o.target === p.id).map(face),
    sources: sources.get(p.id) ?? 0, units: rows.get(p.uid)?.units ?? [], budget: budgets.get(p.uid) ?? null, money: money?.get(p.uid) ?? null,
  }));
  return { period: s.period, main: s.main, view: s.view, units: s.units, projects, unassigned: rows.get('none') ?? null, suggestions: suggestions(app), hasRevenue: Boolean(money), coverage: s.coverage, unconverted: s.unconverted, unconvertedAhead: s.unconvertedAhead };
}

const HOW = {
  manual: { id: 'manual', name: 'Assigned by you', about: 'You said that it belongs here.' },
  imported: { id: 'imported', name: 'From an imported project map', about: 'The file says that it belongs here.' },
  matched: { id: 'matched', name: 'Matched by name', about: 'It has the name of the project, so CostWire put it here.' },
  entered: { id: 'entered', name: 'Fixed costs you entered', about: 'You said which project pays for it.' },
};

export function projectPage(app, uid, params = {}) {
  const { store } = app;
  const p = findProject(app, uid);
  const all = loadProjects(store);
  const target = all.get(all.get(p.id).target);
  if (target.id !== p.id) return { movedTo: face(target), project: face(p) };

  const own = { ...params, project: p.uid };
  const main = spend(app, { ...own, group: 'provider' });
  const q = ask(app, own);
  const by = (group) => rowsBy(q, group);
  const { cells } = q;

  // How each dollar came to belong here. The bill is one thing, whose it is another.
  const how = new Map();
  for (const c of cells) {
    const id = c.kind === 'fixed' ? 'entered' : c.basis ?? 'manual';
    const key = `${id}\n${c.unit}`;
    how.set(key, (how.get(key) ?? 0n) + c.amount - c.covered);
  }

  const accounts = new Map(store.all('SELECT a.id, a.uid, a.name, a.provider, s.last_good_at FROM accounts a LEFT JOIN account_sync s ON s.account_id = a.id').map((a) => [a.id, a]));
  const inUse = new Set(cells.map((c) => c.account).filter((id) => id !== null));
  const members = [...all.values()].filter((o) => o.target === p.id).map((o) => o.id);
  const marks = members.map(() => '?').join(', ');
  const assigned = store.all(`SELECT x.*, s.name AS source_name, s.ref, s.kind, COALESCE(s.account_id, x.account_id) AS account FROM assignments x LEFT JOIN sources s ON s.id = x.source_id WHERE x.project_id IN (${marks}) ORDER BY x.id`, ...members);
  const loose = total(q.book.cells.filter((c) => c.project === null && isMoney(c.unit)));
  const year = spend(app, { project: p.uid, period: '12m', interval: 'month', group: 'provider', stack: true });

  return {
    project: { ...face(p), description: p.description, status: p.status, origin: p.origin, createdAt: p.created_at, includes: members.filter((id) => id !== p.id).map((id) => face(all.get(id))) },
    period: main.period, view: main.view, main: main.main, units: main.units, interval: main.interval, series: main.series, coverage: main.coverage, unconverted: main.unconverted, unconvertedAhead: main.unconvertedAhead,
    providers: main.rows, accounts: by('account'), sources: by('source'), environments: by('environment'), items: by('item').slice(0, 12),
    months: { ...year.series, providers: year.rows.map(({ key, name }) => ({ key, name })) },
    budgets: listBudgets(app).filter((b) => b.scope === 'project' && b.target.key === p.uid),
    money: hasRevenue(store) ? contribution(app, own) : null,
    attribution: [...how].map(([key, net]) => ({ ...HOW[key.split('\n')[0]], unit: key.split('\n')[1], net })).sort((a, b) => (b.net > a.net ? 1 : -1)),
    assigned: assigned.map((x) => ({
      key: x.source_id === null ? `account:${accounts.get(x.account_id).uid}` : `source:${x.source_id}`, kind: x.source_id === null ? 'account' : x.kind, name: x.source_id === null ? accounts.get(x.account_id).name : x.source_name || x.ref,
      ref: x.ref ?? null, account: accounts.get(x.account).name, provider: accounts.get(x.account).provider, providerName: providerName(accounts.get(x.account).provider), share: x.share, environment: x.environment, from: x.from_day, until: x.until_day, origin: x.origin,
      through: members[0] !== x.project_id && x.project_id !== p.id ? all.get(x.project_id).name : null,
    })),
    expenses: listExpenses(app).expenses.filter((e) => e.shares.some((s) => members.some((id) => all.get(id).uid === s.project))),
    unassigned: orderUnits(loose, main.main).map((unit) => ({ unit, net: loose.unit(unit).net })).filter((u) => u.net !== 0n),
    suggestions: suggestions(app).filter((s) => s.project.key === p.uid),
    freshness: [...new Set([...inUse, ...assigned.map((x) => x.account)])].map((id) => ({ account: accounts.get(id).uid, name: accounts.get(id).name, provider: accounts.get(id).provider, lastGoodAt: accounts.get(id).last_good_at })),
    alerts: openAlerts(app).filter((a) => a.scope.project === p.uid),
    limits: [...new Set([...inUse].map((id) => accounts.get(id).provider))].flatMap((id) => (PROVIDERS.get(id)?.limits ?? []).map((text) => ({ provider: providerName(id), text }))),
  };
}

