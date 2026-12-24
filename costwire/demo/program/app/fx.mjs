// Exchange rates. Nothing is downloaded and nothing is converted until someone picks a
// reporting currency. Rates come from the European Central Bank (daily reference rates, free,
// no account) or are typed in. A charge without a rate is shown in its own currency instead.

import { addDays, dayOf, isDay, minDay } from '../engine/days.mjs';
import { formatRate, parseRate } from '../engine/fx.mjs';
import { isMoney } from '../engine/units.mjs';
import { createHttp } from '../sync/http.mjs';
import { parseCsv } from './csv.mjs';
import { UserError } from './errors.mjs';
import { needCurrency, needDay } from './input.mjs';
import { readView } from './query.mjs';

export const RATE_SOURCES = {
  ecb: { id: 'ecb', name: 'European Central Bank', site: 'https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html', about: 'Daily reference rates. CostWire asks for the currencies you use and nothing else.' },
  manual: { id: 'manual', name: 'Your own rates', site: null, about: 'A rate counts from the day you enter it until the next one.' },
};
const HOST = 'data-api.ecb.europa.eu';
const CHECK_EVERY_MS = 8 * 3_600_000;

/** Currencies that appear anywhere in the data. */
export function currenciesInUse(store) {
  const units = store.all('SELECT DISTINCT unit FROM entries UNION SELECT unit FROM expenses UNION SELECT unit FROM revenue UNION SELECT unit FROM revenue_days').map((r) => r.unit);
  return units.filter(isMoney).sort();
}

const firstDay = (store) => store.get(`SELECT MIN(day) AS day FROM (SELECT MIN(day) AS day FROM entries UNION ALL SELECT MIN(starts_on) FROM expenses UNION ALL SELECT MIN(starts_on) FROM revenue UNION ALL SELECT MIN(day) FROM revenue_days)`).day;

/**
 * Bring the central bank's rates up to date. Does nothing without a reporting currency, with
 * rates of one's own, in the demo, or when it was done a few hours ago.
 */
export async function refreshRates(app, { force = false, signal } = {}) {
  const { store } = app;
  const view = readView(app, {});
  if (!view.currency || view.rates !== 'ecb' || app.demo || app.readOnly) return { state: 'off' };
  const now = app.now();
  const checked = store.meta('fx_checked_at');
  const wanted = [...new Set([...currenciesInUse(store), view.currency])].filter((c) => c !== 'EUR').sort();
  const known = new Map(store.all("SELECT quote, MIN(day) AS first, MAX(day) AS last FROM fx_rates WHERE source = 'ecb' AND base = 'EUR' GROUP BY quote").map((r) => [r.quote, r]));
  const start = addDays(firstDay(store) ?? dayOf(now), -7);
  // A currency seen for the first time needs its whole history once.
  const asked = new Set(JSON.parse(store.meta('fx_asked') ?? '[]'));
  const complete = (c) => asked.has(c) && (!known.has(c) || known.get(c).first <= addDays(start, 7));
  const isNew = wanted.some((c) => !complete(c));
  if (!force && !isNew && checked && now - Date.parse(checked) < CHECK_EVERY_MS) return { state: 'fresh' };
  if (!wanted.length) return { state: 'fresh' };

  const from = wanted.map((c) => (complete(c) && known.has(c) ? addDays(known.get(c).last, -3) : start)).reduce(minDay);
  const http = createHttp({ hosts: [HOST], signal, transport: app.transport, ...(app.wait ? { wait: app.wait } : {}) });
  let text;
  try {
    text = await http.text(`https://${HOST}/service/data/EXR/D.${wanted.join('+')}.EUR.SP00.A`, { query: { startPeriod: from, format: 'csvdata', detail: 'dataonly' }, headers: { accept: 'text/csv' }, label: 'Exchange rates' });
  } catch (err) {
    // The bank answers 404 when it has none of the currencies.
    if (err.kind !== 'not_found') {
      store.write(() => store.setMeta('fx_error', err.message));
      return { state: 'error', message: err.message };
    }
    text = '';
  }
  const [header = [], ...rows] = parseCsv(text, ',');
  const [currency, day, value] = ['CURRENCY', 'TIME_PERIOD', 'OBS_VALUE'].map((name) => header.indexOf(name));
  if (rows.length && [currency, day, value].includes(-1)) {
    store.write(() => store.setMeta('fx_error', 'Exchange rates: the answer has an unknown layout'));
    return { state: 'error', message: 'Exchange rates: the answer has an unknown layout' };
  }
  let added = 0;
  store.write(() => {
    for (const r of rows) {
      if (!isDay(r[day]) || !/^\d+(\.\d+)?$/.test(r[value] ?? '') || Number(r[value]) <= 0) continue; // holidays come as NaN
      added += Number(store.run("INSERT INTO fx_rates (source, base, quote, day, rate, added_at) VALUES ('ecb', 'EUR', ?, ?, ?, ?) ON CONFLICT DO UPDATE SET rate = excluded.rate WHERE rate <> excluded.rate", r[currency], r[day], r[value], now.toISOString()).changes);
    }
    store.setMeta('fx_checked_at', now.toISOString());
    store.setMeta('fx_asked', JSON.stringify([...new Set([...asked, ...wanted])]));
    store.run("DELETE FROM meta WHERE key = 'fx_error'");
  });
  return { state: 'updated', added };
}

/** What the settings page shows about rates. */
export function ratesState(app) {
  const { store } = app;
  const view = readView(app, {});
  const latest = store.all('SELECT source, base, quote, MAX(day) AS day FROM fx_rates GROUP BY source, base, quote').map((r) => ({
    source: r.source, base: r.base, quote: r.quote, day: r.day, rate: store.get('SELECT rate FROM fx_rates WHERE source = ? AND base = ? AND quote = ? AND day = ?', r.source, r.base, r.quote, r.day).rate,
  }));
  const used = currenciesInUse(store);
  const asked = new Set(JSON.parse(store.meta('fx_asked') ?? '[]'));
  const have = new Set(latest.filter((r) => r.source === view.rates).flatMap((r) => [r.base, r.quote]));
  return {
    currency: view.currency, source: view.rates, sources: Object.values(RATE_SOURCES), used, latest,
    missing: view.currency ? [...new Set([...used, view.currency])].filter((c) => used.some((u) => u !== view.currency) && !have.has(c) && (view.rates === 'manual' ? c !== view.currency : asked.has(c) && c !== 'EUR')) : [],
    checkedAt: store.meta('fx_checked_at'), error: store.meta('fx_error'),
    manual: store.all("SELECT base, quote, day, rate FROM fx_rates WHERE source = 'manual' ORDER BY day DESC, base").map((r) => ({ ...r })),
  };
}

/** 1 base = rate quote, from a day on. */
export function addRate(app, { base, quote, day, rate }) {
  const a = needCurrency(base, 'base');
  const b = needCurrency(quote, 'quote');
  if (a === b) throw new UserError('Choose two different currencies.', { field: 'quote' });
  const on = needDay(day, 'day');
  let value;
  try {
    value = formatRate(parseRate(rate));
  } catch {
    throw new UserError('Enter a rate, like 1.0842.', { field: 'rate' });
  }
  app.store.write(() => app.store.run("INSERT INTO fx_rates (source, base, quote, day, rate, added_at) VALUES ('manual', ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET rate = excluded.rate", a, b, on, value, app.now().toISOString()));
}

export function removeRate(app, { base, quote, day }) {
  app.store.write(() => app.store.run("DELETE FROM fx_rates WHERE source = 'manual' AND base = ? AND quote = ? AND day = ?", String(base), String(quote), String(day)));
}
