// Reports: the numbers of the dashboard laid out for paper, a spreadsheet or another program.
//
// A report is one plain document with headline figures, tables, and notes on what is missing.
// JSON gives all of it, CSV one of its tables, the printable page the whole thing. Every table
// that splits an amount is checked against a total worked out on its own, and a report that
// does not add up is an error, never a file.

import { createHash } from '../../node/crypto.js';
import { divRound, fromParts, partsSql, toDecimal } from '../engine/money.mjs';
import { addDays, maxDay, minDay, monthOf } from '../engine/days.mjs';
import { applyCredits } from '../engine/credits.mjs';
import { at, CLASSES, groupBy, total } from '../engine/figures.mjs';
import { nextCharge, perMonth, perYear, priceOn, stateOn } from '../engine/schedule.mjs';
import { formatAmount, isMoney } from '../engine/units.mjs';
import { expenseCells } from '../store/book.mjs';
import { providerName } from '../providers/index.mjs';
import { budgetPeriods } from './budgets.mjs';
import { toCsv } from './csv.mjs';
import { UserError } from './errors.mjs';
import { RATE_SOURCES } from './fx.mjs';
import { describeCadence, oneOf } from './input.mjs';
import { toJson } from './json.mjs';
import { CATEGORY_NAMES, CLASS_ABOUT, CLASS_NAMES, ENVIRONMENT_NAMES, GAP_NAMES, KIND_NAMES, SOURCE_NAMES } from './names.mjs';
import { ask, daysText, longDay, mainUnit, monthName, naming, orderUnits, periodTitle } from './query.mjs';
import { contribution, COUNTS, REVENUE_TYPES, revenueCells } from './revenue.mjs';
import { coverage, eachLine, foreseenIn, isSilent, linesOf, rowsBy, unconverted, unconvertedAhead, unknownIn } from './spend.mjs';
import { VERSION } from './version.mjs';

export const REPORTS = {
  __proto__: null,
  summary: { name: 'Summary', about: 'What a period cost, by project and by provider, and how sure the amounts are.', build: summary },
  projects: { name: 'Projects', about: 'What each project cost, and through which providers.', build: projects },
  providers: { name: 'Providers', about: 'What each provider and account charged, down to models and services.', build: providers },
  credits: { name: 'Credits and discounts', about: 'What credits, discounts and refunds took off the bill.', build: credits },
  expenses: { name: 'Fixed costs', about: 'What was charged in the period, and the same costs evened out.', build: expenses },
  revenue: { name: 'Revenue and contribution', about: 'What came in, what it cost, and what is left.', build: revenue },
  budgets: { name: 'Budgets', about: 'Every budget against what was spent.', build: budgets },
  unassigned: { name: 'Unassigned', about: 'Spend that belongs to no project yet.', build: unassigned },
  records: { name: 'Every line', about: 'Each charge in the period with where it came from.', build: records },
};
export const FORMATS = { csv: 'text/csv; charset=utf-8', json: 'application/json; charset=utf-8' };

// What a report has no use for, and why. Whoever asks for it all the same is told so.
const UNUSED = {
  __proto__: null,
  expenses: { ids: ['basis'], why: 'No credit pays for a fixed cost' },
  revenue: { ids: ['provider', 'account', 'basis'], why: 'Contribution is what is left after every cost and credit' },
  budgets: { ids: ['environment', 'class', 'basis', 'estimates', 'incomplete', 'expenses', 'currency', 'method'], why: 'Every budget counts in its own way' },
  unassigned: { ids: ['project'], why: 'This is what belongs to no project' },
};
const OPTIONS = { project: 'project', provider: 'provider', account: 'account', environment: 'environment', class: 'kind of amount', basis: 'amounts before credits', estimates: 'leaving out estimates', incomplete: 'leaving out incomplete amounts', expenses: 'how fixed costs count', currency: 'currency', method: 'forecast' };

const LIST = new Intl.ListFormat('en', { type: 'conjunction' });

// ---- Building blocks -------------------------------------------------------------------------

const text = (id, name) => ({ id, name, type: 'text' });
const day = (id, name) => ({ id, name, type: 'day' });
const money = (id, name) => ({ id, name, type: 'money' });
const percent = (id, name) => ({ id, name, type: 'percent' });
const number = (id, name) => ({ id, name, type: 'number' });
const UNIT = { id: 'unit', name: 'Currency', type: 'unit' };
/** A column in which null means that nobody knows. In the others it means that there is nothing to say. */
const orUnknown = (column) => ({ ...column, unknown: true });

/** Charged, credits and what is left of it; only the first when someone asks for gross amounts. */
const amountColumns = (r) => (r.basis === 'gross' ? [money('gross', 'Charged')] : [money('gross', 'Charged'), money('credits', 'Credits'), money('net', 'After credits')]).map(orUnknown);
/** Nothing was charged, or nobody could read whether there was anything. */
const NOTHING = { gross: 0n, credits: 0n, net: 0n };
const UNKNOWN = { gross: null, credits: null, net: null };
const amounts = (r, { gross, credits, net } = NOTHING) => (r.basis === 'gross' ? { gross } : { gross, credits, net });
const main = (r, { gross, net } = NOTHING) => (r.basis === 'gross' ? gross : net);

/**
 * A table. `whole` holds the total per unit for some of its columns, worked out separately: the
 * rows have to add up to it exactly, unless one of them is not known (null). `count` says that
 * there are more rows than those given.
 */
function table(id, name, columns, rows, { note = null, whole = null, count = rows.length } = {}) {
  if (count > rows.length) return { id, name, note, columns, rows, totals: whole ?? [], count };
  if (whole) {
    for (const t of whole) {
      for (const key of Object.keys(t)) {
        const mine = rows.filter((row) => row.unit === t.unit);
        if (key === 'unit' || t[key] === null || mine.some((row) => row[key] === null)) continue;
        const added = mine.reduce((sum, row) => sum + row[key], 0n);
        if (added !== t[key]) throw new Error(`The table "${name}" adds up to ${toDecimal(added)} ${t.unit} instead of ${toDecimal(t[key])}. No report was made.`);
      }
    }
  }
  return { id, name, note, columns, rows, totals: whole ?? [] };
}

/** What everything in the report came to, per currency. */
const wholeOf = (r) => r.charged.map((unit) => ({ unit, ...amounts(r, r.sumOf(unit)) }));
const share = (part, whole) => (part !== null && whole > 0n ? Number(divRound(part * 1000n, whole)) / 10 : null);

/**
 * What was charged, per key and currency. Where nothing is recorded on days that nobody could
 * read, the amounts are not known. What is only expected so far is not in here.
 */
function split(r, keyOf) {
  const known = groupBy(r.cells, keyOf);
  const isUnknown = unknownIn(r.wide.forecast, r.q.book.accounts, r.q.period.today, keyOf);
  return [
    ...[...known].flatMap(([key, t]) => r.unitsOf(t).map((unit) => ({ key, unit, sum: t.units.get(unit) }))),
    ...[...groupBy(r.wide.forecast, keyOf)].flatMap(([key, t]) => r.unitsOf(t).filter((unit) => !known.get(key)?.units.has(unit) && isUnknown(key, unit)).map((unit) => ({ key, unit, sum: UNKNOWN }))),
  ];
}

/** How much an amount moved against the same days before, in percent. */
function change(pair) {
  if (!pair || pair.before <= 0n) return null;
  return Number(divRound((pair.now - pair.before) * 1000n, pair.before)) / 10;
}

const beforeColumns = (r) => (r.basis === 'net' && r.q.period.before ? [money('before', 'Same days before'), percent('change', 'Change')] : []);
const beforeNote = (r, rows) => [
  rows.some((row) => row.before !== null && row.before !== undefined) && `Change compares ${daysText(r.q.period.compare.from, r.q.period.compare.to)} with ${daysText(r.q.period.before.from, r.q.period.before.to)}. It is left out where one of them was not fully read, and leaves out days a provider has not finished.`,
  r.charged.length > 1 && 'A share is a part of what was spent in the same currency.',
].filter(Boolean).join(' ') || null;

/** One row per thing and currency, with its part of the whole. What is only expected so far has no row, what nobody could read has one. */
function grouped(r, group, describe) {
  const isUnknown = (u) => u.money && u.total.net === null;
  const isCharged = (u) => u.money && (Object.keys(u.total.classes).length > 0 || Boolean(u.total.credits));
  const rowsWith = (rows, isWanted) => rows.flatMap((row) => row.units.filter(isWanted).map((u) => ({
    ...describe(row), key: row.key, unit: u.unit, ...amounts(r, u.total), share: share(main(r, u.total), main(r, r.sumOf(u.unit))),
    ...(beforeColumns(r).length ? beforeOf(u) : {}),
  })));
  const rows = rowsBy(r.q, group);
  if (r.wide === r.q) return rowsWith(rows, (u) => isCharged(u) || isUnknown(u));
  // Without estimates nothing is expected, and what nobody could read would not be there.
  return [...rowsWith(rows, isCharged), ...rowsWith(rowsBy(r.wide, group), isUnknown)];
}

// In a table, both amounts have to be about the same accounts.
const beforeOf = ({ compare }) => (compare && !compare.without.length ? { before: compare.before, change: change(compare) } : { before: null, change: null });

const byUnit = (r) => (a, b) => r.order(a.unit) - r.order(b.unit);
const biggest = (r) => (a, b) => byUnit(r)(a, b) || (r.basis === 'gross' ? (b.gross > a.gross ? 1 : b.gross < a.gross ? -1 : 0) : b.net > a.net ? 1 : b.net < a.net ? -1 : 0);

// ---- The reports -----------------------------------------------------------------------------

function headline(r) {
  const { period } = r.q;
  return r.units.flatMap((unit) => {
    const f = r.sumOf(unit);
    const fixed = total(r.cells.filter((c) => c.kind === 'fixed' && c.unit === unit)).units.get(unit);
    return [
      { id: 'gross', name: 'Charged', type: 'money', unit, value: f.gross, note: f.gross === null ? 'Nothing is recorded, and not every day could be read' : fixed ? `${formatAmount(fixed.gross, unit)} of it fixed costs` : null },
      ...(r.basis === 'gross' ? [] : [
        { id: 'credits', name: 'Credits', type: 'money', unit, value: f.credits, note: null },
        { id: 'net', name: 'After credits', type: 'money', unit, value: f.net, note: null },
      ]),
      ...(r.later ? [{ id: 'expected', name: `Expected by ${longDay(period.to)}`, type: 'money', unit, value: main(r, r.later.units.get(unit)), note: null }] : []),
    ];
  });
}

/** What each part of a split came to, with its share and how it moved. */
function shared(r, id, name, columns, group, describe) {
  const rows = grouped(r, group, describe);
  return table(id, name, [...columns, UNIT, ...amountColumns(r), percent('share', 'Share'), ...beforeColumns(r)], rows, { whole: wholeOf(r), note: beforeNote(r, rows) });
}

const projectsTable = (r) => shared(r, 'projects', 'By project', [text('project', 'Project')], 'project', (row) => ({ project: row.name }));

function summary(r) {
  const whole = wholeOf(r);
  const tables = [
    projectsTable(r),
    shared(r, 'providers', 'By provider', [text('provider', 'Provider')], 'provider', (row) => ({ provider: row.name })),
  ];
  const months = split(r, (c) => monthOf(c.day)).map(({ key, unit, sum }) => ({ month: monthName(`${key}-01`), key, unit, ...amounts(r, sum) }));
  if (new Set(months.map((row) => row.key)).size > 1) {
    tables.push(table('months', 'By month', [text('month', 'Month'), UNIT, ...amountColumns(r)], months.sort((a, b) => a.key.localeCompare(b.key) || byUnit(r)(a, b)), { whole }));
  }
  tables.push(
    table('kinds', 'What it was for', [text('kind', 'Kind'), UNIT, ...amountColumns(r)], grouped(r, 'kind', (row) => ({ kind: row.name })), { whole }),
    // How sure an amount is that nobody could read cannot be said.
    table('certainty', 'How sure the amounts are', [text('class', 'Kind of amount'), text('about', 'What that means'), UNIT, ...amountColumns(r), percent('share', 'Share')],
      grouped(r, 'class', (row) => ({ class: row.name, about: CLASS_ABOUT[row.key] })).filter((row) => row.gross !== null), { whole }),
  );
  const revised = revisions(r);
  if (revised.length) {
    tables.push(table('revisions', 'Changed after the fact', [day('day', 'Date'), text('provider', 'Provider'), text('account', 'Account'), UNIT, money('from', 'First'), money('to', 'Now'), day('seen', 'Seen')], revised,
      { note: 'Days whose total a provider changed after they were final. An earlier report shows the first amount.' }));
  }
  return { figures: headline(r), tables };
}

/** Totals a provider changed after a day was final, for the accounts in this report. */
function revisions({ app, q }) {
  const inReport = new Set(q.cells.map((c) => c.account));
  return app.store.all(`SELECT account_id, day, unit, seen_at, ${partsSql('before', 'b')}, ${partsSql('after', 'a')} FROM revisions WHERE day BETWEEN ? AND ? ORDER BY day, id`, q.period.from, q.period.through)
    .filter((v) => inReport.has(v.account_id) && isMoney(v.unit))
    .map((v) => {
      const a = q.book.accounts.get(v.account_id);
      return { day: v.day, provider: providerName(a.provider), account: a.name, unit: v.unit, from: fromParts(v.bwhole, v.bpart), to: fromParts(v.awhole, v.apart), seen: v.seen_at.slice(0, 10) };
    });
}

function projects(r) {
  const { q, names } = r;
  const detail = split(r, (c) => [c.project ?? '', c.provider ?? '', c.account ?? '', c.environment ?? ''].join('\n')).map(({ key, unit, sum }) => {
    const [project, provider, account, environment] = key.split('\n');
    return {
      project: names.project(project ? Number(project) : null).name, provider: names.provider(provider || null).name, account: account ? names.account(Number(account)).name : '',
      environment: ENVIRONMENT_NAMES[environment] ?? '', unit, ...amounts(r, sum),
    };
  });
  const place = new Map(grouped(r, 'project', (row) => ({ project: row.name })).map((row, i) => [row.project, i]));
  detail.sort((a, b) => place.get(a.project) - place.get(b.project) || a.provider.localeCompare(b.provider) || a.account.localeCompare(b.account) || byUnit(r)(a, b));
  return {
    figures: headline(r),
    tables: [
      projectsTable(r),
      table('detail', 'Projects by provider', [text('project', 'Project'), text('provider', 'Provider'), text('account', 'Account'), text('environment', 'Environment'), UNIT, ...amountColumns(r)], detail, { whole: wholeOf(r) }),
    ],
    notes: q.cells.some((c) => c.basis === 'matched') ? [{ tone: 'info', text: 'Some spend belongs to a project because the names match. Assignments made by hand come first.' }] : [],
  };
}

function providers(r) {
  const { q, names } = r;
  const whole = wholeOf(r);
  const items = rowsBy(q, 'item').flatMap((row) => row.units.filter((u) => u.money).map((u) => ({ provider: row.providerName, item: row.name, unit: u.unit, ...amounts(r, u.total) })));
  items.sort((a, b) => a.provider.localeCompare(b.provider) || biggest(r)(a, b) || a.item.localeCompare(b.item));
  const tables = [
    shared(r, 'accounts', 'By account', [text('provider', 'Provider'), text('account', 'Account')], 'account', (row) => ({ provider: row.providerName ?? row.name, account: row.providerName ? row.name : '' })),
    table('items', 'By model or service', [text('provider', 'Provider'), text('item', 'Item'), UNIT, ...amountColumns(r)], items, { whole }),
  ];
  const usage = groupBy(q.cells.filter((c) => !isMoney(c.unit)), (c) => c.account);
  if (usage.size) {
    const rows = [...usage].flatMap(([id, t]) => [...t.units].map(([unit, f]) => ({ provider: names.account(id).providerName, account: names.account(id).name, unit, gross: f.gross })));
    tables.push(table('usage', 'Usage without a price', [text('provider', 'Provider'), text('account', 'Account'), { ...UNIT, name: 'Unit' }, money('gross', 'Used')], rows, { note: 'These providers count something other than money. It is in no total.' }));
  }
  return { figures: headline(r), tables };
}

function credits(r) {
  const { app, q, names } = r;
  const { book, period } = q;
  // Which credit paid for what is worked out again with someone listening, on copies.
  const used = new Map();
  const settled = book.credits.map((c) => (c.scope === 'project' ? { ...c, target: book.projects.get(c.target)?.target ?? c.target } : c));
  const windows = [];
  if (period.from <= period.through) {
    const last = period.through;
    const uses = applyCredits(book.recorded.filter((c) => c.day <= last).map((c) => ({ ...c })), settled, {
      from: period.from, to: last,
      onUse({ credit, window, cell, amount }) {
        if (cell.day < period.from || !q.matches(cell)) return;
        const key = `${credit.id}\n${window.start}`;
        used.set(key, (used.get(key) ?? 0n) + amount);
      },
    });
    const turns = [...new Set(uses.map((u) => u.credit))]; // the one that pays first leads
    for (const u of uses.sort((a, b) => turns.indexOf(a.credit) - turns.indexOf(b.credit) || (a.start < b.start ? -1 : 1))) {
      const c = book.credits.find((x) => x.id === u.credit);
      const here = used.get(`${u.credit}\n${u.start}`) ?? 0n;
      if (q.filtered && here === 0n) continue;
      windows.push({ credit: c.name, applies: appliesTo(r, c), from: u.start === '0001-01-01' ? null : u.start, until: u.end === '9999-12-31' ? null : u.end, unit: c.unit, amount: u.amount, used: here, left: u.left });
    }
  }

  // Without a currency to convert to, what the credits paid is the same number everywhere.
  const covered = q.view.currency ? null : [...groupBy(q.cells.filter((c) => c.covered), (c) => c.unit)].map(([unit]) => ({ unit, used: q.cells.reduce((sum, c) => (c.unit === unit ? sum + c.covered : sum), 0n) }));

  const KINDS = ['credit', 'discount', 'refund', 'adjustment'];
  const lines = new Map();
  eachLine(q, r.cells.filter((c) => KINDS.includes(c.kind)), ({ account: id, kind, unit }, { item }, amount) => {
    const { name: account, providerName: provider } = names.account(id);
    at(lines, [id, kind, item, unit].join('\n'), () => ({ provider, account, kind: KIND_NAMES[kind], item, unit, amount: 0n })).amount += amount;
  });
  const listed = [...lines.values()].sort((a, b) => a.provider.localeCompare(b.provider) || a.account.localeCompare(b.account) || a.kind.localeCompare(b.kind) || a.item.localeCompare(b.item) || byUnit(r)(a, b));
  const perUnit = groupBy(r.cells.filter((c) => KINDS.includes(c.kind)), (c) => c.unit);
  const taken = [...perUnit].map(([unit]) => ({ unit, amount: r.cells.reduce((sum, c) => (KINDS.includes(c.kind) && c.unit === unit ? sum + c.amount : sum), 0n) }));

  const sumOf = (unit, kind) => (r.sumOf(unit) === UNKNOWN ? null : r.cells.reduce((sum, c) => (c.unit === unit && c.kind === kind ? sum + c.amount : sum), 0n));
  return {
    figures: r.charged.flatMap((unit) => [
      { id: 'own', name: 'Credits you entered', type: 'money', unit, value: r.sumOf(unit) === UNKNOWN ? null : r.sumOf(unit).credits - sumOf(unit, 'credit'), note: null },
      { id: 'credit', name: 'Credits on the bill', type: 'money', unit, value: sumOf(unit, 'credit'), note: null },
      { id: 'discount', name: 'Discounts', type: 'money', unit, value: sumOf(unit, 'discount'), note: null },
      { id: 'refund', name: 'Refunds', type: 'money', unit, value: sumOf(unit, 'refund'), note: null },
    ]),
    tables: [
      table('credits', 'Credits you entered', [text('credit', 'Credit'), text('applies', 'Pays for'), day('from', 'From'), day('until', 'Until'), UNIT, money('amount', 'Amount'), money('used', 'Used in this period'), money('left', 'Left')], windows, { whole: covered }),
      table('listed', 'On the bills', [text('provider', 'Provider'), text('account', 'Account'), text('kind', 'Kind'), text('item', 'Item'), UNIT, money('amount', 'Amount')], listed, { whole: taken }),
    ],
    notes: [
      ...(q.view.currency && windows.some((w) => w.unit !== q.view.currency) ? [{ tone: 'info', text: 'Credits you entered are listed in their own currency.' }] : []),
      { tone: 'info', text: 'Discounts and refunds lower what was charged. Credits are taken off after that.' },
    ],
  };
}

function appliesTo({ app, q }, c) {
  if (c.scope === 'provider') return providerName(c.target);
  if (c.scope === 'account') return q.book.accounts.get(c.target)?.name ?? '';
  if (c.scope === 'project') return q.book.projects.get(c.target)?.name ?? '';
  const s = app.store.get('SELECT name, ref FROM sources WHERE id = ?', c.target);
  return s?.name || s?.ref || '';
}

function expenses(r) {
  const { q, names } = r;
  const { book, period } = q;
  const cellsIn = (view) => expenseCells(book.expenses, period.from, period.to, { view, today: period.today, projects: book.projects }).filter(q.matches);
  const [charged, spread] = [cellsIn('charged'), cellsIn('spread')];
  const expense = new Map(book.expenses.map((e) => [e.id, e]));
  const line = (c) => {
    const e = expense.get(c.expense);
    return { day: c.day, name: e.name, vendor: e.vendor, category: CATEGORY_NAMES[e.category] ?? e.category, project: names.project(c.project).name, unit: c.unit, amount: c.amount };
  };
  const sums = (cells) => [...total(cells).units].map(([unit, f]) => ({ unit, amount: f.gross }));
  const byDay = (a, b) => a.day.localeCompare(b.day) || a.name.localeCompare(b.name) || a.project.localeCompare(b.project);
  const [past, due] = [charged.filter((c) => !c.expected), charged.filter((c) => c.expected)];
  const LINE = [day('day', 'Date'), text('name', 'Name'), text('vendor', 'Vendor'), text('category', 'Category'), text('project', 'Project'), UNIT, money('amount', 'Amount')];

  const soFar = spread.filter((c) => !c.expected);
  const evened = [...Map.groupBy(spread, (c) => c.expense)].map(([id, cells]) => {
    const e = expense.get(id);
    const price = priceOn(e, minDay(period.through < e.startsOn ? e.startsOn : period.through, e.endsOn ?? null));
    // Only the part of it that belongs to what the report is about.
    const parts = e.shares.map((s) => ({ project: book.projects.get(s.project)?.target ?? null, share: s.share }));
    parts.push({ project: null, share: 1_000_000 - parts.reduce((sum, s) => sum + s.share, 0) });
    const mine = parts.filter((s) => q.matches({ ...cells[0], project: s.project })).reduce((sum, s) => sum + s.share, 0);
    const part = (amount) => divRound(amount * BigInt(mine), 1_000_000n);
    const next = nextCharge(e, period.through);
    return {
      name: e.name, vendor: e.vendor, category: CATEGORY_NAMES[e.category] ?? e.category, repeats: describeCadence(e), state: stateOn(e, period.through), next: next?.day ?? null, unit: e.unit,
      month: e.period ? part(perMonth(price, e)) : null, year: e.period ? part(perYear(price, e)) : null,
      amount: soFar.reduce((sum, c) => (c.expense === id ? sum + c.amount : sum), 0n),
    };
  }).sort((a, b) => a.name.localeCompare(b.name));

  return {
    figures: [
      ...sums(past).map((s) => ({ id: 'charged', name: 'Charged', type: 'money', unit: s.unit, value: s.amount, note: 'Money that left on its day' })),
      ...sums(due).map((s) => ({ id: 'due', name: `Still due by ${longDay(period.to)}`, type: 'money', unit: s.unit, value: s.amount, note: null })),
      ...sums(soFar).map((s) => ({ id: 'spread', name: 'Evened out', type: 'money', unit: s.unit, value: s.amount, note: 'The same costs divided over the days they pay for' })),
    ],
    tables: [
      table('charged', 'What was charged', LINE, past.map(line).sort(byDay), { whole: sums(past) }),
      ...(due.length ? [table('due', 'Still due in this period', LINE, due.map(line).sort(byDay), { whole: sums(due) })] : []),
      table('spread', 'The same costs evened out', [text('name', 'Name'), text('vendor', 'Vendor'), text('category', 'Category'), text('repeats', 'Repeats'), text('state', 'State'), day('next', 'Next charge'), UNIT, money('month', 'Per month'), money('year', 'Per year'), money('amount', 'In this period')], evened,
        { whole: sums(soFar), note: 'A second view of the same money. Never add it to what was charged.' }),
    ],
    notes: q.view.currency && [...charged, ...spread].some((c) => c.unit !== q.view.currency) ? [{ tone: 'info', text: 'Fixed costs are listed in the currency they are charged in.' }] : [],
  };
}

function revenue(r) {
  const { app, q } = r;
  const c = contribution(app, r.params);
  if (!c.enabled) return { figures: [], tables: [], notes: [{ tone: 'info', text: 'No revenue has been entered and no payment provider is connected.' }] };
  const { cells } = revenueCells(app, { from: q.period.from, to: q.period.through, today: q.period.today, projects: q.book.projects, assignments: q.book.assignments, currency: q.view.currency, rates: q.view.rates });
  const wanted = q.filter.project ? new Set(q.filter.project) : null;
  const entries = cells.filter((e) => !wanted || wanted.has(e.project)).map((e) => ({
    day: e.day, name: e.name ?? r.names.source(e.source).name, type: REVENUE_TYPES[e.type], project: r.names.project(e.project).name, account: e.account === null ? '' : r.names.account(e.account).name, unit: e.unit,
    amount: e.type === 'income' ? e.amount : -e.amount, originalUnit: e.original?.unit ?? '', original: e.original ? (e.type === 'income' ? e.original.amount : -e.original.amount) : null, rateDay: e.original?.rateDay ?? null,
  })).sort((a, b) => a.day.localeCompare(b.day) || a.name.localeCompare(b.name));
  const converted = entries.some((e) => e.originalUnit);
  const figure = (id, name, unit, value, note = null) => ({ id, name, type: 'money', unit, value, note });
  const passes = c.units.some((u) => u.passedOn !== 0n); // only platforms and shops that collect sales tax do
  const columns = [money('income', 'Income'), money('refunds', 'Refunds'), money('discounts', 'Discounts'), ...(passes ? [money('passedOn', 'Passed on')] : []), money('fees', 'Payment fees'), money('net', 'Net revenue'), orUnknown(money('cost', 'Tracked costs')), orUnknown(money('contribution', 'Contribution'))];
  const pick = (u) => Object.fromEntries(columns.map(({ id }) => [id, u[id]]));
  // What is only expected so far has no row.
  const isThere = (u) => columns.some(({ id }) => u[id] !== 0n);
  const units = c.units.filter((u) => isThere(u) || u.scheduled !== 0n);
  return {
    figures: units.flatMap((u) => [
      figure('income', 'Income', u.unit, u.income), figure('net', 'Net revenue', u.unit, u.net, `After refunds, discounts, ${passes ? 'what you pass on ' : ''}and payment fees`),
      figure('cost', 'Tracked costs', u.unit, u.cost, u.cost === null ? 'Nobody could read them' : 'After credits'), figure('contribution', 'Contribution', u.unit, u.contribution, u.contribution === null ? 'Not known without the costs' : 'Not a profit: see the notes'),
      ...(u.margin === null ? [] : [{ id: 'margin', name: 'Margin', type: 'percent', unit: u.unit, value: Math.round(u.margin * 1000) / 10, note: 'Contribution as a part of sales' }]),
      ...(u.scheduled ? [figure('scheduled', `Still to come by ${longDay(q.period.to)}`, u.unit, u.scheduled)] : []),
    ]),
    tables: [
      table('projects', 'By project', [text('project', 'Project'), UNIT, ...columns, percent('margin', 'Margin')],
        c.projects.flatMap((p) => p.units.filter(isThere).map((u) => ({ project: p.project.name, key: p.project.key, unit: u.unit, ...pick(u), margin: u.margin === null ? null : Math.round(u.margin * 1000) / 10 }))), { whole: units.map((u) => ({ unit: u.unit, ...pick(u) })) }),
      table('entries', 'What came in', [day('day', 'Date'), text('name', 'Name'), text('type', 'Type'), text('project', 'Project'), text('account', 'Account'), UNIT, money('amount', 'Amount'), ...(converted ? [text('originalUnit', 'Original currency'), { ...money('original', 'Original amount'), unit: 'originalUnit' }, day('rateDay', 'Rate of')] : [])], entries,
        { whole: units.map((u) => ({ unit: u.unit, amount: u.net })) }),
    ],
    notes: [
      { tone: 'info', text: `Included: ${sentence(COUNTS.included)}.` },
      { tone: 'warning', text: `Not included: ${sentence(COUNTS.excluded)}. So this is a contribution, not a profit.` },
      ...(c.projects.some((p) => p.units.some((u) => u.cost === null)) ? [{ tone: 'warning', text: 'Where no costs are given they are not known, because their days could not be read.' }] : []),
      ...c.unconverted.filter((u) => u.amount !== 0n).map((u) => ({ tone: 'warning', text: `${formatAmount(u.amount, u.unit)} of revenue has no exchange rate and is in no total.` })),
    ],
  };
}

const sentence = (list) => list.map((t, i) => (i ? t[0].toLowerCase() + t.slice(1) : t)).join('; ');

function budgets(r) {
  const { app, q } = r;
  const { filter, book } = q;
  const idOf = {
    project: (uid) => [...book.projects.values()].find((p) => p.uid === uid)?.target,
    account: (uid) => [...book.accounts.values()].find((a) => a.uid === uid)?.id,
    provider: (id) => id,
  };
  const wanted = (b) => !q.filtered || Boolean(filter[b.scope]?.includes(idOf[b.scope](b.target.key)));
  const STATE = { over: 'Over', projected: 'Will go over', running: 'Within so far', kept: 'Kept', unsure: 'Not fully known' };
  const periods = budgetPeriods(app, q.period).filter(wanted);
  const rows = periods.map((b) => {
    // Nothing was found, on days that are not all known or in a currency without a rate. They did not cost nothing.
    const blank = (b.unread > 0 || b.unconverted.length > 0) && b.spent === 0n;
    return {
      budget: b.name, applies: b.target?.name ?? 'All spend', from: b.window.from, until: b.window.to, counts: b.basis === 'gross' ? 'Before credits' : 'After credits', unit: b.unit,
      amount: b.amount, spent: blank ? null : b.spent, left: blank ? null : b.left, used: blank ? null : b.used, expected: b.forecast, state: STATE[b.state], unread: b.unread,
    };
  });
  const over = rows.filter((b) => b.state === 'Over').length;
  const without = periods.flatMap((b) => [[b.unconverted, 'counted'], [b.unconvertedAhead, 'expected']].flatMap(([list, how]) => (list.length
    ? [{ tone: 'warning', text: `${b.name}, ${b.window.name}: ${LIST.format(list.map((u) => formatAmount(u.net, u.unit)))}${how === 'expected' ? ' still to come' : ''} ${list.length === 1 ? 'is' : 'are'} not ${how}, because there is no exchange rate to ${b.unit}.` }] : [])));
  return {
    figures: rows.length ? [{ id: 'periods', name: 'Budget periods', type: 'number', unit: null, value: rows.length, note: null }, { id: 'over', name: 'Over budget', type: 'number', unit: null, value: over, note: null }] : [],
    tables: [table('budgets', 'Budgets', [text('budget', 'Budget'), text('applies', 'For'), day('from', 'From'), day('until', 'Until'), text('counts', 'Counts'), UNIT, money('amount', 'Amount'), orUnknown(money('spent', 'Spent')), orUnknown(money('left', 'Left')), orUnknown(percent('used', 'Used')), money('expected', 'Expected'), text('state', 'State'), number('unread', 'Days not fully known')], rows)],
    notes: [...without.slice(0, 12), ...(without.length > 12 ? [{ tone: 'warning', text: `The same is true for ${without.length - 12} more periods.` }] : []), { tone: 'info', text: 'Periods are measured whole, from the one a budget was made in, with the amount the budget has today.' }],
  };
}

function unassigned(r) {
  const { app, names } = r;
  const all = total(ask(app, { ...r.params, project: undefined }).cells.filter((c) => isMoney(c.unit)));
  const keyOf = (c) => (c.kind === 'fixed' ? `e${c.expense}` : `s${c.source}`);
  const days = new Map();
  for (const c of r.cells) at(days, `${keyOf(c)}\n${c.unit}`, () => []).push(c.day);
  const rows = split(r, keyOf).map(({ key, unit, sum }) => {
    const fixed = key.startsWith('e');
    const id = Number(key.slice(1));
    const s = fixed ? null : names.source(id);
    const seen = days.get(`${key}\n${unit}`);
    return {
      provider: fixed ? 'Fixed costs' : providerName(s.provider), account: fixed ? '' : s.accountName, kind: fixed ? '' : SOURCE_NAMES[s.kind] ?? s.kind, name: fixed ? names.expense(id).name : s.name, ref: fixed || s.kind === 'none' ? '' : s.ref,
      unit, ...amounts(r, sum), first: seen?.reduce(minDay) ?? null, last: seen?.reduce(maxDay) ?? null,
    };
  }).sort(biggest(r));
  const units = r.unitsOf(all);
  return {
    figures: [...units, ...r.charged.filter((unit) => !all.units.has(unit))].flatMap((unit) => {
      const value = main(r, r.sumOf(unit));
      const whole = all.units.has(unit) ? main(r, all.units.get(unit)) : 0n; // a part of nothing, or of less than that, says nothing
      return [
        { id: 'unassigned', name: 'Unassigned', type: 'money', unit, value, note: null },
        ...(whole > 0n ? [{ id: 'share', name: 'Part of all spend', type: 'percent', unit, value: share(value, whole), note: `Of ${formatAmount(whole, unit)}` }] : []),
      ];
    }),
    tables: [table('unassigned', 'Not in a project', [text('provider', 'Provider'), text('account', 'Account'), text('kind', 'Type'), text('name', 'Name'), text('ref', 'Provider’s ID'), UNIT, ...amountColumns(r), day('first', 'First charge'), day('last', 'Last charge')], rows, { whole: wholeOf(r) })],
  };
}

const LINE_COLUMNS = [
  day('day', 'Date'), text('provider', 'Provider'), text('account', 'Account'), text('project', 'Project'), text('environment', 'Environment'), text('sourceKind', 'Source type'), text('sourceRef', 'Source ID'), text('source', 'Source'),
  text('item', 'Item'), text('kind', 'Kind'), text('class', 'Kind of amount'), { ...UNIT, name: 'Unit' }, money('amount', 'Amount'), money('credit', 'Credit'), orUnknown(money('net', 'Net')),
  text('originalUnit', 'Original currency'), { ...money('original', 'Original amount'), unit: 'originalUnit' }, text('rate', 'Exchange rate'), day('rateDay', 'Rate of'), percent('share', 'Share of the line'), number('id', 'Line'),
];

/** One ledger line as it appears in a file: names for people, the provider's own ids for looking it up. */
const lineRow = (l) => ({
  day: l.day, provider: l.account.providerName ?? 'Fixed costs', account: l.account.providerName ? l.account.name : '', project: l.project.name, environment: ENVIRONMENT_NAMES[l.environment] ?? '',
  sourceKind: l.source.kind ? SOURCE_NAMES[l.source.kind] ?? l.source.kind : '', sourceRef: l.source.kind && l.source.kind !== 'none' ? l.source.ref : '', source: l.source.kind && l.source.kind !== 'none' ? l.source.name : '',
  item: l.item, kind: KIND_NAMES[l.kind], class: CLASS_NAMES[l.class], unit: l.unit, amount: l.amount, credit: l.credit, net: l.net,
  originalUnit: l.original?.unit ?? '', original: l.original?.amount ?? null, rate: l.original?.rate ?? '', rateDay: l.original?.rateDay ?? null, share: l.share === null ? null : l.share / 10_000, id: l.id,
});

function records(r) {
  const { count, totals, lines } = linesOf(r.q, { most: r.most, oldestFirst: true });
  const whole = [...orderUnits(totals, r.main), ...r.charged.filter((unit) => !totals.units.has(unit))].map((unit) => ({ unit, net: (totals.units.get(unit) ?? r.sumOf(unit)).net }));
  return { figures: headline(r), tables: [table('records', 'Every line', LINE_COLUMNS, lines.map(lineRow), { whole, count })] };
}

// ---- Around every report ---------------------------------------------------------------------

const flag = (value, field) => {
  if (value === undefined || value === null || value === '') return true;
  if (['1', 'true', 'yes', 'on'].includes(String(value))) return true;
  if (['0', 'false', 'no', 'off'].includes(String(value))) return false;
  throw new UserError('Answer with yes or no.', { field });
};

/** Names for what the report was narrowed to. An id nobody knows was an error before it came to this (see query.mjs). */
export function chosen(app, params) {
  const pick = (id, name, find) => {
    const keys = params[id] === undefined || params[id] === '' || params[id] === null ? [] : [].concat(params[id]).map(String);
    return keys.length ? [{ id, name, values: keys.map((key) => ({ key, name: find(key) })) }] : [];
  };
  const nameIn = (table, uid) => app.store.get(`SELECT name FROM ${table} WHERE uid = ?`, uid).name;
  const orFixed = (find) => (key) => (key === 'fixed' ? 'Fixed costs' : find(key));
  return [
    ...pick('project', 'Project', (key) => (key === 'none' ? 'Unassigned' : nameIn('projects', key))),
    ...pick('provider', 'Provider', orFixed(providerName)),
    ...pick('account', 'Account', orFixed((key) => nameIn('accounts', key))),
    ...pick('environment', 'Environment', (key) => ENVIRONMENT_NAMES[key] ?? 'Not set'),
  ];
}

/**
 * Put a report together.
 *
 * @param {string} kind    one of REPORTS
 * @param {object} params  a period and filters (see query.mjs), plus:
 *   basis       net | gross       amounts after or before credits
 *   estimates   0 leaves estimated amounts out
 *   incomplete  0 leaves amounts out that are only a minimum
 * @param {{ most?: number, coded?: boolean }} [need]  how many single lines are enough, and whether
 *   anybody will see the code
 */
export function report(app, kind, params = {}, { most = Infinity, coded = true } = {}) {
  const about = REPORTS[kind];
  if (!about) throw new UserError(`There is no report called "${kind}". Choose one of: ${Object.keys(REPORTS).join(', ')}.`, { code: 'not_found', status: 404 });
  const asked = {
    basis: oneOf(['net', 'gross'], params.basis ?? 'net', 'basis', 'Amounts are net (after credits) or gross.') === 'gross',
    estimates: !flag(params.estimates, 'estimates'), incomplete: !flag(params.incomplete, 'incomplete'),
  };
  const isAsked = (id) => asked[id] ?? !(params[id] === undefined || params[id] === null || params[id] === '' || params[id].length === 0);
  const ignored = (UNUSED[kind]?.ids ?? []).filter(isAsked);
  const uses = (id) => asked[id] && !ignored.includes(id);
  const [basis, estimates, incomplete] = [uses('basis') ? 'gross' : 'net', !uses('estimates'), !uses('incomplete')];
  const { class: only, ...rest } = Object.fromEntries(Object.entries(params).filter(([id]) => !ignored.includes(id)));
  if (kind === 'unassigned') rest.project = 'none';

  const classes = CLASSES.filter((c) => (!only || [].concat(only).includes(c)) && (estimates || c !== 'estimated') && (incomplete || c !== 'incomplete'));
  const outside = only ? { ...rest, class: only } : rest;
  const inside = estimates && incomplete ? outside : { ...rest, class: classes };
  const wide = ask(app, outside);
  const q = inside === outside ? wide : ask(app, inside);
  const cells = q.cells.filter((c) => isMoney(c.unit));
  const lead = mainUnit(q);
  const unitsOf = (totals) => orderUnits(totals, lead).filter(isMoney);
  const now = total(cells);
  // Without estimates there is no forecast, and neither before the first full day of anything.
  const later = foreseenIn(q, () => null)(null) ? total(q.forecast.filter((c) => isMoney(c.unit))) : null;
  const isUnknown = unknownIn(wide.forecast, wide.book.accounts, wide.period.today, () => null);
  const sumOf = (unit) => now.units.get(unit) ?? (isUnknown(null, unit) ? UNKNOWN : NOTHING);
  const units = unitsOf(total(wide.forecast)).filter((unit) => sumOf(unit) !== NOTHING || later?.units.has(unit));
  const ranks = new Map(units.map((unit, i) => [unit, i]));
  const r = {
    app, q, params: inside, most, basis, cells, main: lead, names: naming(app, q.book), unitsOf,
    /** the same question with what somebody left out of the report */
    wide,
    /** what it comes to at the end of the period, or null */
    later,
    /** what was charged in a currency: a sum, NOTHING or UNKNOWN */
    sumOf,
    /** every currency there is something to say about, and the ones something was charged in, or may have been */
    units, charged: units.filter((unit) => sumOf(unit) !== NOTHING),
    order: (unit) => ranks.get(unit) ?? 99,
  };
  const { figures, tables, notes = [] } = about.build(r);
  const { period } = q;
  const left = total(wide.cells.filter((c) => !q.matches(c)));
  const document = {
    report: kind, name: about.name, about: about.about, title: `${about.name}, ${periodTitle(period)}`,
    period: { name: periodTitle(period), from: period.from, to: period.to, through: period.through, running: period.daysLeft > 0 || period.current },
    // A budget says itself which currency it is in, and what it counts.
    options: { basis, estimates, incomplete, currency: kind === 'budgets' ? null : q.view.currency, fixedCosts: q.view.expenses, filters: chosen(app, params).filter((f) => !ignored.includes(f.id)) },
    figures, tables: [...tables, ...rates(r, kind), sources(r, wide)],
    notes: [
      ...running(period), ...notes,
      ...(ignored.length ? [{ tone: 'info', text: `${UNUSED[kind].why}, so this was not used: ${ignored.map((id) => OPTIONS[id]).join(', ')}.` }] : []),
      ...[...left.units].filter(([unit]) => isMoney(unit)).flatMap(([unit, f]) => Object.entries(f.classes).map(([name, amount]) => ({ tone: 'warning', text: `${CLASS_NAMES[name]} amounts were left out: ${formatAmount(amount, unit)} before credits.` }))),
      // Every budget has periods of its own, and says itself what it could not count in them.
      ...(kind === 'budgets' ? [] : unconverted(q)).map(({ unit, net }) => ({ tone: 'warning', text: `${formatAmount(net, unit)} has no exchange rate and is in no total.` })),
      ...(kind === 'budgets' || !later ? [] : unconvertedAhead(q)).map(({ unit, net }) => ({ tone: 'warning', text: `${formatAmount(net, unit)} still to come has no exchange rate and is in no forecast.` })), ...missing(coverage(wide)),
      { tone: 'info', text: 'Days are the billing days of each provider. Amounts are shown rounded and added up exactly, so the last digit of a total can differ.' },
    ],
  };
  // The same code on two copies means the same content, whenever they were made. A part has none.
  const code = !coded || tables.some((t) => t.count > t.rows.length) ? null : createHash('sha256').update(toJson(document)).digest('hex').slice(0, 12);
  return { ...document, code, generatedAt: app.now().toISOString(), version: VERSION };
}

/**
 * A report for a screen: what a table cannot show there it says, and a file has all of it.
 * @param {{ rows?: string|number }} params  the most rows to give of one table
 */
export function reportPage(app, kind, { rows, ...params } = {}) {
  const most = rows === undefined ? Infinity : Number(rows);
  if (!(most >= 1)) throw new UserError('Ask for at least one row.', { field: 'rows' });
  const document = report(app, kind, params, { most });
  return { ...document, tables: document.tables.map((t) => ({ ...t, rows: t.rows.slice(0, most), count: t.count ?? t.rows.length })) };
}

const running = ({ current, today, from }) => (current ? [{ tone: 'warning', text: `This period is still running. Amounts go up to ${longDay(today)} and can change.` }] : from > today ? [{ tone: 'warning', text: 'This period has not started yet.' }] : []);

/** An account with its provider, unless its own name begins with that. */
const called = (a) => (a.name.startsWith(providerName(a.provider)) ? a.name : `${a.name} (${providerName(a.provider)})`);

/** What is not known, account by account, from the rows of `coverage`. */
export function missing(accounts) {
  return accounts.flatMap((a) => (a.never ? [{ tone: 'warning', text: `${called(a)} has not been read yet.` }]
    : ['missing', 'partial', 'untracked', 'unfiled'].flatMap((state) => {
      const gaps = a.gaps.filter((g) => g.state === state);
      if (!gaps.length) return [];
      const shown = gaps.slice(0, 4).map((g) => daysText(g.from, g.to)).join('; ');
      return [{ tone: state === 'untracked' || state === 'unfiled' ? 'info' : 'warning', text: `${called(a)}, ${GAP_NAMES[state]}: ${shown}${gaps.length > 4 ? `; and ${gaps.length - 4} more` : ''}.` }];
    })));
}

/** Which exchange rates were used, with what they turned into what. */
function rates({ q, cells }, kind) {
  const converted = cells.filter((c) => c.original);
  if (!converted.length || kind === 'budgets' || kind === 'expenses') return []; // their amounts are in the currency they were made in
  const rows = [...Map.groupBy(converted, (c) => c.original.unit)].map(([unit, list]) => {
    const days = list.map((c) => c.original.rateDay).sort();
    const net = (c) => c.amount - (c.covered ?? 0n);
    return { unit, original: list.reduce((sum, c) => sum + c.original.amount - (c.original.covered ?? 0n), 0n), to: q.view.currency, converted: list.reduce((sum, c) => sum + net(c), 0n), first: days[0], last: days.at(-1) };
  }).sort((a, b) => a.unit.localeCompare(b.unit));
  return [table('rates', 'Exchange rates used', [UNIT, money('original', 'Net amount'), { id: 'to', name: 'Converted to', type: 'unit' }, { id: 'converted', name: 'Net amount in it', type: 'money', unit: 'to' }, day('first', 'First rate'), day('last', 'Last rate')], rows,
    { note: `${kind === 'revenue' ? 'What was spent. What came in has its rate next to it. ' : ''}Each day at that day’s rate. Source: ${RATE_SOURCES[q.view.rates].name}.` })];
}

/** Where the numbers come from, and as of when. */
function sources({ app }, q) {
  const seen = new Map(app.store.all('SELECT account_id, last_good_at FROM account_sync').map((s) => [s.account_id, s.last_good_at]));
  const classes = new Map();
  for (const c of [...q.cells, ...q.book.unconverted.filter(q.matches)]) if (c.account !== null) at(classes, c.account, () => new Set()).add(c.class);
  const isOpen = (a) => q.period.current && a.live && isSilent(a, q.period.today);
  const rows = coverage(q, { all: true }).map((a) => ({
    provider: providerName(a.provider), account: a.name, amounts: CLASSES.filter((c) => classes.get(a.id)?.has(c)).map((c) => CLASS_NAMES[c]).join(', ') || (a.never || a.gaps.length || isOpen(q.book.accounts.get(a.id)) ? 'Nothing recorded' : 'No charges'), read: seen.get(a.id) ?? null,
    known: a.counts ? a.counts.complete + a.counts.spread : 0, open: a.counts ? a.counts.settling + a.counts.open : 0, unknown: a.counts ? a.counts.partial + a.counts.missing + a.counts.untracked : 0,
  })).sort((a, b) => a.provider.localeCompare(b.provider) || a.account.localeCompare(b.account));
  return table('sources', 'Where the numbers come from', [text('provider', 'Provider'), text('account', 'Account'), text('amounts', 'Amounts'), { id: 'read', name: 'Last read', type: 'time' }, number('known', 'Days known'), number('open', 'Days still open'), number('unknown', 'Days with gaps')], rows);
}

// ---- Files -----------------------------------------------------------------------------------

const cell = (row, { id, type }) => {
  const value = row[id];
  return value === null || value === undefined ? '' : type === 'money' ? toDecimal(value) : value;
};
const heading = ({ name, type }) => (type === 'percent' ? `${name} %` : name);

/** One table as rows of cells, exact amounts, no totals: a spreadsheet adds up by itself. */
export const tableRows = ({ columns, rows }) => [columns.map(heading), ...rows.map((row) => columns.map((c) => cell(row, c)))];

const slug = ({ from, to }) => {
  const title = periodTitle({ from, to });
  if (/^\d{4}$/.test(title)) return title;
  if (/^Q\d \d{4}$/.test(title)) return `${title.slice(3)}-${title.slice(0, 2).toLowerCase()}`;
  return addDays(to, 1).endsWith('-01') && from.endsWith('-01') && monthOf(from) === monthOf(to) ? monthOf(from) : from === to ? from : `${from}-to-${to}`;
};

/**
 * A report as a file.
 *
 * @param {{ format?: 'csv'|'json', table?: string }} params  a CSV file holds one table, the first unless another is named
 * @returns {{ name: string, type: string, body: string }}
 */
export function exportReport(app, kind, { format = 'csv', table: wanted, ...params } = {}) {
  oneOf(Object.keys(FORMATS), format, 'format', 'Choose csv or json.');
  const document = report(app, kind, params, { coded: format === 'json' }); // a CSV file has no place for the code
  const base = `costwire-${kind}`;
  const span = slug(document.period);
  if (format === 'json') return { name: `${base}-${span}.json`, type: FORMATS.json, body: `${toJson(document, kind === 'records' ? 0 : 2)}\n` };
  const t = wanted ? document.tables.find((x) => x.id === wanted) : document.tables[0];
  if (!t) throw new UserError(`This report has no table "${wanted}". It has: ${document.tables.map((x) => x.id).join(', ')}.`, { field: 'table' });
  // The mark at the start tells Excel the file is UTF-8, so names keep their letters.
  return { name: `${base}${t === document.tables[0] ? '' : `-${t.id}`}-${span}.csv`, type: FORMATS.csv, body: `\uFEFF${toCsv(tableRows(t))}` };
}
