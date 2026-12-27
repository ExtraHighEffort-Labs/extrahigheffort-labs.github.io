// CostWire with made-up data, to look around in.
//
// It lives in memory only. It never sees the data folder, the environment or a key, and the parts
// that talk to providers refuse to work in it (see `demo` in app/context.mjs). Its answers are
// made here and saved by the same code that saves real ones, so what it shows is what CostWire
// does with data like this, not a picture of it.
//
// The clock stands still at the moment it was opened. The same moment always gives the same demo,
// which is what makes screenshots repeatable.

import { addDays, addMonths, dayOf, diffDays, eachDay, monthStart, startOf } from '../engine/days.mjs';
import { createAccount } from '../app/accounts.mjs';
import { refreshAlerts } from '../app/alerts.mjs';
import { createBudget } from '../app/budgets.mjs';
import { openApp } from '../app/context.mjs';
import { createCredit } from '../app/credits.mjs';
import { createExpense, pauseExpense, updateExpense } from '../app/expenses.mjs';
import { addRate } from '../app/fx.mjs';
import { assign, createProject, matchProjects, updateProject } from '../app/projects.mjs';
import { createRevenue } from '../app/revenue.mjs';
import { changePlan } from '../app/planning.mjs';
import { saveEvent } from '../app/calendar.mjs';
import { updateSettings } from '../app/settings.mjs';
import { readResult, waysIn } from '../providers/contract.mjs';
import { PROVIDERS } from '../providers/index.mjs';
import { deriveSpend } from '../store/ledger.mjs';
import { saveAnswer } from '../sync/run.mjs';
import { ACCOUNTS, BUDGETS, CREDITS, EXPENSES, MATCHED, OWNERS, PROJECTS, RATES, REVENUE } from './data.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const GROWTH = 1.05; // a month
const CENT = 10_000_000n;
// The days ago something is read and the alerts are looked at. More than once, so that alerts have
// a past: one that was solved, one that has been open for days.
const VISITS = [35, 9, 7, 4, 2, 0];

/** A number from 0 to 1 that is always the same for the same text. */
function chance(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 2 ** 32;
}

/** Between -3 and 3, and mostly near 0. */
const swing = (text) => (chance(`${text}/a`) + chance(`${text}/b`) + chance(`${text}/c`) - 1.5) * 2;

/** Everything about one account that follows from its description and the day the demo is opened. */
class Story {
  constructor(account, opened) {
    this.account = account;
    this.opened = opened;
    this.today = dayOf(opened);
    this.scale = 1;
    const { allowance } = account;
    if (allowance) this.scale = allowance.used / this.total({ from: this.dayAgo(allowance.began), to: this.today, now: opened });
    if (account.balance) this.prepare(account.balance);
  }

  dayAgo(days) {
    return addDays(this.today, -days);
  }

  /** What a kind of charge comes to on one whole day. */
  costOn(l, day) {
    const ago = diffDays(day, this.today);
    const { account } = this;
    if (ago > (l.from ?? account.since) || ago > account.since || ago < (l.until ?? 0)) return 0;
    if (l.on) return Number(day.slice(8)) === l.on ? l.perDay : 0;
    if (l.once?.day === ago) return l.once.amount;
    const week = l.week[new Date(startOf(day)).getUTCDay()];
    if (l.calm) return l.perDay * week * (1 + 0.012 * swing(`${account.key}/${l.source}/${ago}`));
    const busy = 1 + 0.12 * swing(`${account.key}/${l.source}/${ago}`) + 0.04 * swing(`${account.key}/${l.item}/${ago}`);
    return l.perDay * GROWTH ** (-ago / 30) * week * busy * this.scale;
  }

  /** The charges of some days, as the provider would have shown them at `now`. */
  * charges({ from, to, now }) {
    const { account } = this;
    const seen = diffDays(dayOf(now), this.today);
    for (const day of eachDay(from, to)) {
      const part = day === dayOf(now) ? (now - startOf(day)) / DAY : 1;
      for (const l of account.lines) {
        let amount = this.costOn(l, day) * (l.on ? 1 : part);
        if (l.late && day === this.dayAgo(l.late.day) && seen <= l.late.seen) amount += l.late.amount;
        amount = account.unit ? Math.round(amount) : amount.toFixed(6);
        if (Number(amount)) yield { day, source: l.source, item: l.item, kind: l.kind, unit: account.unit ?? 'USD', amount, ...(l.at ? { quantity: String(Math.round((Number(amount) / l.at[0]) * 1e6)), measure: l.at[1] } : {}) };
      }
    }
  }

  total(range) {
    let sum = 0;
    for (const { amount } of this.charges(range)) sum += Number(amount);
    return sum;
  }

  // ---- A balance ------------------------------------------------------------------------------
  //
  // Counted back from what is left now: what was used since then is added, what was paid in is
  // taken off. So the balance and the charges always agree.

  prepare(balance) {
    const { account, opened, today } = this;
    this.spent = [];
    let sum = 0;
    for (let ago = 0; ago <= account.since; ago++) {
      const day = this.dayAgo(ago);
      const cost = this.total({ from: day, to: day, now: opened });
      this.spent.push({ after: sum, cost });
      sum += cost;
    }
    this.elapsed = (opened - startOf(today)) / DAY || 1;
    // Money was added whenever little was left, the last time on a day that is part of the story.
    this.topUps = [];
    for (let ago = balance.last ?? 1; ago < account.since; ago++) {
      const at = startOf(this.dayAgo(ago)) + 14.3 * HOUR;
      if (ago === balance.last || this.left(at) > balance.topUp + (balance.floor ?? 3)) this.topUps.push({ at, amount: balance.topUp });
    }
  }

  /** What was left at a moment. */
  left(at) {
    const day = dayOf(new Date(at));
    const { after, cost } = this.spent[diffDays(day, this.today)];
    const passed = (at - startOf(day)) / DAY;
    const since = after + cost * (day === this.today ? 1 - passed / this.elapsed : 1 - passed);
    const added = this.topUps.filter((t) => t.at > at).reduce((sum, t) => sum + t.amount, 0);
    return Math.round((this.account.balance.left + since - added) * 100) / 100;
  }

  // ---- What a provider answers -----------------------------------------------------------------

  /** In the form every adapter answers in (see providers/contract.mjs). */
  answer({ from, to }, now) {
    const { account } = this;
    const { identity, label, balance, allowance, limit, income, resources = [] } = account;
    const used = new Set();
    const entries = balance?.measured ? [] : [...this.charges({ from, to, now })].map(({ source, ...e }) => {
      if (source) used.add(source);
      return { ...e, source: source ? this.source(source) : null };
    });
    return {
      identity: identity ? { id: identity, label } : null,
      sources: [...used].map((s) => ({ ...this.source(s), name: account.sources[s][2], environment: account.sources[s][3] })),
      entries,
      covered: balance?.measured ? [] : [{ from, to }],
      readings: balance ? [{ unit: 'USD', amount: this.left(now.getTime()).toFixed(2), label: balance.label, after: balance.after }] : [],
      spendFromBalance: Boolean(balance?.measured),
      quotas: [...(allowance ? [this.quota(allowance, now)] : []), ...(limit ? [{ ...limit, used: Number(this.total({ from: monthStart(dayOf(now)), to: dayOf(now), now }).toFixed(4)), resetsAt: `${addMonths(monthStart(dayOf(now)), 1)}T00:00:00.000Z` }] : [])],
      resources,
      revenue: income ? this.income(income, { from, to, now }) : [],
    };
  }

  source(key) {
    const [kind, id] = this.account.sources[key];
    return { kind, id };
  }

  // An allowance that starts again every 30 days.
  quota({ id, label, limit, period, began, endsIn, after }, now) {
    let start = began;
    while (this.dayAgo(start) > dayOf(now)) start += 30;
    const used = this.total({ from: this.dayAgo(start), to: dayOf(now), now });
    return { id, label, used, limit, unit: this.account.unit, period, after, resetsAt: new Date(startOf(this.dayAgo(start - began - endsIn))).toISOString() };
  }

  income({ perDay, week, growth, fee, refund, refundEvery }, { from, to, now }) {
    return eachDay(from, to).flatMap((day) => {
      const ago = diffDays(day, this.today);
      if (ago > this.account.since) return [];
      const part = day === dayOf(now) ? (now - startOf(day)) / DAY : 1;
      const sales = Math.round(perDay * growth ** (-ago / 30) * week[new Date(startOf(day)).getUTCDay()] * (1 + 0.2 * swing(`sales/${ago}`)) * part);
      const line = (type, amount) => ({ day, source: null, type, amount: amount.toFixed(2), unit: 'USD' });
      return [
        ...(sales ? [line('income', sales), line('fee', sales * fee)] : []),
        ...(ago % refundEvery === 6 ? [line('refund', refund)] : []),
      ];
    });
  }
}

/**
 * @param {object} [options]
 * @param {Date|string} [options.now]   the moment the demo shows
 * @param {boolean} [options.readOnly]  nothing in it can be changed
 * @returns {ReturnType<typeof openApp>}
 */
export function openDemo({ now = new Date(), readOnly = false, log = () => {} } = {}) {
  const opened = new Date(now);
  if (Number.isNaN(opened.getTime())) throw new Error(`"${now}" is not a date. Use one like 2026-12-18T15:30:00Z.`);
  let clock = opened;
  const app = openApp({ dataDir: null, demo: true, now: () => clock, log });
  const { store } = app;
  let made = 0;
  store.newId = (prefix) => `${prefix}_demo${String(++made).padStart(6, '0')}`;
  const today = dayOf(opened);
  const dayAgo = (days) => addDays(today, -days);
  /** Do something as if it were that many days ago. */
  const then = (days, run) => {
    clock = new Date(opened - days * DAY);
    return run();
  };

  const accounts = new Map();
  for (const a of ACCOUNTS) {
    then(a.since, () => store.write(() => {
      const id = createAccount(app, { provider: a.provider, name: a.name, identity: a.identity, label: a.label, state: a.identity ? 'verified' : 'unknown' });
      store.insert('credentials', { account_id: id, store: 'demo', ref: String(id), fingerprint: 'demo', type: a.key_type ?? waysIn(PROVIDERS.get(a.provider))[0].type, hint: '', added_at: clock.toISOString() });
      accounts.set(a.key, { ...a, id, uid: store.get('SELECT uid FROM accounts WHERE id = ?', id).uid, story: new Story(a, opened) });
    }));
  }

  let before = null;
  for (const visit of VISITS) {
    for (const a of accounts.values()) read(app, a, { visit, before, then, opened });
    if (before === null) fill(app, { accounts, today, dayAgo, then });
    // The first visit is only there to have something to assign.
    else then(visit, () => refreshAlerts(app));
    before = visit;
  }

  store.write(() => {
    // Sources were there from their first charge on, not from the first visit.
    store.run("UPDATE sources SET first_seen = COALESCE((SELECT MIN(day) FROM entries WHERE source_id = sources.id) || 'T09:00:00.000Z', first_seen)");
  });
  clock = opened;
  // The example cohort is intentionally separate from the provider and project books.
  const current = dayOf(opened);
  for (const [offset, cost, team, solo, free] of [[-2, '90', '79', '19', 140], [-1, '82', '89', '19', 90], [0, '80', '99', '19', 80]]) {
    changePlan(app, { kind: 'usage', month: addMonths(current, offset).slice(0, 7), currency: 'USD',
      measure: 'document', basis: 'manual', cost,
      text: `customer,tier,units,revenue,cac,weight\nHarbor,Studio,450,${team},60,\nPine,Starter,270,${solo},24,\nElm,Free,${free},0,,` });
  }
  saveEvent(app, { type: 'deadline', name: 'Decide on error tracking', day: addDays(current, 5) });
  const design = store.get("SELECT uid FROM expenses WHERE name = 'Design tool'");
  if (design) changePlan(app, { kind: 'review', reason: 'annual', expense: design.uid, quote: '288',
    evidence: 'Example offer for the same two seats on a twelve-month commitment' });
  // What follows when someone reads a file in it. The names the demo leaves open stay open.
  const leave = store.all('SELECT id FROM sources').map((s) => s.id);
  app.afterSync = () => {
    matchProjects(app, { leave });
    refreshAlerts(app);
  };
  if (readOnly) app.readOnly = store.readOnly = true;
  return app;
}

/**
 * The demo as the server uses it: opened when someone first looks at it, and started again when
 * they ask for that. Its clock stands still, so after a day it starts again by itself.
 *
 * @param {object} [options]  see openDemo()
 */
export function demoBox(options = {}) {
  let app = null;
  let since = 0;
  const box = {
    get app() {
      if (!app || (options.now === undefined && Date.now() - since > DAY)) box.reset();
      return app;
    },
    reset() {
      const old = app;
      app = openDemo(options);
      since = Date.now();
      old?.close();
    },
    close: async () => app?.close(),
  };
  return box;
}

/** Read one account on one of the visits, with everything since the visit before. */
function read(app, a, { visit, before, then, opened }) {
  const { store } = app;
  const { story, refused, until } = a;
  if (until ? before !== null : refused && visit < refused.since) {
    if (refused && visit === 0) refuse(app, a, opened);
    return;
  }
  const at = until ?? visit;
  then(at, () => store.write(() => {
    const now = app.now();
    const to = dayOf(now);
    const range = { from: story.dayAgo(before === null ? a.since : before + 14), to };
    const first = a.balance ? readBalances(store, a, { before, now, opened }) : null;
    if (visit === 0) recentSyncs(store, a, { range, opened });
    const result = readResult(story.answer(range, now), { range, billing: PROVIDERS.get(a.provider).billing });
    if (result.rejected.length) throw new Error(`The demo made a line that cannot be read: ${JSON.stringify(result.rejected[0])}`);
    saveAnswer(store, { id: a.id, provider: a.provider }, result, { trigger: 'auto', range, started: new Date(now - 1400), now, requests: 3, deep: true });
    if (a.balance?.measured) deriveSpend(store, a.id, { fromDay: first, now });
    if (!until) return;
    store.update('accounts', a.id, { status: 'disconnected', updated_at: now.toISOString() });
    store.run("UPDATE credentials SET retired_at = ?, retired_reason = 'disconnected' WHERE account_id = ?", now.toISOString(), a.id);
  }));
}

/** The balances between two visits, every three hours. Returns the first day they say something about. */
function readBalances(store, a, { before, now, opened }) {
  const { story } = a;
  // Where spend is reported, the balance is only a chart, and that goes back 90 days.
  const start = startOf(story.dayAgo(before ?? (a.balance.measured ? a.since : Math.min(a.since, 100)))) + 9.6 * HOUR;
  let last = null;
  const put = () => last && store.insert('readings', { account_id: a.id, unit: 'USD', at: new Date(last.at).toISOString(), until: new Date(last.until).toISOString(), balance: BigInt(Math.round(last.left * 100)) * CENT, parts: null });
  for (let at = start; at < now; at += 3 * HOUR) {
    const ago = (opened - at) / DAY;
    if (before !== null && ago >= before) continue; // the visit before was then
    if (ago < 50 && ago > 47.9) continue; // the computer was off for a weekend
    const left = story.left(at);
    if (last?.left === left) last.until = at;
    else {
      put();
      last = { at, until: at, left };
    }
  }
  put();
  if (before === null && a.balance.measured) {
    for (const [i, t] of story.topUps.entries()) {
      if (i + 1 === a.balance.forgotten) continue;
      store.insert('balance_events', { account_id: a.id, unit: 'USD', at: new Date(t.at).toISOString(), kind: 'top_up', amount: BigInt(t.amount * 100) * CENT, origin: 'user', created_at: new Date(t.at).toISOString() });
    }
  }
  return dayOf(new Date(start));
}

/** The last day of hourly runs, so the account page has a list to show. */
function recentSyncs(store, a, { range, opened }) {
  for (let hours = 18; hours > 0; hours--) {
    const started = opened - hours * HOUR;
    store.insert('syncs', {
      account_id: a.id, started_at: new Date(started).toISOString(), finished_at: new Date(started + 900 + Math.round(chance(`${a.key}/${hours}`) * 2500)).toISOString(), trigger: 'auto', outcome: 'ok',
      from_day: range.from, to_day: range.to, changed: a.lines.length ? 1 + Math.floor(chance(`${hours}/${a.key}`) * a.lines.length) : 0, detail: JSON.stringify({ requests: 3 }),
    });
  }
}

/** An account whose key stopped working: a try a day, each with the same answer. */
function refuse({ store }, a, opened) {
  store.write(() => {
    const { since, kind, message } = a.refused;
    let last;
    for (let days = since - 1; days >= 0; days--) {
      last = new Date(opened - days * DAY - 2.4 * HOUR).toISOString();
      store.insert('syncs', { account_id: a.id, started_at: last, finished_at: last, trigger: 'auto', outcome: 'error', from_day: a.story.dayAgo(days + 34), to_day: a.story.dayAgo(days), detail: JSON.stringify({ message }) });
    }
    store.update('account_sync', a.id, { last_attempt_at: last, error: message, error_kind: kind }, 'account_id');
  });
}

/** Everything a person would have entered: projects and what belongs to them, fixed costs, revenue, budgets. */
function fill(app, { accounts, today, dayAgo, then }) {
  const { store } = app;
  const projects = new Map();
  for (const { key, since, archived, ...p } of PROJECTS.toSorted((a, b) => b.since - a.since)) {
    projects.set(key, then(since, () => createProject(app, p)).project);
    if (archived) then(since - 80, () => updateProject(app, projects.get(key), { archived: true }));
  }
  const sourceId = (a, source) => store.get('SELECT id FROM sources WHERE account_id = ? AND kind = ? AND ref = ?', a.id, ...a.sources[source].slice(0, 2)).id;
  const named = sourceId(accounts.get(MATCHED[0]), MATCHED[1]);
  then(34, () => matchProjects(app, { leave: store.all('SELECT id FROM sources WHERE id <> ?', named).map((s) => s.id) }));
  for (const [account, source, to] of OWNERS) {
    const a = accounts.get(account);
    then(34, () => assign(app, {
      items: [source ? `source:${sourceId(a, source)}` : `account:${a.uid}`],
      to: to.map(([project, environment, share]) => ({ project: projects.get(project), environment, share })),
    }));
  }

  for (const { began, renewsIn, trialEndsIn, paused, later, shares, ...e } of EXPENSES) {
    // A yearly cost that is due in a few days began on that day of the year before.
    const startsOn = began ? dayAgo(began) : addMonths(addDays(today, renewsIn), -12);
    const { expense } = then(diffDays(startsOn, today), () => createExpense(app, {
      ...e, startsOn, ...(trialEndsIn ? { trialUntil: addDays(today, trialEndsIn) } : {}), ...(shares ? { shares: shares.map((s) => ({ project: projects.get(s) })) } : {}),
    }));
    if (paused) then(paused, () => pauseExpense(app, expense, { from: dayAgo(paused) }));
    if (later) then(later.day, () => updateExpense(app, expense, { amount: later.amount, from: dayAgo(later.day) }));
  }
  for (const { began, project, ...r } of REVENUE) then(began, () => createRevenue(app, { ...r, day: dayAgo(began), project: projects.get(project) }));
  for (const { began, account, ...c } of CREDITS) then(began, () => createCredit(app, { ...c, scope: 'account', target: accounts.get(account).uid, startsOn: monthStart(dayAgo(began)) }));
  for (const { began, target, ...b } of BUDGETS) then(began, () => createBudget(app, { ...b, target: projects.get(target) ?? accounts.get(target)?.uid }));

  for (const { day, ...rates } of RATES) then(day, () => { for (const [quote, rate] of Object.entries(rates)) addRate(app, { base: 'EUR', quote, day: dayAgo(day), rate }); });
  updateSettings(app, { view: { rates: 'manual' } });
}
