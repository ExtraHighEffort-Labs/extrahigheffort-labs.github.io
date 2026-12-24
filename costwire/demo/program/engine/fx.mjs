// Currency conversion.
//
// Off unless the user picks a reporting currency. Each day's charge is converted at that day's
// rate, and the original amount and currency stay on the record. Markets are closed at
// weekends, so a day uses the last published rate up to a week old. When there is none, the
// amount is left out of the converted total and listed on its own. It is never converted at a
// guess and never counted as zero.

import { divRound } from './money.mjs';
import { diffDays, maxDay } from './days.mjs';
import { isMoney } from './units.mjs';

const MAX_AGE_DAYS = 7;
const RATE_DIGITS = 12;
export const RATE_ONE = 10n ** BigInt(RATE_DIGITS);

/** '7.1234' → 7123400000000n. Rates are positive decimals. */
export function parseRate(text) {
  const match = /^(\d{1,12})(?:\.(\d{1,12}))?$/.exec(String(text).trim());
  if (!match) throw new RangeError(`"${text}" is not an exchange rate`);
  const rate = BigInt(match[1] + (match[2] ?? '').padEnd(RATE_DIGITS, '0'));
  if (rate <= 0n) throw new RangeError('An exchange rate must be above zero');
  return rate;
}

export function formatRate(rate) {
  const text = String(rate).padStart(RATE_DIGITS + 1, '0');
  return `${text.slice(0, -RATE_DIGITS)}.${text.slice(-RATE_DIGITS)}`.replace(/\.?0+$/, '');
}

/**
 * Rates from one source. The European Central Bank quotes everything against the euro, so
 * USD → CNY is worked out from two of its rates for the same day. Of rates someone typed in, both
 * may be of any day, and they may be written either way round.
 *
 * @param {Array<{ base: string, quote: string, day: string, rate: string }>} rows
 * @param {{ maxAgeDays?: number }} [options]  Infinity for rates someone typed in: they hold until the next one
 */
export function rateTable(rows, { maxAgeDays = MAX_AGE_DAYS } = {}) {
  const pairs = new Map();
  for (const row of rows) {
    const key = `${row.base}${row.quote}`;
    if (!pairs.has(key)) pairs.set(key, []);
    pairs.get(key).push({ day: row.day, rate: parseRate(row.rate) });
  }
  for (const list of pairs.values()) list.sort((a, b) => a.day.localeCompare(b.day));

  // The latest rate on or before a day, or null when it is too old to use.
  const at = (base, quote, day) => {
    const list = pairs.get(`${base}${quote}`);
    if (!list) return null;
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].day <= day) lo = mid + 1;
      else hi = mid;
    }
    const found = list[lo - 1];
    return found && diffDays(found.day, day) <= maxAgeDays ? found : null;
  };

  return {
    /** { rate, day } to turn 1 `from` into `to` on a day, or null. */
    find(from, to, day) {
      if (from === to) return { rate: RATE_ONE, day };
      const direct = at(from, to, day);
      const inverse = at(to, from, day);
      if (direct && !(inverse?.day > direct.day)) return direct;
      if (inverse) return { rate: divRound(RATE_ONE * RATE_ONE, inverse.rate), day: inverse.day };
      const a = at('EUR', from, day);
      const b = at('EUR', to, day);
      if (a && b && (a.day === b.day || maxAgeDays === Infinity)) return { rate: divRound(b.rate * RATE_ONE, a.rate), day: maxDay(a.day, b.day) };
      return null;
    },
  };
}

export const convert = (amount, rate) => divRound(amount * rate, RATE_ONE);

/**
 * Convert charges to one currency. Charges without a usable rate come back in `left`, in their
 * own currency. Units that are not money are not touched.
 *
 * @param {string} today  charges in the future use today's rate
 * @param {{ known?: Map<object, object>, keeps?: (cell: object) => boolean }} [options]
 *   known  charges that were converted before; the ones `keeps` says yes to are put in for the next time
 */
export function convertCells(cells, to, table, today, { known = new Map(), keeps = () => false } = {}) {
  const done = [];
  const left = [];
  // One rate counts for every charge of a day.
  const found = new Map();
  const rateFor = (unit, day) => {
    const key = `${unit}${day}`;
    if (!found.has(key)) found.set(key, table.find(unit, to, day));
    return found.get(key);
  };
  for (const cell of cells) {
    if (cell.unit === to || !isMoney(cell.unit)) {
      done.push(cell);
      continue;
    }
    const before = known.get(cell);
    if (before) {
      done.push(before);
      continue;
    }
    const rate = rateFor(cell.unit, cell.day > today ? today : cell.day);
    if (!rate) {
      left.push(cell);
      continue;
    }
    const amount = convert(cell.amount, rate.rate);
    const covered = convert(cell.covered ?? 0n, rate.rate);
    const converted = { ...cell, unit: to, amount, covered, original: { unit: cell.unit, amount: cell.amount, covered: cell.covered ?? 0n, rate: rate.rate, rateDay: rate.day } };
    done.push(converted);
    if (keeps(cell)) known.set(cell, converted);
  }
  return { cells: done, left };
}
