// Calendar days and billing periods.
//
// A day is the text 'YYYY-MM-DD'. Providers bill by UTC day (the few that use another zone say
// so in their adapter), so a day here is the provider's billing day and "today" is today in
// UTC. Days are compared as text. No local time is involved, so daylight saving cannot shift
// or drop one.

const MS = 86_400_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// Every day from outside is in these years. Others are a slip, or say "never" (0001-01-01,
// 9999-12-31), and there is no end to counting towards one of those.
const FIRST = '2000-01-01';
const LAST = '2199-12-31';

export const dayOf = (date) => date.toISOString().slice(0, 10);
export const today = (now = new Date()) => dayOf(now);

// Every chart and every total asks for the same days over and over, so each is worked out once.
const starts = new Map();
const names = new Map();
const isUsual = (day) => day >= FIRST && day <= LAST;

export function startOf(day) {
  let time = starts.get(day);
  if (time === undefined) {
    time = Date.parse(`${day}T00:00:00Z`);
    if (isUsual(day) && Number.isFinite(time)) starts.set(day, time);
  }
  return time;
}
export const endOf = (day) => startOf(day) + MS;

/** The day that starts at a moment. */
function dayAt(time) {
  let day = names.get(time);
  if (day === undefined) {
    day = dayOf(new Date(time));
    if (isUsual(day)) names.set(time, day);
  }
  return day;
}

export function isDay(value) {
  if (typeof value !== 'string' || !DAY.test(value) || value < FIRST || value > LAST) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && dayOf(new Date(time)) === value; // rejects 2026-02-30
}

/** Does this say when something was, on a day that can be? */
export function isMoment(value) {
  const time = Date.parse(value);
  return Number.isFinite(time) && isDay(dayOf(new Date(time)));
}

export const addDays = (day, n) => dayAt(startOf(day) + n * MS);
/** Whole days from a to b: diffDays('2026-02-28', '2026-03-01') is 1. */
export const diffDays = (a, b) => Math.round((startOf(b) - startOf(a)) / MS);
/** Days in a range, both ends counted. Zero when the range is empty. */
export const countDays = (from, to) => Math.max(0, diffDays(from, to) + 1);

export function eachDay(from, to) {
  const out = [];
  for (let t = startOf(from), end = startOf(to); t <= end; t += MS) out.push(dayAt(t));
  return out;
}

export const minDay = (a, b) => (a == null ? b : b == null ? a : a < b ? a : b);
export const maxDay = (a, b) => (a == null ? b : b == null ? a : a > b ? a : b);

export const monthOf = (day) => day.slice(0, 7);
export const monthStart = (day) => `${day.slice(0, 7)}-01`;
export function daysInMonth(day) {
  return new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)).getUTCDate();
}
export const monthEnd = (day) => `${day.slice(0, 7)}-${String(daysInMonth(day)).padStart(2, '0')}`;

/**
 * The same day of the month, n months later, held to the end of shorter months. Always count
 * from the original anchor (Jan 31 + 1 = Feb 28, Jan 31 + 2 = Mar 31), never from the last result.
 */
export function addMonths(day, n) {
  const index = Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1 + n;
  const first = `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((((index % 12) + 12) % 12) + 1).padStart(2, '0')}-01`;
  const date = Math.min(Number(day.slice(8, 10)), daysInMonth(first));
  return `${first.slice(0, 8)}${String(date).padStart(2, '0')}`;
}

/** Monday of the week (ISO weeks). */
export function weekStart(day) {
  const weekday = (new Date(startOf(day)).getUTCDay() + 6) % 7;
  return addDays(day, -weekday);
}

/** First day of the chart bucket a day belongs to. */
export function bucketOf(day, interval) {
  if (interval === 'month') return monthStart(day);
  if (interval === 'week') return weekStart(day);
  return day;
}
export function bucketEnd(bucket, interval) {
  if (interval === 'month') return monthEnd(bucket);
  if (interval === 'week') return addDays(bucket, 6);
  return bucket;
}

// How a schedule repeats: `every` × `unit`, counted from an anchor day.
const MONTHS_IN = { month: 1, quarter: 3, year: 12 };
const DAYS_IN = { day: 1, week: 7 };
export const CADENCES = ['day', 'week', 'month', 'quarter', 'year'];

/** Start of the n-th period after the anchor (n may be negative). */
export function periodStart(cadence, n) {
  const { unit, every = 1, anchor } = cadence;
  if (MONTHS_IN[unit]) return addMonths(anchor, n * every * MONTHS_IN[unit]);
  if (DAYS_IN[unit]) return addDays(anchor, n * every * DAYS_IN[unit]);
  throw new RangeError(`Unknown period "${unit}"`);
}

/**
 * The period a day falls in, as { index, start, end } with `end` inclusive.
 * A monthly period anchored on the 31st starts on the last day of shorter months.
 */
export function periodAt(cadence, day) {
  const { unit, every = 1, anchor } = cadence;
  let n;
  if (MONTHS_IN[unit]) {
    const months = (Number(day.slice(0, 4)) - Number(anchor.slice(0, 4))) * 12
      + Number(day.slice(5, 7)) - Number(anchor.slice(5, 7));
    n = Math.floor(months / (every * MONTHS_IN[unit])) + 1;
  } else if (DAYS_IN[unit]) {
    n = Math.floor(diffDays(anchor, day) / (every * DAYS_IN[unit])) + 1;
  } else {
    throw new RangeError(`Unknown period "${unit}"`);
  }
  // Two steps at most: the next period, and this one where it begins later in the month.
  for (let steps = 0; periodStart(cadence, n) > day; n--) if (++steps > 2) throw new RangeError(`Cannot count to ${day}`);
  return { index: n, start: periodStart(cadence, n), end: addDays(periodStart(cadence, n + 1), -1) };
}

/** Every period that touches [from, to]. */
export function periodsIn(cadence, from, to) {
  const out = [];
  if (from > to) return out;
  let period = periodAt(cadence, from);
  while (period.start <= to && DAY.test(period.start)) {
    out.push(period);
    const index = period.index + 1;
    period = { index, start: periodStart(cadence, index), end: addDays(periodStart(cadence, index + 1), -1) };
  }
  return out;
}

export const MONTHLY = { unit: 'month', every: 1, anchor: '2000-01-01' };
