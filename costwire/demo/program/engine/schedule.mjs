// Fixed costs and repeating income.
//
// A $120 domain renewal is two different facts: $120 leaves the bank once a year, and the
// domain costs $10 a month. Both are useful, and adding them together would count it twice.
// Every function here returns one view or the other, and a report only ever asks for one:
//
//   charged   the full amount on the day it is due
//   spread    the same amounts divided evenly over the days they pay for
//
// The two views add up to the same total over any number of whole billing periods.

import { divRound, split } from './money.mjs';
import { addDays, countDays, eachDay, maxDay, minDay, periodAt, periodStart } from './days.mjs';

/**
 * @typedef {object} Schedule
 * @property {string|null} period   day | week | month | quarter | year; null for a one-time amount
 * @property {number} [every]
 * @property {string} startsOn
 * @property {string|null} [anchor]      the day its charges are counted from, when that is before `startsOn`
 * @property {string|null} [endsOn]      last day it runs
 * @property {string|null} [trialUntil]  first day that is paid for, when it began with a free trial
 * @property {Array<{ from: string, amount: bigint }>} prices  oldest first
 * @property {Array<{ from: string, until: string|null }>} [pauses]  `until` is the day it resumes
 */

const cadence = (s) => ({ unit: s.period, every: s.every ?? 1, anchor: s.trialUntil ?? s.anchor ?? s.startsOn });
/** The first day that can have a charge. */
const begins = (s) => maxDay(s.startsOn, s.trialUntil ?? null);

/** The price in force on a day, with the day it counts from. */
export function versionOn(schedule, day) {
  let version = schedule.prices[0] ?? null;
  for (const p of schedule.prices) if (p.from <= day) version = p;
  return version;
}
export const priceOn = (schedule, day) => versionOn(schedule, day)?.amount ?? 0n;

const paused = (schedule, day) => (schedule.pauses ?? []).some((p) => p.from <= day && (!p.until || day < p.until));

/**
 * Every charge that pays for some part of [from, to]: { day, amount, start, end }, where start
 * and end bound the days it pays for.
 */
function occurrences(schedule, from, to) {
  const last = minDay(to, schedule.endsOn ?? null) ?? to;
  if (!schedule.period) {
    const day = schedule.startsOn;
    return day <= last ? [{ day, amount: priceOn(schedule, day), start: day, end: day }] : [];
  }
  const c = cadence(schedule);
  const out = [];
  const first = begins(schedule);
  let n = periodAt(c, maxDay(from, first)).index;
  for (let day = periodStart(c, n); day <= last; n++, day = periodStart(c, n)) {
    if (day < first || paused(schedule, day)) continue;
    out.push({ day, amount: priceOn(schedule, day), start: day, end: addDays(periodStart(c, n + 1), -1) });
  }
  return out;
}

/** What is due in [from, to], on the days it is due. */
export function charged(schedule, from, to) {
  return occurrences(schedule, from, to)
    .filter((o) => o.day >= from && o.day <= to)
    .map(({ day, amount }) => ({ day, amount }));
}

/** The same amounts divided over the days they pay for. */
export function spreadOut(schedule, from, to) {
  const out = [];
  for (const o of occurrences(schedule, from, to)) {
    if (o.end < from || o.start > to) continue;
    const days = countDays(o.start, o.end);
    const parts = split(o.amount, Array(days).fill(1n));
    eachDay(o.start, o.end).forEach((day, i) => {
      if (day >= from && day <= to && parts[i] !== 0n) out.push({ day, amount: parts[i] });
    });
  }
  return out;
}

/** The next charge after a day, or null when there is none. */
export function nextCharge(schedule, after) {
  if (!schedule.period) {
    return schedule.startsOn > after ? { day: schedule.startsOn, amount: priceOn(schedule, schedule.startsOn) } : null;
  }
  const c = cadence(schedule);
  const first = begins(schedule);
  let n = periodAt(c, maxDay(after, first)).index;
  for (let i = 0; i < 1200; i++, n++) {
    const day = periodStart(c, n);
    if (day <= after || day < first) continue;
    if (schedule.endsOn && day > schedule.endsOn) return null;
    if (!paused(schedule, day)) return { day, amount: priceOn(schedule, day) };
    if ((schedule.pauses ?? []).some((p) => p.from <= day && !p.until)) return null; // paused with no end
  }
  return null;
}

/** 'upcoming' | 'trial' | 'active' | 'paused' | 'ended' | 'once' */
export function stateOn(schedule, day) {
  if (!schedule.period) return 'once';
  if (schedule.endsOn && schedule.endsOn < day) return 'ended';
  if (paused(schedule, day)) return 'paused';
  if (schedule.trialUntil && day < schedule.trialUntil) return day < schedule.startsOn ? 'upcoming' : 'trial';
  return day < schedule.startsOn ? 'upcoming' : 'active';
}

/** The amount as a cost per year: $10 a month is $120, $1 a day is $365.25. */
export function perYear(amount, { period, every = 1 }) {
  const n = BigInt(every);
  switch (period) {
    case 'month': return divRound(amount * 12n, n);
    case 'quarter': return divRound(amount * 4n, n);
    case 'year': return divRound(amount, n);
    case 'day': return divRound(amount * 36525n, 100n * n);
    case 'week': return divRound(amount * 36525n, 700n * n);
    default: return 0n;
  }
}

/** The amount as a cost per month: $120 a year is $10, $1 a day is $30.4375. */
export function perMonth(amount, { period, every = 1 }) {
  const n = BigInt(every);
  switch (period) {
    case 'month': return divRound(amount, n);
    case 'quarter': return divRound(amount, 3n * n);
    case 'year': return divRound(amount, 12n * n);
    // 365.25 days in a year, twelve months
    case 'day': return divRound(amount * 36525n, 1200n * n);
    case 'week': return divRound(amount * 36525n, 8400n * n);
    default: return 0n;
  }
}
