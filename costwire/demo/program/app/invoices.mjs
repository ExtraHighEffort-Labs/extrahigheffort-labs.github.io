// Reconciliation is an independent statement check. It never posts a correction to the ledger.
import { dayOf, diffDays } from '../engine/days.mjs';
import { isMoney } from '../engine/units.mjs';
import { sum } from '../engine/money.mjs';
import { parseCsv } from './csv.mjs';
import { csvObjects, decimal, putRecord, records } from './finance-records.mjs';
import { UserError } from './errors.mjs';
import { needCurrency, needDay, needText, oneOf } from './input.mjs';
import { ask } from './query.mjs';
import { coverage, eachLine } from './spend.mjs';

export const invoiceHeader = 'day,item,kind,amount,currency';
const kinds = ['usage', 'fee', 'fixed', 'purchase', 'adjustment', 'discount', 'refund', 'credit', 'tax'];
const fail = (message) => { throw new UserError(message); };
function signed(value) {
  if (typeof value !== 'string') fail('Invoice amounts must be signed decimal strings.');
  return value.startsWith('-') ? -decimal(value.slice(1)) : decimal(value);
}

function readLines(text, { from, to, currency }) {
  if (typeof text !== 'string' || text.length > 1_000_000) fail('Use a CSV or JSON file up to 1 MB.');
  let list;
  if (text.trimStart().startsWith('[')) {
    try { list = JSON.parse(text); } catch { fail('Check the JSON array of invoice lines.'); }
  } else list = csvObjects(parseCsv(text), invoiceHeader);
  if (!Array.isArray(list) || list.length < 1 || list.length > 5000) fail('Use 1 to 5,000 invoice lines.');
  return list.map((r, i) => {
    const day = needDay(r?.day, 'day');
    if (day < from || day > to) fail(`Line ${i + 1} falls outside the billing period.`);
    if (needCurrency(r.currency) !== currency) fail('Use one invoice currency. Compare a separate statement for each currency.');
    const item = needText(r.item, 'item', 'Item', 512);
    if (item !== r.item) fail('Use a plain item name up to 512 characters.');
    const kind = oneOf(kinds, r.kind, 'kind');
    const amount = signed(r.amount);
    if (['discount', 'credit', 'refund'].includes(kind) && amount > 0n) fail('Enter refunds, credits and discounts as negative amounts.');
    return { day, item, kind, amount };
  });
}

// Each ledger line can be split across many projects. Reassemble it by its ledger ID
// before matching, keeping independent identical lines distinct.
function ledger(q, currency) {
  const byId = new Map();
  eachLine(q, q.cells.filter((c) => c.unit === currency), (c, line, amount, covered) => {
    const id = line.id ?? `fixed/${c.expense}/${c.day}`;
    const row = byId.get(id) ?? { day: c.day, item: line.item, kind: c.kind, amount: 0n, basis: c.class,
      original: c.original?.unit ?? null, rateDay: c.original?.rateDay ?? null };
    row.amount += amount - covered;
    byId.set(id, row);
  });
  return [...byId.values()];
}
const identity = (r) => JSON.stringify([r.day, r.kind, r.item]);
const key = (r) => identity(r) + '/' + r.amount;
function index(list, by) {
  const map = new Map();
  for (const r of list) {
    const k = by(r);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(r);
  }
  return map;
}

function match(invoice, recorded) {
  const available = new Set(recorded);
  const exact = index(recorded, key);
  const used = new Map();
  for (const r of invoice) {
    const hit = exact.get(key(r))?.pop();
    if (hit) { used.set(r, hit); available.delete(hit); }
  }
  const loose = index(available, identity);
  const invoiceCounts = index(invoice, key);
  const recordedCounts = index(recorded, key);
  const output = (a, b, status) => {
    const { day, item, kind } = a ?? b;
    return { day, item, kind, status, invoice: a?.amount ?? null, recorded: b?.amount ?? null,
      basis: b?.basis ?? null, original: b?.original ?? null, rateDay: b?.rateDay ?? null };
  };
  const lines = invoice.map((r) => {
    const matched = used.get(r);
    if (matched) return output(r, matched, invoiceCounts.get(key(r)).length > 1 && recordedCounts.get(key(r)).length > 1 ? 'possible duplicate' : 'matched');
    const other = loose.get(identity(r))?.pop();
    if (other) {
      available.delete(other);
      return output(r, other, other.original ? 'exchange rate or amount' : 'amount differs');
    }
    return output(r, null, invoiceCounts.get(key(r)).length > 1 ? 'duplicate invoice' : 'missing in CostWire');
  });
  for (const r of available) lines.push(output(null, r, recordedCounts.get(key(r)).length > 1 ? 'duplicate record' : 'missing on invoice'));
  return lines;
}

export function compareInvoice(app, input) {
  const name = needText(input.name, 'name', 'Invoice reference');
  const from = needDay(input.from, 'from');
  const to = needDay(input.to, 'to');
  if (to < from || diffDays(from, to) > 365 || to > dayOf(app.now())) fail('Choose a billing period up to 366 days ending today or earlier.');
  const currency = needCurrency(input.currency);
  const account = needText(input.account, 'account', 'Account');
  if (account !== input.account) fail('Choose a single account.');
  const invoice = signed(input.total);
  const imported = readLines(input.text, { from, to, currency });
  const listed = sum(imported.map((r) => r.amount));
  const q = ask(app, { from, to, currency, account, expenses: 'charged' });
  const booked = ledger(q, currency);
  const lines = match(imported, booked);
  const problems = [];
  const missingRate = q.book.unconverted.some((c) => q.matches(c) && isMoney(c.unit));
  const gaps = coverage(q).length > 0 || booked.some((r) => r.basis === 'incomplete');
  if (missingRate) problems.push('Missing exchange rate. Add the rate and compare again.');
  if (gaps) problems.push('Account coverage is incomplete.');
  if (!booked.length) problems.push('No recorded charges in this currency.');
  if (booked.some((r) => r.basis === 'estimated')) problems.push('Estimated charges require independent confirmation.');
  if (invoice !== listed) problems.push('The invoice lines do not add up to the statement total.');
  if (lines.some((r) => r.status !== 'matched')) problems.push('Review the unmatched or repeated lines.');
  const known = sum(booked.map((r) => r.amount));
  const recorded = !booked.length || missingRate || gaps ? null : known;
  const difference = recorded === null ? null : invoice - recorded;
  const verified = !problems.length && difference === 0n;
  return { name, account, from, to, currency, invoice, listed, recorded, difference, problems, lines, day: dayOf(app.now()),
    status: verified ? 'verified' : 'unverified', verified: verified ? invoice : null, unverified: verified ? null : invoice };
}

export function saveInvoice(app, input) {
  return app.store.write(() => {
    const result = compareInvoice(app, input);
    const prior = records(app, 'invoice').find((r) => r.account === result.account && r.name === result.name && r.from === result.from && r.to === result.to && r.currency === result.currency);
    if (prior && !input.recheck) fail('This invoice is already saved. Choose recheck to keep a new comparison.');
    const id = app.store.newId('inv');
    putRecord(app, 'invoice', id, { id, ...result, checkedAt: app.now().toISOString() });
    return { id, ...result };
  });
}

export function invoiceHistory(app, { id } = {}) {
  const all = records(app, 'invoice').sort((a, b) => b.checkedAt.localeCompare(a.checkedAt));
  const accounts = app.store.all('SELECT uid, name, provider FROM accounts ORDER BY name');
  const history = all.map(({ lines, ...r }) => ({ ...r, exceptions: lines.filter((l) => l.status !== 'matched').length }));
  return { accounts, history, result: id ? all.find((r) => r.id === id) ?? null : null };
}
