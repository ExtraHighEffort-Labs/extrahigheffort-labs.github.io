// Understanding a table of charges nobody described: where it starts, which column is the day and
// which the amount, and how both are written. Everything found here is a proposal. What a file
// leaves open (is 03/04 in March or in April?) is said, so a person can decide.

import { parseDetailed } from '../engine/money.mjs';
import { dayOf, isDay } from '../engine/days.mjs';
import { currencyCode } from '../engine/units.mjs';
import { parseCsv } from './csv.mjs';
import { UserError } from './errors.mjs';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const day = (y, m, d) => {
  const text = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return isDay(text) ? text : null;
};
const month = (name) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;

// What is a day or an amount is short. The patterns below take their time with long cells and with
// long gaps, and a file has many cells.
const LONGEST = 64;
const MOST_COLUMNS = 2000;
const cellText = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/**
 * A day in any of the usual ways to write one, or null.
 *
 * @param {string} text
 * @param {{ dayFirst?: boolean }} [options]  whether 03/04/2026 is April 3. With dots it always is.
 */
export function readDay(text, { dayFirst = false } = {}) {
  const t = cellText(text).slice(0, LONGEST);
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:$|[T\s,](.*)$)/.exec(t);
  if (m) {
    // With a time zone the charge belongs to the day it was in UTC, like every other day here.
    if (/\d\s*(?:Z|[+-]\d{2}:?\d{2})$/i.test(m[4] ?? '')) {
      const at = new Date(t.replace(/\s+(?=[+-]\d)/, '').replace(' ', 'T').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
      if (Number.isFinite(at.getTime())) return dayOf(at);
    }
    return day(m[1], m[2], m[3]);
  }
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(t);
  if (m) return day(m[1], m[2], m[3]);
  m = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{4}|\d{2})(?:$|[\s,T])/.exec(t);
  if (m) {
    const [first, second] = [m[1], m[3]];
    const year = m[4].length === 2 ? `20${m[4]}` : m[4];
    return dayFirst || m[2] === '.' ? day(year, second, first) : day(year, first, second);
  }
  m = /^(\d{1,2})[\s-]+(\p{L}{3,})\.?,?[\s-]+(\d{4})\b/u.exec(t);
  if (m && month(m[2])) return day(m[3], month(m[2]), m[1]);
  m = /^(?:\p{L}{3,9},?\s+)?(\p{L}{3,})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/u.exec(t);
  if (m && month(m[1])) return day(m[3], month(m[1]), m[2]);
  return null;
}

const SLASHED = /^(\d{1,2})[-/](\d{1,2})[-/](?:\d{4}|\d{2})(?:$|[\s,T])/;

/** Is the day written before the month? null when every date in the list could be read both ways. */
export function guessDayFirst(texts) {
  let seen = false;
  for (const text of texts) {
    const m = SLASHED.exec(cellText(text));
    if (!m || m[1] === m[2]) continue; // 05/05 is the same day either way
    seen = true;
    if (Number(m[1]) > 12) return true;
    if (Number(m[2]) > 12) return false;
  }
  return seen ? null : false;
}

const SYMBOLS = { __proto__: null, $: 'USD', US$: 'USD', '€': 'EUR', '£': 'GBP', '₹': 'INR', '₩': 'KRW', '¥': null, C$: 'CAD', CA$: 'CAD', A$: 'AUD', AU$: 'AUD', 'CN¥': 'CNY' };
const MONEY = /^([(\-−+]?)\s*([A-Za-z]{0,3}[$€£₹₩¥]|[A-Za-z]{3}\s)?\s*([-−+]?)\s*([\d.,'’\s\u00a0\u202f]*\d[\d.,'’]*(?:[eE][+-]?\d{1,3})?)\s*([-−])?\s*([$€£₹₩¥]|[A-Za-z]{3})?\s*(\)?)$/u;

/**
 * The parts of an amount as someone wrote it: digits, sign, and the currency when it says one.
 * Null for anything that is not an amount.
 */
function splitAmount(text) {
  const t = cellText(text);
  const m = t.length > LONGEST ? null : MONEY.exec(t);
  if (!m || (m[1] === '(') !== (m[7] === ')')) return null;
  const mark = (m[2] ?? m[6] ?? '').trim();
  const unit = SYMBOLS[mark.toUpperCase()] ?? (mark && !(mark in SYMBOLS) ? currencyCode(mark) : null);
  if (mark && !unit && !(mark in SYMBOLS)) return null;
  const signs = [m[1], m[3], m[5]].filter((s) => s === '-' || s === '−').length;
  return { digits: m[4].replace(/['’\s\u00a0\u202f]/g, ''), negative: m[1] === '(' || signs % 2 === 1, unit };
}

/** What stands before the cents: '.', ',' or null when the list does not tell. */
export function guessDecimal(texts) {
  let open = false;
  const votes = { '.': 0, ',': 0 };
  for (const text of texts) {
    const digits = splitAmount(text)?.digits;
    if (!digits) continue;
    const marks = digits.match(/[.,]/g) ?? [];
    if (!marks.length) continue;
    const last = marks.at(-1);
    const other = last === '.' ? ',' : '.';
    if (marks.includes(other)) votes[last]++; // 1.234,56
    else if (marks.length > 1) votes[other]++; // 1.234.567
    else if (/^0*[.,]/.test(digits) || !/^\d{1,3}[.,]\d{3}$/.test(digits)) votes[last]++; // 0.125 or 12,5
    else open = true; // 1.234
  }
  if (votes['.'] || votes[',']) return votes[','] > votes['.'] ? ',' : '.';
  return open ? null : '.';
}

/**
 * @param {string} text
 * @param {'.'|','} [decimal]
 * @returns {{ amount: bigint, unit: string|null, plain: string, exact: boolean }|null}  `exact` is false when
 *   it has more decimals than are counted with
 */
export function readAmount(text, decimal = '.') {
  const parts = splitAmount(text);
  if (!parts) return null;
  const thousands = decimal === ',' ? '.' : ',';
  const [whole] = parts.digits.split(decimal);
  // A separator that does not group three digits is a decimal mark of the other kind.
  if (whole.includes(thousands) && !/^\d{1,3}([.,]\d{2,3})*[.,]\d{3}$/.test(whole)) return null;
  const plain = `${parts.negative ? '-' : ''}${parts.digits.replaceAll(thousands, '').replace(',', '.')}`;
  try {
    return { ...parseDetailed(plain), unit: parts.unit, plain };
  } catch {
    return null;
  }
}

// ---------- Which column is what ----------

/** 'lineItem/UnblendedCost' → 'line item unblended cost' */
const wordsOf = (name) => String(name).replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').replace(/[^\p{L}\p{N}$€£%]+/gu, ' ').trim().toLowerCase();

// The best name first. A column has to hold what its name promises as well.
const NAMES = {
  day: [/^(date|day|datum|fecha|jour|data)$/, /\b(usage|charge|service|transaction) (date|day)\b/, /\b(start|begin|from)\b/, /\b(date|day|datum|fecha)\b/, /\b(created|time|timestamp|period|end)\b/],
  amount: [/^(net )?(cost|total|amount|charges?|spend|net)( (usd|eur|gbp|[$€£]))?$/, /\b(total|net|unblended) (cost|amount|charges?|price)\b/, /\b(cost|spend|charges?|betrag|montant|importe)\b/, /\b(amount|total|price|sum|net)\b/, /\b(usd|eur|gbp)\b/],
  item: [/^(description|item|line item|details?|beschreibung|descripci[oó]n)$/, /\b(description|beschreibung|descripci[oó]n)\b/, /\b(line item|sku|product|model|operation|meter)\b/, /\b(service|resource type|usage type|type|category|name|details?|item)\b/],
  source: [/\b(project|app|application|projekt|proyecto|projet)\b/, /\b(workspace|team|site|domain|repository|repo|sub ?account)\b/, /\b(server|instance|cluster|resource|environment|group|tag|label)\b/, /\b(api key|key name|user)\b/],
  currency: [/\b(currency|ccy|w[aä]hrung|moneda|devise)\b/],
};
/** Numbers that are not money. */
const NOT_MONEY = /\b(quantity|qty|units?|tokens?|hours?|minutes?|seconds?|gb|mb|requests?|calls?|count|usage|rate|id|number|no|balance|percent|share|menge|anzahl)\b|%/;
/** What the names in the column that splits the bill are. */
const KINDS = [[/\b(project|projekt|proyecto|projet)\b/, 'project'], [/\bapp(lication)?\b/, 'app'], [/\bworkspace\b/, 'workspace'], [/\bteam\b/, 'team'], [/\bsub ?account\b/, 'subaccount'], [/\b(site)\b/, 'site'], [/\bdomain\b/, 'domain'], [/\b(repository|repo)\b/, 'repository'],
  [/\bcluster\b/, 'cluster'], [/\b(server|instance|resource)\b/, 'instance'], [/\bkey\b/, 'api_key'], [/\buser\b/, 'user'], [/\b(service)\b/, 'service'], [/\b(product|sku)\b/, 'product'], [/\bmodel\b/, 'model']];
export const kindOfColumn = (name) => KINDS.find(([test]) => test.test(wordsOf(name)))?.[1] ?? 'tag';

const isDayish = (text) => readDay(text) !== null || readDay(text, { dayFirst: true }) !== null;
const isAmountish = (text) => splitAmount(text) !== null;
const share = (cells, test) => {
  const filled = cells.filter((c) => c !== '' && c !== undefined);
  return filled.length ? filled.filter(test).length / filled.length : 0;
};

/**
 * Text → a table with named columns, wherever in the file it starts. Many exports begin with a
 * title or an address.
 */
export function readTable(text) {
  const source = String(text ?? '');
  if (source.startsWith('PK\u0003\u0004')) throw new UserError('This is an Excel or zip file. Save the sheet as CSV first.', { field: 'text' });
  if (source.startsWith('%PDF')) throw new UserError('This is a PDF. CostWire reads tables that are saved as CSV.', { field: 'text' });
  if (source.includes('\u0000')) throw new UserError('This is not a text file. CostWire reads tables that are saved as CSV.', { field: 'text' });
  const rows = parseCsv(source);
  const first = rows.findIndex((row) => row.length > 1 && row.some(isDayish) && row.some((c) => isAmountish(c) && !isDayish(c)));
  if (first < 0) throw new UserError(rows.length ? 'No line of this file has both a day and an amount.' : 'This file is empty.', { field: 'text' });
  const head = first > 0 && rows[first - 1].length > 1 && !rows[first - 1].some(isDayish) ? rows[first - 1] : null;
  const lines = rows.slice(first);
  const width = lines.reduce((most, row) => Math.max(most, row.length), head?.length ?? 0);
  if (width > MOST_COLUMNS) throw new UserError(`This file has ${width.toLocaleString('en-US')} columns. CostWire reads up to ${MOST_COLUMNS.toLocaleString('en-US')}.`, { field: 'text' });
  const some = lines.slice(0, 500);
  const columns = Array.from({ length: width }, (_, index) => {
    const cells = some.map((row) => row[index] ?? '');
    return { index, name: head?.[index]?.trim() || `Column ${index + 1}`, words: wordsOf(head?.[index] ?? ''), days: share(cells, isDayish), amounts: share(cells, isAmountish), currencies: share(cells, (c) => /^[A-Za-z]{3}$/.test(c) && currencyCode(c) !== null), decimals: share(cells, (c) => /\d[.,]\d{1,2}\b/.test(c)), sample: [...new Set(cells.filter(Boolean))].slice(0, 3) };
  });
  return { lines, columns, named: head !== null };
}

/** Which column is the day, the amount and the rest, as far as the names and the cells tell. */
export function guessColumns(columns) {
  const taken = new Set();
  const pick = (what, fits, order = () => 0) => {
    const free = columns.filter((c) => !taken.has(c.index) && fits(c));
    const rank = (c) => { const at = NAMES[what].findIndex((test) => test.test(c.words)); return at < 0 ? 99 : at; };
    const [best] = free.map((c) => [rank(c), order(c), c.index]).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    if (!best || (best[0] === 99 && (what === 'item' || what === 'source' || what === 'currency'))) return null;
    taken.add(best[2]);
    return best[2];
  };
  const text = (c) => c.days < 0.5 && c.amounts < 0.5;
  const use = { day: pick('day', (c) => c.days >= 0.5) };
  use.currency = pick('currency', (c) => c.currencies >= 0.5) ?? columns.find((c) => c.currencies === 1 && !taken.has(c.index))?.index ?? null;
  if (use.currency !== null) taken.add(use.currency);
  use.amount = pick('amount', (c) => c.amounts >= 0.5 && c.days < 0.5 && !NOT_MONEY.test(c.words), (c) => -c.decimals) ?? pick('amount', (c) => c.amounts >= 0.5 && c.days < 0.5, (c) => -c.decimals);
  // Next to an id there is often a name. People know the name.
  const named = (c) => (/\bname\b/.test(c.words) ? -1 : /\bid\b/.test(c.words) ? 1 : 0);
  use.source = pick('source', text, named);
  use.item = pick('item', text, named) ?? columns.find((c) => !taken.has(c.index) && text(c) && c.sample.length && !NOT_MONEY.test(c.words))?.index ?? null;
  return use;
}

/** The currency the name of a column says: 'Cost (USD)', 'amount_eur'. */
export const currencyOfName = (name) => {
  for (const word of String(name).split(/[^\p{L}$€£]+/u)) {
    if (SYMBOLS[word]) return SYMBOLS[word];
    if (/^(usd|eur|gbp|cad|aud|chf|jpy|cny|inr|sek|nok|dkk|pln|brl|mxn)$/i.test(word)) return word.toUpperCase();
  }
  return null;
};
