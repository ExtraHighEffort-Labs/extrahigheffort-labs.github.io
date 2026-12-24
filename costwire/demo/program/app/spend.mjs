// Spend, cut any way someone wants to look at it, down to a single line of a bill.
//
// One rule makes every breakdown trustworthy: a group's children are the same charges as the
// group, sorted by another key. Nothing is looked up twice or worked out differently on the way
// down.

import { abs, divRound, fromParts, max, partsSql, split, toNumber } from '../engine/money.mjs';
import { addDays, bucketEnd, bucketOf, countDays, diffDays, eachDay, maxDay, minDay } from '../engine/days.mjs';
import { coverageOf, dayState, isSolid, unknownMs } from '../engine/coverage.mjs';
import { at, groupBy, total, Totals } from '../engine/figures.mjs';
import { isMoney } from '../engine/units.mjs';
import { sharesOn } from '../engine/attribution.mjs';
import { convert, formatRate } from '../engine/fx.mjs';
import { measuredDay } from '../store/ledger.mjs';
import { providerName, PROVIDERS } from '../providers/index.mjs';
import { ask, figures, mainUnit, naming, orderUnits } from './query.mjs';
import { notFound, UserError } from './errors.mjs';
import { CATEGORY_NAMES, CLASS_NAMES, ENVIRONMENT_NAMES, KIND_NAMES } from './names.mjs';

// Charges a split has no row for. They still count in the total.
const APART = Symbol('apart');

const GROUPS = {
  __proto__: null,
  project: (c) => c.project,
  provider: (c) => c.provider,
  account: (c) => c.account,
  source: (c) => c.source,
  environment: (c) => c.environment ?? null,
  class: (c) => c.class,
  kind: (c) => c.kind,
  category: (c) => (c.kind === 'fixed' ? c.category : 'usage'),
  expense: (c) => (c.kind === 'fixed' ? c.expense : APART),
};

/** 'day' for up to two months, then weeks, then months, unless someone chose. */
export function intervalFor(period, wanted) {
  if (wanted && wanted !== 'auto') {
    if (!['day', 'week', 'month'].includes(wanted)) throw new UserError('An interval is day, week or month.', { field: 'interval' });
    return wanted;
  }
  const days = countDays(period.from, period.to);
  return days <= 92 ? 'day' : days <= 400 ? 'week' : 'month';
}

/**
 * Spend in a period, split by one thing.
 *
 * @param {object} params  period and filters (see query.mjs), plus:
 *   group     project | provider | account | source | environment | class | kind | category | expense | item
 *   interval  day | week | month | auto
 */
export function spend(app, params = {}) {
  const q = ask(app, params);
  const { period } = q;
  const group = params.group ?? 'project';
  const interval = intervalFor(period, params.interval);
  // What the rows add up to is the total, so the charges are gone through once for both.
  const cut = group === 'item' ? { now: new Map([[APART, total(q.cells)]]), later: new Map([[APART, total(q.forecast)]]), compared: compare(q) } : cutBy(q, group);
  const [now, later] = [merged(cut.now), merged(cut.later)];
  const main = mainUnit(q);
  const units = orderUnits(later.units.size ? later : now, main);
  const inUnits = unitsOf(q);
  return {
    period, view: q.view, group, interval, main,
    units: units.map((unit) => inUnits(APART, unit, { now, later, compare: cut.compared.total })),
    rows: group === 'item' ? itemRows(q) : groupRows(q, group, cut),
    series: series(q, { unit: drawnIn(q, units, main), interval, group: params.stack && group !== 'item' ? group : null }),
    coverage: coverage(q),
    unconverted: unconverted(q),
    unconvertedAhead: unconvertedAhead(q),
  };
}

/** The unit of the chart: the one that was asked for, or money, or what is counted where there is none. */
function drawnIn({ filter, view }, units, main) {
  const [asked] = filter.unit?.length === 1 ? filter.unit : [];
  if (asked) return view.currency && isMoney(asked) ? view.currency : asked;
  return units.includes(main) || !units.length ? main : units[0];
}

/** What a group came to in one unit, what it is expected to come to, and how that compares. What is unknown is null. */
function unitsOf(q, keyOf = () => APART) {
  const isUnknown = unknownIn(q.forecast, q.book.accounts, q.period.today, keyOf);
  const isForeseen = foreseenIn(q, keyOf);
  return (key, unit, { now, later, compare }) => {
    const sum = figures(now.units.get(unit), isUnknown(key, unit));
    return { unit, money: isMoney(unit), total: sum, forecast: isForeseen(key) ? figures(later.units.get(unit)) : null, compare: sum.net === null ? null : compare(unit) };
  };
}

/**
 * Whether these kinds of amounts have a forecast. What is still to come is an estimate, so without
 * estimates there is none. Fixed costs somebody entered have one of their own.
 */
const isForeseeable = (classes) => !classes || classes.includes('estimated') || classes.every((c) => c === 'manual');

/**
 * Which groups have a forecast. One where every charge is from accounts without a single full day
 * has none: nobody can say what their next days will cost, and what was spent so far is no forecast.
 * Neither is what was spent when someone leaves out what is estimated.
 */
export function foreseenIn({ book, filter, forecast, period }, keyOf = () => APART) {
  if (!period.current || !isForeseeable(filter.class)) return () => false;
  const blind = new Set([...book.basis.values()].filter((b) => b.state === 'no_basis').map((b) => b.account));
  if (!blind.size) return () => true;
  const found = new Set();
  for (const c of forecast) if (!blind.has(c.account)) found.add(keyOf(c));
  return (key) => found.has(key);
}

/** Only the rows of a split, the most expensive first. */
export const rowsBy = (q, group) => (group === 'item' ? itemRows(q) : groupRows(q, group, cutBy(q, group)));

/** Totals per group: so far, with what is still to come, and against the time before. */
function cutBy(q, group) {
  const keyOf = GROUPS[group];
  if (!keyOf) throw new UserError(`Spend cannot be split by "${group}".`, { field: 'group' });
  const now = groupBy(q.cells, keyOf);
  return { now, later: q.forecast === q.cells ? now : groupBy(q.forecast, keyOf), compared: compare(q, keyOf) };
}

function merged(groups) {
  const all = new Totals();
  for (const totals of groups.values()) all.merge(totals);
  return all;
}

const aMap = () => new Map();
const aSet = () => new Set();

const WHOLE_DAY = 86_400_000;

/**
 * Whether nobody has said anything about today yet. Today is never over: once some of it was read,
 * whatever is there is what there is so far. A provider that is a day behind can be read all day
 * long without having said a word about it.
 */
export const isSilent = (a, today) => unknownMs(a.records.get(today), today, contextOf({ today }, a)) >= WHOLE_DAY;

/**
 * What was expected on days that nobody read, or not to their end, or that the provider has yet
 * to report, today included while nobody has said a word about it. As long as no charge is
 * recorded for it, what it came to is not zero but unknown.
 *
 * @param {Array} forecast  charges with what is expected (see engine/forecast.mjs)
 * @returns {(key: any, unit: string) => boolean}
 */
export function unknownIn(forecast, accounts, today, keyOf = () => APART) {
  const found = new Map();
  const silent = new Map();
  for (const c of forecast) {
    if (!c.expected || c.account === null || c.day > today) continue;
    if (c.day < today || at(silent, c.account, () => isSilent(accounts.get(c.account), today))) at(found, keyOf(c), aSet).add(c.unit);
  }
  return (key, unit) => found.get(key)?.has(unit) ?? false;
}

/**
 * The same finished days, now (`since` to `until`) and one period earlier (`from` to `to`).
 *
 * An account that was not read on all of them is left out of both and named in `without`:
 * counting it would show growth that never happened, or a saving. The same goes for an account or
 * a fixed cost with an amount that has no exchange rate, since that is in only one of the two. When
 * that takes away a quarter of the money or more, what is left says too little, and nothing is
 * offered. One that nobody could read at all has no charge to go by, so there it is what was
 * expected of it. An account whose provider has not finished the last day or two is compared
 * without those, and named in `late`.
 */
function compare(q, keyOf = () => APART) {
  const { period, book } = q;
  if (!period.compare || !q.earlier) return { total: () => null, of: () => null };
  const { whole, lastDays, isCompared, loose, payerOf, isKept, nameOf } = comparedOf(q);
  // What each account comes to, per group and unit: [now, before].
  const groups = new Map();
  const accountsAt = (key, unit) => at(at(groups, key, aMap), unit, aMap);
  [q.cells, q.before].forEach((cells, side) => {
    for (const c of cells) {
      // One with nothing but charges on the days that are left out for it has to be named as well.
      const sums = at(accountsAt(keyOf(c), c.unit), payerOf(c), () => [0n, 0n]);
      if (isCompared(c, side)) sums[side] += c.covered ? c.amount - c.covered : c.amount;
    }
  });
  for (const c of loose.flat()) at(accountsAt(keyOf(c), q.view.currency), payerOf(c), () => [0n, 0n]);
  if ([...book.accounts.keys()].some((id) => !lastDays(id))) {
    // How sure a charge would be that nobody saw cannot be said, so a split by that has no row for it.
    const placeOf = keyOf === GROUPS.class ? () => APART : keyOf;
    const guessed = new Set();
    [q.forecast, q.earlier.forecast.filter(q.matches)].forEach((cells, side) => {
      for (const c of cells) {
        if (!c.expected || c.account === null || c.day > whole[side] || lastDays(c.account)) continue;
        const accounts = accountsAt(placeOf(c), c.unit);
        if (!accounts.has(c.account)) guessed.add(at(accounts, c.account, () => [0n, 0n]));
        const sums = accounts.get(c.account);
        if (guessed.has(sums)) sums[side] += c.covered ? c.amount - c.covered : c.amount;
      }
    });
  }
  const named = (ids) => ids.map(nameOf).sort();
  const pair = (accounts = new Map()) => {
    const left = [...accounts.keys()].filter((id) => !isKept(id));
    const kept = [...accounts.keys()].filter(isKept);
    const sum = (side, ids) => ids.reduce((all, id) => all + accounts.get(id)[side], 0n);
    const [now, before] = [sum(0, kept), sum(1, kept)];
    if (left.length && max(abs(sum(0, left)), abs(sum(1, left))) * 3n >= max(abs(now), abs(before))) return null;
    const [until, to] = [0, 1].map((side) => (kept.length ? kept.map((id) => lastDays(id)[side]).reduce(maxDay) : whole[side]));
    return { now, before, from: period.before.from, to, since: period.compare.from, until, without: named(left), late: named(kept.filter((id) => lastDays(id)[0] < whole[0])) };
  };
  return {
    total(unit) {
      const all = new Map();
      for (const units of groups.values()) {
        for (const [id, sums] of units.get(unit) ?? []) at(all, id, () => [0n, 0n]).forEach((_, side, both) => { both[side] += sums[side]; });
      }
      return pair(all);
    },
    of: (key, unit) => pair(groups.get(key)?.get(unit)),
  };
}

/**
 * Who and which days are compared: the same for every page, and for two periods somebody chose. An
 * account counts up to its `lastDays` on each side, and whoever is not kept is in neither of them.
 */
export function comparedOf(q) {
  const { period, book } = q;
  const whole = [period.compare.to, period.before.to];
  const lastDays = lastDaysOf(q, whole);
  const isCompared = (c, side) => c.day <= (lastDays(c.account) ?? whole)[side];
  // Who has an amount without an exchange rate: accounts by number, fixed costs one by one.
  const costOf = (c) => `cost ${c.expense}`;
  const loose = [book, q.earlier].map((side, i) => side.unconverted.filter((c) => q.matches(c) && isCompared(c, i)));
  const unpriced = new Set(loose.flat().map((c) => c.account ?? costOf(c)));
  const payerOf = (c) => (c.account === null && unpriced.has(costOf(c)) ? costOf(c) : c.account);
  const isKept = (id) => !unpriced.has(id) && Boolean(lastDays(id));
  const nameOf = (id) => book.accounts.get(id)?.name ?? book.expenses.find((e) => costOf({ expense: e.id }) === id).name;
  return { whole, lastDays, isCompared, loose, unpriced, payerOf, isKept, nameOf };
}

/**
 * The last day an account counts on each side of a comparison, or null when it was not read on
 * every day that is compared.
 *
 * A provider that reports late has only told part of its last day or two. Next to whole days they
 * would look like a saving, so they are left out, and as many on the other side.
 *
 * One that took over from another goes on where that one stopped, so both were read or neither.
 * One that was disconnected, with none in its place, may still cost something: the days since are
 * unknown, not free.
 *
 * Two periods somebody chose (`period.own`) can have any length and any order, so either of them may
 * end with such days. As long as they are equally long, as many are left out of both.
 */
function lastDaysOf({ book, earlier, period }, whole) {
  const { today } = period;
  const heirs = new Set([...book.accounts.values()].map((a) => a.replaces));
  const isKnown = (a, records, { from, to }) => {
    const isOver = !a.live && (heirs.has(a.id) || (a.status === 'file' && !goesOn(a, today)));
    return !coverageOf(records, maxDay(from, a.begins), isOver ? minDay(to, a.until) : to, contextOf(period, a)).gaps.length;
  };
  const families = new Map(); // account → everyone in a row of accounts that took over from each other
  const ends = new Map(); // the last day of such a row whose newest account nobody could read yet
  for (const a of book.accounts.values()) {
    const family = families.get(a.replaces) ?? [];
    if (a.since) family.push(a);
    else if (a.live && family.length) ends.set(family, book.accounts.get(a.replaces).until);
    families.set(a.id, family);
  }
  const lastOf = (family) => {
    if (ends.has(family) && maxDay(whole[0], whole[1]) > ends.get(family)) return null;
    if (!family.length || !family.every((a) => isKnown(a, earlier.accounts.get(a.id).records, period.before) && isKnown(a, a.records, period.compare))) return null;
    // Of one that is not read any more, what was not final on its last days stays that way.
    const isToldInPart = (day) => family.some((a) => (a.live ? unknownMs(a.records.get(day), day, contextOf(period, a)) > 0 : a.status !== 'file' && a.records.has(day) && !isSolid(dayState(a.records.get(day), day, contextOf(period, a)).state)));
    if (period.own) {
      const ranges = [period.compare, period.before];
      const cuts = ranges.map(({ from, to }) => { let n = 0; while (addDays(to, -n) >= from && isToldInPart(addDays(to, -n))) n += 1; return n; });
      const isEven = countDays(ranges[0].from, ranges[0].to) === countDays(ranges[1].from, ranges[1].to);
      const lasts = ranges.map(({ to }, side) => addDays(to, -(isEven ? Math.max(...cuts) : cuts[side])));
      if (lasts.some((day, side) => day < ranges[side].from)) return null;
      return lasts.every((day, side) => day === whole[side]) ? whole : lasts;
    }
    let last = period.compare.to;
    while (isToldInPart(last)) {
      if (last === period.compare.from) return null; // nothing is left to compare
      last = addDays(last, -1);
    }
    return last === whole[0] ? whole : [last, minDay(whole[1], addDays(period.before.from, diffDays(period.compare.from, last)))];
  };
  const found = new Map([[null, whole]]); // fixed costs are always known
  const verdicts = new Map();
  return (id) => at(found, id, () => at(verdicts, families.get(id), () => lastOf(families.get(id))));
}

function groupRows(q, group, { now, later, compared }) {
  const names = naming(q.app, q.book);
  const main = mainUnit(q);
  const sparks = sparksOf(q, GROUPS[group]);
  const inUnits = unitsOf(q, GROUPS[group]);
  const rows = [];
  for (const key of new Set([...now.keys(), ...later.keys()])) {
    if (key === APART) continue;
    const totals = now.get(key) ?? new Totals();
    const ahead = later.get(key) ?? new Totals();
    const units = orderUnits(ahead.units.size ? ahead : totals, main);
    rows.push({
      ...describe(names, group, key),
      units: units.map((unit) => ({ ...inUnits(key, unit, { now: totals, later: ahead, compare: (u) => compared.of(key, u) }), spark: isMoney(unit) ? sparks(key, unit) : null })),
    });
  }
  return sortRows(rows, main);
}

// How many small bars a row has at most. A long period has several days in each of them.
const SPARKS = 62;

/** What a group cost over the period, as a row of numbers for small bars. For drawing only; sums come from `total`. */
function sparksOf({ cells, period }, keyOf) {
  const days = eachDay(period.from, period.through < period.from ? period.from : period.through);
  if (days.length < 2) return () => null;
  const each = days.length <= 93 ? 1 : Math.ceil(days.length / SPARKS);
  const place = new Map(days.map((day, i) => [day, Math.floor(i / each)]));
  const empty = () => Array(Math.ceil(days.length / each)).fill(0n);
  const found = new Map();
  for (const c of cells) {
    if (isMoney(c.unit)) at(at(found, keyOf(c), aMap), c.unit, empty)[place.get(c.day)] += c.covered ? c.amount - c.covered : c.amount;
  }
  return (key, unit) => (found.get(key)?.get(unit) ?? empty()).map((n) => round4(toNumber(n)));
}

function describe(names, group, key) {
  switch (group) {
    case 'project': case 'account': case 'provider': case 'source': case 'expense': return names[group](key);
    case 'environment': return { key: key ?? 'none', name: ENVIRONMENT_NAMES[key] ?? 'Not set' };
    case 'class': return { key, name: CLASS_NAMES[key] };
    case 'kind': return { key, name: KIND_NAMES[key] };
    default: return { key, name: key === 'usage' ? 'API and usage' : CATEGORY_NAMES[key] ?? key };
  }
}

const round4 = (n) => Math.round(n * 1e4) / 1e4;
const amountIn = (row, unit) => row.units.find((u) => u.unit === unit)?.total.net ?? null;

/** Most expensive first; rows without the main unit after that. */
export function sortRows(rows, unit) {
  return rows.sort((a, b) => {
    const x = amountIn(a, unit);
    const y = amountIn(b, unit);
    if (x === null || y === null) return x === y ? String(a.name).localeCompare(String(b.name)) : x === null ? 1 : -1;
    return x === y ? String(a.name).localeCompare(String(b.name)) : y > x ? 1 : -1;
  });
}

// Items (models, services) are not part of the cells, so they are read from the ledger. Credits
// and project shares are handed down from the cell each line belongs to.
function itemRows(q) {
  const groups = new Map();
  eachLine(q, q.cells, ({ provider, unit, kind, class: name }, { item }, amount, covered) => {
    const key = `${provider ?? 'fixed'}\n${item}`;
    at(groups, key, () => ({ key, name: item, provider, providerName: provider ? providerName(provider) : 'Fixed costs', totals: new Totals() }))
      .totals.add({ unit, kind, class: name, amount, covered });
  });
  const main = mainUnit(q);
  return sortRows([...groups.values()].map(({ totals, ...row }) => ({
    ...row,
    units: orderUnits(totals, main).map((unit) => ({ unit, money: isMoney(unit), total: figures(totals.units.get(unit)), forecast: null, compare: null, spark: null })),
  })), main);
}

const cellKey = (c) => [c.day, c.source, c.original?.unit ?? c.unit, c.kind, c.class].join('\n');

// How much each running total grew by.
const steps = (totals) => totals.map((now, i) => now - (i ? totals[i - 1] : 0n));

/**
 * Goes through the ledger lines behind a set of cells, each with its share of what the cell got:
 * the project split, the credit, the exchange rate. The lines of a cell add up to it exactly, and
 * the parts that several projects have of a line add up to that line. Only the days and sources
 * of the cells are read.
 *
 * @param {(cell: object, line: { id: number|null, item: string, used?: { quantity: bigint, measure: string }|null }, amount: bigint, covered: bigint, original: bigint) => void} visit
 *   `original` is the amount in the currency it was charged in
 * @param {{ used?: boolean }} [options]  used: also say how much was used, where the provider does
 */
export function eachLine(q, cells, visit, { used: isAsked = false } = {}) {
  const wanted = new Map();
  const sources = new Set();
  let [from, to] = ['9999-12-31', '0000-01-01'];
  for (const c of cells) {
    if (c.kind === 'fixed') {
      visit(c, { id: null, item: q.book.expenses.find((x) => x.id === c.expense)?.name ?? 'Fixed cost' }, c.amount, c.covered, c.original?.amount ?? c.amount);
      continue;
    }
    at(wanted, cellKey(c), () => []).push(c);
    sources.add(c.source);
    from = minDay(from, c.day);
    to = maxDay(to, c.day);
  }
  if (!wanted.size) return;
  const only = sources.size === 1 ? [...sources] : [];
  const statement = q.app.store.prepare(`
    SELECT day, source_id, unit, kind, class, id, item, ${partsSql('amount')}${isAsked ? `, measure, ${partsSql('quantity', 'q')}` : ''} FROM entries
    WHERE day BETWEEN ? AND ? ${only.length ? 'AND source_id = ?' : ''} ORDER BY day DESC, id`);
  statement.setReturnArrays(true);
  const byCell = new Map();
  for (const [day, source, unit, kind, name, id, item, whole, part, measure, units, rest] of statement.all(from, to, ...only)) {
    const key = [day, source, unit, kind, name].join('\n');
    if (wanted.has(key)) at(byCell, key, () => []).push({ id, item, amount: fromParts(whole, part), used: measure ? { measure, quantity: fromParts(units, rest) } : null });
  }
  for (const [key, members] of byCell) {
    // What is divided and rounded is the running total, and a line is what it grows by.
    let all = 0n;
    const totals = members.map(({ amount }) => (all += amount));
    let divided = null; // the same for every project that shares it
    for (const cell of wanted.get(key)) {
      if (cell.among) divided ??= totals.map((sum) => split(sum, cell.among));
      const mine = cell.among ? divided.map((parts) => parts[cell.nth]) : totals;
      const original = steps(mine);
      const given = cell.original ? steps(mine.map((sum) => convert(sum, cell.original.rate))) : original;
      // A credit pays for charges, and what is given back of it was for refunds.
      const isPaid = (amount) => (cell.covered > 0n ? amount > 0n : amount < 0n);
      const covered = cell.covered ? split(cell.covered, given.map((amount) => (isPaid(amount) ? abs(amount) : 0n))) : null;
      // Whoever pays for a part of a line used that part of it.
      const mineOf = ({ used, ...line }) => (cell.among && used ? { ...line, used: { ...used, quantity: divRound(used.quantity * BigInt(cell.among[cell.nth]), BigInt(cell.among.reduce((a, b) => a + b, 0))) } } : { ...line, used });
      members.forEach((line, i) => visit(cell, isAsked ? mineOf(line) : line, given[i], covered ? covered[i] : 0n, original[i]));
    }
  }
}

// A chart that is split shows this many parts, or one more where that is all there are. The rest is one part.
const PARTS = 5;

/**
 * What each bucket of a chart holds. Amounts are exact; the page only draws them.
 *
 * What is expected belongs to a period that is running. In one that is over it is only what a
 * provider has yet to report: a day that nobody read is marked, and nothing is made up for it. In
 * one that has not begun nothing is expected yet, which is not the same as zero.
 *
 * Split by a group, `parts` lists the keys of the biggest ones, and every point says what they
 * came to. What all others did is there as `rest`.
 */
function series(q, { unit, interval, group = null }) {
  const { period } = q;
  const buckets = new Map();
  const nothing = period.from > period.today ? null : 0n;
  for (let day = bucketOf(period.from, interval); day <= period.to; day = addDays(bucketEnd(day, interval), 1)) {
    buckets.set(day, { day: maxDay(day, period.from), to: minDay(bucketEnd(day, interval), period.to), gross: 0n, net: 0n, expected: nothing, expectedNet: nothing, future: day > period.today, gap: false, early: false, by: new Map() });
  }
  const found = new Map();
  const bucketFor = (day) => at(found, day, () => buckets.get(bucketOf(day, interval)));
  const keyOf = group && GROUPS[group];
  const sizes = new Map();
  for (const c of q.cells) {
    if (c.unit !== unit) continue;
    const bucket = bucketFor(c.day);
    const net = c.covered ? c.amount - c.covered : c.amount;
    if (c.kind !== 'credit') bucket.gross += c.amount;
    bucket.net += net;
    if (!keyOf) continue;
    const key = keyOf(c);
    bucket.by.set(key, (bucket.by.get(key) ?? 0n) + net);
    sizes.set(key, (sizes.get(key) ?? 0n) + net);
  }
  const isToCome = ({ account, day }) => {
    const a = q.book.accounts.get(account);
    return Boolean(a) && dayState(a.records.get(day), day, contextOf(period, a)).state === 'settling';
  };
  for (const c of nothing === null ? [] : q.forecast) {
    if (!c.expected || c.unit !== unit || !(period.current || isToCome(c))) continue;
    const bucket = bucketFor(c.day);
    if (c.kind !== 'credit') bucket.expected += c.amount;
    bucket.expectedNet += c.covered ? c.amount - c.covered : c.amount;
  }

  const order = [...buckets.values()];
  const place = new Map(order.map((bucket, i) => [bucket, i]));
  markUnknown(q, order, (day) => place.get(bucketFor(day)));

  if (!keyOf) return { unit, points: order.map(({ by, ...point }) => point) };
  const names = naming(q.app, q.book);
  const big = [...sizes].filter(([, size]) => size > 0n).map(([key, size]) => ({ key, size, ...describe(names, group, key), raw: key }))
    .sort((a, b) => (a.size === b.size ? String(a.name).localeCompare(String(b.name)) : b.size > a.size ? 1 : -1));
  const parts = big.slice(0, big.length === PARTS + 1 ? PARTS + 1 : PARTS);
  return {
    unit, parts: parts.map((p) => p.key),
    points: order.map(({ by, ...point }) => {
      const shown = parts.filter((p) => by.has(p.raw)).map((p) => ({ key: p.key, net: by.get(p.raw) }));
      const rest = point.net - shown.reduce((sum, p) => sum + p.net, 0n);
      return { ...point, parts: rest ? [...shown, { key: 'rest', net: rest }] : shown };
    }),
  };
}

/** Whether a day is not fully known only because CostWire was not watching yet, or began to on that day. */
export const isEarly = (a, gap) => gap.to < a.since || gap.reason === 'first_reading';

/**
 * Marks the parts of a chart that are not fully known: `gap` for days that should be known and are
 * not, `early` for days up to the first reading of an account. The second is no failure, but a
 * total over them is a minimum all the same. `placeOf` says which part a day is in.
 */
export function markUnknown(q, parts, placeOf) {
  for (const a of accountsIn(q)) {
    if (!a.since) continue;
    for (const g of daysOf(a, q.period).gaps) {
      for (let i = placeOf(g.from); i <= placeOf(g.to); i++) parts[i][isEarly(a, g) ? 'early' : 'gap'] = true;
    }
  }
}

// A question about one project does not mention gaps in accounts that have nothing to do with it,
// and one in the archive is only mentioned for the time it was read in: its charges still count.
function accountsIn({ book, filter, period }) {
  const asked = book.accountsFor(filter);
  return [...book.accounts.values()].filter((a) => asked.has(a.id) && (a.status !== 'archived' || (a.since !== null && a.since <= period.to && a.until >= period.from)));
}

const contextOf = ({ today }, a) => ({ today, since: a.since, settleHours: a.settleHours, lagHours: a.lagHours });

/** How well the days of an account are known, whether it is read or its bills come in files. */
export const daysOf = (a, period) => (a.status === 'file' ? filedDays(a, period)
  : coverageOf(a.records, maxDay(period.from, a.begins), stopOf(a, period.to), contextOf(period, a)));

/** The days of an account in a period: how many are in which state, and which are not fully known. Null when it was never read and nobody is going to. */
export function knownOf(a, period) {
  if (!a.since) return a.live ? { never: true, counts: null, gaps: [] } : null;
  return { never: false, ...daysOf(a, period) };
}

/** Which days are not fully known, per account, in words the page can show. `all` lists the others too. */
export function coverage(q, { all = false } = {}) {
  return accountsIn(q).flatMap((a) => {
    const known = knownOf(a, q.period);
    return known && (known.never || known.gaps.length || all) ? [{ id: a.id, account: a.uid, name: a.name, provider: a.provider, ...known }] : [];
  });
}

// A disconnected account is not "missing" the days after it was disconnected.
const stopOf = (a, to) => (a.live ? to : minDay(to, a.until));

/**
 * What a service costs is known up to its last file. For two months after that it counts as still
 * in use, and the days since are unknown. After that nobody expects another file.
 */
const goesOn = (a, today) => a.status === 'file' && a.until >= addDays(today, -62);

/** The days of an account without a key. None of them was "not read": they are in a file or not. */
function filedDays(a, period) {
  const { counts, gaps } = coverageOf(a.records, period.from, goesOn(a, period.today) ? period.to : stopOf(a, period.to), contextOf(period, a));
  return { counts, gaps: gaps.map((g) => (g.state === 'partial' ? g : { ...g, state: 'unfiled' })) };
}

const netOf = ({ units }) => [...units].map(([unit, f]) => ({ unit, net: f.net }));

/** Amounts without an exchange rate, which are in no total. */
export const unconverted = ({ book, matches }) => netOf(total(book.unconverted.filter(matches)));

/** What is still expected and has no exchange rate, so that the forecast leaves it out. Nothing where there is no forecast. */
export const unconvertedAhead = ({ book, matches, period, filter }) => (period.current && isForeseeable(filter.class) ? netOf(total(book.unconvertedAhead.filter(matches))).filter(({ net }) => net !== 0n) : []);

// ---- Single lines ----------------------------------------------------------------------------

const PAGE = 100;

const newest = (a, b) => (a.day === b.day ? 0 : a.day < b.day ? 1 : -1);

/**
 * The ledger lines behind a number in words, newest first, and how many there are. With `most`,
 * only that many from `offset` on: then only the days they are from are read.
 *
 * Two sorts of lines are listed and in no total: charges without an exchange rate, and lines for
 * information, which have to be asked for by their kind.
 */
export function linesOf(q, { items = null, offset = 0, most = Infinity, oldestFirst = false } = {}) {
  const names = naming(q.app, q.book);
  const without = q.book.unconverted.filter(q.matches);
  const apart = new Set([...without, ...(q.filter.kind?.includes('memo') ? q.book.notes().filter(q.matches) : [])]);
  const cells = apart.size ? [...q.cells, ...apart] : q.cells;
  // How many lines an item has nobody knows before they were read.
  const part = items === null ? pageOf(cells, { offset, most, oldestFirst }) : { cells, before: 0 };
  const found = [];
  eachLine(q, part.cells, (cell, line, amount, covered, original) => {
    if (items === null || items.includes(line.item)) found.push({ day: cell.day, id: line.id ?? 0, cell, line, amount, covered, original });
  });
  found.sort((a, b) => newest(a, b) || b.id - a.id);
  if (oldestFirst) found.reverse();
  const start = offset - part.before;
  const sum = (list, isIn) => (items === null ? total(list) : total(found.filter(({ cell }) => isIn(cell)).map(({ cell: { unit, kind, class: name }, amount, covered }) => ({ unit, kind, class: name, amount, covered }))));
  return {
    count: part.count ?? found.length,
    totals: sum(q.cells, (cell) => !apart.has(cell)),
    unconverted: netOf(sum(without, (cell) => apart.has(cell) && cell.kind !== 'memo')),
    lines: found.slice(start, start + most).map(({ cell, line, amount, covered, original }) => ({
      id: line.id, day: cell.day, item: line.item, unit: cell.unit, amount, credit: -covered, net: amount - covered,
      kind: cell.kind, class: cell.class, environment: cell.environment,
      original: cell.original ? { unit: cell.original.unit, amount: original, rate: formatRate(cell.original.rate), rateDay: cell.original.rateDay } : null,
      share: cell.shared ?? null,
      project: names.project(cell.project), account: names.account(cell.account), source: names.source(cell.source),
      expense: cell.kind === 'fixed' ? names.expense(cell.expense) : null,
    })),
  };
}

/** The cells of the days a page of lines is from, how many lines there are, and how many of them come before those days. */
function pageOf(cells, { offset, most, oldestFirst }) {
  const perDay = new Map();
  for (const c of cells) perDay.set(c.day, (perDay.get(c.day) ?? 0) + c.lines);
  const days = [...perDay].map(([day, lines]) => ({ day, lines })).sort(newest);
  if (oldestFirst) days.reverse();
  const wanted = new Set();
  let [count, before] = [0, 0];
  for (const { day, lines } of days) {
    if (count + lines <= offset) before += lines;
    else if (count < offset + most) wanted.add(day);
    count += lines;
  }
  return { cells: wanted.size === days.length ? cells : cells.filter((c) => wanted.has(c.day)), count, before };
}

/** One page of the lines behind a number. */
export function records(app, { item, offset: from, ...params } = {}) {
  const q = ask(app, params);
  const offset = from === undefined || from === null || from === '' ? 0 : /^\d{1,15}$/.test(from) ? Number(from) : null;
  if (offset === null) throw new UserError('Give one whole number as the offset: how many lines to skip.', { field: 'offset' });
  const { count, totals, unconverted: apart, lines } = linesOf(q, { items: item ? [].concat(item).map(String) : null, offset, most: PAGE });
  // Lines nobody has seen yet are missing from the list and its total. Which model or service they are about cannot be said.
  const isUnknown = item ? () => false : unknownIn(q.forecast, q.book.accounts, q.period.today);
  const main = mainUnit(q);
  const units = [...orderUnits(totals, main), ...orderUnits(total(q.forecast), main).filter((unit) => !totals.has(unit) && isUnknown(APART, unit))];
  return {
    period: q.period, view: q.view, count, offset, limit: PAGE,
    units: units.map((unit) => ({ unit, total: figures(totals.units.get(unit), true) })),
    records: lines,
    coverage: coverage(q),
    unconverted: apart,
  };
}

const RULES = {
  usage_share: 'divided by usage',
  time_share: 'divided by time',
  remainder: 'what was left after the other lines',
};

/** Everything known about one line: where it came from, how it was worked out, what is unsure. */
export function explainRecord(app, id, params = {}) {
  const { store } = app;
  const row = store.get(`SELECT e.id, e.account_id, e.source_id, e.day, e.item, e.unit, e.kind, e.class, e.origin, e.raw, e.basis, e.sync_id, e.import_id, e.measure, ${partsSql('e.quantity', 'q')}, ${partsSql('e.amount')}, s.kind AS source_kind, s.ref, s.name AS source_name FROM entries e JOIN sources s ON s.id = e.source_id WHERE e.id = ?`, Number(id));
  if (!row) throw notFound('This line');
  const q = ask(app, { ...params, period: undefined, month: undefined, from: row.day, to: row.day });
  const account = q.book.accounts.get(row.account_id);
  const provider = PROVIDERS.get(account.provider);
  const amount = fromParts(row.whole, row.part);
  const basis = row.basis ? JSON.parse(row.basis) : null;
  const record = account.records.get(row.day);
  const state = dayState(record, row.day, contextOf(q.period, account));
  const names = naming(app, q.book);

  const mine = [];
  eachLine(q, [...q.book.cells, ...q.book.unconverted].filter((c) => c.source === row.source_id), (cell, line, amount, covered) => {
    if (line.id === row.id) mine.push({ project: cell.project, unit: cell.unit, original: cell.original, amount, covered });
  });
  const own = q.book.assignments.own.get(row.source_id) ?? [];
  const inherited = q.book.assignments.inherited.get(row.account_id) ?? [];
  const isGiven = (list) => sharesOn(row.day, list, []).some((s) => s.origin);
  const through = isGiven(own) ? 'source' : isGiven(inherited) ? 'account' : 'none';
  // Alike lines of a file were added up, so one charge can stand for several of them.
  const file = row.origin === 'import' ? store.get(
    'SELECT i.id, i.file, i.at, l.line, l.lines FROM import_lines l JOIN imports i ON i.id = l.import_id WHERE i.id = ? AND l.day = ? AND l.source_id = ? AND l.item = ? AND l.unit = ? AND l.kind = ?',
    row.import_id, row.day, row.source_id, row.item, row.unit, row.kind) : null;
  const sync = row.sync_id ? store.get('SELECT started_at, finished_at FROM syncs WHERE id = ?', row.sync_id) : null;
  const measured = row.origin === 'balance' ? measuredDay(store, row.account_id, row.unit, row.day) : null;
  const revisions = store.all(`SELECT seen_at, ${partsSql('before', 'b')}, ${partsSql('after', 'a')} FROM revisions WHERE account_id = ? AND day = ? AND unit = ? ORDER BY seen_at`, row.account_id, row.day, row.unit)
    .map((r) => ({ at: r.seen_at, before: fromParts(r.bwhole, r.bpart), after: fromParts(r.awhole, r.apart) }));

  return {
    id: row.id, day: row.day, item: row.item, unit: row.unit, amount, raw: row.raw, kind: row.kind, class: row.class, origin: row.origin,
    used: row.measure ? { quantity: fromParts(row.qwhole, row.qpart), measure: row.measure } : null,
    provider: { id: account.provider, name: providerName(account.provider), docs: provider?.docs ?? [] },
    account: { ...names.account(row.account_id), label: app.readOnly ? null : account.identity_label },
    source: { id: row.source_id, kind: row.source_kind, ref: row.ref, name: row.source_kind === 'none' ? null : row.source_name || row.ref },
    projects: sharesOn(row.day, own, inherited).map((s) => ({ ...names.project(s.project), share: s.share, how: s.origin ?? 'none', through, environment: s.environment })),
    parts: mine.map((l) => ({ project: names.project(l.project), unit: l.unit, amount: l.amount, credit: -l.covered, net: l.amount - l.covered, original: l.original ? { unit: l.original.unit, rate: formatRate(l.original.rate), rateDay: l.original.rateDay } : null })),
    basis: basis ? { ...basis, how: RULES[basis.rule] ?? basis.rule } : null,
    balance: measured ? {
      readings: measured.readings.map((r) => ({ at: r.at, until: r.until, amount: r.balance })),
      events: measured.events.map((e) => ({ id: e.id, at: e.at, kind: e.kind, origin: e.origin, note: e.note, amount: e.amount })),
      intervals: measured.changes.map((c) => ({ from: c.from, to: c.to, before: c.before, after: c.after, spend: c.spend, added: c.added, inferred: c.inferred, outcome: c.outcome, share: c.share })),
    } : null,
    coverage: { ...state, checkedAt: record?.checkedAt ?? null },
    file: file ? { ...file } : null,
    // Worked out again after an entry, a measured day belongs to no sync. It rests on its readings all the same.
    readAt: sync?.finished_at ?? sync?.started_at ?? file?.at ?? measured?.readings.at(-1)?.at ?? null,
    lastSync: store.get('SELECT last_good_at FROM account_sync WHERE account_id = ?', row.account_id)?.last_good_at ?? null,
    revisions,
    limits: provider?.limits ?? [],
  };
}

