// CSV in and out (RFC 4180).

/**
 * Text → rows of cells. Understands quotes, line breaks inside them, and ; or tab as separator.
 * `row.line` is where the row starts in the file, counted from 1.
 */
export function parseCsv(text, separator) {
  const source = String(text).replace(/^\uFEFF/, '');
  const sep = separator ?? guessSeparator(source);
  const rows = [];
  let row = [];
  let cell = '';
  let blank = true; // so far this cell has nothing but gaps
  let quoted = false;
  let wasQuoted = false;
  let line = 1;
  let began = 1;
  const endCell = () => {
    row.push(wasQuoted ? cell : cell.trim());
    cell = '';
    blank = true;
    wasQuoted = false;
  };
  const endRow = () => {
    endCell();
    if (row.length > 1 || row[0] !== '') rows.push(Object.defineProperty(row, 'line', { value: began }));
    row = [];
    began = line;
  };
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '\n') line++;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (source[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && blank) {
      cell = '';
      blank = false;
      quoted = true;
      wasQuoted = true;
    } else if (c === sep) endCell();
    else if (c === '\n') endRow();
    else if (c !== '\r' && !(wasQuoted && /\s/.test(c))) {
      cell += c;
      blank &&= /\s/.test(c);
    }
  }
  if (cell !== '' || row.length) endRow();
  return rows;
}

function guessSeparator(text) {
  const line = text.slice(0, 4000).split(/\r?\n/).find((l) => l.trim()) ?? '';
  const count = (s) => line.split(s).length;
  return [',', ';', '\t'].reduce((best, s) => (count(s) > count(best) ? s : best));
}

// Characters a terminal acts on, and marks that turn text around. Tabs and line breaks may stay.
const ACTS = /[\0-\x08\v\f\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g;
// How a formula begins, also with the true minus sign or the wide signs of East Asian keyboards, and
// behind what cannot be seen.
const FORMULA = /^[\s\p{Cf}]*[=+\-−@＝＋－＠]/u;

/**
 * A cell that a spreadsheet would run as a formula is written as text. Numbers stay numbers. With
 * German or French settings a spreadsheet splits a line at ";" and pays no attention to quotes in
 * the middle of it, so what follows one, or a line break, counts as a cell of its own.
 */
export const safeCell = (value) => {
  if (value === null || value === undefined) return '';
  const text = String(value).replace(ACTS, '');
  if (/^-?\d+(\.\d+)?$/.test(text)) return text;
  const guarded = text.split(/(?<=[;\t\r\n])/).map((part) => (FORMULA.test(part) ? `'${part}` : part)).join('');
  return /^[\t\r]/.test(guarded) ? `'${guarded}` : guarded;
};

/** One cell of a file. `quoted` puts quotes around it even when it needs none. */
export const csvCell = (value, { quoted = false } = {}) => {
  const text = safeCell(value);
  return quoted || /[",\r\n]/.test(text) || text !== text.trim() ? `"${text.replaceAll('"', '""')}"` : text;
};

export function toCsv(rows) {
  // The same names come on every line. It is enough to make each of them safe once.
  const known = new Map();
  const cell = (value) => {
    if (typeof value !== 'string') return csvCell(value);
    let text = known.get(value);
    if (text === undefined) {
      text = csvCell(value);
      if (known.size < 10_000) known.set(value, text);
    }
    return text;
  };
  return rows.map((r) => `${r.map(cell).join(',')}\r\n`).join('');
}
