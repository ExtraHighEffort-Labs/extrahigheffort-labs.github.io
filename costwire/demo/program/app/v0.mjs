// GET /api/overview, GET /api/data and POST /api/sync, the way CostWire 0.1.0 answered them.
//
// Other programs read the first two, so they are frozen: the same names with the same meaning, plain
// JSON numbers, dollars before credits and without fixed costs, one card per provider however
// many accounts it has. Everything newer is under /api/v1. The figures come from the same book as
// every page, so the two cannot disagree.

import { divRound, parseAmount, toNumber } from '../engine/money.mjs';
import { addDays, dayOf, eachDay, maxDay, minDay, monthEnd, monthStart } from '../engine/days.mjs';
import { burn, pace, paceDays } from '../engine/forecast.mjs';
import { total } from '../engine/figures.mjs';
import { isMoney } from '../engine/units.mjs';
import { PROVIDERS, providerName, RETIRED } from '../providers/index.mjs';
import { listAccounts } from './accounts-view.mjs';
import { openAlerts } from './alerts.mjs';
import { listCredits } from './credits.mjs';
import { ask } from './query.mjs';
import { readSettings } from './settings.mjs';
import { linesOf } from './spend.mjs';

const FIRST_TEN = ['openai', 'anthropic', 'twilio', 'deepseek', 'openrouter', 'elevenlabs', 'minimax', 'inception', 'resend', 'vast'];
const COLORS = {
  openai: '#7fb8a4', anthropic: '#d4a27f', twilio: '#c98b8b', deepseek: '#7d9bd1', openrouter: '#9c8fd6',
  elevenlabs: '#c9b87a', minimax: '#d18fb0', inception: '#8fb7c9', resend: '#a7a7a7', vast: '#b3c27a',
};
// What 0.1.0 took each of them for. ElevenLabs reports an allowance, which 0.1.0 showed as a balance.
const KINDS = {
  openai: 'postpaid', anthropic: 'postpaid', twilio: 'postpaid', deepseek: 'prepaid', openrouter: 'prepaid',
  elevenlabs: 'prepaid', minimax: 'prepaid', resend: 'quota', vast: 'prepaid',
};
const COUNTED_IN = { elevenlabs: 'credits', resend: 'emails' };
const SERIES_DAYS = 90;
const WORST = ['ok', 'never', 'stale', 'error'];

const number = (amount) => Math.round(toNumber(amount) * 1e6) / 1e6;
const tenth = (n) => Math.round(n * 10) / 10;
const count = (n) => Number(n).toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(n) ? 0 : 1, maximumFractionDigits: Number.isInteger(n) ? 0 : 1 });
const shortDay = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const stamp = (iso) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
const daysText = (days) => (days > 365 ? '365+ days' : `${days < 10 ? tenth(days) : Math.round(days)} days`);
const amountText = (n, unit) => (unit === 'USD' ? `$${n.toFixed(2)}` : isMoney(unit) ? `${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${unit}` : `${count(n)} ${unit}`);

const kindOf = (id) => (RETIRED.has(id) ? 'unsupported' : KINDS[id] ?? PROVIDERS.get(id)?.billing ?? 'postpaid');

/** The balances of an account that are known right now, the credits of an ElevenLabs plan among them. */
const walletsOf = (a) => [
  ...a.balances.filter((b) => b.amount !== null && b.current),
  ...(a.provider === 'elevenlabs' ? a.quotas.filter((q) => q.unit === 'credits') : []).map((q) => ({
    unit: 'credits', amount: q.left, label: 'Credits left', readAt: q.readAt, perDay: q.perDay, runway: q.runway,
    low: a.lowBalance ?? parseAmount(Math.round(q.limit * 0.1), { sum: true }), lowIsDefault: a.lowBalance === null,
  })),
];

export function overviewV0(app) {
  const now = app.now();
  const today = dayOf(now);
  const settings = readSettings(app);
  const book = (from, to) => app.book({ from, to, now, method: settings.view.method, expenses: 'charged', currency: null, rates: settings.view.rates });
  const month = book(monthStart(today), monthEnd(today));
  const long = book(addDays(today, 1 - SERIES_DAYS), today);
  const billed = (cells) => cells.filter((c) => c.kind !== 'fixed');
  const sum = (cells, test) => total(cells.filter(test));

  const accounts = Map.groupBy(listAccounts(app), (a) => a.provider);
  const ids = [...FIRST_TEN, ...[...accounts.keys()].filter((id) => !FIRST_TEN.includes(id)).sort()];
  const context = { today, now, month, long, alerts: openAlerts(app) };
  const cards = ids.map((id) => cardOf(id, (accounts.get(id) ?? []).filter((a) => ['active', 'paused'].includes(a.status)), context));
  const credits = monthlyCredits(app);

  const spentMonth = sum(billed(month.cells), (c) => c.unit === 'USD').unit('USD');
  const ahead = sum(billed(month.forecast), (c) => c.unit === 'USD').unit('USD');
  const dollars = (from) => sum(billed(long.cells), (c) => c.unit === 'USD' && c.day >= from).unit('USD').gross;
  const paid = credits.length > 0 || spentMonth.credits !== 0n || ahead.credits !== 0n;
  const perDay = burn(month.lately, { accounts: month.accounts, today, method: 'recent', leaves: month.leaves }).get('USD') ?? 0n;

  const byProject = new Map();
  for (const c of billed(month.cells)) {
    if (c.unit !== 'USD' || c.kind === 'credit') continue;
    const name = c.project === null ? 'Unassigned' : month.projects.get(c.project).name;
    if (!byProject.has(name)) byProject.set(name, new Map());
    byProject.get(name).set(c.provider, (byProject.get(name).get(c.provider) ?? 0n) + c.amount);
  }
  const rows = [...byProject].map(([project, parts]) => ({
    project, total: number([...parts.values()].reduce((a, b) => a + b, 0n)),
    byProvider: Object.fromEntries([...parts].filter(([, v]) => v !== 0n).map(([id, v]) => [id, number(v)])),
  })).sort((a, b) => b.total - a.total);

  return {
    generatedAt: now.toISOString(),
    today,
    syncIntervalMinutes: settings.sync.minutes,
    staleAfterHours: settings.staleAfterHours,
    headline: {
      currency: 'USD',
      today: number(dollars(today)),
      d7: number(dollars(addDays(today, -6))),
      month: number(spentMonth.gross),
      burnPerDay: number(perDay),
      projectedMonth: number(ahead.gross),
      monthPaid: paid ? number(spentMonth.net) : null,
      projectedPaid: paid ? number(ahead.net) : null,
      credits,
      excluded: cards.filter((c) => isMoney(c.balance?.unit ?? c.spendUnit ?? '') && (c.balance?.unit ?? c.spendUnit) !== 'USD')
        .map((c) => ({ provider: c.id, reason: `Billed in ${c.balance?.unit ?? c.spendUnit}; amounts are not converted to USD.` })),
      stale: cards.filter((c) => c.connected && ['stale', 'error'].includes(c.status.state) && c.spendUnit === 'USD').map((c) => ({ provider: c.id, lastGoodAt: c.status.lastGoodAt })),
    },
    alerts: cards.flatMap((card) => alertsOf(card, accounts.get(card.id) ?? [], context)),
    cards: cards.sort((a, b) => Number(b.connected) - Number(a.connected)),
    projects: { month: today.slice(0, 7), currency: 'USD', providers: ids.filter((id) => rows.some((r) => r.byProvider[id] > 0)), rows },
    providers: Object.fromEntries(ids.map((id) => [id, { name: providerName(id), kind: kindOf(id), color: COLORS[id] ?? '#8a8f98' }])),
    connections: connectionsOf(ids, accounts),
    credits: Object.fromEntries(credits.map((c) => [c.provider, c.credit])),
  };
}

function connectionsOf(ids, accounts) {
  return Object.fromEntries(ids.map((id) => {
    if (RETIRED.has(id)) return [id, { connected: false, unsupported: true }];
    const [a] = (accounts.get(id) ?? []).filter((x) => x.connected);
    return [id, a ? { connected: true, source: a.credential?.store === 'env' ? 'env' : 'dashboard', hint: a.credential?.hint ?? '' } : { connected: false }];
  }));
}

/** Dollar credits that renew every month, added up per provider. */
function monthlyCredits(app) {
  const out = new Map();
  for (const c of listCredits(app)) {
    if (c.unit !== 'USD' || c.period !== 'month' || c.state !== 'active' || !c.provider) continue;
    const known = out.get(c.provider) ?? { credit: 0n, used: 0n };
    out.set(c.provider, { credit: known.credit + c.amount, used: known.used + c.used });
  }
  return [...out].map(([provider, c]) => ({ provider, credit: number(c.credit), used: number(c.used) }));
}

// One card for all accounts of a provider: balances and spend added up, the state of the account
// that is worst off, the time left of the one that runs out first.
function cardOf(id, accounts, { today, now, month, long }) {
  const kind = kindOf(id);
  const mine = new Set(accounts.map((a) => a.uid));
  const isMine = (c) => c.kind !== 'fixed' && mine.has(month.accounts.get(c.account).uid);
  const connected = accounts.some((a) => a.connected);
  const provider = PROVIDERS.get(id);

  const lastGood = accounts.map((a) => a.lastGoodAt).filter(Boolean).sort();
  const stateOf = (a) => (a.state === 'error' ? (a.lastGoodAt ? 'stale' : 'error') : a.state === 'paused' ? 'ok' : a.state);
  const state = kind === 'unsupported' ? 'unsupported' : !connected ? 'not_connected' : accounts.map(stateOf).reduce((a, b) => (WORST.indexOf(b) > WORST.indexOf(a) ? b : a));
  const error = accounts.find((a) => a.error)?.error ?? null;

  const cells = long.cells.filter(isMine);
  const readings = accounts.flatMap(walletsOf);
  const balanceUnit = COUNTED_IN[id] && readings.some((b) => b.unit === COUNTED_IN[id]) ? COUNTED_IN[id] : readings.find((b) => isMoney(b.unit))?.unit ?? readings[0]?.unit ?? null;
  const same = readings.filter((b) => b.unit === balanceUnit);
  const balance = same.length ? { amount: number(same.reduce((s, b) => s + b.amount, 0n)), unit: balanceUnit, label: same[0].label, at: same.map((b) => b.readAt).sort()[0] } : null;
  const spendUnit = kind === 'unsupported' ? null : COUNTED_IN[id] ?? (kind === 'prepaid' ? balanceUnit ?? cells.find((c) => isMoney(c.unit))?.unit ?? null : 'USD');

  const since = accounts.map((a) => a.since).filter(Boolean).reduce((a, b) => (a ? minDay(a, b) : b), null);
  const byDay = new Map();
  for (const c of cells) if (c.unit === spendUnit && c.kind !== 'credit') byDay.set(c.day, (byDay.get(c.day) ?? 0n) + c.amount);
  const spent = (from) => number([...byDay].reduce((s, [day, amount]) => (day >= from ? s + amount : s), 0n));
  const spend = spendUnit && since ? { today: spent(today), d7: spent(addDays(today, -6)), d30: spent(addDays(today, -29)) } : null;
  const partial = new Set([...long.accounts.values()].filter((a) => mine.has(a.uid)).flatMap((a) => [...a.records].filter(([, r]) => r.state === 'partial').map(([day]) => day)));

  // Quotas in the order the provider lists them; with several accounts, the fullest of each.
  const fullest = new Map();
  for (const q of accounts.flatMap((a) => a.quotas)) if (!fullest.has(q.id) || q.used / q.limit > fullest.get(q.id).used / fullest.get(q.id).limit) fullest.set(q.id, q);
  const [first, ...others] = [...fullest.values()].map((q) => ({ used: q.used, limit: q.limit, unit: q.unit ?? null, period: q.period ?? null, resetsAt: q.resetsAt ?? null }));
  const quota = first ? { used: first.used, limit: first.limit, unit: first.unit, pct: tenth((first.used / first.limit) * 100), period: first.period, resetsAt: first.resetsAt } : null;

  let rate = null;
  if (kind === 'prepaid' && spendUnit) {
    let perDay = 0n;
    let days = Infinity;
    for (const a of month.accounts.values()) {
      if (!mine.has(a.uid)) continue;
      const full = paceDays(a.records, { ...a, today, method: 'recent' });
      if (!full.length) continue;
      perDay += divRound(pace(month.lately.filter((c) => c.account === a.id && c.unit === spendUnit), full).total, BigInt(full.length));
      days = Math.min(days, full.length);
    }
    if (Number.isFinite(days)) rate = { perDay: number(perDay), days };
  }
  const left = same.map((b) => b.runway).filter((r) => r.days !== undefined).sort((a, b) => a.days - b.days)[0] ?? null;
  const runway = kind === 'prepaid' && left && rate ? { days: left.days, basis: `${rate.days}-day average burn` } : null;
  let runwayNote = null;
  if (kind === 'prepaid' && balance && !runway) runwayNote = same.some((b) => b.runway.reason === 'no_spend') ? 'No spend in the last 7 days' : 'Needs a full day of history';
  if (runway && quota?.resetsAt && Date.parse(quota.resetsAt) > now && Date.parse(quota.resetsAt) < now.getTime() + runway.days * 86_400_000) runwayNote = `Resets ${shortDay(quota.resetsAt)}, before credits run out`;

  let threshold = null;
  if (balance) {
    const levels = same.map((b) => b.low).filter((l) => l !== null);
    if (levels.length) threshold = { amount: number(levels.reduce((a, b) => a + b, 0n)), unit: balance.unit, isDefault: same.every((b) => b.lowIsDefault) };
  }

  let hero = null;
  if (connected && kind === 'prepaid' && runway) hero = { label: 'Runway', value: runway.days, unit: 'days', display: daysText(runway.days) };
  else if (connected && kind === 'prepaid' && balance) hero = { label: balance.label, value: balance.amount, unit: balance.unit, display: amountText(balance.amount, balance.unit) };
  else if (connected && kind === 'postpaid' && since) hero = { label: 'This month', value: spent(monthStart(today)), unit: 'USD', display: `$${spent(monthStart(today)).toFixed(2)}` };
  else if (connected && kind === 'quota' && quota) hero = { label: 'Quota used', value: quota.pct, unit: '%', display: `${Math.round(quota.pct)}%` };

  const byProject = new Map();
  for (const c of month.cells) if (isMine(c) && c.unit === spendUnit && c.kind !== 'credit') byProject.set(c.project, (byProject.get(c.project) ?? 0n) + c.amount);

  return {
    id, name: providerName(id), kind, color: COLORS[id] ?? '#8a8f98', connected, quota, quotas: others, extras: [],
    notes: kind === 'unsupported' ? [RETIRED.get(id).why] : [...(provider?.limits ?? [])], unavailable: {},
    threshold, burn: rate, runway, runwayNote, coverageFrom: since,
    status: { state, lastGoodAt: lastGood[0] ?? null, lastAttemptAt: accounts.map((a) => a.lastAttemptAt).filter(Boolean).sort().at(-1) ?? null, error, message: error },
    hero, balance, spendUnit, spend,
    series: kind === 'unsupported' ? [] : eachDay(addDays(today, 1 - SERIES_DAYS), today).map((date) => ({
      date, value: spendUnit && since && date >= since && !(partial.has(date) && !byDay.has(date)) ? number(byDay.get(date) ?? 0n) : null,
    })),
    projects: [...byProject].filter(([, v]) => v > 0n).sort((a, b) => (b[1] > a[1] ? 1 : -1)).map(([p, v]) => ({ project: p === null ? 'Unassigned' : month.projects.get(p).name, amount: number(v), unit: spendUnit })),
  };
}

// What the Alerts page shows, in the words and ids of 0.1.0. Kinds it did not have are left out.
function alertsOf(card, accounts, { alerts }) {
  const { id, name } = card;
  const own = new Map(accounts.map((a) => [a.uid, a]));
  const mine = alerts.filter((a) => own.has(a.scope.account));
  const out = new Map();
  const add = (alert) => {
    const known = out.get(alert.id);
    if (!known || (known.severity === 'warn' && alert.severity === 'critical')) out.set(alert.id, { id: alert.id, provider: id, ...alert });
  };

  for (const a of mine.filter((x) => x.kind === 'balance' || (x.kind === 'quota' && card.kind === 'prepaid'))) {
    for (const b of walletsOf(own.get(a.scope.account))) {
      const has = amountText(number(b.amount), b.unit);
      if (b.low !== null && b.amount < b.low) add({ id: `low_balance:${id}`, kind: 'low_balance', severity: 'critical', title: `${name} balance is low`, detail: `${has} left, below your ${amountText(number(b.low), b.unit)} threshold.` });
      if (b.runway.days < 7 && b.perDay) add({ id: `runway:${id}`, kind: 'runway', severity: b.runway.days < 2 ? 'critical' : 'warn', title: `${name} runs out in ${daysText(b.runway.days)}`, detail: `${has} left at ~${amountText(number(b.perDay), b.unit)}/day.` });
    }
  }
  for (const a of mine.filter((x) => x.kind === 'quota' && card.kind === 'quota')) {
    const quotas = own.get(a.scope.account).quotas;
    const index = quotas.findIndex((q) => a.key.endsWith(`:${q.id}`));
    if (index < 0 || quotas[index].part <= 0.8) continue;
    const q = quotas[index];
    const period = q.period === 'month' ? 'monthly' : q.period === 'day' ? 'daily' : q.period ?? 'usage';
    add({
      id: `quota:${id}${index ? `:${String(q.period ?? 'extra').replace(/\s+/g, '_')}` : ''}`, kind: 'quota', severity: a.severity === 'critical' ? 'critical' : 'warn',
      title: `${name} at ${Math.round((q.used / q.limit) * 100)}% of ${period} quota`, detail: `${count(q.used)} of ${count(q.limit)} ${q.unit} used.${q.resetsAt ? ` Resets ${shortDay(q.resetsAt)}.` : ''}`,
    });
  }
  for (const a of mine.filter((x) => x.kind === 'idle')) add({ id: `idle_burn:${id}`, kind: 'idle_burn', severity: 'warn', title: a.title, detail: a.detail });
  if (card.connected && ['stale', 'error'].includes(card.status.state)) {
    const { lastGoodAt, message } = card.status;
    add({
      id: `stale:${id}`, kind: 'stale', severity: 'warn', title: lastGoodAt ? `${name} data is stale` : `${name} has never synced`,
      detail: lastGoodAt ? `Last good ${stamp(lastGoodAt)}. ${message ? `Latest attempt: ${message}` : 'No successful sync since.'}` : message ?? 'No successful sync yet.',
    });
  }
  return [...out.values()];
}

/** What `POST /api/sync` answered: one result per provider, its worst when it has several accounts. */
export function syncV0({ results }) {
  const out = {};
  for (const r of results) {
    if (r.outcome === 'ok' || r.outcome === 'partial') out[r.provider] ??= { status: 'ok' };
    else out[r.provider] = { status: 'error', message: r.message ?? 'It could not be read.' };
  }
  return out;
}

export function dataV0(app) {
  const { store } = app;
  const today = dayOf(app.now());
  const first = store.get('SELECT MIN(day) AS day FROM entries').day;
  const accounts = Map.groupBy(listAccounts(app), (a) => a.provider);
  const ids = [...FIRST_TEN, ...[...accounts.keys()].filter((id) => !FIRST_TEN.includes(id)).sort()];
  let rows = [];
  if (first) {
    const { lines } = linesOf(ask(app, { from: maxDay(first, addDays(today, -3650)), to: today, currency: 'none' }));
    rows = lines.filter((l) => l.id !== null && l.kind !== 'credit' && isMoney(l.unit)).map((l) => ({
      project: l.project.name, provider: l.account.provider, date: l.day, item: l.item, amount: number(l.amount), currency: l.unit,
    }));
  }
  return {
    providers: Object.fromEntries(ids.map((id) => [id, providerName(id)])),
    connections: connectionsOf(ids, accounts),
    credits: Object.fromEntries(monthlyCredits(app).map((c) => [c.provider, c.credit])),
    syncedAt: Object.fromEntries([...accounts].map(([id, list]) => [id, list.map((a) => a.lastGoodAt).filter(Boolean).sort()[0]]).filter(([, at]) => at)),
    rows,
  };
}
