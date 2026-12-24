// Projects, and which spend belongs to them.
//
// Nothing here changes what a provider billed. It only decides whose it is, so every change can
// be previewed first and undone later: each one is stored with the rows it touched, before and
// after.

import { divRound, parseAmount } from '../engine/money.mjs';
import { addDays, dayOf, isDay, minDay, monthStart } from '../engine/days.mjs';
import { groupBy } from '../engine/figures.mjs';
import { autoAssign, isGeneric, matchKey, suggestions as suggest, validOn } from '../engine/attribution.mjs';
import { loadAssignments, loadProjects } from '../store/book.mjs';
import { PROVIDERS, providerName } from '../providers/index.mjs';
import { notFound, UserError } from './errors.mjs';
import { ENVIRONMENTS } from './input.mjs';

export const COLORS = ['blue', 'teal', 'green', 'lime', 'yellow', 'orange', 'red', 'pink', 'purple', 'indigo', 'brown', 'gray'];
// Given to new projects in this order: next to each other these stay apart, for color-blind eyes too.
const GIVEN = ['blue', 'orange', 'teal', 'yellow', 'pink', 'green', 'purple', 'red', 'indigo', 'lime', 'brown'];
export const ICONS = [
  'box', 'globe', 'bot', 'chat', 'phone', 'mail', 'cart', 'card', 'code', 'terminal', 'database', 'server', 'cloud', 'chart', 'book', 'pen',
  'camera', 'video', 'music', 'game', 'map', 'truck', 'home', 'heart', 'tool', 'shield', 'key', 'bolt', 'star', 'leaf', 'flask', 'user',
];
const WHOLE = 1_000_000;
const KEEP_CHANGES = 200;

// What a source has to be to stand for an app of its own. A cloud service or a model is shared
// by many apps, so its name says nothing about whose money it is.
const SHARED_KINDS = new Set(['none', 'service', 'model', 'product', 'region', 'category', 'user']);

const rowByUid = (store, uid) => store.get('SELECT * FROM projects WHERE uid = ?', String(uid ?? ''));
export const findProject = (app, uid) => rowByUid(app.store, uid) ?? (() => { throw notFound('This project'); })();

const text = (value, max) => String(value ?? '').replace(/\p{Cc}+/gu, ' ').trim().slice(0, max);

function checkName(store, value, self = null) {
  const name = text(value, 120);
  if (!name) throw new UserError('Give the project a name.', { field: 'name' });
  const key = matchKey(name) || name;
  const twin = store.all('SELECT * FROM projects WHERE merged_into IS NULL').find((p) => p.id !== self && (matchKey(p.name) || p.name) === key);
  if (twin) {
    throw new UserError(twin.status === 'archived' ? `“${twin.name}” already exists, but it is archived. Restore it, or choose another name.` : `There is already a project called “${twin.name}”.`, { field: 'name', code: 'same_name' });
  }
  return name;
}

const oneOf = (list, value, field, what) => {
  if (value === undefined || value === null || value === '') return '';
  if (!list.includes(value)) throw new UserError(`CostWire has no ${what} called “${value}”.`, { field });
  return value;
};

/** The color used least so far, so new projects stay easy to tell apart. */
function nextColor(store) {
  const used = new Map(store.all("SELECT color, COUNT(*) AS n FROM projects WHERE status = 'active' AND merged_into IS NULL GROUP BY color").map((r) => [r.color, r.n]));
  return GIVEN.reduce((best, c) => ((used.get(c) ?? 0) < (used.get(best) ?? 0) ? c : best), GIVEN[0]);
}

function insertProject(app, { name, description, color, icon, origin = 'manual', archived = false }) {
  const at = app.now().toISOString();
  return app.store.insert('projects', {
    uid: app.store.newId('prj'), name, description: text(description, 2000), color: color || nextColor(app.store), icon: icon ?? '',
    status: archived ? 'archived' : 'active', origin, created_at: at, updated_at: at,
  });
}

const uidOf = (store, id) => store.get('SELECT uid FROM projects WHERE id = ?', id).uid;

export function createProject(app, input) {
  const { store } = app;
  return store.write(() => {
    const name = checkName(store, input.name);
    let id;
    record(app, `Created ${name}`, {}, () => {
      id = insertProject(app, { name, description: input.description, color: oneOf(COLORS, input.color, 'color', 'color'), icon: oneOf(ICONS, input.icon, 'icon', 'icon') });
      return { projects: [id] };
    });
    return { project: uidOf(store, id) };
  });
}

export function updateProject(app, uid, input) {
  const { store } = app;
  const p = findProject(app, uid);
  const change = {};
  if (input.name !== undefined) change.name = checkName(store, input.name, p.id);
  if (input.description !== undefined) change.description = text(input.description, 2000);
  if (input.color !== undefined) change.color = oneOf(COLORS, input.color, 'color', 'color');
  if (input.icon !== undefined) change.icon = oneOf(ICONS, input.icon, 'icon', 'icon');
  if (input.archived !== undefined) change.status = input.archived ? 'archived' : 'active';
  const what = change.name && change.name !== p.name ? `Renamed ${p.name} to ${change.name}`
    : change.status && change.status !== p.status ? `${change.status === 'archived' ? 'Archived' : 'Restored'} ${p.name}` : `Changed ${p.name}`;
  store.write(() => record(app, what, { projects: [p.id] }, () => {
    store.update('projects', p.id, { ...change, updated_at: app.now().toISOString() });
  }));
  return { project: p.uid };
}

/** Only a project nothing points at can be deleted. Everything else is archived instead. */
export function deleteProject(app, uid) {
  const { store } = app;
  const p = findProject(app, uid);
  const uses = usesOf(store, p.id);
  if (uses.length) throw new UserError(`“${p.name}” still has ${uses.join(', ')}. Archive it instead, or move those first.`, { code: 'in_use' });
  store.write(() => record(app, `Deleted ${p.name}`, { projects: [p.id] }, () => {
    store.run('DELETE FROM projects WHERE id = ?', p.id);
  }));
}

function usesOf(store, id) {
  const count = (sql, ...params) => store.get(sql, ...params).n;
  const uid = uidOf(store, id);
  return [
    [count('SELECT COUNT(*) AS n FROM assignments WHERE project_id = ?', id), 'source', 'sources'],
    [count('SELECT COUNT(*) AS n FROM expense_shares WHERE project_id = ?', id), 'fixed cost', 'fixed costs'],
    [count('SELECT COUNT(*) AS n FROM revenue WHERE project_id = ?', id), 'revenue entry', 'revenue entries'],
    [count("SELECT COUNT(*) AS n FROM budgets WHERE scope = 'project' AND target = ?", uid), 'budget', 'budgets'],
    [count("SELECT COUNT(*) AS n FROM credits WHERE scope = 'project' AND target = ?", String(id)), 'credit', 'credits'],
    [count('SELECT COUNT(*) AS n FROM projects WHERE merged_into = ?', id), 'merged project', 'merged projects'],
  ].filter(([n]) => n).map(([n, one, more]) => `${n} ${n === 1 ? one : more}`);
}

// ---- Undo ------------------------------------------------------------------------------------

const PROJECT_FIELDS = ['id', 'uid', 'name', 'description', 'color', 'icon', 'status', 'merged_into', 'origin', 'created_at'];
const ASSIGNMENT_FIELDS = ['source_id', 'account_id', 'project_id', 'share', 'environment', 'from_day', 'until_day', 'origin'];
const pick = (row, fields) => Object.fromEntries(fields.map((f) => [f, row[f] ?? null]));

function snapshot(store, { projects = [], sources = [], accounts = [] }) {
  return {
    projects: projects.map((id) => {
      const row = store.get('SELECT * FROM projects WHERE id = ?', id);
      return { id, row: row ? pick(row, PROJECT_FIELDS) : null, rules: store.all('SELECT provider, value, environment FROM project_rules WHERE project_id = ? ORDER BY id', id).map((r) => ({ ...r })) };
    }),
    sources,
    accounts,
    assignments: [
      ...sources.flatMap((id) => store.all('SELECT * FROM assignments WHERE source_id = ? ORDER BY id', id)),
      ...accounts.flatMap((id) => store.all('SELECT * FROM assignments WHERE account_id = ? ORDER BY id', id)),
    ].map((row) => pick(row, ASSIGNMENT_FIELDS)),
  };
}

/**
 * Run a change and keep what it touched. `fn` may return ids of projects it created.
 */
function record(app, summary, scope, fn, { matched = false } = {}) {
  const { store } = app;
  const before = snapshot(store, scope);
  const created = fn()?.projects ?? [];
  before.projects.push(...created.map((id) => ({ id, row: null, rules: [] })));
  const after = snapshot(store, { ...scope, projects: [...(scope.projects ?? []), ...created] });
  if (JSON.stringify(before) === JSON.stringify(after)) return null;
  const id = store.insert('changes', { at: app.now().toISOString(), summary, before: JSON.stringify(before), after: JSON.stringify({ ...after, ...(matched ? { matched: true } : {}) }) });
  store.run('DELETE FROM changes WHERE id <= ?', id - KEEP_CHANGES);
  return id;
}

export const changes = (app, { limit = 50 } = {}) =>
  app.store.all('SELECT id, at, summary, undone_at FROM changes ORDER BY id DESC LIMIT ?', limit).map((c) => ({ id: c.id, at: c.at, summary: c.summary, undone: c.undone_at }));

/** Take a change back, or put it in again. Refused when something in it was changed since. */
export function undoChange(app, id, { redo = false } = {}) {
  const { store } = app;
  const change = store.get('SELECT * FROM changes WHERE id = ?', Number(id));
  if (!change) throw notFound('This change');
  if (Boolean(change.undone_at) !== redo) throw new UserError(redo ? 'This change is still in place.' : 'This change was already undone.', { code: 'conflict', status: 409 });
  const { matched, ...after } = JSON.parse(change.after);
  const before = JSON.parse(change.before);
  const [expected, wanted] = redo ? [before, after] : [after, before];

  store.write(() => {
    const scope = { projects: after.projects.map((p) => p.id), sources: after.sources, accounts: after.accounts };
    const now = snapshot(store, scope);
    if (matched && redo) now.assignments = now.assignments.filter((a) => a.project_id !== null); // the "leave it" marks from undoing
    if (JSON.stringify(now) !== JSON.stringify(expected)) {
      throw new UserError('Something in this change was changed again later. Undo the later change first.', { code: 'conflict', status: 409 });
    }
    const at = app.now().toISOString();
    for (const p of wanted.projects) if (p.row) putProject(store, p, at);
    for (const s of scope.sources) store.run('DELETE FROM assignments WHERE source_id = ?', s);
    for (const a of scope.accounts) store.run('DELETE FROM assignments WHERE account_id = ?', a);
    const known = new Set(store.all('SELECT id FROM sources').map((r) => r.id));
    for (const a of wanted.assignments) if (a.source_id === null || known.has(a.source_id)) store.insert('assignments', { ...a, created_at: at });
    for (const p of wanted.projects) {
      if (p.row) continue;
      const uses = store.get('SELECT 1 AS yes FROM projects WHERE id = ?', p.id) ? usesOf(store, p.id) : [];
      if (uses.length) throw new UserError(`“${expected.projects.find((x) => x.id === p.id).row.name}” has ${uses.join(', ')} by now. Move those first.`, { code: 'conflict', status: 409 });
      store.run('DELETE FROM projects WHERE id = ?', p.id);
    }
    // Undoing a match means "no": otherwise the next sync would make the same match again.
    if (matched && !redo) for (const s of scope.sources) if (known.has(s)) store.insert('assignments', { source_id: s, project_id: null, origin: 'manual', created_at: at });
    store.update('changes', change.id, { undone_at: redo ? null : at });
  });
}

function putProject(store, { id, row, rules }, at) {
  if (store.get('SELECT 1 AS yes FROM projects WHERE id = ?', id)) store.update('projects', id, { ...row, updated_at: at });
  else store.insert('projects', { ...row, updated_at: at });
  store.run('DELETE FROM project_rules WHERE project_id = ?', id);
  for (const r of rules) store.insert('project_rules', { project_id: id, ...r });
}

// ---- Who pays for what -----------------------------------------------------------------------

/** 'source:12' and 'account:acc_…' as rows. */
function readItems(store, items) {
  const list = [].concat(items ?? []);
  if (!list.length) throw new UserError('Choose at least one source.', { field: 'items' });
  return list.map((item) => {
    const [kind, id] = String(item).split(':');
    const row = kind === 'source' ? store.get('SELECT s.id, s.name, s.kind, a.name AS account FROM sources s JOIN accounts a ON a.id = s.account_id WHERE s.id = ?', Number(id))
      : kind === 'account' ? store.get('SELECT id, name FROM accounts WHERE uid = ?', id) : null;
    if (!row) throw notFound('One of the chosen sources');
    return { kind, id: row.id, name: row.kind === 'none' ? row.account : row.name };
  });
}

/** '33.33' percent → 333300 millionths. */
export function readShare(value) {
  let share;
  try {
    share = divRound(parseAmount(value), 100_000n);
  } catch {
    share = 0n;
  }
  if (share <= 0n || share > BigInt(WHOLE)) throw new UserError('A share is a percentage above 0 and up to 100.', { field: 'share' });
  return Number(share);
}

export function readShares(store, to) {
  const list = [].concat(to ?? []);
  const seen = new Set();
  const shares = list.map((t) => {
    if (t === null || typeof t !== 'object') throw new UserError('Every share needs a project and a percentage.', { field: 'share' });
    const project = t.project === null || t.project === 'none' ? null : rowByUid(store, t.project);
    if (project === undefined) throw notFound('This project');
    if (project && seen.has(project.id)) throw new UserError(`“${project.name}” is in the list twice.`, { field: 'share' });
    if (project) seen.add(project.id);
    const environment = t.environment || null;
    if (environment && !ENVIRONMENTS.includes(environment)) throw new UserError('An environment is production, staging or development.', { field: 'environment' });
    return { project_id: project?.id ?? null, share: t.share === undefined || t.share === null || t.share === '' ? null : readShare(t.share), environment, name: project?.name ?? 'Unassigned' };
  });
  // Shares left empty get an equal part of what the others leave.
  const open = shares.filter((s) => s.share === null);
  const given = shares.reduce((sum, s) => sum + (s.share ?? 0), 0);
  if (given > WHOLE || (open.length && given >= WHOLE)) throw new UserError('The shares add up to more than 100%.', { field: 'share' });
  open.forEach((s, i) => { s.share = Math.floor((WHOLE - given) / open.length) + (i < (WHOLE - given) % open.length ? 1 : 0); });
  return shares;
}

/** An item's assignments once new shares apply from a day on (null: for all of its history). */
function nextRows(rows, shares, from) {
  const kept = from === null ? [] : rows.filter((r) => !r.from_day || r.from_day < from).map((r) => (!r.until_day || r.until_day > from ? { ...r, until_day: from } : r));
  return [...kept, ...shares.map((s) => ({ project_id: s.project_id, share: s.share, environment: s.environment, from_day: from, until_day: null, origin: 'manual' }))];
}

function readChange(app, { items, to, from = null }) {
  const { store } = app;
  if (from && !isDay(from)) throw new UserError('The day looks like 2026-12-31.', { field: 'from' });
  return { items: readItems(store, items), shares: readShares(store, to), from: from || null };
}

const rowsOf = (store, item) => store.all(`SELECT * FROM assignments WHERE ${item.kind}_id = ? ORDER BY id`, item.id).map((r) => pick(r, ASSIGNMENT_FIELDS));

function putRows(store, item, rows, at) {
  store.run(`DELETE FROM assignments WHERE ${item.kind}_id = ?`, item.id);
  for (const r of rows) store.insert('assignments', { ...r, [`${item.kind}_id`]: item.id, created_at: at });
}

const listNames = (names) => (names.length <= 2 ? names.join(' and ') : `${names[0]} and ${names.length - 1} more`);

/**
 * Give sources or whole accounts to one or more projects.
 *
 * @param {{ items: string[], to: Array<{ project: string|null, share?: string|number, environment?: string }>, from?: string|null }} change
 *   items  'source:12' or 'account:acc_…'
 *   to     empty: back to what the account says, or to unassigned
 *   from   the first day it applies to; null changes all of the history
 */
export function assign(app, change) {
  const { store } = app;
  const { items, shares, from } = readChange(app, change);
  return store.write(() => {
    const at = app.now().toISOString();
    const target = shares.length ? `to ${listNames(shares.map((s) => s.name))}` : 'back to unassigned';
    const id = record(app, `Moved ${listNames(items.map((i) => i.name))} ${target}`, scopeOf(items), () => {
      for (const item of items) putRows(store, item, nextRows(rowsOf(store, item), shares, from), at);
    });
    return { change: id };
  });
}

const scopeOf = (items) => ({ sources: items.filter((i) => i.kind === 'source').map((i) => i.id), accounts: items.filter((i) => i.kind === 'account').map((i) => i.id) });

/** The same change, worked out over everything recorded, without saving anything. */
export function previewAssign(app, change) {
  const { store } = app;
  const { items, shares, from } = readChange(app, change);
  const now = app.now();
  const today = dayOf(now);
  const first = store.get('SELECT MIN(day) AS day FROM entries').day ?? today;
  const query = { from: minDay(first, today), to: today, now };
  const projects = loadProjects(store);
  const assignments = loadAssignments(store, projects);
  for (const item of items) {
    const map = item.kind === 'source' ? assignments.own : assignments.inherited;
    map.set(item.id, nextRows(rowsOf(store, item), shares, from).map((r) => ({
      project: r.project_id === null ? null : projects.get(r.project_id)?.target ?? null, share: r.share, environment: r.environment, from: r.from_day, until: r.until_day, origin: r.origin,
    })));
  }
  const before = app.book(query);
  const after = app.book({ ...query, assignments });
  const month = monthStart(today);
  const moves = (cells) => ({ all: groupBy(cells, (c) => c.project), month: groupBy(cells.filter((c) => c.day >= month), (c) => c.project) });
  const [a, b] = [moves(before.cells), moves(after.cells)];

  const rows = [];
  for (const id of new Set([...a.all.keys(), ...b.all.keys()])) {
    const units = new Set([...(a.all.get(id)?.units.keys() ?? []), ...(b.all.get(id)?.units.keys() ?? [])]);
    for (const unit of units) {
      const net = (groups) => groups.get(id)?.units.get(unit)?.net ?? 0n;
      const line = { before: net(a.all), after: net(b.all), monthBefore: net(a.month), monthAfter: net(b.month) };
      if (line.before === line.after && line.monthBefore === line.monthAfter) continue;
      const p = projects.get(id);
      rows.push({ project: p ? { key: p.uid, name: p.name, color: p.color, icon: p.icon } : { key: 'none', name: 'Unassigned' }, unit, ...line });
    }
  }
  rows.sort((x, y) => (y.after - y.before > x.after - x.before ? 1 : -1));
  const days = new Set();
  const key = (c) => `${c.day}\n${c.source}\n${c.unit}\n${c.kind}\n${c.class}\n${c.project}`;
  const old = new Map(before.cells.map((c) => [key(c), c.amount]));
  for (const c of after.cells) if (old.get(key(c)) !== c.amount) days.add(c.day);
  return { items: items.map((i) => i.name), from, first, rows, days: days.size };
}

// ---- Merge, separate, split ------------------------------------------------------------------

export function mergeProjects(app, { from, into }) {
  const { store } = app;
  const target = findProject(app, into);
  const list = [].concat(from ?? []).map((uid) => findProject(app, uid));
  if (!list.length) throw new UserError('Choose a project to merge.', { field: 'from' });
  const all = loadProjects(store);
  if (target.merged_into) throw new UserError(`“${target.name}” is part of another project already.`, { field: 'into' });
  for (const p of list) {
    if (p.id === target.id) throw new UserError('A project cannot be merged into itself.', { field: 'into' });
    if (all.get(target.id).target === p.id) throw new UserError(`“${target.name}” is already part of “${p.name}”.`, { field: 'into' });
  }
  store.write(() => record(app, `Merged ${listNames(list.map((p) => p.name))} into ${target.name}`, { projects: list.map((p) => p.id) }, () => {
    for (const p of list) store.update('projects', p.id, { merged_into: target.id, updated_at: app.now().toISOString() });
  }));
  return { project: target.uid };
}

/** Take a merged project out again. It gets back everything it had. */
export function separateProject(app, uid) {
  const { store } = app;
  const p = findProject(app, uid);
  if (!p.merged_into) throw new UserError(`“${p.name}” is not merged into another project.`);
  const twin = store.all('SELECT name FROM projects WHERE merged_into IS NULL').find((o) => matchKey(o.name) === matchKey(p.name));
  store.write(() => record(app, `Separated ${p.name}`, { projects: [p.id] }, () => {
    store.update('projects', p.id, { merged_into: null, ...(twin ? { name: `${p.name} (2)` } : {}), updated_at: app.now().toISOString() });
  }));
  return { project: p.uid };
}

/** Move some of a project's sources into a new project. */
export function splitProject(app, uid, { name, items, from = null, color, icon }) {
  const { store } = app;
  const p = findProject(app, uid);
  return store.write(() => {
    const clean = checkName(store, name);
    const chosen = readItems(store, items);
    const at = app.now().toISOString();
    let id;
    record(app, `Split ${clean} from ${p.name}`, scopeOf(chosen), () => {
      id = insertProject(app, { name: clean, color: oneOf(COLORS, color, 'color', 'color'), icon: oneOf(ICONS, icon, 'icon', 'icon') });
      for (const item of chosen) {
        // Shares held by other projects stay as they are.
        const rows = rowsOf(store, item);
        const mine = rows.filter((r) => r.project_id === p.id);
        const next = mine.length ? rows.flatMap((r) => {
          if (r.project_id !== p.id) return [r];
          if (!from || (r.from_day && r.from_day >= from)) return [{ ...r, project_id: id, origin: 'manual' }];
          if (r.until_day && r.until_day <= from) return [r];
          return [{ ...r, until_day: from }, { ...r, project_id: id, from_day: from, origin: 'manual' }];
        }) : nextRows(rows, [{ project_id: id, share: WHOLE, environment: null }], from);
        putRows(store, item, next, at);
      }
      return { projects: [id] };
    });
    return { project: uidOf(store, id) };
  });
}

// ---- Matching by name ------------------------------------------------------------------------

// A name that is only an id says nothing. One from a file is a name, and the file had no id for it.
const idOf = (s) => (JSON.parse(s.detail).byName ? null : s.ref);
const allSources = (store) =>
  store.all("SELECT s.id, s.account_id AS account, s.kind, s.ref, s.name, s.detail, a.provider FROM sources s JOIN accounts a ON a.id = s.account_id WHERE a.status <> 'archived' ORDER BY s.id")
    .map((s) => ({ ...s, ref: idOf(s), placeholder: SHARED_KINDS.has(s.kind), providerName: providerName(s.provider) }));

/** Active projects with the names of everything merged into them. */
function namedProjects(store) {
  const all = [...loadProjects(store).values()];
  return all.filter((p) => !p.merged_into && p.status === 'active')
    .map((p) => ({ id: p.id, uid: p.uid, name: p.name, aliases: all.filter((o) => o.id !== p.id && o.target === p.id).map((o) => o.name) }));
}

/**
 * Called after every sync. Gives new sources a project when their name leaves no doubt, and
 * nothing else. Sources someone already decided about, and sources in an account that belongs
 * to a project as a whole, are left alone, and so are the ones in `leave`.
 */
export function matchProjects(app, { leave = [] } = {}) {
  const { store } = app;
  if (store.setting('auto_projects', true) === false) return null;
  const sources = allSources(store);
  const decided = new Set([...leave, ...store.all('SELECT DISTINCT source_id AS id FROM assignments WHERE source_id IS NOT NULL').map((r) => r.id)]);
  const taken = new Set(store.all('SELECT DISTINCT account_id AS id FROM assignments WHERE account_id IS NOT NULL').map((r) => r.id));
  for (const s of sources) if (taken.has(s.account)) decided.add(s.id);
  if (sources.every((s) => s.placeholder || decided.has(s.id))) return null;

  const projects = namedProjects(store);
  const targets = loadProjects(store);
  const ruled = [];
  for (const rule of store.all('SELECT * FROM project_rules ORDER BY id')) {
    for (const s of sources) {
      if (decided.has(s.id) || (rule.provider && rule.provider !== s.provider)) continue;
      if (s.ref !== rule.value && matchKey(s.name) !== matchKey(rule.value)) continue;
      decided.add(s.id);
      ruled.push({ source: s.id, project: targets.get(rule.project_id).target, environment: rule.environment });
    }
  }
  const { assign: known, create } = autoAssign(sources, projects, decided);
  if (!ruled.length && !known.length && !create.length) return null;

  return store.write(() => {
    const at = app.now().toISOString();
    const put = (source, project, origin, environment = null) => store.insert('assignments', { source_id: source, project_id: project, environment, origin, created_at: at });
    const ids = [...ruled, ...known].map((a) => a.source).concat(create.flatMap((c) => c.sources));
    return record(app, `Matched ${ids.length} ${ids.length === 1 ? 'source' : 'sources'} by name`, { sources: ids }, () => {
      for (const r of ruled) put(r.source, r.project, 'imported', r.environment);
      for (const a of known) put(a.source, a.project, 'matched');
      return { projects: create.map((c) => {
        const id = insertProject(app, { name: c.name.slice(0, 120), origin: 'matched' });
        for (const s of c.sources) put(s, id, 'matched');
        return id;
      }) };
    }, { matched: true });
  });
}

/** Matches that need a person, with the reason for each. */
export function suggestions(app) {
  const { store } = app;
  const dismissed = new Set(store.setting('dismissed_matches', []));
  const own = new Map(store.all('SELECT source_id, project_id FROM assignments WHERE source_id IS NOT NULL').map((r) => [r.source_id, r.project_id]));
  const targets = loadProjects(store);
  const assignedTo = new Map([...own].map(([s, p]) => [s, p === null ? null : targets.get(p).target]));
  const sources = allSources(store);
  const byId = new Map(sources.map((s) => [s.id, s]));
  return suggest(sources, namedProjects(store), assignedTo)
    .map((s) => ({ ...s, id: `${s.source}:${targets.get(s.project).uid}` }))
    .filter((s) => !dismissed.has(s.id) && !(own.has(s.source) && own.get(s.source) === null))
    .map((s) => ({
      id: s.id, kind: s.kind, reason: s.reason, environment: s.environment ?? null,
      source: { key: String(s.source), name: byId.get(s.source).name, provider: byId.get(s.source).provider, providerName: byId.get(s.source).providerName },
      project: { key: targets.get(s.project).uid, name: targets.get(s.project).name, color: targets.get(s.project).color, icon: targets.get(s.project).icon },
    }));
}

export function answerSuggestion(app, id, accept) {
  const { store } = app;
  const found = suggestions(app).find((s) => s.id === id);
  if (!found) throw notFound('This suggestion');
  if (accept) return assign(app, { items: [`source:${found.source.key}`], to: [{ project: found.project.key, environment: found.environment }] });
  store.write(() => store.setSetting('dismissed_matches', [...store.setting('dismissed_matches', []), id].slice(-500)));
  return {};
}

// ---- The whole map ---------------------------------------------------------------------------

/** Every source and account with whose it is and what it cost lately, for the assignment page. */
export function mapping(app) {
  const { store } = app;
  const now = app.now();
  const today = dayOf(now);
  const book = app.book({ from: addDays(today, -29), to: today, now });
  const spent = groupBy(book.cells, (c) => c.source ?? undefined);
  const byAccount = groupBy(book.cells, (c) => c.account ?? undefined);
  const { own, inherited } = book.assignments;
  const show = (list) => (list ?? []).map((a) => ({ project: a.project === null ? null : book.projects.get(a.project).uid, name: a.project === null ? 'Unassigned' : book.projects.get(a.project).name, share: a.share, environment: a.environment, from: a.from, until: a.until, origin: a.origin }));
  const amounts = (totals) => [...(totals?.units ?? [])].map(([unit, f]) => ({ unit, net: f.net }));

  const accounts = [...book.accounts.values()].filter((a) => a.status !== 'archived' || inherited.has(a.id));
  const sources = store.all('SELECT * FROM sources ORDER BY id').filter((s) => book.accounts.has(s.account_id));
  return {
    from: book.from, to: book.to,
    accounts: accounts.map((a) => ({
      key: `account:${a.uid}`, uid: a.uid, name: a.name, provider: a.provider, providerName: providerName(a.provider), environment: a.environment, status: a.status,
      assigned: show(inherited.get(a.id)), spend: amounts(byAccount.get(a.id)),
    })),
    sources: sources.filter((s) => s.kind !== 'none' || spent.has(s.id)).map((s) => {
      const a = book.accounts.get(s.account_id);
      return {
        key: `source:${s.id}`, id: s.id, kind: s.kind, ref: s.ref, name: s.kind === 'none' ? `${a.name}, not split` : s.name || s.ref,
        account: a.uid, accountName: a.name, provider: a.provider, providerName: providerName(a.provider),
        environment: JSON.parse(s.detail).environment ?? null, firstSeen: s.first_seen, lastSeen: s.last_seen,
        generic: s.kind !== 'none' && isGeneric(s.name, { ref: idOf(s), providerName: providerName(a.provider) }),
        assigned: show(own.get(s.id)), inherits: !validOn(own.get(s.id), today).length && inherited.has(a.id), spend: amounts(spent.get(s.id)),
      };
    }),
  };
}

// ---- Export and import -----------------------------------------------------------------------

const FORMAT = 'costwire-projects';

/** The whole map as a file that can be read into another CostWire, or edited by hand. */
export function exportMapping(app) {
  const { store } = app;
  const projects = store.all('SELECT * FROM projects ORDER BY id');
  const names = new Map(projects.map((p) => [p.id, p.name]));
  const accounts = new Map(store.all('SELECT * FROM accounts').map((a) => [a.id, a]));
  const sources = new Map(store.all('SELECT * FROM sources').map((s) => [s.id, s]));
  const accountRef = (a) => ({ provider: a.provider, account: a.name, ...(a.identity && !app.readOnly ? { accountId: a.identity } : {}) });
  const membersOf = (id) => store.all('SELECT * FROM assignments WHERE project_id IS ? ORDER BY id', id).map((r) => {
    const s = r.source_id === null ? null : sources.get(r.source_id);
    return {
      ...accountRef(accounts.get(s ? s.account_id : r.account_id)),
      ...(s ? { kind: s.kind, id: s.ref, name: s.name } : { kind: 'account' }),
      ...(r.share === WHOLE ? {} : { percent: r.share / 10_000 }),
      ...(r.environment ? { environment: r.environment } : {}),
      ...(r.from_day ? { from: r.from_day } : {}),
      ...(r.until_day ? { until: r.until_day } : {}),
    };
  });
  return {
    format: FORMAT, version: 1, exportedAt: app.now().toISOString(),
    projects: projects.map((p) => ({
      name: p.name, ...(p.description ? { description: p.description } : {}), color: p.color, ...(p.icon ? { icon: p.icon } : {}),
      ...(p.status === 'archived' ? { archived: true } : {}), ...(p.merged_into ? { mergedInto: names.get(p.merged_into) } : {}),
      members: membersOf(p.id),
      rules: store.all('SELECT provider, value, environment FROM project_rules WHERE project_id = ? ORDER BY id', p.id).map((r) => ({ ...(r.provider ? { provider: r.provider } : {}), match: r.value, ...(r.environment ? { environment: r.environment } : {}) })),
    })),
    unassigned: membersOf(null),
  };
}

/** The format above, or a projects.json from CostWire 0.1.0, as one list. */
function readMapping(json) {
  const bad = (why) => new UserError(`This is not a project map CostWire can read: ${why}.`, { field: 'file' });
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw bad('it should be a JSON object');
  if (json.format === FORMAT) {
    if (json.version !== 1) throw bad(`it is version ${json.version}, this CostWire reads version 1`);
    if (!Array.isArray(json.projects)) throw bad('the list of projects is missing');
    return { projects: json.projects, unassigned: Array.isArray(json.unassigned) ? json.unassigned : [] };
  }
  const old = json.projects ?? json;
  if (typeof old !== 'object' || Array.isArray(old)) throw bad('the list of projects is missing');
  return {
    unassigned: [],
    projects: Object.entries(old).map(([name, links]) => {
      if (!links || typeof links !== 'object' || Array.isArray(links)) throw bad(`“${name}” should list its sources per provider`);
      return { name, rules: Object.entries(links).flatMap(([provider, refs]) => [].concat(refs).map((match) => ({ provider, match }))) };
    }),
  };
}

/**
 * Read a project map. `apply: false` only says what would happen. Names in the file win over
 * what is there: a project with the same name is reused, a listed source moves to it. What the
 * file does not mention stays as it is.
 */
export function importMapping(app, json, { apply = false } = {}) {
  const { store } = app;
  const file = readMapping(json);
  const report = { created: [], reused: [], moved: [], waiting: [], problems: [] };
  const existing = new Map(store.all('SELECT * FROM projects WHERE merged_into IS NULL').map((p) => [matchKey(p.name) || p.name, p]));
  const accounts = store.all('SELECT * FROM accounts');
  const sources = store.all('SELECT * FROM sources');
  const names = new Map(); // key → { row|null, entry }
  for (const entry of file.projects) {
    const name = text(entry?.name, 120);
    if (!name) {
      report.problems.push('A project without a name was skipped.');
      continue;
    }
    const key = matchKey(name) || name;
    if (names.has(key)) {
      report.problems.push(`“${name}” is in the file more than once. Only the first one is used.`);
      continue;
    }
    names.set(key, { name, entry, row: existing.get(key) ?? null });
    (existing.has(key) ? report.reused : report.created).push(name);
  }

  // Where each member of the file lives here.
  const find = (m) => {
    const inProvider = accounts.filter((a) => a.provider === m.provider);
    const account = inProvider.find((a) => m.accountId && a.identity === m.accountId) ?? inProvider.find((a) => a.name === m.account) ?? (inProvider.length === 1 ? inProvider[0] : null);
    if (!account) return null;
    if (m.kind === 'account') return { kind: 'account', id: account.id, name: account.name };
    const s = sources.find((x) => x.account_id === account.id && x.kind === m.kind && x.ref === m.id);
    return s ? { kind: 'source', id: s.id, name: s.name || s.ref } : null;
  };
  // A wrong value is refused even when what it is about is not here yet. It would only trip up later.
  const check = (part, label) => {
    const wrong = (what) => new UserError(`“${label}” ${what}`, { field: 'file' });
    if (part?.provider && typeof part.provider !== 'string') throw wrong('does not name a provider.');
    if (part?.environment && !ENVIRONMENTS.includes(part.environment)) throw wrong(`has an unknown environment. It can be ${ENVIRONMENTS.join(', ')}.`);
    if ((part?.from && !isDay(part.from)) || (part?.until && !isDay(part.until))) throw wrong('has a date CostWire cannot read.');
  };
  const plan = new Map(); // item key → { item, rows }
  const add = (member, project) => {
    const item = find(member ?? {});
    const label = String(member?.name || member?.id || member?.account || 'a source');
    check(member, label);
    if (!item) {
      report.waiting.push({ name: label, provider: member?.provider ?? null, project: project?.name ?? 'Unassigned' });
      return null;
    }
    const percent = member.percent === undefined ? WHOLE : readShare(member.percent);
    const key = `${item.kind}:${item.id}`;
    if (!plan.has(key)) plan.set(key, { item, rows: [] });
    plan.get(key).rows.push({ project, share: percent, environment: member.environment ?? null, from_day: member.from ?? null, until_day: member.until ?? null });
    return item;
  };
  for (const target of names.values()) {
    for (const m of [].concat(target.entry.members ?? [])) {
      const item = add(m, target);
      if (item) report.moved.push({ name: item.name, project: target.name });
      else if (m?.id && m?.provider) (target.rules ??= []).push({ provider: m.provider, value: String(m.id), environment: m.environment ?? null });
    }
    for (const r of [].concat(target.entry.rules ?? [])) {
      if (typeof r?.match !== 'string' || !r.match.trim()) continue;
      check(r, r.match);
      (target.rules ??= []).push({ provider: r.provider ?? null, value: r.match, environment: r.environment ?? null });
      for (const s of sources) {
        const account = accounts.find((a) => a.id === s.account_id);
        if ((r.provider && account.provider !== r.provider) || (s.ref !== r.match && matchKey(s.name) !== matchKey(r.match)) || s.kind === 'none' || plan.has(`source:${s.id}`)) continue;
        plan.set(`source:${s.id}`, { item: { kind: 'source', id: s.id, name: s.name || s.ref }, rows: [{ project: target, share: WHOLE, environment: r.environment ?? null, from_day: null, until_day: null }] });
        report.moved.push({ name: s.name || s.ref, project: target.name });
      }
    }
  }
  for (const m of file.unassigned) add(m, null);
  // More can only begin to belong to somebody on the first day of one of them.
  const givenOn = (rows, day) => rows.reduce((sum, r) => ((r.from_day ?? '') <= day && (!r.until_day || day < r.until_day) ? sum + r.share : sum), 0);
  for (const { item, rows } of plan.values()) {
    if (rows.some((r) => givenOn(rows, r.from_day ?? '') > WHOLE)) throw new UserError(`The shares of “${item.name}” add up to more than 100%.`, { field: 'file' });
  }
  // Where merged projects end up. A chain that leads back to itself is not a merge.
  const intoOf = (t) => (t.entry.mergedInto ? names.get(matchKey(t.entry.mergedInto) || t.entry.mergedInto) : null);
  for (const target of names.values()) {
    const seen = new Set([target]);
    for (let t = intoOf(target); t && target.into !== null; t = intoOf(t)) {
      if (seen.has(t)) {
        report.problems.push(`“${target.name}” is merged in a circle, so it was kept apart.`);
        target.into = null;
      }
      seen.add(t);
    }
    if (target.into !== null) target.into = intoOf(target);
  }
  if (!apply) return report;

  store.write(() => {
    const at = app.now().toISOString();
    const reused = [...names.values()].filter((n) => n.row).map((n) => n.row.id);
    const scope = { ...scopeOf([...plan.values()].map((p) => p.item)), projects: reused };
    report.change = record(app, `Imported a project map (${names.size} ${names.size === 1 ? 'project' : 'projects'})`, scope, () => {
      const created = [];
      for (const target of names.values()) {
        const { entry } = target;
        const look = { description: text(entry.description, 2000), color: COLORS.includes(entry.color) ? entry.color : '', icon: ICONS.includes(entry.icon) ? entry.icon : '' };
        if (target.row) {
          target.id = target.row.id;
          const change = Object.fromEntries(Object.entries(look).filter(([, v]) => v));
          store.update('projects', target.id, { ...change, status: entry.archived ? 'archived' : 'active', updated_at: at });
        } else {
          target.id = insertProject(app, { name: target.name, ...look, origin: 'imported', archived: Boolean(entry.archived) });
          created.push(target.id);
        }
        for (const r of target.rules ?? []) store.run('INSERT INTO project_rules (project_id, provider, value, environment) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', target.id, r.provider, r.value, r.environment);
      }
      for (const target of names.values()) {
        if (target.into) store.update('projects', target.id, { merged_into: target.into.id });
      }
      for (const { item, rows } of plan.values()) putRows(store, item, rows.map(({ project, ...r }) => ({ ...r, project_id: project?.id ?? null, origin: 'imported' })), at);
      return { projects: created };
    });
  });
  return report;
}

/** Providers a mapping row can come from, for filters. */
export const providersInUse = (app) => app.store.all('SELECT DISTINCT provider FROM accounts ORDER BY provider').map((r) => ({ key: r.provider, name: providerName(r.provider), known: PROVIDERS.has(r.provider) }));
