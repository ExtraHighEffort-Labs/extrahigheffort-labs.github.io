// Finding days and weeks that stand out, with plain arithmetic.
//
// "Usual" is the median of earlier days, and how much days normally differ is the median
// distance from it (MAD). Unlike an average, neither moves much because of one odd day, so a
// spike last week does not hide a spike today. The same data always gives the same answer.

import { divRound } from './money.mjs';

// `spread`   how many times the normal variation a day must stand out by
// `part`     how much of the last four weeks' total it must be worth, in thousandths
// `ratio`    how much a week must cost compared with the weeks before, in hundredths
// `least`    the smallest difference worth mentioning, in whole dollars (scaled for other currencies)
// `quiet`    days without anything new before an account counts as gone quiet
export const SENSITIVITY = {
  __proto__: null,
  low: { spread: 9n, part: 100n, ratio: 250n, least: 10n, quiet: 7 },
  normal: { spread: 5n, part: 40n, ratio: 175n, least: 3n, quiet: 3 },
  high: { spread: 3n, part: 15n, ratio: 135n, least: 1n, quiet: 2 },
};

// Roughly what a dollar is in currencies with much smaller units. Only used for `least`.
const SCALE = { JPY: 150n, KRW: 1400n, INR: 85n, CNY: 7n, HKD: 8n, TWD: 32n, IDR: 16_000n, VND: 25_000n, HUF: 350n, CLP: 950n, CZK: 23n, MXN: 18n, ZAR: 18n, THB: 34n, PHP: 58n, TRY: 45n, RUB: 90n };
export const leastWorthSaying = (sensitivity, unit) => SENSITIVITY[sensitivity].least * (SCALE[unit] ?? 1n) * 1_000_000_000n;

const byAmount = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function median(amounts) {
  if (!amounts.length) return 0n;
  const sorted = [...amounts].sort(byAmount);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : divRound(sorted[half - 1] + sorted[half], 2n);
}

const size = (n) => (n < 0n ? -n : n);

/**
 * Does a day stand out from the days before it?
 *
 * @param {bigint} amount
 * @param {bigint[]} before   earlier fully known days, at least 7
 * @param {{ total: bigint, unit: string, sensitivity: string }} context  total: everything spent in those four weeks
 * @returns {{ usual: bigint, extra: bigint, sometimes?: true }|null}  sometimes: usual is a day it was used on
 */
export function standsOut(amount, before, { total, unit, sensitivity }) {
  if (before.length < 7) return null;
  const s = SENSITIVITY[sensitivity];
  const usual = median(before);
  if (usual <= 0n) {
    // Used now and then. A day only stands out next to the other days it was used on.
    const used = before.filter((x) => x > 0n);
    const most = used.reduce((a, b) => (b > a ? b : a), 0n);
    const extra = amount - most;
    if (used.length < 3 || amount * 100n < most * s.ratio * 2n || extra < leastWorthSaying(sensitivity, unit) || extra * 1000n < total * s.part) return null;
    return { usual: median(used), extra: amount - median(used), sometimes: true };
  }
  const variation = median(before.map((x) => size(x - usual)));
  // 1.4826 turns a MAD into a standard deviation. A very even series still gets a 10% margin.
  const scaled = divRound(variation * 14826n, 10000n);
  const margin = scaled > usual / 10n ? scaled : usual / 10n;
  const extra = amount - usual;
  if (extra <= margin * s.spread || extra < leastWorthSaying(sensitivity, unit) || extra * 1000n < total * s.part) return null;
  return { usual, extra };
}

/**
 * Did something that cost nothing for weeks start to cost money? A forgotten job, or a key in
 * the wrong hands, begins like this.
 *
 * @returns {{ total: bigint, days: number }|null}
 */
export function wokeUp(recent, before, { unit, sensitivity }) {
  if (before.length < 21 || before.some((x) => x > 0n)) return null;
  const used = recent.filter((x) => x > 0n);
  const total = used.reduce((a, b) => a + b, 0n);
  return used.length >= 2 && total >= leastWorthSaying(sensitivity, unit) ? { total, days: used.length } : null;
}

/**
 * Has spending moved to a higher level? Compares the last seven known days with the four weeks
 * before, and still has to hold without the most expensive of the seven: one bad day is a
 * spike, not a new level.
 *
 * @param {bigint[]} recent
 * @param {bigint[]} before
 * @returns {{ perDay: bigint, usual: bigint, perMonth: bigint }|null}  perMonth: what the change adds to a month
 */
export function movedUp(recent, before, { unit, sensitivity }) {
  if (recent.length < 7 || before.length < 14) return null;
  const s = SENSITIVITY[sensitivity];
  const sum = (list) => list.reduce((a, b) => a + b, 0n);
  const usual = divRound(sum(before), BigInt(before.length));
  if (usual <= 0n) return null;
  const perDay = divRound(sum(recent), BigInt(recent.length));
  const calm = [...recent].sort(byAmount).slice(0, -1);
  const higher = (level) => level * 100n >= usual * s.ratio;
  const perMonth = (perDay - usual) * 30n;
  if (!higher(perDay) || !higher(divRound(sum(calm), BigInt(calm.length))) || perMonth < leastWorthSaying(sensitivity, unit) * 3n) return null;
  return { perDay, usual, perMonth };
}
