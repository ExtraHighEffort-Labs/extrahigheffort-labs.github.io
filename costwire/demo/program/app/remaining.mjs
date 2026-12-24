// What is left: prepaid balances and allowances, and how long each lasts at the usual pace.
// The pages and the alerts read it here, so they cannot disagree.

import { max, parseAmount } from '../engine/money.mjs';
import { pace, paceDays, runway } from '../engine/forecast.mjs';
import { readUnit } from '../engine/units.mjs';
import { lastReadings } from '../store/ledger.mjs';

const HOUR = 3_600_000;
// Below this an account in use counts as running low, unless the account has a level of its own.
const LOW = { USD: 5, EUR: 5, GBP: 5, CNY: 35, INR: 400, JPY: 750 };
export const lowLevel = (account, unit) => (account.low_balance != null ? account.low_balance : LOW[unit] ? BigInt(LOW[unit]) * 1_000_000_000n : null);

/** What a provider answered can name the owner of an account, so a copy that others look at leaves it out. The demo is made up. */
export const isHushed = (app) => app.readOnly && !app.demo;
export const NOT_SAID = 'A read-only copy does not say why.';

/** How the last sync of every account went, with what it found besides charges. */
export const syncStates = (app) => new Map(app.store.all('SELECT * FROM account_sync').map((s) => (
  [s.account_id, { ...s, error: s.error && isHushed(app) ? NOT_SAID : s.error, state: JSON.parse(s.state) }])));

// The usual day of an account in one unit, from the charges a page already has.
function paces({ book, today }) {
  const byAccount = Map.groupBy(book.lately, (c) => c.account);
  return (a, unit) => {
    const cells = (byAccount.get(a.id) ?? []).filter((c) => c.unit === unit);
    return { cells, rate: pace(cells, paceDays(a.records, { ...a, today, method: book.method })) };
  };
}

/**
 * The latest balance of every account that has one. `current` is false when the provider has
 * answered since without this balance, for example after a change to a key that may not see it.
 * Nothing is worked out from such a balance, or from one that pays for only some of the spend.
 * `after` says what happens when it is used up: requests fail ('stops'), or the rest is 'billed'.
 */
export function balancesOf({ book, store, sync, today }, accounts) {
  const paceOf = paces({ book, today });
  return accounts.flatMap((a) => lastReadings(store, a.id).map((reading) => {
    const { cells, rate } = paceOf(a, reading.unit);
    const { last_good_at: good, state } = sync.get(a.id) ?? {};
    const { label = 'Balance', pays = null, after = 'stops' } = state?.balances?.[reading.unit] ?? {};
    const current = !good || Date.parse(good) - Date.parse(reading.until) <= HOUR;
    const reason = reading.balance === null ? 'unreadable' : !current ? 'not_read' : pays ? 'part' : null;
    return {
      account: a, reading, label, pays, after, current, pace: rate,
      runway: reason ? { reason } : runway(reading.balance, rate, new Date(reading.until)),
      usedLately: cells.some((c) => c.amount > 0n),
    };
  }));
}

/**
 * Allowances that have not started again since they were read. Where usage per day is known in the
 * same unit, `runway` says how long the rest lasts, and `early` whether that is before it starts again.
 * A limit on part of an account has no pace: the account's own would be too fast for it.
 */
export function quotasOf({ book, sync, now, today }, accounts) {
  const paceOf = paces({ book, today });
  return accounts.flatMap((a) => (sync.get(a.id)?.state.quotas ?? []).filter((q) => !q.resetsAt || Date.parse(q.resetsAt) > now).map((quota) => {
    const { cells, rate } = paceOf(a, readUnit(quota.unit));
    const reason = quota.covers ? 'part' : cells.length ? null : 'no_figures';
    const left = max(0n, parseAmount(quota.limit, { sum: true }) - parseAmount(quota.used, { sum: true }));
    const readAt = sync.get(a.id).last_good_at ?? now.toISOString();
    const ends = reason ? { reason } : runway(left, rate, new Date(readAt));
    return {
      account: a, quota, part: quota.used / quota.limit, left, readAt, pace: reason ? { total: 0n, days: 0 } : rate, runway: ends,
      early: Boolean(ends.on) && (!quota.resetsAt || Date.parse(ends.on) < Date.parse(quota.resetsAt)),
    };
  }));
}
