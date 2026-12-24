// Charges from a file: the export of a service CostWire has no connection for, or the months
// before an account was connected.
//
// A file is kept line by line, next to the ledger, and the ledger is made from those lines (see
// countFiles in store/ledger.mjs). So a file can be taken out again without a trace, a newer one
// takes the place of an older one, and a day the provider has answered for itself is never
// counted twice.
//
// Nothing is guessed in silence. What a file leaves open is asked before anything is saved, and
// every line that could not be read is listed with the reason.

import { createHash } from '../../node/crypto.js';
import { toDecimal } from '../engine/money.mjs';
import { countDays, dayOf, eachDay, maxDay, minDay, monthEnd, monthStart } from '../engine/days.mjs';
import { currencyCode } from '../engine/units.mjs';
import { OWN, providerName, PROVIDERS, RETIRED } from '../providers/index.mjs';
import { countFiles, knownWithoutFiles, placeholderSource, sourceIds } from '../store/ledger.mjs';
import { createAccount, findAccount, fromFiles, hasFiles } from './accounts.mjs';
import { currencyOfName, guessColumns, guessDayFirst, guessDecimal, kindOfColumn, readAmount, readDay, readTable } from './columns.mjs';
import { notFound, UserError } from './errors.mjs';
import { cleanText, maybeDay, maybeEnvironment, needCurrency, oneOf } from './input.mjs';

const MOST_LINES = 200_000;
const ROLES = ['day', 'amount', 'item', 'source', 'currency'];

// ---- Whose charges they are ------------------------------------------------------------------

const same = (text) => String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** A typed name → the provider it means. 'open ai' is OpenAI; what nobody knows gets its own id. */
export function providerOf(name) {
  const known = [...PROVIDERS.values(), ...RETIRED.values()].find((p) => same(p.name) === same(name) || p.id === same(name));
  return known?.id ?? `${OWN}${name}`;
}

/**
 * The account a file belongs to. A name that is new makes a new one; a name that is connected
 * already is asked about, because the same charges could be in both.
 */
function owner(app, { account, service }, like) {
  if (account) {
    const found = findAccount(app, account);
    return { account: found, provider: found.provider, name: found.name, twins: [] };
  }
  const name = cleanText(service, 80);
  const accounts = app.store.all('SELECT * FROM accounts ORDER BY id');
  if (!name) {
    // An empty name is somebody saying "not that one".
    const usual = like && typeof service !== 'string' && accounts.find((a) => a.id === like.account_id && a.status !== 'archived');
    return usual ? { account: usual, provider: usual.provider, name: usual.name, twins: [] } : { account: null, provider: null, name: null, twins: [] };
  }
  const provider = providerOf(name);
  const mine = accounts.filter((a) => a.provider === provider || same(providerName(a.provider)) === same(name) || same(a.name) === same(name));
  const own = mine.filter((a) => fromFiles(app.store, a));
  const exact = own.find((a) => same(a.name) === same(name)) ?? (own.length === 1 ? own[0] : null);
  if (exact) return { account: exact, provider: exact.provider, name: exact.name, twins: [] };
  return { account: null, provider, name: provider.startsWith(OWN) ? name : providerName(provider), twins: mine.filter((a) => a.status !== 'archived') };
}

// ---- What a line is --------------------------------------------------------------------------

const CREDIT = /\b(credits?|grants?|promo(tion(al)?)?|coupon|voucher|free tier|gutschrift|guthaben)\b/i;
const DISCOUNT = /\b(discount|rebate|rabatt|savings?)\b/i;
const TAX = /\b(tax|vat|gst|hst|mwst|ust|iva|tva|btw|umsatzsteuer)\b/i;
const BUYS = /\b(credits? (purchased?|top[- ]?up)|(purchase|purchased|bought|buy) (of )?credits?|top[- ]?up|deposit|prepay(ment)?|prepaid credits?|auto[- ]?(recharge|reload)|add(ed)? funds)\b/i;
const PAYMENT = /\b(payment|paid|zahlung|paiement|pago)\b/i;
const TYPE = /^(type|category|kind|typ|art|tipo)$|\b(charge|cost|line item|transaction|record) (type|category|class)\b/;

/** 'buys' is money put in: when the same file also lists what it was used for, it would count twice. */
function kindOf(words, amount) {
  if (amount < 0n) return PAYMENT.test(words) ? 'paid' : TAX.test(words) ? 'tax' : DISCOUNT.test(words) ? 'discount' : CREDIT.test(words) ? 'credit' : 'refund';
  return BUYS.test(words) ? 'buys' : TAX.test(words) ? 'tax' : 'usage';
}

// ---- Reading a file --------------------------------------------------------------------------

/** The columns someone chose, over those that were found. A column has one job. */
function columnsOf(input, found, count) {
  const use = { ...found };
  for (const role of ROLES) {
    const at = input?.[role];
    if (at === undefined) continue;
    if (at !== null && !(Number.isInteger(at) && at >= 0 && at < count)) throw new UserError('Choose a column of this file.', { field: role });
    for (const other of ROLES) if (at !== null && use[other] === at && input[other] === undefined) use[other] = null;
    use[role] = at;
  }
  return use;
}

/**
 * Everything there is to know about a file before it is used.
 *
 * @param {object} input
 * @param {string} input.text
 * @param {string} [input.file]        its name
 * @param {string} [input.account]     uid of the account it belongs to
 * @param {string} [input.service]     or the name of a service
 * @param {{ day?: number|null, amount?: number|null, item?: number|null, source?: number|null, currency?: number|null }} [input.columns]
 * @param {boolean} [input.dayFirst]   whether 03/04 is April 3
 * @param {'.'|','} [input.decimal]    what stands before the cents
 * @param {string} [input.currency]    where the file does not say one
 * @param {'count'|'leave'} [input.purchases]  lines that buy credit
 * @param {string} [input.from]        the days the file is about; from its first to its last line
 * @param {string} [input.to]
 * @param {'replace'|'add'} [input.mode]  what happens to files that are about the same days
 */
function read(app, input) {
  const { store } = app;
  const today = dayOf(app.now());
  const text = String(input.text ?? '');
  const { lines, columns, named } = readTable(text);
  if (lines.length > MOST_LINES) throw new UserError(`This file has ${lines.length.toLocaleString('en-US')} lines. CostWire takes up to ${MOST_LINES.toLocaleString('en-US')} at once, so split it by month.`, { field: 'text' });

  // A file with the same columns was understood before: read it the same way.
  const header = named ? columns.map((c) => c.name).join('\n') : null;
  const given = input.account ? findAccount(app, input.account).id : null;
  const like = header && store.get(
    "SELECT id, file, at, account_id, detail FROM imports WHERE kind = 'charges' AND json_extract(detail, '$.header') = ? AND (? IS NULL OR account_id = ?) ORDER BY undone_at IS NOT NULL, id DESC LIMIT 1", header, given, given);
  const before = like ? JSON.parse(like.detail) : null;
  const target = owner(app, input, like);

  const use = columnsOf(input.columns, before?.columns ?? guessColumns(columns), columns.length);
  const cells = (role) => (use[role] === null ? [] : lines.map((row) => row[use[role]] ?? '').filter(Boolean));
  // What the file itself says about its dates and amounts, or null: then a file like it, or its owner, has to.
  const says = { dayFirst: guessDayFirst(cells('day')), decimal: guessDecimal(cells('amount')) };
  const dayFirst = input.dayFirst ?? says.dayFirst ?? before?.dayFirst ?? null;
  const decimal = input.decimal ? oneOf(['.', ','], input.decimal, 'decimal', 'Cents are written after a point or a comma.') : says.decimal ?? before?.decimal ?? null;
  const chosen = input.currency ? needCurrency(input.currency) : null;
  const inName = use.amount === null ? null : currencyOfName(columns[use.amount].name);
  const typeAt = columns.find((c) => TYPE.test(c.words) && c.index !== use.source)?.index ?? null;

  const good = [];
  const rejected = [];
  const skipped = { empty: 0, zero: 0 };
  const from = { column: false, amounts: false, name: false };
  let noCurrency = false;
  for (const row of lines) {
    const dayText = use.day === null ? '' : row[use.day] ?? '';
    const amountText = use.amount === null ? '' : row[use.amount] ?? '';
    if (!dayText && !amountText) {
      skipped.empty++;
      continue;
    }
    const refuse = (why) => rejected.push({ line: row.line, why });
    const day = readDay(dayText, { dayFirst: dayFirst ?? false });
    const amount = readAmount(amountText, decimal ?? '.');
    if (!day) refuse(!dayText ? `No date. ${amount ? 'It may be a total.' : ''}`.trim() : `“${cleanText(dayText, 40)}” is not a date.`);
    else if (!amount) refuse(!amountText ? 'No amount.' : `“${cleanText(amountText, 40)}” is not an amount.`);
    else if (day > today) refuse(`${day} is still to come.`);
    else if (amount.amount === 0n) skipped.zero++;
    else {
      const cell = use.currency === null ? '' : row[use.currency] ?? '';
      const stated = cell ? currencyCode(cell) : null;
      if (cell && !stated) {
        refuse(`“${cleanText(cell, 20)}” is not a currency.`);
        continue;
      }
      const unit = stated ?? chosen ?? amount.unit ?? inName ?? before?.currency ?? null;
      if (stated) from.column = true;
      else if (!chosen && amount.unit) from.amounts = true;
      else if (!chosen && inName) from.name = true;
      if (!unit) noCurrency = true;
      const item = cleanText(use.item === null ? '' : row[use.item], 200);
      good.push({
        line: row.line, day, unit, amount: amount.amount, raw: amount.exact ? null : amount.plain, item: item || 'Charge', source: cleanText(use.source === null ? '' : row[use.source], 200),
        kind: kindOf(`${item} ${typeAt === null ? '' : row[typeAt] ?? ''}`, amount.amount),
      });
    }
  }

  // Money put in and money used up are the same money. Where a file has both, only its use counts.
  const buying = good.filter((l) => l.kind === 'buys').length;
  const purchases = input.purchases ? oneOf(['count', 'leave'], input.purchases, 'purchases') : good.some((l) => l.kind === 'usage') ? 'leave' : 'count';
  for (const l of good) {
    if (l.kind === 'paid') l.kind = 'memo';
    if (l.kind === 'buys') l.kind = purchases === 'count' ? 'purchase' : 'memo';
  }

  const sha256 = createHash('sha256').update(text).digest('hex');
  const files = target.account ? store.all("SELECT id, file, at, sha256, from_day, to_day, detail FROM imports WHERE account_id = ? AND kind = 'charges' AND undone_at IS NULL ORDER BY id DESC", target.account.id) : [];
  const again = files.find((f) => f.sha256 === sha256) ?? null;

  const first = good.reduce((day, l) => minDay(day, l.day), null);
  const last = good.reduce((day, l) => maxDay(day, l.day), null);
  // The same file is about the same days as last time, which can be more than its lines say.
  const start = maybeDay(input.from, 'from', 'The first day') ?? (first && again ? minDay(first, again.from_day) : first);
  const end = maybeDay(input.to, 'to', 'The last day') ?? (last && again ? maxDay(last, again.to_day) : last);
  if (start && start > end) throw new UserError('The first day is after the last day.', { field: 'from' });
  if (end && end > today) throw new UserError('The last day is still to come.', { field: 'to' });
  if (start && countDays(start, end) > 3660) throw new UserError('Choose ten years or less.', { field: 'from' });

  const known = target.account && start ? knownWithoutFiles(store, target.account.id, start, end) : { stated: new Set(), measured: new Set() };
  // What a balance shows on the day a file is read goes on after it (see countFiles).
  const taken = (day) => !known.stated.has(day) && !(known.measured.has(day) && day >= today);
  const inside = good.filter((l) => l.day >= start && l.day <= end);
  const counted = inside.filter((l) => taken(l.day));
  // The same file once more is only worth something when it is understood differently.
  const currency = chosen ?? before?.currency ?? null;
  const settings = { columns: use, dayFirst, decimal, currency, purchases };
  const was = again && JSON.parse(again.detail);
  const same = again !== null && again.from_day === start && again.to_day === end && Object.keys(settings).every((k) => JSON.stringify(was[k]) === JSON.stringify(settings[k]));

  return {
    text, lines, columns, named, header, use, says, dayFirst, decimal, chosen, before, like, target, good, rejected, skipped, buying, purchases, first, last, start, end, known, taken, inside, counted, sha256, files, settings, again, same, today, currency,
    kind: use.source === null ? 'none' : kindOfColumn(columns[use.source].name),
    currencyFrom: from.column ? 'column' : chosen ? 'given' : from.amounts ? 'amounts' : from.name ? 'name' : noCurrency || !good.length ? null : 'before',
    ask: [
      ...(use.day === null ? ['day'] : []), ...(use.amount === null ? ['amount'] : []), ...(dayFirst === null ? ['dayFirst'] : []), ...(decimal === null ? ['decimal'] : []),
      ...(noCurrency ? ['currency'] : []), ...(target.name ? [] : ['service']),
    ],
  };
}

/** Sums per unit, largest first. */
function sums(lines) {
  const by = Map.groupBy(lines, (l) => l.unit);
  return [...by].map(([unit, list]) => ({ unit, amount: list.reduce((sum, l) => sum + l.amount, 0n), lines: list.length })).sort((a, b) => b.lines - a.lines);
}

const ASKS = {
  day: 'Choose the column with the date.',
  amount: 'Choose the column with the amount.',
  dayFirst: 'Say whether the day or the month comes first in these dates.',
  decimal: 'Say whether a point or a comma stands before the cents.',
  currency: 'Say which currency these amounts are in.',
  service: 'Say which service this file is from.',
};

/** Why a file would change nothing, or null. */
function nothingIn(r) {
  if (r.counted.some((l) => l.kind !== 'memo')) return null;
  if (r.counted.length) return 'This file only lists what was paid. CostWire needs the charges that were paid for.';
  if (!r.good.length) return r.skipped.zero && !r.rejected.length ? 'Every amount in this file is zero.' : 'No line of this file could be read with these columns.';
  if (!r.inside.length) return 'No line of this file is about these days.';
  return `${providerName(r.target.provider)} has already said what was spent on these days, so nothing in this file would count.`;
}

/** What a file says and what would happen with it. Nothing is saved. */
export function planImport(app, input) {
  const r = read(app, input);
  const day = r.says.dayFirst === null ? r.lines.map((row) => row[r.use.day]).find((t) => readDay(t) && readDay(t) !== readDay(t, { dayFirst: true })) : null;
  const amount = r.says.decimal === null ? r.lines.map((row) => row[r.use.amount]).find((t) => { const [a, b] = [readAmount(t, '.'), readAmount(t, ',')]; return a && b && a.amount !== b.amount; }) : null;
  const names = [...new Set(r.counted.map((l) => l.source).filter(Boolean))];
  const whole = r.first && { from: monthStart(r.first), to: minDay(monthEnd(r.last), r.today) };
  const statedDays = r.start ? eachDay(r.start, r.end).filter((d) => !r.taken(d)) : [];
  const memo = r.inside.filter((l) => l.kind === 'memo');
  const charges = r.counted.filter((l) => l.kind !== 'memo');
  const show = ({ line, day: on, item, source, kind, unit, amount: sum }) => ({ line, day: on, item, source, kind, unit, amount: sum });
  return {
    file: cleanText(input.file, 200), lines: r.lines.length, columns: r.columns.map(({ index, name, sample }) => ({ index, name, sample })), named: r.named,
    use: r.use, settings: { dayFirst: r.dayFirst, decimal: r.decimal, currency: r.currency, currencyFrom: r.currencyFrom, purchases: r.purchases }, ask: r.ask,
    // One example of what the file leaves open, read both ways.
    dates: day ? { text: day, monthFirst: readDay(day), dayFirst: readDay(day, { dayFirst: true }) } : null,
    amounts: amount ? { text: amount, point: readAmount(amount, '.').amount, comma: readAmount(amount, ',').amount } : null,
    account: r.target.account ? { key: r.target.account.uid, name: r.target.account.name, provider: r.target.provider, status: r.target.account.status } : null,
    service: r.target.account ? null : r.target.name, provider: r.target.provider, canConnect: !r.target.account && PROVIDERS.has(r.target.provider),
    twins: r.target.twins.map((a) => ({ key: a.uid, name: a.name, provider: a.provider })),
    first: r.first, last: r.last, from: r.start, to: r.end, whole: whole && (whole.from < r.start || whole.to > r.end) ? whole : null,
    read: sums(r.good.filter((l) => l.kind !== 'memo')), totals: sums(charges), count: charges.length,
    left: { empty: r.skipped.empty, zero: r.skipped.zero, outside: r.good.length - r.inside.length, stated: r.inside.length - r.counted.length }, statedDays: statedDays.length,
    memo: { lines: memo.length, buying: r.buying, totals: sums(memo) },
    rejected: r.rejected.slice(0, 50), rejectedCount: r.rejected.length,
    sample: charges.slice(0, 8).map(show), sources: { kind: r.kind, names: names.slice(0, 40), count: names.length },
    earlier: r.start ? r.files.filter((f) => f.id !== r.again?.id && f.from_day <= r.end && f.to_day >= r.start).map((f) => ({ id: f.id, file: f.file, at: f.at, from: f.from_day, to: f.to_day })) : [],
    already: r.again ? { id: r.again.id, file: r.again.file, at: r.again.at, same: r.same } : null, like: r.like ? { file: r.like.file, at: r.like.at } : null,
    problem: r.use.day === null || r.use.amount === null ? null : nothingIn(r),
  };
}

// ---- Using a file ----------------------------------------------------------------------------

/** Lines that say the same thing about the same day are one charge. */
function sumUp(lines) {
  const out = new Map();
  for (const l of lines) {
    const key = [l.day, l.source, l.item, l.unit, l.kind].join('\n');
    const known = out.get(key);
    if (!known) out.set(key, { ...l, lines: 1 });
    else Object.assign(known, { amount: known.amount + l.amount, lines: known.lines + 1, raw: null });
  }
  return [...out.values()];
}

/**
 * Count the charges of a file.
 *
 * @param {object} input  see read(), plus `environment` for a new service and `apart: true` to
 *   keep it separate from an account with the same name
 * @returns {Promise<{ id: number, account: string, created: boolean, lines: number, from: string, to: string }>}
 */
export async function importCharges(app, input) {
  const { store } = app;
  const mode = input.mode ? oneOf(['replace', 'add'], input.mode, 'mode') : 'replace';
  const environment = maybeEnvironment(input.environment);
  const understand = () => {
    const r = read(app, input);
    if (r.ask.length) throw new UserError(ASKS[r.ask[0]], { field: r.ask[0], code: 'open' });
    const problem = nothingIn(r);
    if (problem) throw new UserError(problem, { field: 'text' });
    const { twins } = r.target;
    if (twins.length && input.apart !== true) {
      throw new UserError(`“${twins[0].name}” is here already. If this file is about the same account, add it there: then no day is counted twice.`, {
        code: 'twin', status: 409, field: 'service', ask: { kind: 'twin', accounts: twins.map((a) => ({ key: a.uid, name: a.name, provider: a.provider })) },
      });
    }
    if (r.same || (r.again && mode === 'add')) throw new UserError('This file is counted already.', { code: 'already', field: 'text' });
    return { r, lines: sumUp(r.inside) };
  };
  const { revision } = store;
  let known = understand();
  const now = app.now();
  const at = now.toISOString();

  const done = store.write(() => {
    // Another CostWire may have changed something since, such as counted this very file.
    if (store.revision !== revision) known = understand();
    const { r, lines } = known;
    const { target, again, settings } = r;
    const account = target.account?.id ?? createAccount(app, { provider: target.provider, name: target.name, environment, status: 'file' });
    // The same file, understood differently: the first try goes.
    if (again) store.update('imports', again.id, { undone_at: at });
    const id = store.insert('imports', {
      at, kind: 'charges', file: cleanText(input.file, 200), sha256: r.sha256, account_id: account, accepted: r.inside.length, rejected: r.rejected.length, from_day: r.start, to_day: r.end, mode,
      detail: JSON.stringify({
        header: r.header, ...settings, rejected: r.rejected.slice(0, 50), left: { zero: r.skipped.zero, outside: r.good.length - r.inside.length },
        totals: sums(r.inside.filter((l) => l.kind !== 'memo')).map((t) => ({ ...t, amount: toDecimal(t.amount) })),
      }),
    });
    const ids = new Map();
    const sourceOf = (name) => {
      if (!ids.has(name)) ids.set(name, name ? sourceNamed(store, account, name, r, now) : placeholderSource(store, account, now));
      return ids.get(name);
    };
    for (const l of lines) store.insert('import_lines', { import_id: id, source_id: sourceOf(l.source), line: l.line, lines: l.lines, day: l.day, item: l.item, unit: l.unit, amount: l.amount, kind: l.kind, raw: l.raw });
    countFiles(store, account, again ? minDay(r.start, again.from_day) : r.start, again ? maxDay(r.end, again.to_day) : r.end, now);
    settle(store, account, at);
    return { id, account: store.get('SELECT uid FROM accounts WHERE id = ?', account).uid };
  });
  await app.afterSync?.();
  const { r } = known;
  return { ...done, created: !r.target.account, lines: r.counted.filter((l) => l.kind !== 'memo').length, from: r.start, to: r.end };
}

/** What a column of names splits the bill by. The provider may know it already, by its name or by its id. */
function sourceNamed(store, account, name, { kind, use, columns }, now) {
  const known = store.get("SELECT id FROM sources WHERE account_id = ? AND kind <> 'none' AND (ref = ? OR name = ?) ORDER BY ref = ? DESC, id LIMIT 1", account, name, name, name);
  if (known) return known.id;
  return sourceIds(store, account, [{ kind, ref: name, name, environment: null, byName: !/\bid\b/.test(columns[use.source].words) }], now).get(`${kind}\n${name}`);
}

/** A service that is only known from files is there as long as one of them is. */
function settle(store, id, at) {
  const account = store.get('SELECT * FROM accounts WHERE id = ?', id);
  if (!fromFiles(store, account)) return;
  const status = hasFiles(store, id) ? 'file' : 'archived';
  if (status !== account.status) store.update('accounts', id, { status, updated_at: at });
}

/** Take a file out, or put it back. What it had replaced counts again. */
export async function turnImport(app, id, { back = false } = {}) {
  const { store } = app;
  const row = store.get("SELECT id, account_id, from_day, to_day, undone_at FROM imports WHERE id = ? AND kind = 'charges'", Number(id));
  if (!row) throw notFound('This file');
  if (Boolean(row.undone_at) === back) {
    const now = app.now();
    store.write(() => {
      store.update('imports', row.id, { undone_at: back ? null : now.toISOString() });
      countFiles(store, row.account_id, row.from_day, row.to_day, now);
      settle(store, row.account_id, now.toISOString());
    });
    await app.afterSync?.();
  }
  return listImports(app).find((f) => f.id === row.id);
}

/** The files that were read, newest first, with what became of each. */
export function listImports(app, { account = null } = {}) {
  const of = account ? findAccount(app, account).id : null;
  const rows = app.store.all(
    `SELECT i.id, i.file, i.at, i.account_id, i.accepted, i.rejected, i.from_day, i.to_day, i.mode, i.detail, i.undone_at, a.uid, a.name, a.provider
     FROM imports i JOIN accounts a ON a.id = i.account_id WHERE i.kind = 'charges' AND (? IS NULL OR i.account_id = ?) ORDER BY i.id DESC`, of, of);
  return rows.map((row) => {
    const d = JSON.parse(row.detail);
    const newer = rows.find((x) => x.account_id === row.account_id && x.id > row.id && !x.undone_at && x.mode === 'replace' && x.from_day <= row.from_day && x.to_day >= row.to_day);
    return {
      id: row.id, file: row.file, at: row.at, account: { key: row.uid, name: row.name, provider: row.provider }, from: row.from_day, to: row.to_day, mode: row.mode, lines: row.accepted,
      totals: d.totals, rejected: d.rejected, rejectedCount: row.rejected, left: d.left, undoneAt: row.undone_at, replacedBy: !row.undone_at && newer ? { id: newer.id, file: newer.file } : null,
    };
  });
}
