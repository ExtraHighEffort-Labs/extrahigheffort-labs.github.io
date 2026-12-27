// Local opt-in preferences and redacted notice selection. No provider or OS calls.
import { addDays, dayOf, monthStart } from '../engine/days.mjs';
import { parseAmount, toDecimal } from '../engine/money.mjs';
import { openAlerts } from './alerts.mjs';
import { previous } from './brief.mjs';
import { calendar } from './calendar.mjs';
import { financials } from './financials.mjs';
import { decimal, putRecord, readRecord } from './finance-records.mjs';
import { needCurrency, oneOf } from './input.mjs';
import { UserError } from './errors.mjs';

export const categories = { spike: 'Spending spike', budget: 'Budget warning', margin: 'Margin fell', milestone: 'Revenue milestone', sync: 'Provider connection failed', renewal: 'Renewal coming up' };
const defaults = { tray: false, floating: false, reports: false, categories: [], start: '22:00', end: '07:00', currency: 'USD', milestone: '1000' };
export const preferences = (app) => readRecord(app, 'desktop', 'preferences') ?? defaults;
export function configureDesktop(app, input) {
  if (!Array.isArray(input.categories) || ![input.start, input.end].every((s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s))) throw new UserError('Choose notification types and two times.');
  const milestone = decimal(input.milestone);
  if (milestone <= 0n) throw new UserError('Set a positive milestone.');
  const data = { tray: input.tray === true, floating: input.floating === true, reports: input.reports === true,
    categories: [...new Set(input.categories.map((c) => oneOf(Object.keys(categories), c, 'categories')))],
    start: input.start, end: input.end, currency: needCurrency(input.currency), milestone: toDecimal(milestone) };
  app.store.write(() => putRecord(app, 'desktop', 'preferences', data));
  return data;
}

export const quiet = (at, start, end) => start < end ? at >= start && at < end : start > end && (at >= start || at < end);

export function notices(app) {
  const options = preferences(app);
  const { start, end, currency, categories: selected } = options;
  const now = app.now();
  if (!selected.length || quiet(now.toTimeString().slice(0, 5), start, end)) return [];
  const today = dayOf(now);
  const from = monthStart(today);
  const list = [];
  const add = (kind, id) => {
    if (selected.includes(kind)) list.push({ id: `${kind}/${id}`, kind, text: categories[kind] });
  };
  for (const a of openAlerts(app)) {
    const kind = a.kind === 'step' ? 'spike' : a.kind;
    if (['spike', 'budget', 'sync', 'renewal'].includes(kind)) add(kind, `${a.id}/${a.changedAt}`);
  }
  if (selected.includes('renewal')) {
    for (const e of calendar(app).next) if (e.source === 'calendar' && e.flow !== 'in' && e.day <= addDays(today, 6)) add('renewal', e.id);
  }
  const get = (period) => financials(app, period).find((r) => r.unit === currency);
  if (selected.includes('milestone') && get({ from, to: today })?.revenue >= parseAmount(options.milestone)) add('milestone', `${from}/${currency}/${options.milestone}`);
  if (selected.includes('margin')) {
    const last = previous('month', today);
    const a = get(last)?.margin;
    const b = get(previous('month', last.from))?.margin;
    if (a != null && b != null && parseAmount(a, { sum: true }) < parseAmount(b, { sum: true })) add('margin', `${last.from}/${currency}`);
  }
  const sent = new Set(readRecord(app, 'desktop', 'sent') ?? []);
  return list.filter((r) => !sent.has(r.id));
}

export function acknowledge(app, list) {
  app.store.write(() => putRecord(app, 'desktop', 'sent', [...new Set([...(readRecord(app, 'desktop', 'sent') ?? []), ...list.map((n) => n.id)])].slice(-2048)));
}
