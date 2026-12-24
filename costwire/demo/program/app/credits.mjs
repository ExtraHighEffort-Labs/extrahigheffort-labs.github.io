// Credits someone was given that the provider's bill does not show, like "$200 a month from
// Claude". How they are used up is worked out in engine/credits.mjs.

import { dayOf, minDay } from '../engine/days.mjs';
import { nextReset, versionFor, windowsOf } from '../engine/credits.mjs';
import { loadCredits } from '../store/book.mjs';
import { providerName } from '../providers/index.mjs';
import { isProvider } from './accounts.mjs';
import { notFound, UserError } from './errors.mjs';
import { cleanNote, cleanText, describeCadence, maybeDay, needAmount, needDay, needUnit, oneOf, readCadence } from './input.mjs';

const find = (app, uid) => app.store.get('SELECT * FROM credits WHERE uid = ?', String(uid ?? '')) ?? (() => { throw notFound('This credit'); })();
const SCOPES = ['account', 'provider', 'project', 'source'];

/** What a credit applies to: its stored target, and the name to show. */
function readTarget(store, scope, target) {
  const missing = (what) => new UserError(`Choose ${what} this credit applies to.`, { field: 'target' });
  switch (scope) {
    case 'provider':
      if (!isProvider(store, target)) throw missing('the provider');
      return { target, name: providerName(target) };
    case 'account': {
      const a = store.get('SELECT id, name FROM accounts WHERE uid = ?', String(target ?? ''));
      if (!a) throw missing('the account');
      return { target: String(a.id), name: a.name };
    }
    case 'project': {
      const p = store.get('SELECT id, name FROM projects WHERE uid = ?', String(target ?? ''));
      if (!p) throw missing('the project');
      return { target: String(p.id), name: p.name };
    }
    default: {
      const s = store.get('SELECT id, name, ref FROM sources WHERE id = ?', Number(target));
      if (!s) throw missing('the source');
      return { target: String(s.id), name: s.name || s.ref };
    }
  }
}

function readForm(app, input, known = null) {
  const has = (key) => input[key] !== undefined;
  const out = {};
  const scope = has('scope') || !known ? oneOf(SCOPES, input.scope ?? 'account', 'scope', 'Choose what the credit applies to.') : known.scope;
  let name = null;
  if (has('target') || has('scope') || !known) ({ target: out.target, name } = readTarget(app.store, scope, input.target));
  out.scope = scope;
  if (has('name') || !known) out.name = cleanText(input.name, 120) || `${name ?? known.name} credit`;
  if (has('unit') || !known) out.unit = needUnit(input.unit ?? 'USD');
  if (has('period') || has('every') || !known) {
    Object.assign(out, readCadence({ period: has('period') ? input.period : known?.period ?? 'month', every: input.every ?? known?.every }));
    out.anchor = null;
  }
  if (has('startsOn')) out.starts_on = maybeDay(input.startsOn, 'startsOn', 'The first day');
  if (has('endsOn')) out.ends_on = maybeDay(input.endsOn, 'endsOn', 'The last day');
  if (has('note')) out.note = cleanNote(input.note);
  const next = { ...known, ...out };
  if (next.starts_on && next.ends_on && next.ends_on < next.starts_on) throw new UserError('It ends before it starts.', { field: 'endsOn' });
  // Monthly credits renew on the day of the month they started.
  if (next.period) out.anchor = next.starts_on ?? '2000-01-01';
  return out;
}

export function createCredit(app, input) {
  const { store } = app;
  const form = readForm(app, input);
  const amount = needAmount(input.amount);
  return store.write(() => {
    const at = app.now().toISOString();
    const uid = store.newId('crd');
    const id = store.insert('credits', { uid, ...form, created_at: at, updated_at: at });
    store.insert('credit_amounts', { credit_id: id, from_day: form.starts_on ?? '2000-01-01', amount });
    return { credit: uid };
  });
}

/** The period that is running, or the first one to come, or the last there was. */
function periodOf(c, today) {
  const day = c.startsOn && c.startsOn > today ? c.startsOn : c.endsOn && c.endsOn < today ? c.endsOn : today;
  return windowsOf(c, day, day)[0];
}
const inForce = (c, today) => versionFor(c, periodOf(c, today));

/**
 * Change details. `amount` with `from` is for the periods that begin on that day or later and
 * leaves the ones before as they were. `amount` alone corrects the amount in force: neither the
 * ones before it nor one that is still to come.
 */
export function updateCredit(app, uid, input) {
  const { store } = app;
  const c = find(app, uid);
  const form = readForm(app, input, c);
  const amount = input.amount === undefined ? null : needAmount(input.amount);
  const from = maybeDay(input.from, 'from', 'The day of the new amount');
  const { period, starts_on: begins } = { ...c, ...form };
  if (from && !period) throw new UserError('Only a repeating credit can change from a day on.', { field: 'from' });
  if (from && begins && from < begins) throw new UserError('Choose a day after it started.', { field: 'from' });
  store.write(() => {
    const known = loadCredits(store).find((x) => x.id === c.id);
    const [first] = known.amounts;
    let { from: since } = inForce(known, dayOf(app.now()));
    store.update('credits', c.id, { ...form, updated_at: app.now().toISOString() });
    // Beginning earlier than before: the first amount is the one it began with.
    const start = minDay(begins ?? '2000-01-01', first.from);
    if (start !== first.from) store.run('UPDATE credit_amounts SET from_day = ? WHERE credit_id = ? AND from_day = ?', start, c.id, first.from);
    if (since === first.from) since = start;
    if (amount !== null) store.run('INSERT INTO credit_amounts (credit_id, from_day, amount) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET amount = excluded.amount', c.id, from ?? since, amount);
  });
  return { credit: c.uid };
}

export function removeAmount(app, uid, from) {
  const { store } = app;
  const c = find(app, uid);
  store.write(() => {
    if (store.get('SELECT COUNT(*) AS n FROM credit_amounts WHERE credit_id = ?', c.id).n < 2) throw new UserError('A credit needs at least one amount.');
    if (!store.run('DELETE FROM credit_amounts WHERE credit_id = ? AND from_day = ?', c.id, needDay(from, 'from')).changes) throw notFound('This amount');
  });
}

export function deleteCredit(app, uid) {
  const c = find(app, uid);
  app.store.write(() => app.store.run('DELETE FROM credits WHERE id = ?', c.id));
}

/** Every credit with how much of it is used right now, or was in the end, and what the forecast says about it. */
export function listCredits(app) {
  const { store } = app;
  const now = app.now();
  const today = dayOf(now);
  const credits = loadCredits(store);
  return credits.map((c) => {
    const state = c.endsOn && c.endsOn < today ? 'ended' : c.startsOn && c.startsOn > today ? 'upcoming' : 'active';
    const period = periodOf(c, today);
    const window = state === 'active' ? period : null;
    const version = versionFor(c, period);
    let used = 0n;
    let ahead = null;
    if (state !== 'upcoming') {
      const end = period.end === '9999-12-31' ? today : period.end;
      const book = app.book({ from: period.start === '0001-01-01' ? minDay(today, end) : period.start, to: end, now });
      const inPeriod = (u) => u.credit === c.id && u.start === period.start;
      used = book.creditUse.find(inPeriod)?.used ?? 0n;
      ahead = !window || period.end === '9999-12-31' ? null : book.creditForecast.find(inPeriod) ?? null;
    }
    const reset = nextReset(c, today);
    return {
      uid: c.uid, name: c.name, scope: c.scope, ...nameTarget(store, c), unit: c.unit, note: c.note, state,
      period: c.cadence?.unit ?? null, every: c.cadence?.every ?? null, cadence: describeCadence({ period: c.cadence?.unit, every: c.cadence?.every }),
      startsOn: c.startsOn, endsOn: c.endsOn, amounts: c.amounts, amountFrom: version.from,
      amount: version.amount, used, left: window ? version.amount - used : null,
      window: window ? { from: window.start === '0001-01-01' ? null : window.start, to: window.end === '9999-12-31' ? null : window.end } : null,
      expectedUse: ahead?.used ?? null, resetsOn: reset.renews ? reset.on : null, lastDay: c.endsOn,
      listedByProvider: c.scope !== 'project' && listsCredits(store, c),
    };
  });
}

function nameTarget(store, c) {
  if (c.scope === 'provider') return { target: c.target, targetName: providerName(c.target), provider: c.target };
  const row = c.scope === 'account' ? store.get('SELECT uid AS key, name, provider FROM accounts WHERE id = ?', c.target)
    : c.scope === 'project' ? store.get('SELECT uid AS key, name FROM projects WHERE id = ?', c.target)
      : store.get("SELECT s.id AS key, COALESCE(NULLIF(s.name, ''), s.ref) AS name, a.provider FROM sources s JOIN accounts a ON a.id = s.account_id WHERE s.id = ?", c.target);
  return { target: row ? String(row.key) : null, targetName: row?.name ?? 'Something that was deleted', provider: row?.provider ?? null };
}

// A provider that lists credits on its bill has already taken them off. Entering the same one
// here would count it twice, so the page warns about it.
function listsCredits(store, c) {
  const where = c.scope === 'provider' ? 'a.provider = ?' : c.scope === 'account' ? 'a.id = ?' : 'e.source_id = ?';
  return Boolean(store.get(`SELECT 1 AS yes FROM entries e JOIN accounts a ON a.id = e.account_id WHERE ${where} AND e.kind = 'credit' AND e.origin = 'api' LIMIT 1`, c.target));
}
