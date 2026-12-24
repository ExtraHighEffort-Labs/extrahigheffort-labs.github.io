// How numbers and dates are written. Amounts arrive as exact text and are formatted by the same
// code the command line and the exports use, so no two places round differently.
import { abs, parseAmount, toNumber } from '/costwire/demo/program/engine/money.mjs';
import { counted as countedOf, currencyDigits, formatAmount, isMoney } from '/costwire/demo/program/engine/units.mjs';
import { addDays, addMonths, diffDays, monthEnd, monthStart } from '/costwire/demo/program/engine/days.mjs';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export { isMoney };
/** The exact amount behind a text. Sums that were made here are exact amounts already. */
export const amount = (text) => (text === null || text === undefined ? null : typeof text === 'bigint' ? text : parseAmount(text, { sum: true }));
/** Good enough for the height of a bar, never for a number that is shown. */
export const plain = (text) => (text === null || text === undefined ? 0 : toNumber(amount(text)));
export const isZero = (text) => text === null || text === undefined || amount(text) === 0n;
export const add = (...texts) => texts.reduce((sum, text) => sum + (amount(text) ?? 0n), 0n);
export const isNegative = (text) => amount(text) < 0n;

/**
 * '1234.5', 'USD' → $1,234.50
 * @param {{ sign?: boolean, places?: number }} [options] sign: put a plus before what is added
 */
export function money(text, unit, { sign = false, places } = {}) {
  if (text === null || text === undefined) return '—';
  const value = amount(text);
  const written = formatAmount(value, unit, places === undefined ? {} : { places }).replace(/^-/, '−');
  return sign && value > 0n ? `+${written}` : written;
}

/** How much was used: '1.93 million tokens'. */
export const counted = (text, measure) => countedOf(amount(text), measure);

/** A number that was worked out ahead of time. Nobody can expect a tenth of an email. */
export function rough(text, unit) {
  if (text === null || text === undefined) return '—';
  return `≈ ${money(text, unit, isMoney(unit) || Math.abs(plain(text)) < 100 ? {} : { places: 0 })}`;
}

/** A round version for axes and tight places: $1.2K. The full amount is always one step away. */
export function shortMoney(number, unit) {
  const size = Math.abs(number);
  const steps = [[1e9, 'B'], [1e6, 'M'], [1e4, 'K']];
  const [by, letter] = steps.find(([from]) => size >= from) ?? [1, ''];
  const scaled = number / (letter === 'K' ? 1e3 : by);
  const digits = letter ? (Math.abs(scaled) < 100 && !Number.isInteger(scaled) ? 1 : 0) : size === 0 || Number.isInteger(number) ? 0 : size < 0.01 ? 4 : size < 1 && currencyDigits(isMoney(unit) ? unit : 'USD') ? 2 : size < 10 ? 2 : 0;
  const body = Math.abs(scaled).toLocaleString('en-US', { minimumFractionDigits: letter ? 0 : digits, maximumFractionDigits: digits });
  const sign = number < 0 ? '−' : '';
  if (!isMoney(unit)) return `${sign}${body}${letter}`;
  const symbol = { USD: '$', EUR: '€', GBP: '£', INR: '₹', KRW: '₩', CNY: 'CN¥' }[unit];
  return symbol ? `${sign}${symbol}${body}${letter}` : `${sign}${body}${letter} ${unit}`;
}

/** The word for a unit that is not money: 1 email, 2 emails. */
export const count = (n, one, many = `${one}s`) => `${Number(n).toLocaleString('en-US')} ${Number(n) === 1 ? one : many}`;

// Making one takes longer than using it, and a table has a percentage on every line.
const PERCENT = [0, 1, 2].map((digits) => new Intl.NumberFormat('en-US', { maximumFractionDigits: digits, signDisplay: 'negative' }));
export const percent = (part, digits = 0) => (part === null || part === undefined || !Number.isFinite(part) ? '—' : `${PERCENT[digits].format(part * 100).replace(/^-/, '−')}%`);
/** How much of a limit is used. Rounded down everywhere, so that it never says all of it too early. */
export const usedPart = (part) => percent(Math.trunc(part * 100 + 1e-9) / 100);

/** A share of a whole that never says 0% of something or 100% of a part. */
export function share(part, whole) {
  if (!whole) return '';
  const value = part / whole;
  if (value > 0 && value < 0.005) return '<1%';
  if (value < 1 && value > 0.995) return '>99%';
  return percent(value);
}

const LIST = new Intl.ListFormat('en', { type: 'conjunction' });
/** 'one, two, and three' */
export const listed = (names) => LIST.format(names);

const cut = (day) => [Number(day.slice(0, 4)), Number(day.slice(5, 7)), Number(day.slice(8, 10))];
const weekday = (day) => DAYS[new Date(`${day}T00:00:00Z`).getUTCDay()];

/** 'Dec 18' */
export const shortDay = (day) => { const [, m, d] = cut(day); return `${MONTHS[m - 1].slice(0, 3)} ${d}`; };
/** 'Dec 18, 2026' */
export const longDay = (day) => `${shortDay(day)}, ${day.slice(0, 4)}`;
/** 'Fri, Dec 18' */
export const weekDay = (day) => `${weekday(day)}, ${shortDay(day)}`;
/** 'December 2026', or 'December' when the year is clear. */
export const monthName = (day, { year = true } = {}) => `${MONTHS[cut(day)[1] - 1]}${year ? ` ${day.slice(0, 4)}` : ''}`;
export const shortMonth = (day) => MONTHS[cut(day)[1] - 1].slice(0, 3);

/**
 * The day it is where somebody sits, for what they do themselves. Everything else goes by days in
 * UTC, the way providers bill.
 */
export function hereDay(now) {
  const here = new Date(now);
  return `${here.getFullYear()}-${String(here.getMonth() + 1).padStart(2, '0')}-${String(here.getDate()).padStart(2, '0')}`;
}

/** A date the way it is needed: without the year when it is this one. */
export const nearDay = (day, today) => (day.slice(0, 4) === today.slice(0, 4) ? shortDay(day) : longDay(day));

/** 'Dec 1 to 18', 'Nov 20 to Dec 18', 'December 2026', '2026' */
export function range(from, to, { today = null } = {}) {
  if (from === to) return longDay(from);
  if (from.endsWith('-01-01') && to === `${from.slice(0, 4)}-12-31`) return from.slice(0, 4);
  if (from === monthStart(from) && to === monthEnd(from)) return monthName(from);
  const same = from.slice(0, 4) === to.slice(0, 4);
  const short = same && today?.slice(0, 4) === to.slice(0, 4);
  const end = from.slice(0, 7) === to.slice(0, 7) ? String(cut(to)[2]) : shortDay(to);
  return `${same ? shortDay(from) : longDay(from)} to ${end}${short ? '' : `, ${to.slice(0, 4)}`}`;
}

/** What a bar stands for: a day, a week or a month. */
export function bucketName(point, interval) {
  if (interval === 'month') return monthName(point.day);
  if (interval === 'week') return `${shortDay(point.day)} to ${longDay(point.to)}`;
  return `${weekDay(point.day)}, ${point.day.slice(0, 4)}`;
}

/** 'in 3 days', 'today', 'yesterday' */
export function inDays(day, today) {
  const n = diffDays(today, day);
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n === -1) return 'yesterday';
  return n > 0 ? `in ${n} days` : `${-n} days ago`;
}

/** How long something lasts: '18 days', '1 day', '5 hours'. */
export function lasts(days) {
  if (days === null || days === undefined) return '—';
  if (days >= 730) return 'over 2 years';
  if (days >= 90) return `${Math.floor(days / 30.44)} months`;
  if (days >= 10) return `${Math.floor(days)} days`;
  if (days >= 2) return `${(Math.floor(days * 10) / 10).toLocaleString('en-US')} days`;
  if (days >= 1) return 'about a day';
  const hours = Math.floor(days * 24);
  return hours < 1 ? 'less than an hour' : count(hours, 'hour');
}

/** '4 min ago'. `now` comes from the server, which in the demo is not the time on the wall. */
export function ago(iso, now) {
  if (!iso) return 'never';
  const seconds = (Date.parse(now) - Date.parse(iso)) / 1000;
  if (seconds < 90) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/** The size of a file: '4.1 MB'. */
export function bytes(n) {
  const step = n < 1000 ? 0 : Math.min(3, Math.floor(Math.log10(n) / 3));
  return `${(n / 1000 ** step).toLocaleString('en-US', { maximumFractionDigits: step > 1 ? 1 : 0 })} ${['bytes', 'KB', 'MB', 'GB'][step]}`;
}

/** 'Dec 18, 2026, 15:30 UTC' */
export const moment = (iso) => (iso ? `${longDay(iso.slice(0, 10))}, ${iso.slice(11, 16)} UTC` : '—');

/** A comparison as a sentence part: { up: true, text: '20%' }. Null when there is nothing to compare. */
export function change(compare) {
  if (!compare) return null;
  const now = amount(compare.now);
  const before = amount(compare.before);
  if (before === 0n) return now === 0n ? null : { up: true, fresh: true, text: 'new' };
  if (before < 0n) return null;
  const part = toNumber(now - before) / toNumber(before);
  const size = Math.abs(part);
  if (size < 0.005) return { up: null, text: 'same' };
  return { up: part > 0, text: size >= 10 ? `${Math.round(size + (part > 0 ? 1 : 0))}×` : `${Math.round(size * 100)}%` };
}

/** The unit that comes first: the one asked for, else money, else whatever there is. */
export const mainUnit = (units, wanted) => units?.find((u) => u.unit === wanted) ?? units?.find((u) => u.money) ?? units?.[0] ?? null;
export const otherUnits = (units, main) => (units ?? []).filter((u) => u !== main);
/** Days that could not be read did not cost nothing. An amount that is null is not known. */
export const isUnknown = (u) => u?.total.net === null;
/** What something came to, as text. */
export const cameTo = (u) => (isUnknown(u) ? 'unknown' : money(u.total.net, u.unit));
/** The same for one of its other units, which nobody could tell from the word 'unknown' alone. */
export const alsoCameTo = (u) => (isUnknown(u) ? `unknown in ${u.unit}` : isZero(u.total.net) && !isZero(u.forecast?.net) ? `${rough(u.forecast.net, u.unit)} expected` : money(u.total.net, u.unit));
/** Whether an amount is worth a word: there is something, or nobody knows. */
export const isSome = (u) => isUnknown(u) || !isZero(u.total.net);
/** The same, with what is still expected. */
export const isAny = (u) => isSome(u) || !isZero(u.forecast?.net);

export { abs, addDays, addMonths, diffDays, monthEnd, monthStart, parseAmount };
