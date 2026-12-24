// How well a day is known. "Nothing was spent" and "nothing is known" look the same in a list
// of charges, so every account keeps a record of which days were read, and when.
//
//   complete   the day is over and the provider was read after it settled
//   spread     the total is known, but it was measured over a longer gap and divided by time
//   settling   the day is over, the provider may still add to it
//   open       today: whatever is there is "so far"
//   partial    known in part; the recorded amount is a minimum
//   missing    no reading at all; the amount is unknown, not zero
//   untracked  before the account's first record: CostWire was not watching yet

import { addDays, eachDay, endOf } from './days.mjs';

const HOUR = 3_600_000;
const DAY = 86_400_000;

/**
 * @typedef {object} CoverageContext
 * @property {string} today
 * @property {string|null} [since]   the account's first recorded day
 * @property {number} [settleHours]  after a day ends, how long until its total is final
 * @property {number} [lagHours]     how far a provider's figures trail real time
 */

/**
 * @param {{ state: string, reason?: string|null, checkedAt: string, checked?: number }|undefined} record
 *   stored coverage; `checked` is `checkedAt` in milliseconds, when somebody has worked that out before
 * @param {string} day
 * @param {CoverageContext} context
 */
export function dayState(record, day, { today, since = null, settleHours = 0 }) {
  if (day > today) return { state: 'future', reason: null };
  if (!record) {
    if (since && day < since) return { state: 'untracked', reason: 'before_first_reading' };
    return day === today ? { state: 'open', reason: 'no_reading' } : { state: 'missing', reason: 'no_reading' };
  }
  if (record.state === 'partial') return { state: 'partial', reason: record.reason ?? 'incomplete' };
  if (day === today) return { state: 'open', reason: null };
  const checked = record.checked ?? Date.parse(record.checkedAt);
  if (checked < endOf(day)) return { state: 'partial', reason: 'not_read_since' };
  if (checked < endOf(day) + settleHours * HOUR) return { state: 'settling', reason: null };
  return { state: record.state, reason: record.reason ?? null };
}

/**
 * The share of a day that is not covered yet, in milliseconds: 0 for a finished day, all of it
 * for a missing or future one. A day before the account's first record counts as 0: it is
 * reported as untracked, and no spend is made up for it.
 *
 * @param {CoverageContext} context
 */
export function unknownMs(record, day, { today, since = null, settleHours = 0, lagHours = 0 }) {
  if (day > today) return DAY;
  if (!record) return since && day < since ? 0 : DAY;
  if (isSolid(dayState(record, day, { today, since, settleHours }).state)) return 0;
  const seenUntil = Date.parse(record.checkedAt) - lagHours * HOUR;
  const ahead = Math.min(DAY, Math.max(0, endOf(day) - seenUntil));
  // A day measured in part adds the time that was not measured. When only the size of the gap is
  // unknown (an unreadable line on a bill), nothing is made up for it: the total stays a minimum.
  if (record.state !== 'partial' || record.knownMs == null) return ahead;
  return Math.max(ahead, DAY - Math.min(DAY, record.knownMs));
}

/** States good enough to work out a daily pace from. */
export const isSolid = (state) => state === 'complete' || state === 'spread';

/** States that mean a total over the range is a minimum. */
export const isGap = (state) => state === 'partial' || state === 'missing' || state === 'untracked';

/**
 * Coverage of a range, in the terms a person needs: how many days are known, which are not.
 *
 * @param {Map<string, object>} records  day → stored coverage
 * @param {CoverageContext} context
 */
export function coverageOf(records, from, to, context) {
  const counts = { complete: 0, spread: 0, settling: 0, open: 0, partial: 0, missing: 0, untracked: 0 };
  const gaps = [];
  const until = to > context.today ? context.today : to;
  if (from <= until) {
    for (const day of eachDay(from, until)) {
      const { state, reason } = dayState(records.get(day), day, context);
      counts[state]++;
      if (isGap(state)) {
        const last = gaps.at(-1);
        if (last && last.state === state && last.reason === reason && last.to === addDays(day, -1)) last.to = day;
        else gaps.push({ from: day, to: day, state, reason });
      }
    }
  }
  return { counts, gaps };
}
