// Separate versioned records in the existing SQLite key/value table. Earlier readers
// ignore them and normal transactions, revisions and backups already include them.
import { toJson } from './json.mjs';
import { UserError } from './errors.mjs';
import { needAmount } from './input.mjs';

const prefix = (kind) => `finance.v1.${kind}:`;
export const readRecord = (app, kind, id) => app.store.setting(prefix(kind) + id);
export const records = (app, kind) => app.store.all('SELECT value FROM settings WHERE key GLOB ? ORDER BY key', prefix(kind) + '*').map((r) => JSON.parse(r.value));
export function putRecord(app, kind, id, value) {
  if (app.readOnly || !app.store.writing) throw new UserError('Open a writable copy first.');
  app.store.setSetting(prefix(kind) + id, value == null ? null : JSON.parse(toJson(value)));
}
export function decimal(value, field = 'amount') {
  if (typeof value !== 'string' || !/^\d{1,12}(?:\.\d{1,9})?$/.test(value)) throw new UserError(`Enter ${field} as decimal text, including zero when known.`);
  return needAmount(value, field, { zero: true });
}
export function csvObjects(rows, fields, max = 5000) {
  const [head, ...data] = rows;
  if (!head || head.join(',') !== fields || !data.length || data.length > max) throw new UserError(`Use the header ${fields} and 1 to ${max} lines.`);
  return data.map((row) => {
    if (row.length !== head.length) throw new UserError(`Check the columns on line ${row.line}.`);
    return Object.fromEntries(head.map((key, i) => [key, row[i]]));
  });
}
