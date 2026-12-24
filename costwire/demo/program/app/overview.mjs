// The first page: where things stand right now.

import { addDays, dayOf } from '../engine/days.mjs';
import { burn } from '../engine/forecast.mjs';
import { convertCells } from '../engine/fx.mjs';
import { total } from '../engine/figures.mjs';
import { isMoney } from '../engine/units.mjs';
import { PROVIDERS } from '../providers/index.mjs';
import { loadRates } from '../store/book.mjs';
import { openAlerts } from './alerts.mjs';
import { listAccounts } from './accounts-view.mjs';
import { listBudgets } from './budgets.mjs';
import { upcoming } from './expenses.mjs';
import { ask, figures, orderUnits, readView } from './query.mjs';
import { readSettings } from './settings.mjs';
import { rowsBy, spend, unknownIn } from './spend.mjs';

/** @param {{ currency?: string }} [asked]  a currency instead of the one in the settings */
export function overview(app, { currency } = {}) {
  const now = app.now();
  const today = dayOf(now);
  const view = readView(app, { currency });
  const thisMonth = { period: 'month', currency };
  const month = spend(app, { ...thisMonth, group: 'project' });
  const { book } = ask(app, thisMonth);
  // A currency in which something was expected and nobody could read it is unknown. It is there, with null.
  const totalsOf = (from, to) => {
    const { cells, forecast, accounts } = app.book({ from, to, now, ...view });
    const sums = total(cells);
    const isUnknown = unknownIn(forecast, accounts, today, () => null);
    return orderUnits(total(forecast), month.main).filter((unit) => isMoney(unit) && (sums.has(unit) || isUnknown(null, unit))).map((unit) => ({ unit, ...figures(sums.units.get(unit), true) }));
  };
  // The usual day comes from charges as they were made, so it is converted here, at today's rate.
  const days = [...burn(book.lately, { accounts: book.accounts, today, method: view.method, leaves: book.leaves })].filter(([unit]) => isMoney(unit)).map(([unit, amount]) => ({ unit, day: today, amount }));
  const usual = view.currency ? convertCells(days, view.currency, loadRates(app.store, view.rates), today).cells : days;
  const perDay = [...Map.groupBy(usual, (c) => c.unit)].map(([unit, list]) => ({ unit, amount: list.reduce((sum, c) => sum + c.amount, 0n) })).sort((a, b) => Number(b.unit === month.main) - Number(a.unit === month.main) || (a.unit < b.unit ? -1 : 1));
  const accounts = listAccounts(app);
  const live = accounts.filter((a) => ['active', 'paused'].includes(a.status));
  const read = live.map((a) => a.lastGoodAt).filter(Boolean).sort();
  // Only what can cost something needs a history: Stripe is read for income, not for spend.
  const costs = (id) => PROVIDERS.get(book.accounts.get(id).provider)?.can.spend !== 'none';
  const basis = [...book.basis.values()].filter((b) => b.state !== 'stopped' && costs(b.account));
  const named = (state) => basis.filter((b) => b.state === state).map((b) => book.accounts.get(b.account).name);

  return {
    now: now.toISOString(), today, view, main: month.main, period: month.period,
    headline: {
      today: totalsOf(today, today), yesterday: totalsOf(addDays(today, -1), addDays(today, -1)), week: totalsOf(addDays(today, -6), today),
      month: month.units, perDay,
      // How sure the forecast is: the shortest history behind it, accounts with a day or two, and accounts without any.
      basis: { method: view.method, days: basis.length ? Math.min(...basis.map((b) => b.days)) : 0, thin: named('thin'), without: named('no_basis') },
    },
    unconverted: month.unconverted, unconvertedAhead: month.unconvertedAhead,
    balances: live.flatMap((a) => a.balances.filter((b) => b.current).map((b) => ({ account: a.uid, name: a.name, provider: a.provider, state: a.state, ...b })))
      .sort((a, b) => (a.runway.days ?? Infinity) - (b.runway.days ?? Infinity) || a.name.localeCompare(b.name)),
    quotas: live.flatMap((a) => a.quotas.map((q) => ({ account: a.uid, name: a.name, provider: a.provider, ...q }))).sort((a, b) => b.used / b.limit - a.used / a.limit),
    projects: month.rows, providers: rowsBy(ask(app, thisMonth), 'provider'), series: month.series, coverage: month.coverage,
    accounts: accounts.map((a) => ({ uid: a.uid, name: a.name, provider: a.provider, providerName: a.providerName, status: a.status, state: a.state, lastGoodAt: a.lastGoodAt, error: a.error })),
    budgets: listBudgets(app), upcoming: upcoming(app, { days: 30 }), alerts: openAlerts(app),
    freshness: { oldest: read[0] ?? null, newest: read.at(-1) ?? null, failing: live.filter((a) => a.state === 'error').length, stale: live.filter((a) => a.state === 'stale').length, never: live.filter((a) => a.state === 'never').length },
    staleAfterHours: readSettings(app).staleAfterHours,
  };
}
