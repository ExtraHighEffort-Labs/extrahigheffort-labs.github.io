// Reading a provider that does not answer everything.
//
// Charges come in parts, such as months, and besides them an adapter asks for names, limits and
// balances. An old month that fails, or a list of names, must not throw away what was read. So
// what is missing is said, and what may work later is asked for again.

import { addDays, diffDays, maxDay, minDay, MONTHLY, periodsIn } from '../engine/days.mjs';
import { isRefusal, isTrouble, LONGEST_WAIT, mapLimit, optional } from './http.mjs';

/** After this many milliseconds nothing more is begun: an account has to be read within three minutes, retries included. */
export const LONG_ENOUGH = 100_000;

/** Why days are missing that a later sync reads. */
export const LATER = 'There is a lot to read, so CostWire gets the older days on the next syncs.';
export const nextTime = (err) => `${err.message}. CostWire tries again on the next sync.`;

/**
 * Whose account it is, when that takes a request of its own. Null when the key may not say.
 * `{ unread: true }` after trouble: then the charges count if the key is the one that was read
 * before, and nothing is saved if it is not.
 *
 * @param {object[]} gaps
 * @param {() => Promise<{ id: string, label?: string }|null>} read
 */
export async function whoIs(gaps, read) {
  try {
    return await optional(read);
  } catch (err) {
    if (!isTrouble(err)) throw err;
    gaps.push({ what: 'whose account it is', why: `${err.message}. CostWire asks again on the next sync.`, minor: true });
    return { unread: true };
  }
}

/**
 * For what is nice to have. The function it returns gives an answer, or null and a gap.
 *
 *   minor  false when charges are missing without it
 *   later  called when it may work the next time
 *
 * @param {object[]} gaps
 * @param {(err: Error) => string|null} [refused]  what to say when the key may not read it
 * @returns {<T>(what: string, read: () => Promise<T>, options?: { minor?: boolean, later?: () => void }) => Promise<T|null>}
 */
export const extras = (gaps, refused = () => null) => async (what, read, { minor = true, later = () => {} } = {}) => {
  try {
    return await read();
  } catch (err) {
    if (!isRefusal(err) && !isTrouble(err)) throw err;
    if (isTrouble(err)) later();
    const why = (isRefusal(err) && refused(err)) || err.message;
    const same = gaps.find((g) => Boolean(g.minor) === minor && g.why === why);
    if (same) same.what += `, ${what}`;
    else gaps.push({ what, why, minor });
    return null;
  }
};

/** Ways to cut a range into parts: calendar periods, or stretches of days that end with its last day. */
export const byPeriod = (period = MONTHLY) => (from, to) =>
  periodsIn(period, from, to).map(({ start, end }) => ({ from: maxDay(start, from), to: minDay(end, to) }));
export const byDays = (most) => (from, to) => {
  const parts = [];
  for (let end = to; end >= from; end = addDays(end, -most)) parts.push({ from: maxDay(from, addDays(end, 1 - most)), to: end });
  return parts;
};

/** The shortest range with all of these in it, or null. A sync has one range for what to read again. */
export const around = (ranges) => (ranges.length ? { from: ranges.map((r) => r.from).reduce(minDay), to: ranges.map((r) => r.to).reduce(maxDay) } : null);

/** Neighboring days taken together. */
export function joined(ranges) {
  const spans = [];
  for (const { from, to } of [...ranges].sort((a, b) => (a.from < b.from ? -1 : 1))) {
    const before = spans.at(-1);
    if (before && from <= addDays(before.to, 1)) before.to = maxDay(before.to, to);
    else spans.push({ from, to });
  }
  return spans;
}

const AND = new Intl.ListFormat('en');
/** Which days, for a gap: "on 2026-12-20 and from 2026-12-01 to 2026-12-10". */
export const inWords = (ranges) => AND.format(joined(ranges).map(({ from, to }) => (from === to ? `on ${from}` : `from ${from} to ${to}`)));

/** What a part is read as when it is too much for one answer: its two halves, or every day by itself. */
const halves = (part) => byDays(Math.ceil(lengthOf(part) / 2))(part.from, part.to);
export const singleDays = (part) => byDays(1)(part.from, part.to);

const lengthOf = ({ from, to }) => diffDays(from, to) + 1;
export const tookTooLong = (err) => err.kind === 'timeout' || err.status === 408;
const isTooLarge = (err) => Boolean(err.tooLarge);
/** For a provider that answers for a day by itself: a month it cannot put together may be right one day at a time. */
export const isTooMuch = (err) => isTooLarge(err) || tookTooLong(err) || err.kind === 'unavailable';

/**
 * Read days in parts, the newest first, and then those an earlier sync left over.
 *
 *   - The newest part has to work: without it nothing is known about today.
 *   - An older one that is refused is left out. Asking again would not help.
 *   - One that fails, or for which there is no time left, is `unread`: the next sync gets it
 *     back as `ctx.older`.
 *   - One that is too much for one answer is cut into smaller ones, and each of them counts by itself.
 *   - A provider that wants to be left alone for longer than a sync can wait is asked nothing more.
 *
 * Read whose account it is before this, and what is nice to have after it: then a slow provider
 * costs names, not charges.
 *
 * @template T
 * @param {import('../providers/contract.mjs').Context} ctx
 * @param {object} how
 * @param {(from: string, to: string) => Array<{ from: string, to: string }>} how.split
 * @param {(part: { from: string, to: string }, later: (days: { from: string, to: string }, why?: string) => void) => Promise<T>} how.read
 *   it calls `later` for days of the part it did not get to, which makes them `unread`
 * @param {string} [how.what]      what is read, as a person would call it
 * @param {string} [how.refused]   what to say about days that are refused. The provider's own words when left out
 * @param {number} [how.atOnce]
 * @param {((part: { from: string, to: string }) => Array<{ from: string, to: string }>)|null} [how.cut]
 *   smaller parts, the newest first. Null when a part can only be read whole
 * @param {(err: Error) => boolean} [how.tooMuch]   whether smaller parts may work
 * @returns {Promise<{ parts: Array<{ from: string, to: string, answer: T }>, gaps: object[], unread: { from: string, to: string }|null }>}
 *   parts: the ones that were read, oldest first
 */
export async function readParts({ range, older }, { split, read, what = 'costs', refused = null, atOnce = 4, cut = halves, tooMuch = isTooLarge }) {
  const newestFirst = (a, b) => (a.from < b.from ? 1 : -1);
  const [newest, ...rest] = [...split(range.from, range.to), ...(older ? split(older.from, older.to) : [])].sort(newestFirst);
  const parts = [];
  const left = []; // what was not read, and why
  const stopAt = Date.now() + LONG_ENOUGH;
  let most = Infinity; // days, once more than that took too long
  let silence = null; // what the provider said when it asked for a long wait

  const leave = (part, err) => {
    // The key was accepted for newer days. If it ran out since, a new one can still read these.
    const later = isTrouble(err) || err.kind === 'auth';
    if (!later && !isRefusal(err)) throw err;
    left.push({ ...part, later, why: later ? nextTime(err) : refused ?? err.message });
    if (Date.parse(err.retryAt) - Date.now() > LONGEST_WAIT) silence = nextTime(err);
  };
  const isLate = (part) => {
    if (!silence && Date.now() <= stopAt) return false;
    left.push({ ...part, later: true, why: silence ?? LATER });
    return true;
  };

  /** Read a part, or the smaller ones it is cut into. Throws when nothing of it can be read. */
  const readOne = async (part, isNewest) => {
    const days = lengthOf(part);
    const pieces = days > 1 && cut ? cut(part) : [];
    if (days <= most || !pieces.length) {
      const rest = [];
      try {
        parts.push({ ...part, answer: await read(part, (days, why = LATER) => rest.push({ ...days, later: true, why })) });
        left.push(...rest);
        return;
      } catch (err) {
        if (!pieces.length || !tooMuch(err)) throw err;
        if (tookTooLong(err)) most = Math.min(most, days - 1);
      }
    }
    const failed = [];
    let worked = false;
    for (const [i, piece] of pieces.entries()) {
      const hasToday = isNewest && i === 0;
      if (!hasToday && isLate(piece)) continue;
      try {
        await readOne(piece, hasToday);
        worked = true;
      } catch (err) {
        failed.push([piece, err]);
        // When the first two fail like the whole did, it is not because it was too much.
        if (!worked && (isNewest || failed.length === 2)) throw err;
      }
    }
    for (const [piece, err] of failed) leave(piece, err);
  };

  if (newest) await readOne(newest, true);
  await mapLimit(rest, atOnce, async (part) => {
    if (isLate(part)) return;
    try {
      await readOne(part, false);
    } catch (err) {
      leave(part, err);
    }
  });

  return {
    parts: parts.sort(newestFirst).reverse(),
    gaps: [...Map.groupBy(left, (p) => p.why)].map(([why, list]) => ({ what: `${what} ${inWords(list)}`, why })),
    unread: around(left.filter((p) => p.later)),
  };
}
