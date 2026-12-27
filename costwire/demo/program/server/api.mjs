// The HTTP API. Each route names the function in src/app that answers it; nothing is worked out
// here, so the dashboard, the command line and other programs always see the same numbers.
//
// Every route is described in docs/api.md. A test compares the two lists.

import { readFileSync } from '../../node/fs.js';
import { runSync } from '../sync/run.mjs';
import { addBalanceEvent, answerIdentity, connect, disconnect, eraseAccount, findAccount, joinAccounts, removeBalanceEvent, updateAccount, updateBalanceEvent } from '../app/accounts.mjs';
import { accountPage, listAccounts, providerCatalog } from '../app/accounts-view.mjs';
import { alertHistory, dismissAlert, listAlerts, reopenAlert, snoozeAlert } from '../app/alerts.mjs';
import { backupFile, listBackups, makeBackup, restoreBackup } from '../app/backups.mjs';
import { budgetPage, createBudget, deleteBudget, listBudgets, updateBudget } from '../app/budgets.mjs';
import { createCredit, deleteCredit, listCredits, removeAmount, updateCredit } from '../app/credits.mjs';
import { comparePeriods } from '../app/change.mjs';
import { UserError } from '../app/errors.mjs';
import { METHODS } from '../engine/forecast.mjs';
import { changePlan, plan, scenario } from '../app/planning.mjs';
import { calendar, saveEvent } from '../app/calendar.mjs';
import { reportView, exportBrief } from '../app/brief.mjs';
import { categories, configureDesktop, preferences } from '../app/desktop.mjs';
import { compareInvoice, invoiceHistory, saveInvoice } from '../app/invoices.mjs';
import { extractInvoice } from '../app/invoice-pdf.mjs';
import { cancelExpense, createExpense, deleteExpense, listExpenses, pauseExpense, removePrice, resumeExpense, upcoming, updateExpense } from '../app/expenses.mjs';
import { addRate, ratesState, refreshRates, removeRate } from '../app/fx.mjs';
import { CATEGORY_NAMES, CLASS_ABOUT, CLASS_NAMES, ENVIRONMENT_NAMES, KIND_NAMES, SOURCE_NAMES } from '../app/names.mjs';
import { importCharges, listImports, planImport, turnImport } from '../app/imports.mjs';
import { dropKeys, protectKeys } from '../app/keys.mjs';
import { investigate } from '../app/investigate.mjs';
import { overview } from '../app/overview.mjs';
import { dashboard } from '../app/dashboard.mjs';
import { listProjects, projectPage } from '../app/project-page.mjs';
import { answerSuggestion, assign, changes, COLORS, createProject, deleteProject, exportMapping, ICONS, importMapping, mapping, mergeProjects, previewAssign, providersInUse, separateProject, splitProject, undoChange, updateProject } from '../app/projects.mjs';
import { PERIODS } from '../app/query.mjs';
import { exportReport, reportPage, REPORTS } from '../app/reports.mjs';
import { contribution, contributionByMonth, COUNTS, createRevenue, deleteRevenue, listRevenue, REVENUE_TYPES, updateRevenue } from '../app/revenue.mjs';
import { ALERT_KINDS, readSettings, updateSettings } from '../app/settings.mjs';
import { explainRecord, records, spend } from '../app/spend.mjs';
import { dismissNotice, state, syncState } from '../app/state.mjs';
import { dataV0, overviewV0, syncV0 } from '../app/v0.mjs';
import { recognize } from '../providers/index.mjs';

/** What any question about spend may contain (see app/query.mjs). */
const PERIOD = ['period', 'month', 'from', 'to'];
const FILTER = ['project', 'account', 'provider', 'source', 'expense', 'environment', 'class', 'kind', 'unit'];
const VIEW = ['method', 'expenses', 'currency'];
const QUESTION = [...PERIOD, ...FILTER, ...VIEW];
const REPORT = [...PERIOD, 'project', 'account', 'provider', 'environment', 'class', ...VIEW, 'basis', 'estimates', 'incomplete'];

const KB = 1024;
const MB = 1024 * KB;
const yes = (value) => ['1', 'true', 'yes'].includes(String(value));
/** An answer that is a file to save instead of JSON. */
export class Download {
  constructor(name, type, body) {
    Object.assign(this, { name, type, body });
  }
}
const file = (...parts) => new Download(...parts);
const words = (names) => Object.entries(names).map(([id, name]) => ({ id, name }));

/** Everything a form needs to offer choices, so the page has no list of its own. */
const choices = () => ({
  periods: Object.entries(PERIODS).map(([id, p]) => ({ id, name: p.name })), classes: Object.entries(CLASS_NAMES).map(([id, name]) => ({ id, name, about: CLASS_ABOUT[id] })),
  kinds: words(KIND_NAMES), categories: words(CATEGORY_NAMES), environments: words(ENVIRONMENT_NAMES), sources: words(SOURCE_NAMES), alerts: words(ALERT_KINDS), revenue: COUNTS, revenueTypes: words(REVENUE_TYPES),
  methods: Object.values(METHODS), colors: COLORS, icons: ICONS, reports: Object.entries(REPORTS).map(([id, r]) => ({ id, name: r.name, about: r.about })),
});

const mayRead = (app) => {
  if (app.demo) throw new UserError('This is the demo. It never contacts a provider.', { code: 'demo', status: 403 });
};

/** Read accounts without making anyone wait for it. Problems show up in the account's state. */
const readSoon = (app, accounts) => { runSync(app, { accounts, trigger: 'connect' }).catch((err) => app.log?.(err)); };

/**
 * [method and path, what the query may contain, the answer]. Options in between:
 *   alone     one at a time: it changes which key or history belongs to which account
 *   private   refused in a read-only copy, even though it only reads
 *   limit     the most a body may hold
 */
const ROUTES = [
  ['GET /invoices', ['id'], ({ app, query }) => invoiceHistory(app, query)],
  ['POST /invoices/check', { limit: 2 * MB }, ({ app, body }) => compareInvoice(app, body)],
  ['POST /invoices', { limit: 2 * MB }, ({ app, body }) => saveInvoice(app, body)],
  ['POST /invoices/pdf', { limit: 6 * MB }, async ({ body }) => ({ text: await extractInvoice(Buffer.from(typeof body.data === 'string' ? body.data : '', 'base64')) })],
  ['GET /calendar', ['month'], ({ app, query }) => calendar(app, query)],
  ['POST /calendar', {}, ({ app, body }) => saveEvent(app, body)],
  ['GET /brief', ['cycle', 'saved'], ({ app, query }) => reportView(app, query)],
  ['GET /brief/file', ['cycle', 'saved', 'format', 'privacy', 'section'], ({ app, query }) => {
    const { name, type, body } = exportBrief(reportView(app, query).report, query);
    return file(name, type, body);
  }],
  ['GET /desktop', [], ({ app }) => ({ options: preferences(app), categories, platform: process.platform })],
  ['POST /desktop', {}, ({ app, body }) => configureDesktop(app, body)],
  ['GET /planning', ['project', 'month', 'currency'], ({ app, query }) => plan(app, query)],
  ['POST /planning', { limit: 1024 * KB }, ({ app, body }) => changePlan(app, body)],
  ['POST /simulate', {}, ({ body }) => scenario(body)],
  // Where things stand
  ['GET /state', [], ({ app }) => state(app)],
  ['GET /overview', [], ({ app }) => overview(app)],
  ['GET /dashboard', [...PERIOD, 'project', 'currency', 'unit'], ({ app, query }) => dashboard(app, query)],
  ['GET /choices', [], () => choices()],
  ['POST /notices/:id/dismiss', {}, ({ app, id }) => dismissNotice(app, id)],
  ['GET /settings', [], ({ app }) => readSettings(app)],
  ['PATCH /settings', {}, ({ app, body }) => updateSettings(app, body)],

  // Spend, down to a single line
  ['GET /spend', [...QUESTION, 'group', 'interval', 'stack'], ({ app, query }) => spend(app, { ...query, stack: yes(query.stack) })],
  ['GET /spend/changes', [...QUESTION, 'against'], ({ app, query }) => comparePeriods(app, query)],
  ['GET /records', [...QUESTION, 'item', 'offset'], ({ app, query }) => records(app, query)],
  ['GET /records/:id', VIEW, ({ app, id, query }) => explainRecord(app, id, query)],

  // Projects, and what belongs to them
  ['GET /projects', QUESTION, ({ app, query }) => listProjects(app, query)],
  ['POST /projects', {}, ({ app, body }) => createProject(app, body)],
  ['POST /projects/merge', {}, ({ app, body }) => mergeProjects(app, body)],
  ['GET /projects/:id', [...PERIOD, ...VIEW], ({ app, id, query }) => projectPage(app, id, query)],
  ['PATCH /projects/:id', {}, ({ app, id, body }) => updateProject(app, id, body)],
  ['DELETE /projects/:id', {}, ({ app, id }) => deleteProject(app, id)],
  ['POST /projects/:id/separate', {}, ({ app, id }) => separateProject(app, id)],
  ['POST /projects/:id/split', {}, ({ app, id, body }) => splitProject(app, id, body)],
  ['GET /mapping', [], ({ app }) => ({ ...mapping(app), providers: providersInUse(app) })],
  ['POST /mapping', {}, ({ app, body }) => assign(app, body)],
  ['POST /mapping/preview', {}, ({ app, body }) => previewAssign(app, body)],
  ['GET /mapping/changes', [], ({ app }) => changes(app)],
  ['POST /mapping/changes/:id/undo', {}, ({ app, id }) => undoChange(app, id)],
  ['POST /mapping/changes/:id/redo', {}, ({ app, id }) => undoChange(app, id, { redo: true })],
  ['POST /mapping/suggestions/:id', {}, ({ app, id, body }) => answerSuggestion(app, id, body.accept === true)],
  ['GET /mapping/file', [], ({ app }) => file(`costwire-projects-${app.now().toISOString().slice(0, 10)}.json`, 'application/json; charset=utf-8', `${JSON.stringify(exportMapping(app), null, 2)}\n`)],
  ['POST /mapping/import', { limit: 8 * MB }, ({ app, body }) => importMapping(app, body.file, { apply: body.apply === true })],

  // Providers and accounts
  ['GET /providers', [], async ({ app }) => ({ ...providerCatalog(), ...(app.readOnly ? { stores: [], default: null } : await app.secrets.describe()) })],
  ['GET /accounts', ['archived'], ({ app, query }) => listAccounts(app, { archived: yes(query.archived) })],
  ['POST /accounts', { alone: true, limit: 128 * KB }, async ({ app, body }) => {
    const done = await connect(app, body);
    readSoon(app, [done.account]);
    return done;
  }],
  ['POST /accounts/recognize', { limit: 128 * KB }, ({ body }) => recognize(body.text)],
  ['POST /accounts/join', { alone: true }, async ({ app, body }) => {
    await app.stopSyncs();
    return joinAccounts(app, body);
  }],
  ['GET /accounts/:id', [], ({ app, id }) => accountPage(app, id)],
  ['PATCH /accounts/:id', {}, ({ app, id, body }) => ({ account: updateAccount(app, id, body) })],
  ['POST /accounts/:id/disconnect', { alone: true }, ({ app, id }) => disconnect(app, id)],
  ['POST /accounts/:id/erase', { alone: true }, async ({ app, id, body }) => {
    await app.stopSyncs();
    return eraseAccount(app, id, body);
  }],
  ['POST /accounts/:id/identity', { alone: true }, async ({ app, id, body }) => {
    await app.stopSyncs();
    return answerIdentity(app, id, body.answer);
  }],
  ['POST /accounts/:id/events', {}, ({ app, id, body }) => ({ event: addBalanceEvent(app, id, body) })],
  ['PATCH /accounts/:id/events/:event', {}, ({ app, id, event, body }) => ({ event: updateBalanceEvent(app, id, event, body) })],
  ['DELETE /accounts/:id/events/:event', {}, ({ app, id, event }) => removeBalanceEvent(app, id, event)],
  ['POST /keys/protect', { alone: true }, ({ app }) => protectKeys(app)],
  ['POST /keys/delete', { alone: true }, async ({ app, body }) => ({ kept: await dropKeys(app, { spare: body.spare === true }) })],

  // Charges from files
  ['GET /imports', ['account'], ({ app, query }) => listImports(app, query)],
  ['POST /imports', { limit: 16 * MB }, ({ app, body }) => importCharges(app, body)],
  ['POST /imports/preview', { limit: 16 * MB }, ({ app, body }) => planImport(app, body)],
  ['POST /imports/:id/undo', {}, ({ app, id }) => turnImport(app, id)],
  ['POST /imports/:id/redo', {}, ({ app, id }) => turnImport(app, id, { back: true })],

  // Reading providers
  ['GET /sync', [], ({ app }) => syncState(app)],
  ['POST /sync', {}, async ({ app, body }) => {
    mayRead(app);
    const accounts = body.accounts === undefined ? null : [].concat(body.accounts).map((id) => findAccount(app, id).uid);
    const run = runSync(app, { accounts, trigger: 'manual' });
    if (body.wait === true) return run;
    run.catch((err) => app.log?.(err));
    return syncState(app);
  }],
  ['POST /sync/cancel', {}, ({ app }) => {
    for (const run of app.runs) run.cancel();
    return syncState(app);
  }],

  // Credits, budgets, fixed costs, revenue
  ['GET /credits', [], ({ app }) => listCredits(app)],
  ['POST /credits', {}, ({ app, body }) => createCredit(app, body)],
  ['PATCH /credits/:id', {}, ({ app, id, body }) => updateCredit(app, id, body)],
  ['DELETE /credits/:id', {}, ({ app, id }) => deleteCredit(app, id)],
  ['DELETE /credits/:id/amounts/:from', {}, ({ app, id, from }) => removeAmount(app, id, from)],
  ['GET /budgets', ['archived'], ({ app, query }) => listBudgets(app, { archived: yes(query.archived) })],
  ['POST /budgets', {}, ({ app, body }) => createBudget(app, body)],
  ['GET /budgets/:id', [], ({ app, id }) => budgetPage(app, id)],
  ['PATCH /budgets/:id', {}, ({ app, id, body }) => updateBudget(app, id, body)],
  ['DELETE /budgets/:id', {}, ({ app, id }) => deleteBudget(app, id)],
  ['GET /expenses', [], ({ app }) => ({ ...listExpenses(app), upcoming: upcoming(app, { days: 60 }) })],
  ['POST /expenses', {}, ({ app, body }) => createExpense(app, body)],
  ['PATCH /expenses/:id', {}, ({ app, id, body }) => updateExpense(app, id, body)],
  ['DELETE /expenses/:id', {}, ({ app, id }) => deleteExpense(app, id)],
  ['POST /expenses/:id/pause', {}, ({ app, id, body }) => pauseExpense(app, id, body)],
  ['POST /expenses/:id/resume', {}, ({ app, id, body }) => resumeExpense(app, id, body)],
  ['POST /expenses/:id/cancel', {}, ({ app, id, body }) => cancelExpense(app, id, body)],
  ['DELETE /expenses/:id/prices/:from', {}, ({ app, id, from }) => removePrice(app, id, from)],
  ['GET /revenue', [...PERIOD, 'project', ...VIEW], ({ app, query }) => ({ entries: listRevenue(app), ...contribution(app, query), months: contributionByMonth(app, query) })],
  ['POST /revenue', {}, ({ app, body }) => createRevenue(app, body)],
  ['PATCH /revenue/:id', {}, ({ app, id, body }) => updateRevenue(app, id, body)],
  ['DELETE /revenue/:id', {}, ({ app, id }) => deleteRevenue(app, id)],

  // Alerts
  ['GET /alerts', [], ({ app }) => listAlerts(app)],
  ['GET /alerts/:id/history', [], ({ app, id }) => alertHistory(app, id)],
  ['GET /alerts/:id/investigation', [], ({ app, id }) => investigate(app, id)],
  ['POST /alerts/:id/dismiss', {}, ({ app, id }) => dismissAlert(app, id)],
  ['POST /alerts/:id/reopen', {}, ({ app, id }) => reopenAlert(app, id)],
  ['POST /alerts/:id/snooze', {}, ({ app, id, body }) => snoozeAlert(app, id, body.days)],

  // Exchange rates
  ['GET /rates', [], ({ app }) => ratesState(app)],
  ['POST /rates', {}, ({ app, body }) => addRate(app, body)],
  ['POST /rates/refresh', {}, ({ app }) => refreshRates(app, { force: true })],
  ['DELETE /rates/:base/:quote/:day', {}, ({ app, base, quote, day }) => removeRate(app, { base, quote, day })],

  // Reports and copies
  ['GET /reports', [], () => choices().reports],
  ['GET /reports/:kind', [...REPORT, 'rows'], ({ app, kind, query }) => reportPage(app, kind, query)],
  ['GET /reports/:kind/file', [...REPORT, 'format', 'table'], ({ app, kind, query }) => {
    const { name, type, body } = exportReport(app, kind, query);
    return file(name, type, body);
  }],
  ['GET /backups', { private: true }, ({ app }) => listBackups(app)],
  ['POST /backups', {}, ({ app }) => makeBackup(app)],
  ['GET /backups/:name/file', { private: true }, ({ app, name }) => file(name, 'application/vnd.sqlite3', readFileSync(backupFile(app, name)))],
  ['POST /backups/:name/restore', { alone: true }, ({ app, name }) => restoreBackup(app, backupFile(app, name))],
];

const routes = ROUTES.map(([line, more, run]) => {
  const [method, pattern] = line.split(' ');
  const options = Array.isArray(more) ? { query: more } : more;
  return { method, pattern, parts: pattern.slice(1).split('/'), query: [], limit: 64 * KB, ...options, run };
});

/** The list of routes, for the documentation and its test. */
export const ROUTE_LIST = routes.map((r) => ({ method: r.method, path: `/api/v1${r.pattern}`, query: r.query }));

/** Addresses of 0.1.0. Their answers never change (see app/v0.mjs). */
const OLD = {
  'GET /api/overview': ({ app }) => (app.readOnly ? { ...overviewV0(app), readOnly: true } : overviewV0(app)),
  'GET /api/data': ({ app }) => dataV0(app),
  'POST /api/sync': async ({ app }) => {
    mayRead(app);
    return syncV0(await runSync(app, { trigger: 'manual' }));
  },
};

/** The route for a request and the values in its path. */
export function findRoute(method, path) {
  const old = OLD[`${method} ${path}`];
  if (old) return { route: { run: old, query: null, limit: 64 * KB }, values: {} };
  if (!path.startsWith('/api/v1/')) return null;
  const given = path.slice(8).split('/');
  let allowed = false;
  for (const route of routes) {
    if (route.parts.length !== given.length) continue;
    const values = {};
    const fits = route.parts.every((part, i) => {
      if (!part.startsWith(':')) return part === given[i];
      try {
        values[part.slice(1)] = decodeURIComponent(given[i]);
      } catch {
        return false;
      }
      return given[i] !== '';
    });
    if (!fits) continue;
    if (route.method === method) return { route, values };
    allowed = true;
  }
  return allowed ? { route: null, values: null } : null;
}

/** Query parameters as an object: repeated ones become a list, unknown ones are an error. */
export function readQuery(search, allowed) {
  const out = {};
  for (const key of new Set(search.keys())) {
    if (allowed && !allowed.includes(key)) throw new UserError(`"${key}" is not something this can be asked for.${allowed.length ? ` It knows: ${allowed.join(', ')}.` : ''}`, { field: key });
    const all = search.getAll(key);
    out[key] = all.length > 1 ? all : all[0];
  }
  return out;
}
