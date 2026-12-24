// Spend measured from a prepaid balance.
//
// Some providers only say how much is left. Two readings bound the spend between them, and the
// rules here decide how much of that is known:
//
//   the balance fell            → that much was spent (a hidden top-up could make it more)
//   the balance rose            → money was added; spend in that interval is unknown
//   part of it fell, part rose  → at least the part that fell was spent
//   a top-up is on record       → spend = fall + top-up, known again
//   first reading of an account → nothing is known about before it
//
// People date a top-up by the day, on their own calendar. The balance may have shown it before
// noon or after, on the day before in UTC, or days earlier than their bank did. So an entry goes to
// the change it explains. One that explains none is not counted, because counting it would make up
// spend that never happened. The person is told, and can say that it is right.
//
// Readings of two different accounts never meet here. A key that may belong to another account
// gets an account of its own (see app/accounts.mjs), so the difference between two unrelated
// balances cannot become spend.

import { split } from './money.mjs';
import { addDays, dayOf, eachDay, endOf, isDay, startOf } from './days.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// Readings further apart than this still give a true total, but not a true daily split.
export const LONG_GAP_MS = 36 * HOUR;

const time = (iso) => Date.parse(iso);

/**
 * @typedef {object} Reading
 * @property {number} [id]
 * @property {string} at        when this balance was first seen (ISO)
 * @property {string} [until]   when it was last confirmed unchanged
 * @property {bigint|null} balance
 * @property {Record<string, bigint>|null} [parts]  e.g. { granted, toppedUp }, adding up to the balance
 * @property {boolean} [legacy]    imported from CostWire 0.1.0, together with the spend up to it
 *
 * @typedef {object} BalanceEvent  money moving in or out for a reason other than use
 * @property {string} at        a moment, or only a day when that is all someone knows
 * @property {bigint} amount    positive adds to the balance, negative takes from it (refund to card, expiry)
 * @property {string} kind      top_up | grant | refund | expiry | adjustment
 * @property {string} origin    provider | user
 * @property {boolean} [sure]   it counts on its day even if the balance shows nothing of it
 */

/**
 * What happened between consecutive readings of one account in one unit. The outcome is
 * 'measured', 'increase' (more was added than is on record), 'unreadable' or 'imported'.
 *
 * @param {Reading[]} readings  oldest first
 * @param {BalanceEvent[]} events
 */
export function intervals(readings, events = []) {
  const changes = [];
  for (let i = 1; i < readings.length; i++) {
    const a = readings[i - 1];
    const b = readings[i];
    const from = a.until ?? a.at;
    // Both ends come from CostWire 0.1.0, which stored the spend in between itself.
    const outcome = b.legacy ? 'imported' : a.balance == null || b.balance == null ? 'unreadable' : null;
    changes.push({
      about: { from, to: b.at, before: a.balance, after: b.balance, fromId: a.id ?? null, toId: b.id ?? null },
      outcome, start: time(from), end: time(b.at), pots: outcome ? [] : potsOf(a, b),
    });
  }
  if (events.length) place(changes, events, seenUntil(readings));

  return changes.map(({ about, outcome, pots }) => {
    let [spend, inferred, promo] = [0n, 0n, 0n];
    for (const pot of pots) {
      const left = used(pot);
      if (left < 0n) inferred -= left; // more arrived than is on record
      else {
        spend += left;
        if (pot.name === 'granted') promo += left;
      }
    }
    const within = pots.flatMap((pot) => pot.events);
    const added = within.reduce((total, e) => total + e.amount, 0n);
    return { ...about, outcome: outcome ?? (inferred > 0n ? 'increase' : 'measured'), spend, added, inferred, promo, events: within };
  });
}

const seenUntil = (readings) => (readings.length ? time(readings.at(-1).until ?? readings.at(-1).at) : -Infinity);

// Where a provider keeps granted credit apart from paid credit, each is compared on its own, so a
// top-up of one does not hide what was used from the other.
function potsOf(a, b) {
  const names = a.parts && b.parts ? Object.keys(a.parts).filter((k) => typeof a.parts[k] === 'bigint' && typeof b.parts[k] === 'bigint') : [];
  if (names.length < 2) return [{ name: null, fell: a.balance - b.balance, events: [] }];
  return names.map((name) => ({ name, fell: a.parts[name] - b.parts[name], events: [] }));
}

/** What was used of it, by what is on record. Below zero, it rose by more than anything explains. */
const used = (pot) => pot.events.reduce((total, e) => total + e.amount, pot.fell);

/**
 * When an entry can have shown up in the balance. `own` is the time it gives. A day on somebody's
 * calendar is that day anywhere on earth: it begins up to 14 hours before the UTC day and ends up
 * to 12 hours after it. `wide` allows for money that takes a while to arrive, and for a date from
 * a bank statement, which is days late.
 */
export function reach(at) {
  if (!isDay(at)) return { own: [time(at), time(at)], wide: [time(at) - HOUR, time(at) + DAY] };
  const own = [startOf(at) - 14 * HOUR, endOf(at) + 12 * HOUR];
  return { own, wide: [own[0] - 4 * DAY, own[1] + 4 * DAY] };
}

const during = ({ start, end }, [from, to]) => start < to && end >= from;
const size = (n) => (n < 0n ? -n : n);

// In one stretch between two readings, up to this many times the usual is nothing special.
const AT_MOST = 3;

/**
 * Give every entry to the change it belongs to, the one it makes look most like usual. In order:
 *
 *   1  at its own time, a rise that it explains, or for money out a fall that is large enough
 *   2  some days off, a rise or a fall that fits closely
 *   3  at its own time, a rise it is a part of, a long stretch in which much of it can have been
 *      used, or a fall it can hide in
 *   4  its own time in any case, when that is exact or somebody is sure of the day
 *
 * A rise may still be to come until the day of an entry is over, so until then only a rise counts.
 */
function place(changes, events, lastSeen) {
  const places = changes.flatMap(({ start, end, pots }) => pots.map((pot) => ({ start, end, pot })));
  // The surest first, then the largest: a small top-up must not take the rise of a large one.
  let queue = [...events].sort((a, b) => isDay(a.at) - isDay(b.at) || compare(size(b.amount), size(a.amount)) || compare(a.at, b.at));

  for (const step of [1, 2, 3, 4]) {
    queue = queue.filter((e) => {
      const { own, wide } = reach(e.at);
      const dated = isDay(e.at);
      const early = dated && !e.sure && lastSeen < own[1];
      const amount = Number(e.amount);
      const much = Math.abs(amount);
      const about = places.filter((p) => during(p, wide));
      const pace = usualPace(about);
      const looks = (p) => ({ usual: pace * (p.end - p.start), now: Number(used(p.pot)), then: Number(used(p.pot) + e.amount) });

      const fits = (p) => {
        const { usual, now, then } = looks(p);
        if (step === 4) return !dated || e.sure;
        if (step === 3 && dated && !early && amount > 0 && much <= AT_MOST * usual) return true;
        if (amount > 0 ? now >= 0 : then < 0) return false;
        const close = then >= 0 && then <= much / 2;
        if (step === 2) return close && !early && !e.sure;
        return close || (then >= 0 && then <= AT_MOST * usual) || (step === 3 && (then < 0 || p.end - p.start > DAY / 2));
      };
      const score = (p) => {
        const { usual, now, then } = looks(p);
        const gain = (Math.abs(now - usual) - Math.abs(then - usual)) / much;
        const wrongPot = p.pot.name !== null && (p.pot.name === 'granted') !== (e.kind === 'grant' || e.kind === 'expiry') ? 0.5 : 0;
        const onDay = dated ? Math.max(0, Math.min(p.end, endOf(e.at)) - Math.max(p.start, startOf(e.at))) / (p.end - p.start || 1) : 1;
        if (step === 4) return onDay - wrongPot;
        // A date is late more often than early.
        if (step === 2) return gain - wrongPot - Math.max(0, own[0] - p.end, 2 * (p.start - own[1])) / (8 * DAY);
        return gain - wrongPot - (onDay ? 0 : 0.25);
      };
      const found = best((step === 2 ? about : about.filter((p) => during(p, own))).filter(fits), score);
      found?.pot.events.push(e);
      return !found;
    });
  }
}

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** What is used per millisecond, by the changes that did not go up. */
function usualPace(places) {
  let [sum, ms] = [0, 0];
  for (const { start, end, pot } of places) {
    const n = Number(used(pot));
    if (n < 0) continue;
    sum += n;
    ms += end - start;
  }
  return ms ? sum / ms : 0;
}

/** The one with the highest score, the first of them if there are several. */
function best(list, score) {
  let found = null;
  let top = -Infinity;
  for (const item of list) {
    const n = score(item);
    if (n > top) [found, top] = [item, n];
  }
  return found;
}

/**
 * What became of every entry: 'counted', 'waiting' for the balance to show it, 'before' the
 * balance was measured, 'unread' when it could not be read then, or 'unmatched'.
 *
 * @param {Reading[]} readings
 * @param {BalanceEvent[]} events
 * @returns {Map<BalanceEvent, string>}
 */
export function fates(readings, events) {
  const list = intervals(readings, events);
  const counted = new Set(list.flatMap((i) => i.events));
  const gaps = Map.groupBy(list.map((i) => ({ outcome: i.outcome, start: time(i.from), end: time(i.to) })), (i) => i.outcome);
  const last = seenUntil(readings);
  return new Map(events.map((e) => {
    const { own } = reach(e.at);
    const then = (outcome) => (gaps.get(outcome) ?? []).some((i) => during(i, own));
    const fate = counted.has(e) ? 'counted'
      : last < own[1] ? 'waiting'
      : time(readings[0].at) >= own[0] || then('imported') ? 'before'
      : then('unreadable') ? 'unread' : 'unmatched';
    return [e, fate];
  }));
}

/**
 * Spend per day, and how completely each day was measured.
 *
 * An interval's spend is divided over the days it touches in proportion to time, and the parts
 * add up to it exactly. Returns one record per day in [fromDay, toDay] that any reading touches:
 *
 *   amount      known spend that day (a minimum when `state` is 'partial')
 *   promo       how much of it came from granted (free) credit
 *   state       'complete' | 'spread' (total known, daily split estimated) | 'partial'
 *   reason      why a day is partial: 'first_reading' | 'top_up' | 'unreadable'
 *   checkedAt   the latest moment the balance is known for
 *   knownMs     time that needs no estimate: measured, or before the very first reading
 *   intervals   the intervals behind the number
 *
 * @param {Reading[]} readings
 * @param {BalanceEvent[]} [events]
 * @param {{ fromDay?: string, toDay?: string }} [range]
 */
export function dailySpend(readings, events = [], { fromDay, toDay } = {}) {
  if (!readings.length) return [];
  const list = intervals(readings, events);
  const first = readings[0];
  const lastSeen = seenUntil(readings);
  const firstDay = dayOf(new Date(time(first.at)));
  const lastDay = dayOf(new Date(lastSeen));

  const days = new Map();
  for (const day of eachDay(firstDay, lastDay)) {
    days.set(day, { day, amount: 0n, promo: 0n, known: 0, long: false, reasons: new Set(), intervals: [] });
  }

  // Time inside an unchanged run: confirmed at both ends, nothing spent.
  for (const r of readings) spread(time(r.at), time(r.until ?? r.at), (day, ms) => { days.get(day).known += ms; });

  for (const interval of list) {
    const from = time(interval.from);
    const to = time(interval.to);
    const pieces = [];
    spread(from, to, (day, ms) => pieces.push([day, ms]));
    if (!pieces.length) pieces.push([dayOf(new Date(to)), 1]); // two readings in the same instant

    const weights = pieces.map(([, ms]) => ms);
    const amounts = split(interval.spend, weights);
    const promos = split(interval.promo, weights);
    pieces.forEach(([day, ms], i) => {
      const d = days.get(day);
      d.amount += amounts[i];
      d.promo += promos[i];
      d.intervals.push({ ...interval, share: amounts[i], shareMs: ms });
      if (interval.outcome === 'measured' || interval.outcome === 'imported') {
        d.known += ms;
        if (to - from > LONG_GAP_MS) d.long = true;
      } else {
        d.reasons.add(interval.outcome === 'increase' ? 'top_up' : 'unreadable');
      }
    });
  }

  const out = [];
  for (const d of days.values()) {
    if ((fromDay && d.day < fromDay) || (toDay && d.day > toDay)) continue;
    // Only the part of the day up to the last reading could have been measured so far.
    const start = startOf(d.day);
    const measurable = Math.min(endOf(d.day), lastSeen) - start;
    if (d.day === firstDay && time(first.at) > start) {
      d.reasons.add('first_reading');
      d.known += time(first.at) - start;
    }
    const reason = ['top_up', 'unreadable', 'first_reading'].find((r) => d.reasons.has(r)) ?? null;
    const complete = !reason && d.known >= measurable;
    out.push({
      day: d.day,
      amount: d.amount,
      promo: d.promo,
      state: complete ? (d.long ? 'spread' : 'complete') : 'partial',
      reason,
      checkedAt: new Date(lastSeen).toISOString(),
      knownMs: Math.min(d.known, DAY),
      intervals: d.intervals,
    });
  }
  return out;
}

// Calls back with each day in (from, to] and the milliseconds that fall on it.
function spread(from, to, add) {
  if (!(to > from)) return;
  for (let day = dayOf(new Date(from)); startOf(day) < to; day = addDays(day, 1)) {
    const ms = Math.min(endOf(day), to) - Math.max(startOf(day), from);
    if (ms > 0) add(day, ms);
  }
}
