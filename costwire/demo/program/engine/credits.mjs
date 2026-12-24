// Credits the user has told CostWire about: "$200 a month from Claude", "$300 once, until June".
//
// A credit covers the first charges inside its own scope and period, and nothing else. An unused
// Claude credit can never pay for OpenAI. For one credit C, with n(t) the running total of
// charges in its scope since the period began:
//
//   covered(t) = min(C, max(0, n(t)))
//
// so a refund of usage the credit had paid for gives the credit back, instead of being
// subtracted from the bill a second time. What a day used of the credit is shared over that
// day's charges in proportion, exactly.
//
// Credits a provider already lists on its bill arrive as entries of their own and are taken off
// before any of this, which is why the same promotion is not counted twice.
//
// Where several credits fit, their periods take turns, not the credits: what is left of a month
// is gone when it ends, so it goes before a credit that lasts longer. And what an earlier period
// paid for is paid, whatever days somebody asks about.

import { split } from './money.mjs';
import { addDays, maxDay, minDay, periodAt, periodsIn } from './days.mjs';

const NARROWNESS = { project: 0, source: 1, account: 2, provider: 3 };

/** Narrow scopes first, then whichever ends soonest. */
const byTurn = (a, b) => NARROWNESS[a.credit.scope] - NARROWNESS[b.credit.scope]
  || (a.window.end < b.window.end ? -1 : a.window.end > b.window.end ? 1 : Number(a.credit.id) - Number(b.credit.id));

/** Does a charge fall inside a credit's scope? */
export function inScope(credit, cell) {
  if (cell.unit !== credit.unit) return false;
  switch (credit.scope) {
    case 'provider': return cell.provider === credit.target;
    case 'account': return cell.account === credit.target;
    case 'source': return cell.source === credit.target;
    case 'project': return cell.project === credit.target;
    default: return false;
  }
}

/** Windows the credit runs in, each with its own full amount. One-time credits have one. */
export function windowsOf(credit, from, to) {
  const start = credit.startsOn ?? '0001-01-01';
  const end = credit.endsOn ?? '9999-12-31';
  if (!credit.cadence) {
    return start <= to && end >= from ? [{ start, end }] : [];
  }
  return periodsIn(credit.cadence, from, to)
    .map((p) => ({ start: p.start < start ? start : p.start, end: p.end > end ? end : p.end, periodStart: p.start }))
    .filter((w) => w.start <= w.end && w.start <= to && w.end >= from);
}

/** Which of its amounts is in force for a window: the last one that began on or before it. */
export function versionFor(credit, window) {
  const versions = [...credit.amounts].sort((a, b) => a.from.localeCompare(b.from));
  return versions.filter((v) => v.from <= (window.periodStart ?? window.start)).at(-1) ?? versions[0] ?? null;
}
export const amountFor = (credit, window) => versionFor(credit, window)?.amount ?? 0n;

/**
 * Whether two credits can ever pay for the same charge. `place` may say more about where one
 * pays than its scope does: the provider of its account, for example.
 */
const placeOf = (credit) => credit.place ?? { [credit.scope]: credit.target };
const meet = (a, b) => a.unit === b.unit && Object.entries(placeOf(a)).every(([what, which]) => (placeOf(b)[what] ?? which) === which);

/** The day the period began that a credit is in on `day`, or `day` when it is in none. */
function begun(credit, day) {
  if (credit.endsOn && credit.endsOn < day) return day;
  const first = credit.startsOn ?? '0001-01-01';
  return minDay(day, credit.cadence ? maxDay(first, periodAt(credit.cadence, day).start) : first);
}

/**
 * The first day whose charges matter for figures starting on `from`: a credit is used up in
 * date order, so a range that begins mid-period needs the days before it too. What another
 * credit paid on those days was not left for this one, so the period of that one matters from
 * its beginning as well, and so on.
 *
 * @param {string} [first]  the day of the first charge there is; nothing matters before it, and a
 *   credit without a beginning would otherwise be counted from the year 1
 */
export function historyStart(credits, from, first = '0001-01-01') {
  const reached = new Map(); // credit → how far back its periods matter
  const open = credits.map((credit) => [credit, from]);
  while (open.length) {
    const [credit, day] = open.pop();
    const start = begun(credit, day);
    if (start >= (reached.get(credit) ?? from)) continue;
    reached.set(credit, start);
    if (start > first) for (const other of credits) if (other !== credit && meet(credit, other)) open.push([other, start]);
  }
  return minDay(from, maxDay([...reached.values()].reduce(minDay, from), first));
}

/**
 * Work out what credits cover. Pass every charge from historyStart() on, not a filtered slice:
 * coverage depends on everything billed earlier in the period.
 *
 * Sets `covered` on each cell a credit may pay for (what credits paid of it) and returns, for
 * every credit and window between `from` and `to`, what was used and what is left.
 *
 * @param {Array<{ day: string, unit: string, amount: bigint, covered?: bigint }>} cells
 * @param {(use: { credit: object, window: object, cell: object, amount: bigint }) => void} [range.onUse]
 *   told about every part a credit paid, for reports that ask which credit paid for what
 * @param {Array} [range.after]  the answer to the same question about charges that were paid for
 *   before: these get what is left, and the answer is about both
 */
export function applyCredits(cells, credits, { from, to, onUse = null, after = [] }) {
  for (const cell of cells) if (cell.covered !== 0n) cell.covered = 0n;
  const usage = [];
  if (!credits.length || from > to) return usage;
  let [since, until] = [from, to];
  for (const { day } of cells) {
    if (day < since) since = day;
    if (day > until) until = day;
  }

  const turns = credits.flatMap((credit) => {
    const byDay = new Map();
    for (const cell of cells) {
      if (!inScope(credit, cell)) continue;
      if (!byDay.has(cell.day)) byDay.set(cell.day, []);
      byDay.get(cell.day).push(cell);
    }
    const days = [...byDay.keys()].sort();
    let next = 0;
    return windowsOf(credit, since, until).map((window) => {
      while (days[next] < window.start) next++;
      const charges = [];
      for (; days[next] <= window.end; next++) charges.push(byDay.get(days[next]));
      return { credit, window, charges };
    });
  }).sort(byTurn);

  const before = new Map(after.map((use) => [`${use.credit} ${use.start}`, use]));
  for (const { credit, window, charges } of turns) {
    const amount = amountFor(credit, window);
    let { running, used } = before.get(`${credit.id} ${window.start}`) ?? { running: 0n, used: 0n };
    for (const list of charges) {
      for (const cell of list) running += cell.amount - cell.covered;
      const target = running <= 0n ? 0n : running < amount ? running : amount;
      const change = target - used;
      used = target;
      if (change !== 0n) share(change, list, onUse && ((cell, part) => onUse({ credit, window, cell, amount: part })));
    }
    if (window.end >= from && window.start <= to) usage.push({ credit: credit.id, start: window.start, end: window.end, amount, used, left: amount - used, running });
  }
  return usage;
}

// A day's use of the credit goes to that day's charges in proportion. On a day where refunds
// give credit back, it comes off the refunds in the same way.
function share(change, charges, onUse) {
  const wanted = change > 0n ? (cell) => cell.amount - cell.covered > 0n : (cell) => cell.amount - cell.covered < 0n;
  const list = charges.filter(wanted);
  const weights = list.map((cell) => {
    const open = cell.amount - cell.covered;
    return open < 0n ? -open : open;
  });
  const parts = split(change, weights);
  list.forEach((cell, i) => {
    cell.covered += parts[i];
    if (parts[i] !== 0n) onUse?.(cell, parts[i]);
  });
}

/** When a credit window ends, and whether a new one follows. */
export function nextReset(credit, day) {
  if (!credit.cadence) return { on: credit.endsOn ? addDays(credit.endsOn, 1) : null, renews: false };
  const { end } = periodAt(credit.cadence, day);
  if (credit.endsOn && credit.endsOn <= end) return { on: addDays(credit.endsOn, 1), renews: false };
  return { on: addDays(end, 1), renews: true };
}
