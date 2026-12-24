// What a change of spend is made of: which project, account, key and model it came from, whether
// more was used or each unit cost more, and the same in words.
//
// Alerts about unusual spend (see investigate.mjs) and any two periods someone wants to compare
// are the same question, so they get their answer here. Every split of a change adds up to all of
// it, to the last billionth. What nobody knows is never counted as nothing.

import { abs, divRound, ONE, sum as add } from '../engine/money.mjs';
import { addDays, countDays, diffDays, eachDay, isDay, maxDay, minDay, monthEnd } from '../engine/days.mjs';
import { dayState } from '../engine/coverage.mjs';
import { partsOf, priceEffect, priceOf } from '../engine/change.mjs';
import { at } from '../engine/figures.mjs';
import { counted, formatAmount as say, isMoney } from '../engine/units.mjs';
import { providerName } from '../providers/index.mjs';
import { UserError } from './errors.mjs';
import { ask, longDay, MAX_DAYS, naming, periodTitle } from './query.mjs';
import { comparedOf, eachLine } from './spend.mjs';

const MOST_ROWS = 8;
export const listed = (names) => new Intl.ListFormat('en', { type: 'conjunction' }).format(names);

// What a change is split by, and how a charge is told apart there.
export const CUTS = {
  project: { name: 'Projects', keyOf: (cell) => cell.project },
  item: { name: 'Models and items', keyOf: (cell, line) => `${cell.provider ?? 'fixed'}\n${line.item}` },
  source: { name: 'Keys and workspaces', keyOf: (cell) => cell.source },
  account: { name: 'Accounts', keyOf: (cell) => cell.account },
};

/** Whether nobody can say how a part moved. A minimum below what was there before does not mean that it went down. */
const isOpen = ({ unknown, least, extra }) => unknown || (least && extra < 0n);
const byExtra = (a, b) => (b.extra > a.extra ? 1 : b.extra < a.extra ? -1 : 0);

/**
 * A change in one currency, split in every way that says something.
 *
 * A case is what is compared on its own: one project of an alert, or all of a period. `now` and
 * `usual` are what it costs and what it cost, and may be an average. The charges `sideOf` gives to
 * a side show how that is made up.
 *
 * @param {object} change
 * @param {Array<{ now: bigint, usual: bigint }>} change.cases
 * @param {Array<{ app: object, book: object, cells: object[] }>} change.reads   where the charges are
 * @param {(cell: object) => { of: object, now?: boolean, usual?: boolean, earlier?: boolean }|null} change.sideOf
 *   `of` is the case. earlier: it shows that something was there before
 * @param {ReturnType<typeof naming>} change.names
 * @param {string[]} change.order      the splits, the most important first
 * @param {{ now: number, usual: number }} [change.spans]  how many days each side has, for two periods
 * @param {boolean} [change.keepFirst]  whether the first one is there even when it has one row
 * @param {Set<number>} [change.short] accounts whose charges are a minimum now
 * @param {boolean} [change.fresh]     whether something can be new
 * @param {(by: string, face: object) => string} change.linkTo
 */
export function splitChange({ unit, cases, reads, sideOf, names, order, spans = null, keepFirst = true, short = new Set(), fresh = true, linkTo }) {
  const sums = new Map(cases.map((c) => [c, { nowBy: {}, usualBy: {} }]));
  const before = {}; // what was there earlier, however little
  const faces = new Map();
  const payers = {}; // the accounts each part is from
  const [classes, usually] = [new Set(), new Set()]; // how sure the amounts are, now and before
  const leaves = new Map(); // one thing of one key, for whether more of it was used
  for (const { app, book, cells } of reads) {
    eachLine({ app, book }, cells, (cell, line, amount) => {
      const side = sideOf(cell);
      if (!side) return;
      const { nowBy, usualBy } = sums.get(side.of);
      if (side.now) classes.add(cell.class);
      if (side.usual) usually.add(cell.class);
      for (const [by, { keyOf }] of Object.entries(CUTS)) {
        const key = keyOf(cell, line);
        if (by === 'item' && !faces.has(key)) faces.set(key, { key, name: line.item, provider: cell.provider, providerName: cell.provider ? providerName(cell.provider) : 'Fixed costs' });
        at((payers[by] ??= new Map()), key, () => new Set()).add(cell.account);
        for (const [isThere, map] of [[side.now, nowBy], [side.usual, usualBy]]) {
          if (isThere) at((map[by] ??= new Map()), key, () => [0n])[0] += amount;
        }
        if (side.earlier && amount !== 0n) (before[by] ??= new Set()).add(key);
      }
      // Not by project: a key that was given to another one goes on being used as before.
      const key = [cases.indexOf(side.of), cell.source, cell.kind, cell.expense ?? '', line.item].join('\n');
      const leaf = at(leaves, key, () => ({ key, of: side.of, account: cell.account, kind: cell.kind, item: CUTS.item.keyOf(cell, line) }));
      if (side.now) count(leaf, 'now', cell.day, amount, line.used);
      if (side.usual) count(leaf, 'usual', cell.day, amount, line.used);
    }, { used: true });
  }

  const totals = ['now', 'usual'].map((name) => add(cases.map((c) => c[name])));
  const extra = totals[0] - totals[1];
  const flat = (map = new Map()) => new Map([...map].map(([key, [amount]]) => [key, amount]));
  // The parts that moved the way everything did come first, and what nobody knows comes last.
  const isLess = extra < 0n;
  const sorted = (list) => list.sort((a, b) => Number(a.unknown) - Number(b.unknown) || (isLess ? byExtra(b, a) : byExtra(a, b)));
  const parts = Object.fromEntries(Object.keys(CUTS).map((by) => {
    const all = new Map();
    for (const c of cases) {
      for (const p of partsOf({ now: c.now, usual: c.usual, nowBy: flat(sums.get(c).nowBy[by]), usualBy: flat(sums.get(c).usualBy[by]) })) {
        const sum = at(all, p.key, () => ({ key: p.key, now: 0n, usual: 0n, extra: 0n }));
        for (const name of ['now', 'usual', 'extra']) sum[name] += p[name];
      }
    }
    // Nothing found where a day could not be read is not nothing, and something found there is a minimum.
    return [by, sorted([...all.values()].map((p) => {
      const isShort = [...payers[by].get(p.key)].some((account) => short.has(account));
      return { ...p, unknown: isShort && p.now === 0n, least: isShort && p.now !== 0n };
    }))];
  }));
  const reasons = reasonsFor(cases, [...leaves.values()], short, spans);
  const usedOf = (key) => (isMoney(unit) ? reasons.used.get(key) ?? null : null);
  const faceOf = (by, key) => (by === 'item' ? faces.get(key) : names[by](key));
  const isNew = (by, key) => fresh && !before[by]?.has(key);

  const rowOf = (by) => ({ key, unknown, least, ...p }) => {
    const face = faceOf(by, key);
    return { ...face, ...p, ...(unknown ? { now: null } : {}), extra: isOpen({ unknown, least, ...p }) ? null : p.extra, least, isNew: isNew(by, key), used: by === 'item' && !unknown && !least ? usedOf(key) : null, go: linkTo(by, face, payers[by].get(key)) };
  };
  // One row that says what the sentence above it says is no split. The first one of an alert always stays.
  const useful = order.filter((by, i) => (i === 0 && keepFirst) || parts[by].length > 1);
  const cuts = (useful.length ? useful : ['item']).map((by) => {
    // The ones that moved most, in either direction. What the others did is one row.
    const size = ({ extra: moved }) => abs(moved);
    const far = [...parts[by]].sort((a, b) => (size(b) > size(a) ? 1 : size(b) < size(a) ? -1 : 0)).slice(0, MOST_ROWS);
    const rest = parts[by].filter((p) => !far.includes(p));
    const sum = (name) => add(rest.map((p) => p[name]));
    const [isUnknown, least] = [rest.some((p) => p.unknown), rest.some((p) => p.least)];
    return { by, name: CUTS[by].name, rows: parts[by].filter((p) => far.includes(p)).map(rowOf(by)), rest: rest.length ? { count: rest.length, now: isUnknown ? null : sum('now'), usual: sum('usual'), extra: isOpen({ unknown: isUnknown, least, extra: sum('extra') }) ? null : sum('extra'), least } : null };
  });
  const { usage, price, added, ended, other, unread, unknown } = reasons;
  return {
    unit, now: totals[0], usual: totals[1], extra,
    why: isMoney(unit) && (reasons.isMeasured || added || ended) ? { usage, price, added, ended, other, unread, unknown } : null,
    cuts, parts, classes, usually, faceOf, isNew, prices: { told: reasons.told, moved: reasons.moved }, isUneven: reasons.isUneven,
    used: (part) => (part.unknown || part.least ? null : usedOf(part.key)), silent: isMoney(unit) ? reasons.silent : new Set(),
  };
}

/** Add a charge to what a key used of one thing. With one that does not say how much, it is not known of all of them. */
function count(leaf, side, day, amount, used) {
  const sum = (leaf[side] ??= { amount: 0n, quantity: 0n, measure: used?.measure ?? null, days: new Set() });
  sum.days.add(day);
  sum.amount += amount;
  if (!used || used.measure !== sum.measure) sum.measure = null;
  else sum.quantity += used.quantity;
}

/**
 * Whether more was used or each unit cost more, for each thing of each key by itself. An average
 * over several would change its price whenever one of them is used more than the others.
 *
 *   usage    more or less of the same thing, at the price of before
 *   price    what is used now of it, at the difference of the two prices
 *   added    things without a charge before. A dearer model instead of another is this, not a higher price
 *   ended    things without a charge now
 *   other    discounts, plans, tax, refunds and fixed costs: nothing there is counted in units
 *   unread   less than before on a day that is not known in full, which says nothing about the use
 *   unknown  where nobody said how much was used
 */
function reasonsFor(cases, leaves, short, spans) {
  const out = { usage: 0n, price: 0n, added: 0n, ended: 0n, other: 0n, unread: 0n, unknown: 0n, isMeasured: false, told: 0n, moved: 0n, isUneven: false, silent: new Set(), used: new Map() };
  const items = new Map();
  for (const c of cases) {
    const mine = new Map(leaves.filter((l) => l.of === c).map((l) => [l.key, l]));
    const by = (side) => new Map([...mine].filter(([, l]) => l[side]).map(([key, l]) => [key, l[side].amount]));
    const whole = { now: add([...by('now').values()]), usual: add([...by('usual').values()]) };
    // An average stands for several days, and what was used on them goes with it.
    const scaled = (amount, side) => (whole[side] === c[side] ? amount : divRound(amount * c[side], whole[side]));
    for (const { key, extra } of partsOf({ now: c.now, usual: c.usual, nowBy: by('now'), usualBy: by('usual') })) {
      const leaf = mine.get(key);
      const { now, usual } = leaf;
      const isUsage = leaf.kind === 'usage';
      const isCounted = [now, usual].every((x) => !x || (x.measure && x.amount > 0n && x.quantity > 0n)) && (!now || !usual || now.measure === usual.measure);
      if (isUsage) {
        const sum = at(items, leaf.item, () => ({ measure: (now ?? usual).measure, isKnown: true, isMixed: false, isKept: false, now: null, usual: null }));
        if (now && usual) sum.isKept = true;
        if (!isCounted || (now ?? usual).measure !== sum.measure || short.has(leaf.account)) sum.isKnown = false;
        for (const [side, x] of [['now', now], ['usual', usual]]) {
          if (x && isCounted && sum[side] && !isSame(priceOf(x, 1_000_000), priceOf(sum[side], 1_000_000))) sum.isMixed = true; // keys with prices of their own
          if (x && sum.isKnown) sum[side] = { amount: (sum[side]?.amount ?? 0n) + scaled(x.amount, side), quantity: (sum[side]?.quantity ?? 0n) + scaled(x.quantity, side) };
        }
      }
      if (!isUsage) out.other += extra;
      else if (short.has(leaf.account) && extra < 0n) out.unread += extra;
      else if (!usual) out.added += extra;
      else if (!now) out.ended += extra;
      else if (isCounted) {
        const price = scaled(priceEffect(now, usual), 'now');
        out.price += price;
        out.usage += extra - price;
        out.isMeasured = true;
        // Each thing by itself: a small one that costs twice as much is no rounding of a large one.
        if (abs(price) * 200n >= scaled(now.amount, 'now')) {
          out.told += price;
          out.moved += abs(price);
        }
        // Without a charge on more of its days than before: it was not used, or it was free.
        if (spans && Math.abs(now.days.size / spans.now - usual.days.size / spans.usual) > 0.2) out.isUneven = true;
      } else if (extra !== 0n) {
        out.unknown += extra;
        out.silent.add(leaf.account);
      }
    }
  }
  const perMillion = (x) => priceOf(x, 1_000_000);
  for (const [key, { measure, isKnown, isKept, now, usual, ...sum }] of items) {
    if (!isKnown || !measure) continue;
    // One key that ended and another that began: what each of them paid is no change of a price.
    const isMixed = sum.isMixed || Boolean(now && usual && !isKept && !isSame(perMillion(now), perMillion(usual)));
    out.used.set(key, { measure, now, usual, isMixed });
  }
  return out;
}

// ---- In words --------------------------------------------------------------------------------

/** A number of units whose price can be read: a token costs next to nothing. */
const SCALES = [[100, '100'], [1000, '1,000'], [1_000_000, '1 million']];
const scaleFor = (used) => SCALES.find(([units]) => priceOf(used, units) >= ONE / 10n) ?? SCALES.at(-1);

/** A price that moved by less than half a percent says more about rounding than about a price. */
const isSame = (a, b) => abs(a - b) * 200n < abs(b);

/** What was used of one thing and what it cost, next to before. Null when that is not known. */
export function usedWords(used, unit) {
  if (!used?.now) return null;
  const { measure, now, usual, isMixed } = used;
  const [units, words] = scaleFor(now);
  const from = (a, b, text) => (isSame(a, b) ? ', about the same' : `, ${a > b ? 'up' : 'down'} from ${text}`);
  // One average for all of them would move whenever one of them is used more than the others.
  if (isMixed) return `It used ${counted(now.quantity, measure)}${usual ? from(now.quantity, usual.quantity, counted(usual.quantity)) : ''}, at several prices.`;
  const price = priceOf(now, units);
  if (!usual) return `It used ${counted(now.quantity, measure)}. ${words} ${measure} cost ${say(price, unit)}.`;
  const old = priceOf(usual, units);
  // Two prices that differ have to look different.
  const places = isSame(price, old) || say(price, unit) !== say(old, unit) ? undefined : [3, 4, 5, 6, 9].find((n) => say(price, unit, { places: n }) !== say(old, unit, { places: n }));
  return `It used ${counted(now.quantity, measure)}${from(now.quantity, usual.quantity, counted(usual.quantity))}. ${words} ${measure} cost ${say(price, unit, { places })}${from(price, old, say(old, unit, { places }))}.`;
}

const isTiny = (amount, whole) => amount === 0n || abs(amount) * 1000n < abs(whole); // less than the amounts would show

/**
 * 'Using more added $54.10 and higher prices added $4.30.' Null when nobody can say more than where it came from.
 *
 * @param {{ added: string, ended: string }} words  what to call things that are only there now, or only before
 */
export function whyWords({ why, prices: { told, moved }, extra, unit }, { added: fresh, ended: gone }) {
  if (!why || (extra !== 0n && (why.added === extra || why.ended === extra))) return null;
  const { usage, price, added, ended, other, unread, unknown } = why;
  const whole = [extra, usage, price, added, ended].map(abs).reduce((a, b) => (a > b ? a : b));
  const did = (amount, more, less) => (isTiny(amount, whole) ? null : amount > 0n ? `${more} added ${say(amount, unit)}` : `${less} took off ${say(-amount, unit)}`);
  const others = 'discounts, plans and other charges';
  const said = [
    did(usage, 'using more', 'using less'), did(told, 'higher prices', 'lower prices'), did(added, fresh, fresh), did(ended, gone, gone), did(other, others, others),
    !isTiny(unread, whole) && `for ${say(-unread, unit)} less not everything could be read`,
    !isTiny(unknown, whole) && `for ${say(abs(unknown), unit)} ${unknown > 0n ? 'more' : 'less'} nobody says how much was used`,
  ].filter(Boolean);
  const text = listed(said);
  const isPartly = !isTiny(unknown, whole);
  return [
    said.length && `${text[0].toUpperCase()}${text.slice(1)}.`,
    moved > 0n && isTiny(told, whole) ? 'Some prices went up and others went down, which came to about the same.'
      : moved === 0n && !isTiny(usage, whole) && (isPartly ? 'Where it is known, prices were about the same.' : 'Prices were about the same.'),
  ].filter(Boolean).join(' ') || null;
}

/** What cannot be told because a provider gives amounts only, and what a price is here. */
export function countingNotes(changes, names) {
  const silent = new Set(changes.flatMap((c) => [...c.silent]));
  const out = [];
  if (silent.size) {
    const who = [...silent].map((id) => names.account(id).name);
    out.push(`${listed(who)} ${who.length === 1 ? 'does' : 'do'} not say how much was used, or did not on all of these days. Whether more was used there or the price changed cannot be told.`);
  }
  if (changes.some((c) => c.isUneven)) out.push('Some of it had no charge on more days than in the other period. What was used for free on them is not counted.');
  if (changes.some((c) => c.why && c.prices.moved > 0n)) out.push('A price is the amount divided by what was used. It also moves when a part of it is free or when the price depends on how much is used.');
  return out;
}

// What has no name of its own, as it is called inside a sentence.
const NAMELESS = { none: 'spend without a project', fixed: 'fixed costs' };

/**
 * Where a change came from. Others may have moved the other way in the same time, and then one part
 * moved by more than all of it. What the others did is only said when all of them could be read.
 */
export function ledBy(name, [part, ...others], extra, unit, isShort = false) {
  const atStart = Object.values(NAMELESS).includes(name) ? `${name[0].toUpperCase()}${name.slice(1)}` : name; // a name stays as it is written
  const turn = extra < 0n ? -1n : 1n;
  const [went, back] = extra < 0n ? ['down', 'up'] : ['up', 'down'];
  const [whole, mine] = [extra * turn, part.extra * turn];
  const left = whole - mine;
  if (left > 0n && !isTiny(left, whole)) return `${say(mine, unit)} of the ${say(whole, unit)} came from ${name}.`;
  if (isShort) return `${atStart} went ${went} by ${say(mine, unit)}.`;
  if (others.every((p) => p.extra === 0n)) return `All of the ${say(whole, unit)} came from ${name}.`;
  if (isTiny(left, whole)) return others.every((p) => isTiny(p.extra, whole)) ? `Nearly all of the ${say(whole, unit)} came from ${name}.` : `${atStart} went ${went} by ${say(mine, unit)}. Everything else together came to about the same.`;
  return `${atStart} went ${went} by ${say(mine, unit)}. Everything else together went ${back} by ${say(-left, unit)}.`;
}

export const whereOf = (source) => (source.key === 'fixed' ? NAMELESS.fixed : source.kind === 'none' ? source.accountName : `${source.name} at ${source.accountName}`);

/** The page with the charges behind a row. */
export function linkFor(question, more = () => ({})) {
  return (by, face, payers) => {
    const below = {
      project: { project: face.key, group: 'item' }, account: { account: face.key, group: 'item' }, source: { source: face.key, group: 'item' },
      item: { ...(face.provider ? { provider: face.provider } : { kind: 'fixed' }), item: face.name, view: 'lines' },
    }[by];
    const search = new URLSearchParams();
    for (const [name, value] of Object.entries({ ...question, ...more(by, face, payers), ...below })) for (const one of [].concat(value ?? [])) search.append(name, one);
    return `spend?${search}`;
  };
}

// ---- Any two periods -------------------------------------------------------------------------

/** What to compare with: '2026-11', '2025', one day, or '2026-10-01..2026-10-15'. */
function readAgainst(text) {
  const wrong = () => new UserError('Say what to compare with as a month (2026-11), a year (2025), a day, or two days with .. between them (2026-10-01..2026-10-15).', { field: 'against' });
  const said = String(text).trim();
  const [from, to, ...more] = /^\d{4}$/.test(said) ? [`${said}-01-01`, `${said}-12-31`] : /^\d{4}-\d\d$/.test(said) ? [`${said}-01`, null] : said.includes('..') ? said.split('..') : [said, said];
  if (more.length || !isDay(from) || (to !== null && !isDay(to))) throw wrong();
  const range = { from, to: to ?? monthEnd(from) };
  if (range.from > range.to) throw new UserError('The first day is after the last day.', { field: 'against' });
  if (diffDays(range.from, range.to) > MAX_DAYS) throw new UserError('Choose ten years or less.', { field: 'against' });
  return range;
}

/**
 * What changed between two periods. Only finished days count. Without `against`, a period is
 * compared with the one before it, the way every page does.
 *
 * Amounts are before credits. An account that was not read on all of these days is left out of
 * both and named: otherwise a new account would look like more spend, and a failed one like less.
 * The same goes for one with an amount that has no exchange rate (see comparedOf in spend.mjs).
 *
 * @param {object} params  period, filters and view (see query.mjs), and `against`
 */
export function comparePeriods(app, { against, ...params } = {}) {
  const q = ask(app, params);
  const { period, book } = q;
  const yesterday = addDays(period.today, -1);
  if (against !== undefined && against !== null && against !== '') {
    const before = readAgainst(against);
    // The days themselves are asked for here, so nothing is cut off to make both sides alike.
    Object.assign(period, {
      own: true, compare: period.from > yesterday ? null : { from: period.from, to: minDay(period.to, yesterday) }, before: before.from > yesterday ? null : { from: before.from, to: minDay(before.to, yesterday) },
    });
  }
  if (!period.compare || !period.before) throw new UserError('Only finished days can be compared, and there is none yet in one of the two periods.', { field: period.compare ? 'against' : 'period' });
  const ranges = [period.compare, period.before];
  const [since, then] = ranges;
  if (since.from <= then.to && then.from <= since.to) throw new UserError('The two periods share some days. Choose two that do not.', { field: 'against' });

  const compared = comparedOf(q);
  const { isCompared, isKept, payerOf, lastDays } = compared;
  const counts = (cell) => cell.kind !== 'credit' && cell.kind !== 'memo';
  const all = [q.cells, q.before].map((cells, side) => cells.filter((c) => counts(c) && isCompared(c, side)));
  const sides = all.map((cells) => cells.filter((c) => isKept(payerOf(c))));
  const left = all.flat().filter((c) => !isKept(payerOf(c)));
  const names = naming(app, book);
  const asked = accountsIn(q, [...all[0], ...all[1]], minDay(since.from, then.from));

  // A page opened from here shows the same: without who is left out, and without days that are not final.
  const kept = [...new Set(sides.flat().map((c) => c.account))].map((id) => names.account(id).key);
  const isWhole = !left.length && asked.every((a) => isKept(a.id));
  const linkTo = linkFor({ ...params, ...since, period: undefined, month: undefined }, (by, face, payers) => {
    // Where all accounts of a row end on the same day, so does the page.
    const ends = new Set([...payers].map((id) => lastDays(id)?.[0] ?? since.to));
    return { ...(ends.size === 1 ? { to: [...ends][0] } : {}), ...(isWhole || by === 'account' || by === 'source' ? {} : { account: kept }) };
  });

  const isLater = then.from > since.to;
  const units = [...new Set(sides.flat().map((c) => c.unit))];
  const changes = units.map((unit) => {
    const [now, usual] = sides.map((cells) => cells.filter((c) => c.unit === unit));
    const one = { now: add(now.map((c) => c.amount)), usual: add(usual.map((c) => c.amount)) };
    const isNow = new Set(now);
    const split = splitChange({
      unit, cases: [one], names, order: ['project', 'item', 'source', 'account'], keepFirst: false, fresh: !isLater, linkTo, spans: { now: countDays(since.from, since.to), usual: countDays(then.from, then.to) },
      reads: [{ app, book, cells: now }, { app, book: q.earlier, cells: usual }],
      sideOf: (cell) => (isNow.has(cell) ? { of: one, now: true } : { of: one, usual: true, earlier: true }),
    });
    const without = [...new Set(left.filter((c) => c.unit === unit).map((c) => compared.nameOf(payerOf(c))))].sort();
    return { ...split, without, summary: inWords(split, { isLater, without }) };
  }).sort((a, b) => Number(isMoney(b.unit)) - Number(isMoney(a.unit)) || (abs(b.now) + abs(b.usual) > abs(a.now) + abs(a.usual) ? 1 : -1));

  return {
    period: { from: since.from, to: since.to, days: countDays(since.from, since.to) }, against: { from: then.from, to: then.to, days: countDays(then.from, then.to) }, view: q.view,
    labels: { now: periodTitle(since), usual: periodTitle(then) },
    changes: changes.map(publicOf),
    certainty: notesOn(q, { ranges, compared, asked, sides, changes, names }),
  };
}

/** A change without what only the sentences need. */
export const publicOf = ({ parts, classes, usually, faceOf, isNew, prices, isUneven, used, silent, ...change }) => change;

/** The accounts a question is about on either side: with a charge, or without one because nobody could read it. */
function accountsIn(q, cells, first) {
  const { book, earlier, filter } = q;
  const ids = new Set([...book.accountsFor(filter), ...earlier.accountsFor(filter), ...cells.map((c) => c.account)].filter((id) => id !== null));
  const some = new Set(cells.map((c) => c.account));
  // One that ended before both periods has nothing to do with them. Of one from files another may still come.
  const isThere = (a) => some.has(a.id) || a.live || (a.until !== null && (a.status === 'file' ? addDays(a.until, 62) : a.until) >= first);
  return [...ids].map((id) => book.accounts.get(id)).filter(isThere);
}

function inWords(split, { isLater, without }) {
  const { unit, now, usual, extra, parts, faceOf, isNew, used } = split;
  // What is left out can be most of it, so it is not only said below.
  const it = without.length ? `Without ${without.length > 3 ? `${without.slice(0, 2).join(', ')} and ${without.length - 2} more` : listed(without)}, it` : 'It';
  if (extra === 0n && parts.project.every((p) => p.extra === 0n) && parts.item.every((p) => p.extra === 0n)) return [`${it} came to ${say(now, unit)} both times.`];
  const out = [extra === 0n ? `${it} came to ${say(now, unit)} both times, but not for the same things.` : `${it} came to ${say(now, unit)}, ${say(abs(extra), unit)} ${extra < 0n ? 'less' : 'more'} than ${say(usual, unit)}.`];
  if (extra !== 0n) {
    const several = parts.project.length > 1;
    const lead = faceOf(several ? 'project' : 'source', (several ? parts.project : parts.source)[0].key);
    out.push(ledBy(several ? (lead.key === 'none' ? NAMELESS.none : lead.name) : whereOf(lead), several ? parts.project : parts.source, extra, unit));
  }
  const reason = whyWords(split, isLater ? { added: 'what the other period does not have', ended: 'what only the other period has' } : { added: 'what is new', ended: 'what is no longer there' });
  if (reason) out.push(reason);
  const [top] = parts.item;
  if (parts.item.length > 1 && top.extra !== 0n) {
    const went = top.extra < 0n ? 'down' : 'up';
    out.push(`What went ${went} most is ${faceOf('item', top.key).name}: ${say(top.now, unit)}${isNew('item', top.key) ? '. Nothing is recorded for it in the time before.' : `, ${went} from ${say(top.usual, unit)}.`}`);
  }
  const more = top ? usedWords(used(top), unit) : null; // a charge and its refund can cancel out for every item
  if (more) out.push(more);
  return out;
}

const are = (names, one, many) => `${listed(names)} ${names.length === 1 ? one : many}`;

/** What is left out, what differs between the two, and how sure the amounts are. */
function notesOn(q, { ranges, compared: { whole, lastDays, unpriced, nameOf }, asked, sides, changes, names }) {
  const { period, view } = q;
  const out = [];
  const missing = asked.filter((a) => !unpriced.has(a.id) && !lastDays(a.id)).map((a) => a.name).sort();
  if (missing.length) out.push(`${are(missing, 'is', 'are')} left out on both sides, because not every one of these days is known in full.`);
  if (unpriced.size) out.push(`${are([...unpriced].map(nameOf).sort(), 'is', 'are')} left out on both sides, because an amount has no exchange rate to ${view.currency}.`);
  const there = asked.filter((a) => !unpriced.has(a.id) && lastDays(a.id));

  // Those that report late, by what is left out of them.
  const late = Map.groupBy(there.filter((a) => lastDays(a.id).some((day, side) => day !== whole[side])), (a) => lastDays(a.id).join());
  for (const accounts of late.values()) {
    const lasts = lastDays(accounts[0].id);
    const who = accounts.map((a) => a.name).sort();
    if (lasts.every((day, side) => day !== whole[side])) out.push(`${are(who, 'is', 'are')} compared without the last ${diffDays(lasts[0], whole[0]) === 1 ? 'day' : `${diffDays(lasts[0], whole[0])} days`}, on both sides, because not all of them are final yet.`);
    else out.push(`${are(who, 'counts', 'count')} only up to ${longDay(lasts.find((day, side) => day !== whole[side]))}, because the days after that are not final yet.`);
  }
  const unfinished = there.filter((a) => a.status !== 'file' && ranges.some(({ from }, side) => {
    const to = a.live ? lastDays(a.id)[side] : minDay(ranges[side].to, a.until);
    return eachDay(maxDay(from, addDays(to, -7)), to).some((day) => dayState(a.records.get(day), day, { today: period.today, since: a.since, settleHours: a.settleHours }).state === 'settling');
  }));
  const [mayGrow, stopped] = [true, false].map((live) => unfinished.filter((a) => a.live === live).map((a) => a.name).sort());
  if (mayGrow.length) out.push(`${listed(mayGrow)} may still add to the last days.`);
  if (stopped.length) out.push(`${are(stopped, 'was', 'were')} disconnected before the last days were final. More may have been charged.`);

  const [a, b] = ranges.map(({ from, to }) => countDays(from, to));
  if (a !== b) out.push(`The two are not equally long: ${a} ${a === 1 ? 'day' : 'days'} and ${b} ${b === 1 ? 'day' : 'days'}.`);
  if (sides.flat().some((c) => c.original && c.original.unit !== c.unit)) out.push('Exchange rates are part of the change.');
  const HOW = { estimated: 'estimated', allocated: 'divided by usage', incomplete: 'a minimum, because something could not be read', manual: 'from a file you added or entered by you' };
  const found = new Set(changes.flatMap((c) => [...c.classes, ...c.usually]));
  for (const [name, words] of Object.entries(HOW)) if (found.has(name)) out.push(`${found.size === 1 ? 'All' : 'Part'} of it is ${words}.`);
  if ([q.cells, q.before].some((cells) => cells.some((c) => c.kind === 'credit' || c.covered))) out.push('All amounts are before credits.');
  out.push(...countingNotes(changes, names));
  if (!out.length && changes.length) out.push('The providers reported every amount, and all of these days were read in full.');
  return out;
}
