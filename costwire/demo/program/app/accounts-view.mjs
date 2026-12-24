// What is known about each account, in the terms its provider bills in: a bill, a balance with
// the time it lasts, or an allowance. A field that does not apply is left out, so a page never
// has to show a balance for a provider that has none.

import { fromParts, partsSql, toNumber } from '../engine/money.mjs';
import { addDays, dayOf, eachDay, monthEnd, monthStart } from '../engine/days.mjs';
import { validOn } from '../engine/attribution.mjs';
import { groupBy } from '../engine/figures.mjs';
import { isMoney } from '../engine/units.mjs';
import { waysIn } from '../providers/contract.mjs';
import { PROVIDERS, providerName, RETIRED } from '../providers/index.mjs';
import { envName } from '../secrets/index.mjs';
import { balanceEntries, balancesSince, lastReadings } from '../store/ledger.mjs';
import { findAccount, openQuestions, optionsOf, outsideOptions } from './accounts.mjs';
import { currentKey, variablesOf } from './keys.mjs';
import { openAlerts } from './alerts.mjs';
import { listImports } from './imports.mjs';
import { figures, naming, orderUnits, readView } from './query.mjs';
import { balancesOf, isHushed, lowLevel, quotasOf, syncStates } from './remaining.mjs';
import { readSettings } from './settings.mjs';
import { knownOf, unknownIn } from './spend.mjs';
import { SOURCE_NAMES } from './names.mjs';

const HOUR = 3_600_000;

/** ok | stale | error | never | paused | disconnected | archived | file (no key, read from files) */
export function stateOf(account, sync, { now, staleAfterHours }) {
  if (account.status !== 'active') return account.status;
  if (!sync.last_attempt_at && !sync.last_good_at) return 'never';
  if (sync.error) return 'error';
  if (!sync.last_good_at) return 'never';
  return now - Date.parse(sync.last_good_at) > staleAfterHours * HOUR ? 'stale' : 'ok';
}

const about = (p) => p && {
  id: p.id, name: p.name, category: p.category, billing: p.billing, can: p.can, limits: p.limits, docs: p.docs, checkedOn: p.checkedOn, verified: p.verified, charges: p.charges ?? null,
  minMinutes: p.timing.minMinutes, options: p.options,
  ways: waysIn(p).map(({ type, fields, create, revoke, steps, needs, reads, power, warning }) => ({ type, fields, create, revoke, steps, needs, reads, power, warning })),
};

/** Every provider that can be connected, for the page that does it. */
export const providerCatalog = () => ({
  providers: [...PROVIDERS.values()].map(about).sort((a, b) => a.name.localeCompare(b.name)),
  retired: [...RETIRED.values()],
});

/** Every account and how it is doing. Of its provider only what a list needs: the page of an account has the rest. */
export function listAccounts(app, { archived = false } = {}) {
  const { store } = app;
  const now = app.now();
  const today = dayOf(now);
  const settings = readSettings(app);
  const view = readView(app, {});
  const month = app.book({ from: monthStart(today), to: monthEnd(today), now, ...view });
  const lately = app.book({ from: addDays(today, -29), to: today, now, ...view });
  const spent = groupBy(month.cells, (c) => c.account ?? undefined);
  const loose = groupBy(month.unconverted, (c) => c.account ?? undefined);
  const ahead = groupBy(month.forecast, (c) => c.account ?? undefined);
  const isUnknown = unknownIn(month.forecast, month.accounts, today, (c) => c.account);
  const days = eachDay(addDays(today, -29), today);
  const byDay = new Map();
  for (const c of lately.cells) {
    if (c.account === null) continue;
    const key = `${c.account}\n${c.unit}`;
    if (!byDay.has(key)) byDay.set(key, new Map());
    byDay.get(key).set(c.day, (byDay.get(key).get(c.day) ?? 0n) + c.amount - c.covered);
  }

  const accounts = [...month.accounts.values()].filter((a) => archived || a.status !== 'archived');
  const states = syncStates(app);
  const context = { book: month, store, sync: states, now, today };
  const balances = Map.groupBy(balancesOf(context, accounts), (b) => b.account.id);
  const quotas = Map.groupBy(quotasOf(context, accounts), (q) => q.account.id);
  const questions = new Map(openQuestions(store).map((q) => [q.id, { key: q.old_uid, name: q.old_name, files: q.files, told: q.told, twice: q.twice }]));
  const files = new Map(store.all("SELECT account_id, COUNT(*) AS n, MIN(from_day) AS first, MAX(to_day) AS last FROM imports WHERE kind = 'charges' AND undone_at IS NULL GROUP BY account_id").map((f) => [f.account_id, { count: f.n, from: f.first, to: f.last }]));
  const splits = groupBy(month.cells.filter((c) => c.account !== null), (c) => `${c.account}\n${c.project}`);
  const names = naming(app, month);
  const period = { from: month.from, to: month.to, today };
  const there = now.getTime() + app.clockOff; // when an account was read is the provider's time

  return accounts.map((a) => {
    const sync = states.get(a.id);
    const last = sync.state;
    const key = currentKey(store, a.id);
    const totals = spent.get(a.id);
    const forecast = ahead.get(a.id);
    const units = orderUnits(forecast?.units.size ? forecast : totals ?? { units: new Map() }, view.currency ?? 'USD');
    const main = units[0] ?? null;
    const provider = PROVIDERS.get(a.provider);
    return {
      uid: a.uid, name: a.name, provider: a.provider, providerName: providerName(a.provider), about: provider ? { billing: provider.billing, can: provider.can } : null, retired: RETIRED.get(a.provider)?.why ?? null,
      environment: a.environment, status: a.status, state: stateOf(a, sync, { now: there, staleAfterHours: settings.staleAfterHours }), ...optionsFor(app, a, key),
      // In a copy that others look at, whose account it is and how it is read stays out.
      connected: Boolean(key), identity: { state: a.identity_state, label: app.readOnly ? null : a.identity_label, id: app.readOnly ? null : a.identity }, question: questions.get(a.id) ?? null, createdAt: a.created_at,
      lastGoodAt: sync.last_good_at, lastAttemptAt: sync.last_attempt_at, error: sync.error, errorKind: sync.error_kind, retryAfter: sync.retry_after, since: a.since, until: a.until, files: files.get(a.id) ?? null,
      credential: key && !app.readOnly ? keyOf(app, a.provider, key) : null,
      balances: (balances.get(a.id) ?? []).map((b) => ({
        unit: b.reading.unit, amount: b.reading.balance, label: b.label, pays: b.pays, after: b.after, readAt: b.reading.until, current: b.current, parts: b.reading.parts,
        ...rateOf(b.pace), runway: b.runway, low: lowLevel(a, b.reading.unit), lowIsDefault: a.low_balance === null,
      })),
      quotas: (quotas.get(a.id) ?? []).map((q) => ({ ...q.quota, part: q.part, left: q.left, readAt: q.readAt, ...rateOf(q.pace), runway: q.runway, early: q.early })),
      lowBalance: a.low_balance, resources: last.resources ?? [], gaps: isHushed(app) ? [] : last.gaps ?? [], rejected: last.rejected ?? 0,
      // Without a single full day nobody can say what the next ones will cost.
      month: units.map((unit) => ({ unit, money: isMoney(unit), total: figures(totals?.units.get(unit), isUnknown(a.id, unit)), forecast: month.basis.get(a.id)?.state === 'no_basis' ? null : figures(forecast?.units.get(unit)) })),
      // What has no exchange rate is in none of these amounts.
      unconverted: [...(loose.get(a.id)?.units ?? [])].map(([unit, f]) => ({ unit, net: f.net })),
      spark: main ? { unit: main, values: days.map((d) => Math.round(toNumber(byDay.get(`${a.id}\n${main}`)?.get(d) ?? 0n) * 1e4) / 1e4) } : null,
      projects: [...splits].filter(([k]) => k.startsWith(`${a.id}\n`)).map(([k, t]) => ({ ...names.project(k.endsWith('null') ? null : Number(k.split('\n')[1])), net: t.units.get(main)?.net ?? 0n })).sort((x, y) => (y.net > x.net ? 1 : -1)),
      basis: basisOf(month, a.id), coverage: knownOf(a, period),
    };
  }).sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active') || a.providerName.localeCompare(b.providerName) || a.name.localeCompare(b.name));
}

/** What an account is read with besides its key, and the variables that decide some of it. */
function optionsFor(app, account, key) {
  if (app.readOnly) return { options: {}, optionsFrom: {} };
  const provider = PROVIDERS.get(account.provider);
  const saved = account.config.options ?? {};
  if (!provider) return { options: saved, optionsFrom: {} };
  const optionsFrom = Object.fromEntries([...outsideOptions(app, provider, key)].map(([name, { variable }]) => [name, variable]));
  try {
    return { options: optionsOf(app, provider, account.config, key), optionsFrom };
  } catch {
    return { options: saved, optionsFrom }; // one is missing or wrong, which reading this account says as well
  }
}

/** The key an account is read with: what kind it is, what it could do, and where it is kept. */
function keyOf(app, id, key) {
  const ways = PROVIDERS.has(id) ? waysIn(PROVIDERS.get(id)) : [];
  const way = ways.find((w) => w.type === key.type) ?? (ways.length === 1 ? ways[0] : null);
  return {
    type: way?.type ?? null, power: way?.power ?? null, warning: way?.warning ?? null, revoke: way?.revoke ?? null, hint: key.hint, addedAt: key.added_at,
    store: key.store, storeName: app.secrets.name(key.store), encrypted: app.secrets.encrypted(key.store), storeNote: app.secrets.note(key.store), name: key.store === 'env' ? envNames(app, id, key.ref) : null,
  };
}

const rateOf = ({ total, days }) => ({ perDay: days ? total / BigInt(days) : null, paceDays: days });

function envNames(app, id, ref) {
  const provider = PROVIDERS.get(id);
  const names = provider && app.secrets.inEnvironment(provider).find((c) => c.ref === ref)?.names;
  return (names ?? provider?.credential.fields.map((f) => envName(f, ref)) ?? []).join(', ');
}

/** What the forecast of an account rests on. */
function basisOf(book, id) {
  const b = book.basis.get(id);
  return b ? { state: b.state, days: b.days, from: b.from, to: b.to, unreadDays: b.unreadDays } : null;
}

/** One account in full: how it was read, what it splits its bill by, how its balance moved. */
export function accountPage(app, uid) {
  const { store } = app;
  const account = findAccount(app, uid);
  const today = dayOf(app.now());
  const [view] = listAccounts(app, { archived: true }).filter((a) => a.uid === account.uid);
  const book = app.book({ from: addDays(today, -29), to: today, now: app.now(), ...readView(app, {}) });
  const names = naming(app, book);
  const bySource = groupBy(book.cells.filter((c) => c.account === account.id), (c) => c.source);
  // Whose a part of the bill is today. What has no project of its own goes with the account.
  const ownersOf = (source) => {
    const { own, inherited } = book.assignments;
    const mine = validOn(own.get(source), today);
    return mine.length ? mine : validOn(inherited.get(account.id), today);
  };
  const from = addDays(today, -89);
  return {
    ...view, about: about(PROVIDERS.get(account.provider)) ?? null, inEnvironment: app.readOnly ? null : variablesOf(app, account),
    sources: store.all('SELECT id, kind, ref, name, first_seen, last_seen FROM sources WHERE account_id = ? ORDER BY name', account.id).filter((s) => s.kind !== 'none' || bySource.has(s.id)).map((s) => ({
      id: s.id, kind: s.kind, kindName: SOURCE_NAMES[s.kind] ?? s.kind, ref: s.ref, name: s.kind === 'none' ? 'Not split' : s.name || s.ref, firstSeen: s.first_seen, lastSeen: s.last_seen,
      projects: ownersOf(s.id).map((x) => ({ ...names.project(x.project), share: x.share, origin: x.origin, environment: x.environment })),
      spend: [...(bySource.get(s.id)?.units ?? [])].map(([unit, f]) => ({ unit, net: f.net })),
    })),
    syncs: isHushed(app) ? [] : store.all('SELECT started_at, finished_at, trigger, outcome, from_day, to_day, added, changed, removed, detail FROM syncs WHERE account_id = ? ORDER BY id DESC LIMIT 20', account.id).map(({ detail, ...s }) => {
      const d = JSON.parse(detail);
      return { startedAt: s.started_at, finishedAt: s.finished_at, trigger: s.trigger, outcome: s.outcome, from: s.from_day, to: s.to_day, added: s.added, changed: s.changed, removed: s.removed, requests: d.requests ?? null, message: d.message ?? null, gaps: d.gaps ?? [], rejected: d.rejected ?? [] };
    }),
    balanceHistory: lastReadings(store, account.id).map(({ unit }) => (
      { unit, readings: balancesSince(store, account.id, unit, from).filter((r) => r.balance !== null).map((r) => ({ at: r.at, until: r.until, amount: r.balance })) })),
    events: balanceEntries(store, account.id),
    imports: listImports(app, { account: account.uid }),
    revisions: store.all(`SELECT day, unit, seen_at, ${partsSql('before', 'b')}, ${partsSql('after', 'a')} FROM revisions WHERE account_id = ? ORDER BY id DESC LIMIT 50`, account.id)
      .map((r) => ({ day: r.day, unit: r.unit, seenAt: r.seen_at, before: fromParts(r.bwhole, r.bpart), after: fromParts(r.awhole, r.apart) })),
    alerts: openAlerts(app).filter((x) => x.scope.account === account.uid),
  };
}
