// Choices that change what CostWire shows or does. How it looks (theme, density) is kept by the
// browser, not here.

import { METHODS } from '../engine/forecast.mjs';
import { SENSITIVITY } from '../engine/anomaly.mjs';
import { UserError } from './errors.mjs';
import { needCurrency, oneOf } from './input.mjs';

export const ALERT_KINDS = {
  balance: 'Prepaid balances running low',
  quota: 'Allowances almost used up',
  budget: 'Budgets',
  sync: 'Accounts that cannot be read',
  quiet: 'Accounts that went quiet',
  spike: 'Unusually expensive days',
  step: 'Spending that moved up',
  development: 'Development costing more than production',
  idle: 'Stopped resources that still cost money',
  renewal: 'Renewals and ending trials',
  credit: 'Credits about to end',
  revision: 'Bills changed after the fact',
  duplicate: 'Spend that is counted twice',
  identity: 'Keys that may belong to another account',
};

export const DEFAULTS = {
  view: { method: 'recent', expenses: 'charged', currency: null, rates: 'ecb' },
  alerts: { sensitivity: 'normal', runwayDays: 7, quotaPercent: 80, renewalDays: 14, off: [] },
  autoProjects: true,
  revenue: 'auto',
  syncMinutes: 60,
};

const minutes = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

/** The environment wins over the settings page, so a server can be configured without one. */
export function readSettings(app) {
  const { store, env } = app;
  const fromEnv = env.SYNC_INTERVAL_MINUTES === undefined || env.SYNC_INTERVAL_MINUTES === '' ? null : minutes(env.SYNC_INTERVAL_MINUTES);
  return {
    view: { ...DEFAULTS.view, ...store.setting('view') },
    alerts: { ...DEFAULTS.alerts, ...store.setting('alerts') },
    autoProjects: store.setting('auto_projects', DEFAULTS.autoProjects),
    revenue: store.setting('revenue', DEFAULTS.revenue),
    sync: { minutes: fromEnv ?? store.setting('sync_minutes', DEFAULTS.syncMinutes), fixedByEnvironment: fromEnv !== null },
    staleAfterHours: minutes(env.STALE_AFTER_HOURS || undefined) || 6,
  };
}

const whole = (value, min, max, field) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new UserError(`Enter a whole number from ${min} to ${max}.`, { field });
  return n;
};

/** Change some settings and leave the others as they are. */
export function updateSettings(app, patch) {
  const { store } = app;
  const now = readSettings(app);
  const writes = [];
  if (patch.view) {
    const v = { ...now.view };
    if (patch.view.method !== undefined) v.method = oneOf(Object.keys(METHODS), patch.view.method, 'method');
    if (patch.view.expenses !== undefined) v.expenses = oneOf(['charged', 'spread'], patch.view.expenses, 'expenses');
    if (patch.view.currency !== undefined) v.currency = patch.view.currency ? needCurrency(patch.view.currency) : null;
    if (patch.view.rates !== undefined) v.rates = oneOf(['ecb', 'manual'], patch.view.rates, 'rates');
    writes.push(['view', v]);
  }
  if (patch.alerts) {
    const a = { ...now.alerts };
    if (patch.alerts.sensitivity !== undefined) a.sensitivity = oneOf(Object.keys(SENSITIVITY), patch.alerts.sensitivity, 'sensitivity');
    if (patch.alerts.runwayDays !== undefined) a.runwayDays = whole(patch.alerts.runwayDays, 1, 90, 'runwayDays');
    if (patch.alerts.quotaPercent !== undefined) a.quotaPercent = whole(patch.alerts.quotaPercent, 10, 100, 'quotaPercent');
    if (patch.alerts.renewalDays !== undefined) a.renewalDays = whole(patch.alerts.renewalDays, 1, 90, 'renewalDays');
    if (patch.alerts.off !== undefined) a.off = [].concat(patch.alerts.off).map((k) => oneOf(Object.keys(ALERT_KINDS), k, 'off'));
    writes.push(['alerts', a]);
  }
  if (patch.autoProjects !== undefined) writes.push(['auto_projects', Boolean(patch.autoProjects)]);
  if (patch.revenue !== undefined) writes.push(['revenue', oneOf(['auto', 'on', 'off'], patch.revenue, 'revenue')]);
  if (patch.syncMinutes !== undefined) {
    if (now.sync.fixedByEnvironment) throw new UserError('The interval is set by SYNC_INTERVAL_MINUTES. Change it there.', { field: 'syncMinutes' });
    const n = whole(patch.syncMinutes, 0, 10_080, 'syncMinutes');
    if (n > 0 && n < 5) throw new UserError('Read at most every 5 minutes, or 0 to only read when you ask.', { field: 'syncMinutes' });
    writes.push(['sync_minutes', n]);
  }
  store.write(() => { for (const [key, value] of writes) store.setSetting(key, value); });
  return readSettings(app);
}
