// UTC due dates and accruals are independent views of the same agreements.
import { addDays, dayOf, maxDay, minDay, monthEnd, monthOf } from '../engine/days.mjs';
import { charged, spreadOut } from '../engine/schedule.mjs';
import { loadExpenses } from '../store/book.mjs';
import { needCurrency, needDay, needText, oneOf } from './input.mjs';
import { decimal, putRecord, records } from './finance-records.mjs';
import { loadRevenue } from './revenue.mjs';

const types = ['deadline', 'trial', 'domain', 'certificate', 'commitment', 'income', 'payment'];
export function saveEvent(app, input) {
  return app.store.write(() => {
    if (input.remove) {
      putRecord(app, 'event', input.remove, null);
      return { removed: true };
    }
    const type = oneOf(types, input.type, 'type');
    const name = needText(input.name, 'name', 'Event name');
    const day = needDay(input.day, 'day');
    const reminder = type === 'trial' || type === 'deadline';
    const id = app.store.newId('due');
    putRecord(app, 'event', id, { id, name, type, day, flow: reminder ? 'reminder' : type === 'income' ? 'in' : 'out',
      unit: reminder ? null : needCurrency(input.currency), amount: reminder ? null : decimal(input.amount) });
    return { id };
  });
}

export function calendar(app, { month = monthOf(dayOf(app.now())) } = {}) {
  const today = dayOf(app.now());
  const start = needDay(`${month}-01`, 'month');
  const end = monthEnd(start);
  const last = addDays(today, 89);
  // Never expand all intervening days when someone jumps several years.
  const ranges = end < today || start > last ? [[start, end], [today, last]] : [[minDay(start, today), maxDay(end, last)]];
  const events = records(app, 'event').filter((e) => ranges.some(([a, b]) => e.day >= a && e.day <= b))
    .map((e) => ({ ...e, amount: e.amount == null ? null : decimal(e.amount), source: 'calendar' }));
  const totals = new Map();
  for (const e of loadExpenses(app.store)) {
    for (const [a, b] of ranges) {
      for (const c of charged(e, a, b)) events.push({
        ...c, source: 'fixed', uid: e.uid, name: e.name, unit: e.unit, flow: 'out',
        type: e.trialUntil === c.day ? 'trial ends' : ['domain', 'certificate', 'hosting', 'server'].includes(e.category) ? e.category : e.period ? 'renewal' : 'payment',
      });
    }
    for (const c of spreadOut(e, start, end)) totals.set(e.unit, (totals.get(e.unit) ?? 0n) + c.amount);
  }
  for (const r of loadRevenue(app.store)) {
    // Discounts and pass-through amounts on revenue entries are not separate cash transfers.
    if (!['income', 'fee', 'refund'].includes(r.type)) continue;
    for (const [a, b] of ranges) for (const c of charged(r.schedule, a, b)) events.push({
      ...c, source: 'revenue', uid: r.uid, name: r.name, type: r.type, unit: r.unit, flow: r.type === 'income' ? 'in' : 'out',
    });
  }
  events.sort((a, b) => a.day.localeCompare(b.day) || a.name.localeCompare(b.name));
  const next = events.filter((e) => e.day >= today && e.day <= last);
  const windows = [7, 30, 90].map((days) => {
    const to = addDays(today, days - 1);
    const units = new Map();
    for (const e of next) {
      if (e.day > to || e.flow === 'reminder') continue;
      const row = units.get(e.unit) ?? { unit: e.unit, out: null, income: null };
      const field = e.flow === 'out' ? 'out' : 'income';
      row[field] = (row[field] ?? 0n) + e.amount;
      units.set(e.unit, row);
    }
    return { days, to, units: [...units.values()] };
  });
  return { month, today, events: events.filter((e) => e.day >= start && e.day <= end), windows, next,
    accrual: [...totals].map(([unit, amount]) => ({ unit, amount })) };
}
