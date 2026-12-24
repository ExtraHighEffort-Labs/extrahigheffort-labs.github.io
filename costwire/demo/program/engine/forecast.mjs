// What the rest of a period is likely to cost.
//
// There is one formula, used everywhere:
//
//   forecast = recorded + pace × time not covered yet + fees that come round again
//
// Pace is an average over days that are fully known, per source. Time not covered is the rest of
// the period, the rest of today, and any past day that was missed. A finished day adds nothing,
// a missed one adds a full day at the usual pace. Days before an account's first record add
// nothing either: CostWire says since when it has been counting instead of making them up.
//
// A fee is charged once a period: a plan, a seat, an invoice. Averaging one over a week would
// repeat it every week, so a fee is expected again on the same day a month later instead. It stays
// expected until that day is fully known: a plan that is due today does not make the month cheaper.
//
// The formula is linear, so it is worked out once per source and added up. Projects, providers,
// accounts and the grand total agree because they are sums of the same parts. Which project a
// charge will belong to is up to whoever gives the recorded ones to theirs.

import { abs, split, divRound } from './money.mjs';
import { addDays, addMonths, eachDay, minDay, monthEnd, monthStart } from './days.mjs';
import { dayState, isSolid, unknownMs } from './coverage.mjs';

export const METHODS = {
  __proto__: null,
  recent: {
    id: 'recent',
    name: 'Last 7 full days',
    detail: 'Average of the last 7 days that were fully recorded.',
  },
  month: {
    id: 'month',
    name: 'This month so far',
    detail: 'Average of every fully recorded day this month. While there are fewer than 7, the last 7 full days.',
  },
};

const DAY = 86_400_000;
const RECENT_DAYS = 7;
// With fewer full days than this, an average says little.
const FEW_DAYS = 3;
// Older days say little about what happens next.
const LOOK_BACK = 35;
// A plan that is due now was charged a month ago, or more when its day could not be read.
const FEES_BACK = 2 * LOOK_BACK;
// A fee may come this many days before or after the day it is due on.
const EARLY_OR_LATE = 5;
// With more fees of one source on a day than this, each day counts as one: comparing all of them takes too long.
const MANY_FEES = 50;

// One-off lines (purchases, refunds, corrections, tax, promotional credit) say nothing about tomorrow.
const DAILY = new Set(['usage', 'discount']);

/**
 * How far back charges are needed to work out a pace: five weeks from today. An account in use
 * that nobody could read since costs what it did before that, so there it is five weeks from the
 * last day anything is known about.
 */
export const paceStart = (today, { live = false, until = null } = {}) => addDays(live && until ? minDay(today, addDays(until, 1)) : today, -LOOK_BACK);
/** The same for fees. */
export const feesStart = (today, account) => addDays(paceStart(today, account), LOOK_BACK - FEES_BACK);

/** The fully known days a pace is taken from, newest first. */
export function paceDays(records, { today, live, until, settleHours = 0, method = 'recent' }) {
  const floor = paceStart(today, { live, until });
  const solid = [];
  for (let day = addDays(today, -1); day >= floor; day = addDays(day, -1)) {
    if (isSolid(dayState(records.get(day), day, { today, settleHours }).state)) solid.push(day);
  }
  // On the 2nd, one day would have to stand for all the others.
  const thisMonth = method === 'month' ? solid.filter((day) => day >= monthStart(today)).length : 0;
  return solid.slice(0, Math.max(RECENT_DAYS, thisMonth));
}

/**
 * Charges per account and per source, unit and kind in it, whichever projects they belong to:
 * the finest level there is a pace for. A key that moved to another project costs the same there.
 *
 * @param {Array} cells
 * @param {Array<{ account, provider, source, unit, day: string, item?: string, amount: bigint }>} [fees]
 *   the fees from feesStart(today) on, one by one and undivided
 */
export function leavesOf(cells, fees = cells.filter(({ kind }) => kind === 'fee')) {
  const leaves = new Map();
  const leafOf = ({ account, provider, source, unit }, kind) => {
    if (!leaves.has(account)) leaves.set(account, new Map());
    const byLeaf = leaves.get(account);
    const key = `${source}|${unit}|${kind}`;
    if (!byLeaf.has(key)) byLeaf.set(key, { account, provider, source, unit, kind, byDay: new Map(), fees: [] });
    return byLeaf.get(key);
  };
  for (const cell of cells) {
    if (cell.account == null || !(cell.kind === 'fee' || DAILY.has(cell.kind))) continue;
    const { byDay } = leafOf(cell, cell.kind);
    byDay.set(cell.day, (byDay.get(cell.day) ?? 0n) + cell.amount);
  }
  for (const fee of fees) if (fee.account != null) leafOf(fee, 'fee').fees.push({ day: fee.day, item: fee.item ?? '', amount: fee.amount });
  return leaves;
}

/**
 * A fee that is charged on most days is a daily price, like usage. It takes a few days to tell: the
 * plan of a new account may have come on the only day that is known, and one that comes on the 1st
 * was on most days of a month that has just begun. So it is always the last seven full days.
 */
const isDaily = ({ kind, byDay }, lately) => kind !== 'fee' || (lately.length >= FEW_DAYS && lately.filter((day) => byDay.has(day)).length * 2 > lately.length);

/**
 * What an account's daily charges came to on the days of its pace, as [leaf, total]. A discount can
 * have a source of its own, so what is never below zero is the account, in each unit it is charged
 * in, and not each source.
 */
function dailyOf(byLeaf, days, lately) {
  const out = [];
  const sums = new Map();
  for (const leaf of byLeaf.values()) {
    if (!isDaily(leaf, lately)) continue;
    let total = 0n;
    for (const day of days) total += leaf.byDay.get(day) ?? 0n;
    if (total === 0n) continue;
    out.push([leaf, total]);
    sums.set(leaf.unit, (sums.get(leaf.unit) ?? 0n) + total);
  }
  return out.filter(([{ unit }]) => sums.get(unit) > 0n);
}

/**
 * The fees of the last weeks one by one, as far as they can be told apart. A day on which something
 * was taken off or paid back counts as what it came to: seats are charged again with their discount,
 * and a plan that was paid back does not come again.
 */
function apart(fees) {
  const byDay = Map.groupBy(fees, (fee) => fee.day);
  const many = [...byDay.values()].some((list) => list.length > MANY_FEES);
  return [...byDay].flatMap(([day, list]) => (
    many || list.some(({ amount }) => amount < 0n) ? [{ day, item: '', amount: list.reduce((sum, { amount }) => sum + amount, 0n) }] : list
  )).filter(({ amount }) => amount > 0n);
}

/**
 * The fees that already came round, give or take a few days, each with the one that came. A charge
 * stands for one fee only: for one of the same name if there is any, and among those for one that
 * was due on its day, then one of the same amount, then the nearest. Otherwise a phone number
 * renewed on the 3rd would pass for the plan that is due on the 5th.
 */
function renewed(fees) {
  const byDay = Map.groupBy(fees, (fee) => fee.day);
  const pairs = [];
  for (const fee of fees) {
    const due = addMonths(fee.day, 1);
    for (let days = -EARLY_OR_LATE; days <= EARLY_OR_LATE; days++) {
      for (const other of byDay.get(addDays(due, days)) ?? []) {
        const off = Math.abs(days);
        const more = abs(fee.amount - other.amount);
        pairs.push({ fee, other, more, rank: (fee.item && fee.item === other.item ? 0 : 100) + off + (off && more ? EARLY_OR_LATE : 0) });
      }
    }
  }
  const again = new Map();
  const taken = new Set();
  for (const { fee, other } of pairs.sort((a, b) => a.rank - b.rank || (a.more < b.more ? -1 : a.more > b.more ? 1 : 0))) {
    if (again.has(fee) || taken.has(other)) continue;
    again.set(fee, other);
    taken.add(other);
  }
  return again;
}

/**
 * Fees of the last weeks, each on the days it comes round again up to `to`. One that already came
 * round is not expected a second time. One that did not come on its day, although that day is
 * fully known, has ended.
 *
 * @param {{ today: string, since: string, to: string, isOpen: (day: string) => boolean }} context
 * @returns {Array<{ day: string, amount: bigint }>}
 */
function feesAhead({ fees }, { today, since, to, isOpen }) {
  const out = new Map(); // what comes round on one day is one amount
  const known = apart(fees.filter(({ day }) => day <= today && day >= since));
  const again = renewed(known);
  const former = new Map([...again].map(([fee, other]) => [other, fee]));
  // What is due on the 31st comes on the last day of a shorter month. So a charge on a last day goes
  // by the ones before it, and as long as they are no help it is due on the last day of a month.
  const dateOf = (fee) => {
    const date = Number(fee.day.slice(8));
    if (fee.day !== monthEnd(fee.day)) return date;
    return former.has(fee) ? Math.max(date, dateOf(former.get(fee))) : 31;
  };
  for (const fee of known) {
    if (again.has(fee)) continue;
    const due = `${fee.day.slice(0, 8)}${String(dateOf(fee)).padStart(2, '0')}`;
    for (let n = 1; ; n++) {
      const next = addMonths(due, n);
      if (next > to || (next <= today && !isOpen(next))) break;
      out.set(next, (out.get(next) ?? 0n) + fee.amount);
    }
  }
  return [...out].map(([day, amount]) => ({ day, amount }));
}

/**
 * What a full day costs at the current pace, per unit, before credits. The same averages the
 * forecast uses. Accounts that are no longer connected do not count.
 *
 * @param {Array} cells  recorded charges from paceStart(today) on; earlier ones make no difference
 * @returns {Map<string, bigint>}
 */
export function burn(cells, { accounts, today, method = 'recent', leaves = leavesOf(cells) }) {
  const perDay = new Map();
  for (const [account, byLeaf] of leaves) {
    const info = accounts.get(account);
    if (!info?.live) continue;
    const { days, lately } = basisOf(info, { today, method });
    const sums = new Map();
    for (const [{ unit }, total] of dailyOf(byLeaf, days, lately)) sums.set(unit, (sums.get(unit) ?? 0n) + total);
    for (const [unit, total] of sums) perDay.set(unit, (perDay.get(unit) ?? 0n) + divRound(total, BigInt(days.length)));
  }
  return perDay;
}

/** The days an account's pace is taken from, and the last seven of them, which say what comes every day. */
function basisOf(info, { today, method }) {
  const days = paceDays(info.records, { ...info, today, method });
  return { days, lately: method === 'recent' ? days : paceDays(info.records, { ...info, today, method: 'recent' }) };
}

/**
 * Charges still to be expected in [from, to], as cells shaped like the recorded ones with
 * `expected: true`, and `due: true` for a fee that comes round again. They belong to no project
 * yet. Add them to the recorded cells and every total becomes a forecast.
 *
 * @param {Array} cells  recorded charges from paceStart(today) on, and fees from feesStart(today) unless `leaves` has them; earlier ones make no difference
 * @param {object} context
 * @param {Map} [context.leaves]  leavesOf(cells), when somebody has them already
 * @param {Map<number, { records: Map, since?: string|null, until?: string|null, settleHours?: number, lagHours?: number, live: boolean }>} context.accounts
 * @returns {{ cells: Array, basis: Array }}  basis: per account, what the pace rests on
 */
export function expectedCharges(cells, { accounts, today, from, to, method = 'recent', leaves = leavesOf(cells) }) {
  const out = [];
  const basis = [];

  for (const [account, info] of accounts) {
    const context = { today, since: info.since ?? null, settleHours: info.settleHours ?? 0, lagHours: info.lagHours ?? 0 };
    const { days, lately } = basisOf(info, { today, method });

    // How much of the period is not covered by what was recorded.
    const open = [];
    let openMs = 0;
    if (from <= to) {
      for (const day of eachDay(from, to)) {
        const ms = unknownMs(info.records.get(day), day, context);
        if (ms > 0) open.push([day, ms]);
        openMs += ms;
      }
    }

    const summary = {
      account,
      days: days.length,
      from: days.at(-1) ?? null,
      to: days[0] ?? null,
      unreadDays: open.filter(([day]) => day < today).length,
      state: !info.live ? 'stopped' : !days.length ? 'no_basis' : days.length < FEW_DAYS ? 'thin' : 'ok',
    };
    basis.push(summary);
    if (!info.live || from > to) continue;

    const byLeaf = leaves.get(account) ?? new Map();
    const expect = ({ provider, source, unit, kind }, day, amount, due) => {
      if (amount !== 0n) out.push({ account, provider, source, project: null, environment: null, unit, day, kind, class: 'estimated', amount, covered: 0n, expected: true, due });
    };
    for (const [leaf, total] of open.length ? dailyOf(byLeaf, days, lately) : []) {
      const parts = split(divRound(total * BigInt(openMs), BigInt(days.length) * BigInt(DAY)), open.map(([, ms]) => ms));
      open.forEach(([day], i) => expect(leaf, day, parts[i], false));
    }
    const isOpen = (day) => !isSolid(dayState(info.records.get(day), day, context).state);
    for (const leaf of byLeaf.values()) {
      if (isDaily(leaf, lately)) continue;
      for (const { day, amount } of feesAhead(leaf, { today, since: feesStart(today, info), to, isOpen })) if (day >= from) expect(leaf, day, amount, true);
    }
  }
  return { cells: out, basis };
}

/**
 * Average spend per day for one group of charges over given days, as an exact fraction
 * { total, days }. Kept as a fraction so nothing is rounded before it has to be.
 */
export function pace(cells, days) {
  const wanted = new Set(days);
  let total = 0n;
  for (const cell of cells) if (wanted.has(cell.day) && DAILY.has(cell.kind) && !cell.expected) total += cell.amount;
  return { total: total > 0n ? total : 0n, days: days.length };
}

/**
 * How long a prepaid balance lasts at a pace.
 *
 * @returns {{ days: number, on: string }|{ reason: string }}  days has one decimal
 */
export function runway(balance, { total, days }, asOf) {
  if (!days) return { reason: 'no_full_day' };
  if (total <= 0n) return { reason: 'no_spend' };
  if (balance <= 0n) return { days: 0, on: asOf.toISOString() };
  const ms = (balance * BigInt(days) * BigInt(DAY)) / total;
  const left = Number(ms) / DAY;
  const at = asOf.getTime() + Number(ms);
  return { days: Math.floor(left * 10) / 10, on: at < 8.64e15 ? new Date(at).toISOString() : null };
}
