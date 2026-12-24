// The book: every charge in a range, worked out once and read by everything.
//
// Order matters and is always the same:
//
//   1. read the ledger, one cell per day, source, unit, kind and class
//   2. hand each cell to its project or projects
//   3. add what is still to be expected (forecast cells)
//   4. apply the user's credits, over whole credit periods
//   5. add fixed costs
//   6. convert, if a reporting currency is set
//
// The dashboard, the CLI, the reports and the exports all start from a book, so they cannot
// disagree. Filters are applied to finished cells: what a credit covers does not depend on what
// you happen to be looking at.
//
// All books of one moment share the first two steps (see openLedger), so a page that shows today,
// this week and this month reads every day once.

import { fromParts, split, sumSql } from '../engine/money.mjs';
import { addDays, addMonths, maxDay, minDay, monthEnd, monthStart, today as todayOf } from '../engine/days.mjs';
import { applyCredits, historyStart, inScope, windowsOf } from '../engine/credits.mjs';
import { at, matcher } from '../engine/figures.mjs';
import { isMoney } from '../engine/units.mjs';
import { expectedCharges, feesStart, leavesOf, paceStart } from '../engine/forecast.mjs';
import { charged, spreadOut } from '../engine/schedule.mjs';
import { convertCells, rateTable } from '../engine/fx.mjs';
import { sharesOn } from '../engine/attribution.mjs';
import { timing } from '../providers/index.mjs';

const WHOLE = 1_000_000;
// How many charges are kept between two questions. A quarter of a million take about 50 MB.
const KEPT = 250_000;

export function loadAccounts(store) {
  const rows = store.all('SELECT a.*, (SELECT MIN(day) FROM coverage WHERE account_id = a.id) AS since, (SELECT MAX(day) FROM coverage WHERE account_id = a.id) AS until FROM accounts a ORDER BY a.id');
  const until = new Map(rows.map((a) => [a.id, a.until]));
  return rows.map((a) => ({
    ...a, // `since` and `until` are the first and last day anything is known about
    config: JSON.parse(a.config),
    low_balance: a.low_balance === null ? null : BigInt(a.low_balance),
    live: a.status === 'active' || a.status === 'paused',
    // One that took over from another goes on where that one stopped, so nothing is missing before that.
    begins: a.since && until.get(a.replaces) ? minDay(a.since, addDays(until.get(a.replaces), 1)) : null,
    ...timing(a.provider),
  }));
}

/** Projects by id, with merged ones pointing at where they ended up. */
export function loadProjects(store) {
  const rows = store.all('SELECT * FROM projects ORDER BY id');
  const byId = new Map(rows.map((p) => [p.id, { ...p, target: p.id }]));
  for (const p of byId.values()) {
    const seen = new Set();
    let target = p;
    while (target.merged_into && !seen.has(target.id)) {
      seen.add(target.id);
      target = byId.get(target.merged_into) ?? target;
    }
    p.target = target.id;
  }
  return byId;
}

export function loadCredits(store) {
  const amounts = new Map();
  for (const row of store.all(`SELECT credit_id, from_day, amount / 1000000000 AS whole, amount % 1000000000 AS part FROM credit_amounts ORDER BY credit_id, from_day`)) {
    if (!amounts.has(row.credit_id)) amounts.set(row.credit_id, []);
    amounts.get(row.credit_id).push({ from: row.from_day, amount: fromParts(row.whole, row.part) });
  }
  return store.all('SELECT * FROM credits ORDER BY id').map((c) => ({
    id: c.id,
    uid: c.uid,
    name: c.name,
    scope: c.scope,
    target: c.scope === 'provider' ? c.target : Number(c.target),
    unit: c.unit,
    cadence: c.period ? { unit: c.period, every: c.every ?? 1, anchor: c.anchor ?? '2000-01-01' } : null,
    startsOn: c.starts_on,
    endsOn: c.ends_on,
    note: c.note,
    amounts: amounts.get(c.id) ?? [],
  }));
}

export function loadExpenses(store) {
  const by = (rows, map) => {
    const out = new Map();
    for (const row of rows) {
      if (!out.has(row.expense_id)) out.set(row.expense_id, []);
      out.get(row.expense_id).push(map(row));
    }
    return out;
  };
  const prices = by(store.all('SELECT expense_id, from_day, amount / 1000000000 AS whole, amount % 1000000000 AS part FROM expense_prices ORDER BY expense_id, from_day'), (r) => ({ from: r.from_day, amount: fromParts(r.whole, r.part) }));
  const pauses = by(store.all('SELECT * FROM expense_pauses ORDER BY expense_id, from_day'), (r) => ({ from: r.from_day, until: r.until_day }));
  const shares = by(store.all('SELECT * FROM expense_shares ORDER BY expense_id, project_id'), (r) => ({ project: r.project_id, share: r.share }));
  return store.all('SELECT * FROM expenses ORDER BY id').map((e) => ({
    id: e.id,
    uid: e.uid,
    name: e.name,
    vendor: e.vendor,
    category: e.category,
    unit: e.unit,
    period: e.period,
    every: e.every ?? 1,
    startsOn: e.starts_on,
    endsOn: e.ends_on,
    trialUntil: e.trial_until,
    environment: e.environment,
    note: e.note,
    prices: prices.get(e.id) ?? [],
    pauses: pauses.get(e.id) ?? [],
    shares: shares.get(e.id) ?? [],
  }));
}

/** Assignments as two lookups: by source id and by account id. */
export function loadAssignments(store, projects) {
  const own = new Map();
  const inherited = new Map();
  for (const row of store.all('SELECT * FROM assignments ORDER BY id')) {
    const [map, key] = row.source_id !== null ? [own, row.source_id] : [inherited, row.account_id];
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({
      id: row.id,
      project: row.project_id === null ? null : projects.get(row.project_id)?.target ?? null,
      share: row.share,
      environment: row.environment,
      from: row.from_day,
      until: row.until_day,
      origin: row.origin,
    });
  }
  return { own, inherited };
}

/**
 * SQLite makes a new text for every row, and the same few come back all the time. This keeps one
 * of each: that takes less memory, and comparing them is faster.
 */
function vocabulary() {
  const words = new Map();
  return (text) => {
    if (!words.has(text)) words.set(text, text);
    return words.get(text);
  };
}

/**
 * Ledger lines in a range, summed to one per day, source, unit, kind and class: `lines` says how
 * many they were. Lines that are only for information belong to no sum, so they have to be asked
 * for by their kind.
 *
 * @param {{ kind?: 'memo'|'fee', only?: number }} narrowed  one kind, or one account
 */
function readCells(store, from, to, { accounts, stated, word }, { kind: wanted = null, only = null } = {}) {
  const statement = store.prepare(`
    SELECT day, account_id, source_id, unit, kind, class, COUNT(*), ${sumSql('amount')}
    FROM entries INDEXED BY entries_by_day
    WHERE day BETWEEN ? AND ? AND ${wanted ? 'kind = ?' : "kind <> 'memo'"} ${only === null ? '' : 'AND account_id = ?'}
    GROUP BY day, account_id, source_id, unit, kind, class`);
  statement.setReturnArrays(true);
  return statement.all(...[from, to, wanted, only].filter((x) => x !== null)).map(([day, id, source, unit, kind, cls, lines, whole, part]) => {
    const account = accounts.get(id);
    return {
      day: word(day),
      account: id,
      provider: account.provider,
      source,
      project: null,
      environment: stated.get(source) ?? account.environment ?? null,
      unit: word(unit),
      kind: word(kind),
      class: word(cls),
      lines,
      amount: fromParts(whole, part),
      covered: 0n,
      expected: false,
    };
  });
}

/** Fees one by one, summed only where a source was charged for the same thing twice on a day. */
function readFees(store, from, to, { accounts, word }) {
  const statement = store.prepare(`
    SELECT day, account_id, source_id, unit, item, ${sumSql('amount')}
    FROM entries INDEXED BY entries_by_day WHERE day BETWEEN ? AND ? AND kind = 'fee'
    GROUP BY day, account_id, source_id, unit, item`);
  statement.setReturnArrays(true);
  return statement.all(from, to).map(([day, account, source, unit, item, whole, part]) => (
    { account, provider: accounts.get(account).provider, source, unit: word(unit), day: word(day), item, amount: fromParts(whole, part) }));
}

/** A function that gives each cell to its project, splitting it exactly when several share a source. */
function assigner({ own, inherited }) {
  const fixed = new Map(); // sources whose assignment does not change over time
  const sharesFor = (cell) => {
    const known = fixed.get(cell.source);
    if (known) return known;
    const a = own.get(cell.source) ?? [];
    const b = inherited.get(cell.account) ?? [];
    const shares = sharesOn(cell.day, a, b);
    if (![...a, ...b].some((x) => x.from || x.until)) fixed.set(cell.source, shares);
    return shares;
  };
  return (cells) => {
    const out = [];
    for (const cell of cells) {
      const shares = sharesFor(cell);
      if (shares.length === 1) {
        cell.project = shares[0].project;
        if (shares[0].environment) cell.environment = shares[0].environment;
        cell.basis = shares[0].origin;
        out.push(cell);
        continue;
      }
      const among = shares.map((s) => s.share);
      const parts = split(cell.amount, among);
      shares.forEach((s, nth) => {
        // A charge and its correction come to nothing, and are two lines of every project that shares them.
        if (parts[nth] !== 0n || cell.lines > 1) out.push({ ...cell, project: s.project, environment: s.environment ?? cell.environment, amount: parts[nth], basis: s.origin, shared: s.share, among, nth });
      });
    }
    return out;
  };
}

/**
 * What the ledger says right now, with every charge given to its project. The books of one moment
 * are all made from it. Charges are read a month at a time, when somebody first asks for a day in
 * it, and what is known about the days in the same way.
 *
 * Nobody may change a charge in here. A book that has to, because a credit pays for a part of it
 * or it is converted, works on a copy of that charge.
 *
 * @param {import('./db.mjs').Store} store
 * @param {{ own: Map, inherited: Map }} [instead]  used instead of the saved assignments, for previews
 * @param {{ keep?: number }} [options]  how many charges stay in memory
 */
export function openLedger(store, instead = null, { keep = KEPT } = {}) {
  const accounts = new Map(loadAccounts(store).map((a) => [a.id, { ...a, records: new Map() }]));
  const projects = loadProjects(store);
  const credits = loadCredits(store);
  const assignments = instead ?? loadAssignments(store, projects);
  const give = assigner(assignments);
  const sources = new Map(); // account → its sources
  const stated = new Map(); // some providers say themselves which environment a source is
  for (const { id, account, environment } of store.all("SELECT id, account_id AS account, json_extract(detail, '$.environment') AS environment FROM sources")) {
    at(sources, account, () => []).push(id);
    if (environment) stated.set(id, environment);
  }
  const { first, last } = store.get('SELECT (SELECT MIN(day) FROM entries) AS first, (SELECT MAX(day) FROM entries) AS last');
  /** Everything a credit's scope says about the charges it pays for. */
  const placeOf = ({ scope, target }) => {
    if (scope === 'project' || scope === 'provider') return { [scope]: target };
    const account = scope === 'account' ? target : [...sources].find(([, ids]) => ids.includes(target))?.[0];
    return { provider: accounts.get(account)?.provider, account, ...(scope === 'source' ? { source: target } : {}) };
  };
  const word = vocabulary();
  const read = (from, to, narrowed) => readCells(store, from, to, { accounts, stated, word }, narrowed);
  const moments = new Map(); // the same few come back for every day of a sync
  const moment = (text) => at(moments, text, () => Date.parse(text));

  const months = new Map(); // the one used last at the end
  let kept = 0;
  function month(start) {
    let cells = months.get(start);
    if (cells) months.delete(start);
    else {
      cells = give(read(start, monthEnd(start)));
      kept += cells.length;
    }
    months.set(start, cells);
    for (const [old, { length }] of months) {
      if (kept <= keep || old === start) break;
      months.delete(old);
      kept -= length;
    }
    return cells;
  }

  let known = '9999-12-31'; // from which day on `records` says what is known
  const lately = new Map();
  const rates = new Map();
  const converted = new Map();

  const ledger = {
    /** the day of the first charge there is, or null */
    first,
    accounts,
    projects,
    credits,
    /** The same with where each one pays. A project that was merged is where it went. */
    settled: credits.map((c) => (c.scope === 'project' ? { ...c, target: projects.get(c.target)?.target ?? c.target } : c)).map((c) => ({ ...c, place: placeOf(c) })),
    expenses: loadExpenses(store),
    assignments,

    /** Whether something an account charges between two days could be what a filter asks for. */
    couldFit(a, { account, provider, source, project, environment }, from, to) {
      if ((account && !account.includes(a.id)) || (provider && !provider.includes(a.provider))) return false;
      const inherited = assignments.inherited.get(a.id) ?? [];
      const unseen = undefined; // a key that was made on a day that could not be read
      return [...(sources.get(a.id) ?? []), unseen].some((id) => {
        if (source && !source.includes(id)) return false;
        if (!project && !environment) return true;
        const mine = assignments.own.get(id) ?? [];
        const turns = [...mine, ...inherited].flatMap((x) => [x.from, x.until]).filter((day) => day > from && day <= to);
        return [from, ...turns].some((day) => sharesOn(day, mine, inherited).some((s) => (
          (!project || project.includes(s.project)) && (!environment || environment.includes(s.environment ?? stated.get(id) ?? a.environment)))));
      });
    },

    /** Charges in a range, the oldest first. */
    charges(from, to) {
      const out = [];
      if (first === null) return out;
      const [a, b] = [maxDay(from, first), minDay(to, last)];
      for (let start = monthStart(a); start <= b; start = addMonths(start, 1)) {
        for (const cell of month(start)) if (cell.day >= a && cell.day <= b) out.push(cell);
      }
      return out;
    },

    /** Lines in a range that are only for information and in no sum. */
    notes: (from, to) => give(read(from, to, { kind: 'memo' })),

    /**
     * Charges of the last weeks, which say how much a day costs, and the same per source with the
     * fees of the weeks before. Of an account in use that nobody could read for longer, it is the
     * weeks before that. `since` is the first day any of it is about.
     */
    lately: (today) => at(lately, today, () => {
      const start = paceStart(today);
      const cells = ledger.charges(start, today);
      let since = feesStart(today);
      for (const a of accounts.values()) {
        const from = paceStart(today, a);
        if (from >= start) continue;
        cells.unshift(...give(read(from, addDays(start, -1), { only: a.id })));
        since = minDay(since, feesStart(today, a));
      }
      return { cells, leaves: leavesOf(cells, readFees(store, since, today, { accounts, word })), since };
    }),

    /** Gives charges that are still to come to the projects their sources belong to on those days. */
    give: (cells) => give(cells.map((c) => ({ ...c, environment: stated.get(c.source) ?? accounts.get(c.account).environment ?? null }))),

    /** See to it that `records` of every account says what is known about each day from this one on. */
    know(from) {
      if (from >= known) return;
      for (const row of store.all('SELECT account_id, day, state, reason, known_ms, checked_at FROM coverage WHERE day >= ? AND day < ?', from, known)) {
        accounts.get(row.account_id).records.set(word(row.day), { state: word(row.state), reason: row.reason && word(row.reason), knownMs: row.known_ms, checkedAt: word(row.checked_at), checked: moment(row.checked_at) });
      }
      known = from;
    },

    rates: (source) => at(rates, source, () => loadRates(store, source)),
    /** Charges as they were converted before, for a currency and a kind of rates. */
    converted: (currency, source) => at(converted, `${currency} ${source}`, () => new Map()),
  };
  return ledger;
}

/** Fixed costs in a range, in one of the two views (see engine/schedule.mjs). */
export function expenseCells(expenses, from, to, { view, today, projects }) {
  const out = [];
  for (const e of expenses) {
    const list = view === 'spread' ? spreadOut(e, from, to) : charged(e, from, to);
    const given = e.shares.reduce((sum, s) => sum + s.share, 0);
    const shares = e.shares.map((s) => ({ project: projects.get(s.project)?.target ?? null, share: s.share }));
    if (given < WHOLE) shares.push({ project: null, share: WHOLE - given });
    for (const { day, amount } of list) {
      const parts = split(amount, shares.map((s) => s.share));
      shares.forEach((s, i) => {
        if (parts[i] === 0n) return;
        out.push({
          day,
          account: null,
          provider: null,
          source: null,
          expense: e.id,
          category: e.category,
          project: s.project,
          environment: e.environment ?? null,
          unit: e.unit,
          kind: 'fixed',
          class: 'manual',
          lines: 1,
          amount: parts[i],
          covered: 0n,
          expected: day > today,
          ...(shares.length > 1 ? { shared: s.share } : {}),
        });
      });
    }
  }
  return out;
}

export function loadRates(store, source) {
  return rateTable(store.all('SELECT base, quote, day, rate FROM fx_rates WHERE source = ?', source), source === 'manual' ? { maxAgeDays: Infinity } : {});
}

/**
 * Work out a range.
 *
 * What it gives is read by everyone who asks the same question: do not change it.
 *
 * @param {import('./db.mjs').Store} store
 * @param {object} query
 * @param {string} query.from
 * @param {string} query.to            may be in the future: forecasts fill the rest
 * @param {Date} query.now
 * @param {'recent'|'month'} [query.method]     how the pace is taken
 * @param {'charged'|'spread'} [query.expenses] how fixed costs are counted
 * @param {string|null} [query.currency]        reporting currency, or null to keep originals
 * @param {string} [query.rates]                which exchange rates to use
 * @param {{ own: Map, inherited: Map }} [query.assignments]  used instead of the saved ones, for previews
 * @param {ReturnType<typeof openLedger>} [ledger]  what the ledger says, when it was opened before
 */
export function openBook(store, { from, to, now, method = 'recent', expenses: view = 'charged', currency = null, rates = 'ecb', assignments: instead }, ledger = openLedger(store, instead)) {
  const today = todayOf(now);
  const { accounts, projects, credits, settled, expenses, assignments } = ledger;

  // The days that matter: the range, and as far around it as a credit runs that pays in it.
  const start = historyStart(settled, from, ledger.first ?? from);
  const latest = maxDay(to, today);
  const end = minDay(latest, settled.flatMap((c) => windowsOf(c, from, to)).reduce((day, w) => maxDay(day, w.end), to));
  const paying = settled.filter((c) => windowsOf(c, start, end).length);
  const { cells: lately, leaves, since } = ledger.lately(today);
  ledger.know(minDay(start, since));
  const recorded = ledger.charges(start, end);

  // The charges belong to every book. The ones a credit may pay for get a copy to write that on.
  const isPaid = (cell) => !cell.expected && paying.some((c) => inScope(c, cell));
  const billed = paying.length ? recorded.map((c) => (isPaid(c) ? { ...c } : c)) : recorded;
  const paid = applyCredits(billed, settled, { from, to });

  // The rest of the period. What credits paid so far stays paid, and what is left of them pays for
  // what comes, so every day of a chart and the figure above it say the same.
  const { cells: coming, basis } = expectedCharges(lately, { accounts, today, from, to, method, leaves });
  const expected = ledger.give(coming);
  const creditForecast = expected.length ? applyCredits(expected, settled, { from, to, after: paid }) : paid;

  const fixed = expenseCells(expenses, from, to, { view, today, projects });
  const lastDay = minDay(to, today);

  let actual = [...billed.filter((c) => c.day >= from && c.day <= lastDay), ...fixed.filter((c) => !c.expected)];
  let ahead = [...expected, ...fixed.filter((c) => c.expected)];
  let [unconverted, unconvertedAhead] = [[], []];
  if (currency) {
    const table = ledger.rates(rates);
    const keeps = (cell) => cell.kind !== 'fixed' && !cell.expected && !isPaid(cell);
    ({ cells: actual, left: unconverted } = convertCells(actual, currency, table, today, { known: ledger.converted(currency, rates), keeps }));
    ({ cells: ahead, left: unconvertedAhead } = convertCells(ahead, currency, table, today));
  }

  return {
    from,
    to,
    today,
    now,
    method,
    view,
    currency,
    accounts,
    projects,
    credits,
    expenses,
    assignments,
    /** charges recorded in the range */
    cells: actual,
    /** the same plus what is still to be expected; the same list when nothing is */
    forecast: ahead.length ? [...actual, ...ahead] : actual,
    /** charges in the reporting currency's report that had no rate */
    unconverted,
    /** what is still to be expected and has no rate, so that no forecast has it */
    unconvertedAhead,
    /** lines in the range that are only for information; they are in none of the lists above */
    notes: () => ledger.notes(from, to),
    /** recorded charges as far back as credits need them, in original units and without credits */
    recorded,
    /**
     * The accounts a filter is about. Whoever asks where charges come from or belong to means
     * every account that could have some there: one that cannot be read shows no charge, and
     * what is known without it is incomplete. Asked for anything else, it is the ones with a
     * charge that fits since the range began, or in the last five weeks anything is known about.
     * An amount that is converted is in the currency of the report, whichever it was charged in.
     */
    accountsFor(filter) {
      const { account, provider, source, project, environment, ...others } = filter;
      const asked = [...accounts.values()];
      if (!Object.keys(others).length) return new Set(asked.filter((a) => ledger.couldFit(a, filter, from, maxDay(from, lastDay))).map((a) => a.id));
      const named = asked.filter((a) => account?.includes(a.id) || (!project && provider?.includes(a.provider)));
      const { unit, ...rest } = filter;
      const inUnit = (c) => !unit || unit.includes(c.unit) || (currency && isMoney(c.unit) && unit.includes(currency));
      const start = minDay(from, paceStart(today));
      const charges = [...lately.filter((c) => c.day < start), ...ledger.charges(start, latest)];
      return new Set([...named.map((a) => a.id), ...charges.filter(matcher(rest)).filter(inUnit).map((c) => c.account)]);
    },
    /** recorded charges of the last weeks, whatever the range is, and the same per source (see `lately` of the ledger) */
    lately,
    leaves,
    /** what credits paid so far in the periods that touch the range, and with what is still to come */
    creditUse: paid.filter((use) => use.start <= lastDay),
    creditForecast,
    basis: new Map(basis.map((b) => [b.account, b])),
  };
}

/**
 * Keeps the ledger and recent books until something is written, so switching filters costs
 * nothing. `most` is how many charges the books may hold together before the oldest have to go.
 */
export function bookShelf(store, { size = 12, most = 4 * KEPT } = {}) {
  const shelf = new Map();
  let revision = null;
  let ledger = null;
  const weight = (book) => book.cells.length + book.forecast.length;
  return (query) => {
    // A preview is about other assignments, and a change that is not saved yet may still be undone.
    if (query.assignments || store.writing) return openBook(store, query);
    const current = store.revision;
    if (current !== revision) {
      shelf.clear();
      ledger = null;
      revision = current;
    }
    // Within a minute "now" only moves the open end of today.
    const minute = Math.floor(query.now.getTime() / 60_000);
    const key = JSON.stringify([query.from, query.to, minute, query.method, query.expenses, query.currency, query.rates]);
    let book = shelf.get(key);
    if (book) shelf.delete(key);
    else book = openBook(store, query, (ledger ??= openLedger(store)));
    shelf.set(key, book);
    // A question compares two books, so the last two always stay.
    let held = [...shelf.values()].reduce((sum, b) => sum + weight(b), 0);
    for (const [old, b] of shelf) {
      if (shelf.size <= 2 || (shelf.size <= size && held <= most)) break;
      shelf.delete(old);
      held -= weight(b);
    }
    return book;
  };
}
