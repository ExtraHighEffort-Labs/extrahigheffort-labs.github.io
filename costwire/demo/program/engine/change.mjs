// What an increase is made of.
//
// The usual level of a project is one number. To say which part of the project went up, that
// number is divided between the parts the way the days it stands for were divided. So the parts
// of the usual level add up to it, the parts of the new level add up to that, and what each part
// went up by adds up to the whole increase, to the last billionth.

import { abs, divRound, ONE } from './money.mjs';

/**
 * Divide an amount in proportion to sums, one of which may be below zero: a correction. What is
 * rounded is the running total, so the parts add up to the amount exactly.
 *
 * @param {bigint} amount
 * @param {bigint[]} sums  together more than zero
 */
export function portion(amount, sums) {
  const whole = sums.reduce((a, b) => a + b, 0n);
  if (whole <= 0n) throw new RangeError('What an amount is divided by must add up to more than zero');
  let all = 0n;
  let given = 0n;
  return sums.map((sum) => {
    all += sum;
    const until = divRound(amount * all, whole);
    const part = until - given;
    given = until;
    return part;
  });
}

/**
 * The days that show how a usual day is made up: the half of them that came closest to it, and
 * every other one that came as close. An odd day some weeks ago is not among them, so what was
 * unusual then does not count as usual now.
 *
 * @param {Array<[string, bigint]>} days  [day, amount]
 * @param {bigint} usual  more than zero
 * @returns {string[]}
 */
export function typicalDays(days, usual) {
  const used = days.filter(([, amount]) => amount > 0n);
  if (!used.length) return [];
  const away = used.map(([, amount]) => abs(amount - usual)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const far = away[Math.ceil(away.length / 2) - 1];
  return used.filter(([, amount]) => abs(amount - usual) <= far).map(([day]) => day);
}

const most = (a, b) => (b.extra > a.extra ? 1 : b.extra < a.extra ? -1 : b.now > a.now ? 1 : b.now < a.now ? -1 : String(a.key).localeCompare(String(b.key)));

/**
 * Every part of an increase, the one that went up most first.
 *
 * @param {object} change
 * @param {bigint} change.now    what it costs now
 * @param {bigint} change.usual  what it cost before, 0 when that was nothing
 * @param {Map<any, bigint>} change.nowBy    what each part came to on the days `now` is about
 * @param {Map<any, bigint>} change.usualBy  what each part came to on the days that stand for `usual`
 * @returns {Array<{ key: any, now: bigint, usual: bigint, extra: bigint }>}
 */
export function partsOf({ now, usual, nowBy, usualBy }) {
  const keys = [...new Set([...nowBy.keys(), ...usualBy.keys()])];
  const share = (amount, by) => {
    const sums = keys.map((key) => by.get(key) ?? 0n);
    if (sums.reduce((a, b) => a + b, 0n) === amount) return sums; // nothing to divide, also when refunds were more than charges
    return amount === 0n ? keys.map(() => 0n) : portion(amount, sums);
  };
  const [after, before] = [share(now, nowBy), share(usual, usualBy)];
  return keys.map((key, i) => ({ key, now: after[i], usual: before[i], extra: after[i] - before[i] })).filter((p) => p.now !== 0n || p.usual !== 0n).sort(most);
}

/**
 * How much of what a part went up by is a higher price: what was used now, at what a unit costs now
 * less what it cost before. The rest of the increase is that more was used, at the price of before.
 *
 * @param {{ amount: bigint, quantity: bigint }} after   more than zero, both of them
 * @param {{ amount: bigint, quantity: bigint }} before
 * @returns {bigint}
 */
export const priceEffect = (after, before) => after.amount - divRound(before.amount * after.quantity, before.quantity);

/** What so many units cost, when `amount` was paid for `quantity`. */
export const priceOf = ({ amount, quantity }, units) => divRound(amount * BigInt(units) * ONE, quantity);
