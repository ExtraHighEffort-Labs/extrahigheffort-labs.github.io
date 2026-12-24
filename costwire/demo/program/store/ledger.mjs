// Writing the ledger: what a sync read, and what balances say was spent.
//
// Everything a sync brings is saved in one transaction, or not at all. A range a provider has
// answered for replaces what was stored for those days, so reading the same days twice changes
// nothing, overlapping reads cannot count a charge twice, and a charge the provider withdrew
// disappears. When the total of a finished day changes, the old and new totals are kept.

import { fromParts, partsSql } from '../engine/money.mjs';
import { dayOf, eachDay, minDay, startOf } from '../engine/days.mjs';
import { dailySpend, fates, LONG_GAP_MS, reach } from '../engine/balance.mjs';
import { dayState, isSolid } from '../engine/coverage.mjs';
import { addUsed, storable } from '../providers/contract.mjs';
import { timing } from '../providers/index.mjs';

/** The source for spend a provider does not tie to anything. */
export function placeholderSource(store, account, now) {
  return sourceIds(store, account, [{ kind: 'none', ref: '', name: '', environment: null }], now).get('none\n');
}

/** Create or refresh sources and return their row ids, by kind and provider id. */
export function sourceIds(store, account, sources, now) {
  const at = now.toISOString();
  const ids = new Map();
  const named = (s, which, order = '') => store.get(`SELECT id, ref, name, detail FROM sources WHERE account_id = ? AND kind = ? AND ${which} ORDER BY ${order} last_seen DESC, id LIMIT 1`, account, s.kind, ...Array(`${which}${order}`.split('?').length - 1).fill(s.name)); // numbered ones (?3) fail in Node 22.16
  for (const s of sources) {
    const known = store.get('SELECT id, ref, name, detail FROM sources WHERE account_id = ? AND kind = ? AND ref = ?', account, s.kind, s.ref)
      // 0.1.0, files and an adapter that could not read the ids know a source by name only. The first
      // time its id is seen, it is filled in. The other way round, a name alone means the source
      // that has it, or else the one that had it before it was given another name.
      ?? (!s.name ? undefined : s.byName
        ? named(s, 'id IN (SELECT source_id FROM source_names WHERE name = ?)', 'name = ? DESC,')
        : named(s, "name = ? AND (json_extract(detail, '$.legacy') OR json_extract(detail, '$.byName'))"));
    const detail = JSON.stringify({ ...(s.environment ? { environment: s.environment } : {}), ...(s.byName ? { byName: true } : {}) });
    if (!known) {
      const id = store.insert('sources', { account_id: account, kind: s.kind, ref: s.ref, name: s.name, detail, first_seen: at, last_seen: at });
      if (s.name) store.insert('source_names', { source_id: id, name: s.name, first_seen: at });
      ids.set(`${s.kind}\n${s.ref}`, id);
      continue;
    }
    // A provider that leaves the name out this time does not undo the one already known, nor the id.
    const name = known.name && (s.byName || s.name === s.ref) ? known.name : s.name;
    store.update('sources', known.id, { ref: s.byName ? known.ref : s.ref, name, last_seen: at, ...(!s.byName && (s.environment || known.detail !== '{}') ? { detail } : {}) });
    if (name && name !== known.name) {
      store.run('INSERT INTO source_names (source_id, name, first_seen) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', known.id, name, at);
    }
    ids.set(`${s.kind}\n${s.ref}`, known.id);
  }
  return ids;
}

const usedOf = ({ quantity, measure }) => (quantity ? { quantity, measure } : null);
const lineKey = (e) => [e.day, e.source_id, e.kind, e.class, e.unit, e.item].join('\n');

/** One line per key. Two names in an answer can turn out to be the same source. */
function merged(entries) {
  const lines = new Map();
  for (const e of entries) {
    const key = lineKey(e);
    const twin = lines.get(key);
    lines.set(key, twin ? { ...twin, amount: twin.amount + e.amount, raw: null, ...storable(addUsed(usedOf(twin), usedOf(e))) } : e);
  }
  return lines;
}

/**
 * Days that cost what they did before, but with less said about who spent it. A provider forgets
 * what was deleted, such as a closed account, and puts its charges under nobody.
 *
 * @param {number} nobody  the source of charges the provider does not tie to anything
 */
function saidBetter(stored, wanted, nobody) {
  const sums = new Map();
  const count = (list, side) => {
    for (const e of list) {
      if (e.kind === 'memo') continue;
      if (!sums.has(e.day)) sums.set(e.day, new Map());
      const units = sums.get(e.day);
      if (!units.has(e.unit)) units.set(e.unit, { was: 0n, is: 0n, looseWas: 0n, looseIs: 0n });
      const sum = units.get(e.unit);
      sum[side] += e.amount;
      if (e.source_id === nobody) sum[side === 'was' ? 'looseWas' : 'looseIs'] += e.amount;
    }
  };
  count(stored, 'was');
  count(wanted, 'is');
  return new Set([...sums].filter(([, units]) => {
    const all = [...units.values()];
    return all.every((s) => s.was === s.is && s.looseIs >= s.looseWas) && all.some((s) => s.looseIs > s.looseWas);
  }).map(([day]) => day));
}

/**
 * Make the stored lines of an account match `wanted` for the days `days` accepts. Lines that did
 * not change keep their row, so a quiet sync writes next to nothing.
 *
 * @param {string[]} origins  which stored lines the new ones stand in for
 * @param {(day: string) => boolean} [finished]  days on which what was said better before stays
 * @param {(row: object) => boolean} [stays]  stored lines that `wanted` cannot speak for
 * @returns {{ added: number, changed: number, removed: number, before: Map, after: Map }}
 *   before and after hold the total per day and unit
 */
function replaceLines(store, account, { from, to, days: accepted, origins, wanted, origin, syncId, nobody = null, finished = () => false, stays = () => false }) {
  const before = new Map();
  const after = new Map();
  const count = (map, e) => {
    if (e.kind === 'memo') return;
    const key = `${e.day}\n${e.unit}`;
    map.set(key, (map.get(key) ?? 0n) + e.amount);
  };

  const stored = new Map();
  const extra = [];
  const rows = store.all(
    `SELECT id, day, source_id, item, unit, kind, class, origin, raw, basis, measure, quantity IS NULL AS uncounted, ${partsSql('quantity', 'q')}, ${partsSql('amount')}
     FROM entries WHERE account_id = ? AND day BETWEEN ? AND ? AND origin IN (${origins.map(() => '?').join(', ')})`,
    account, from, to, ...origins,
  ).filter((row) => !stays(row));
  for (const row of rows) Object.assign(row, { amount: fromParts(row.whole, row.part), quantity: row.uncounted ? null : fromParts(row.qwhole, row.qpart) });
  const better = nobody === null ? new Set() : saidBetter(rows, wanted, nobody);
  const days = (day) => accepted(day) && !(better.has(day) && finished(day));
  for (const row of rows) {
    if (!days(row.day)) continue;
    count(before, row);
    const key = lineKey(row);
    if (stored.has(key)) extra.push(row.id);
    else stored.set(key, row);
  }

  let added = 0;
  let changed = 0;
  for (const [key, e] of merged(wanted)) {
    if (!days(e.day)) continue;
    count(after, e);
    const known = stored.get(key);
    const basis = e.basis ? JSON.stringify(e.basis) : null;
    if (!known) {
      store.insert('entries', { account_id: account, source_id: e.source_id, day: e.day, item: e.item, unit: e.unit, amount: e.amount, kind: e.kind, class: e.class, origin, raw: e.raw ?? null, basis, quantity: e.quantity ?? null, measure: e.measure ?? null, sync_id: syncId });
      added++;
      continue;
    }
    stored.delete(key);
    if (known.amount !== e.amount || known.origin !== origin || known.raw !== (e.raw ?? null) || known.basis !== basis || known.quantity !== (e.quantity ?? null) || known.measure !== (e.measure ?? null)) {
      store.update('entries', known.id, { amount: e.amount, origin, raw: e.raw ?? null, basis, quantity: e.quantity ?? null, measure: e.measure ?? null, sync_id: syncId });
      if (known.amount !== e.amount) changed++;
    }
  }
  const gone = [...extra, ...[...stored.values()].map((row) => row.id)];
  for (const id of gone) store.run('DELETE FROM entries WHERE id = ?', id);
  return { added, changed, removed: gone.length, before, after };
}

/**
 * Which stored lines an answer cannot speak for. Of some kinds of charges it may not have all, such
 * as the fee of a plan that has ended. What the provider said before stays then, unless the answer
 * has a charge of the same source on that day, or says that there was none.
 */
function keepers({ keeps, none }, wanted, idOf) {
  const said = new Set([
    ...wanted.filter((e) => keeps.includes(e.kind)).map((e) => `${e.day}\n${e.source_id}`),
    ...none.map((e) => `${e.day}\n${idOf(e.source)}\n${e.item}`),
  ]);
  return (row) => row.origin === 'api' && keeps.includes(row.kind) && !said.has(`${row.day}\n${row.source_id}`) && !said.has(`${row.day}\n${row.source_id}\n${row.item}`);
}

function saveCoverage(store, account, day, { state, reason = null, knownMs = null, checkedAt }) {
  store.run(
    `INSERT INTO coverage (account_id, day, state, reason, known_ms, checked_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (account_id, day) DO UPDATE SET state = excluded.state, reason = excluded.reason, known_ms = excluded.known_ms, checked_at = excluded.checked_at`,
    account, day, state, reason, knownMs, checkedAt,
  );
}

const coverageRows = (store, account, from, to) => new Map(
  store.all('SELECT day, state, reason, known_ms, checked_at FROM coverage WHERE account_id = ? AND day BETWEEN ? AND ?', account, from, to)
    .map((r) => [r.day, { state: r.state, reason: r.reason, knownMs: r.known_ms, checkedAt: r.checked_at }]),
);

/**
 * Save a checked result (see readResult in providers/contract.mjs) for one account.
 *
 * @param {{ id: number, provider: string }} account
 * @param {{ syncId?: number|null, now: Date, sure?: boolean }} context  sure: `now` is known from the provider
 */
export function saveResult(store, account, result, { syncId = null, now, sure = false }) {
  return store.write(() => {
    const checkedAt = now.toISOString();
    const today = dayOf(now);
    const outcome = { added: 0, changed: 0, removed: 0, revised: 0, partialDays: 0 };

    const ids = sourceIds(store, account.id, result.sources, now);
    const idOf = (source) => {
      const key = `${source.kind}\n${source.ref}`;
      if (!ids.has(key)) ids.set(key, placeholderSource(store, account.id, now));
      return ids.get(key);
    };

    // What this answer says about each day.
    const answered = new Map();
    for (const c of result.covered) {
      for (const day of eachDay(c.from, minDay(c.to, today))) {
        if (answered.get(day)?.state !== 'partial') answered.set(day, { state: c.state, reason: c.reason });
      }
    }
    for (const r of result.rejected) {
      // A charge without a day can belong to any of them, so none is known in full.
      const days = r.day ? [r.day] : ['entry', 'revenue'].includes(r.what) ? [...answered.keys()] : [];
      for (const day of days) if (answered.has(day)) answered.set(day, { state: 'partial', reason: 'unreadable' });
    }

    if (answered.size) {
      const list = [...answered.keys()].sort();
      const from = list[0];
      const to = list.at(-1);
      const known = coverageRows(store, account.id, from, to);
      const context = { today, settleHours: timing(account.provider).settleHours };
      const settled = (day) => isSolid(dayState(known.get(day), day, context).state);
      // What a file or 0.1.0 said about a day was not this provider's word, so it cannot have changed.
      const upgraded = store.get("SELECT MAX(at) AS at FROM imports WHERE kind = 'legacy'").at ?? '';
      const elsewhere = (day) => known.get(day)?.reason === 'file' || known.get(day)?.checkedAt < upgraded;
      // An answer that was cut short never replaces a day that was read in full before.
      const days = (day) => answered.has(day) && !(answered.get(day).state === 'partial' && settled(day));

      const wanted = result.entries.map((e) => ({ ...e, source_id: idOf(e.source) }));
      const sourceOf = (source) => store.get('SELECT id FROM sources WHERE account_id = ? AND kind = ? AND ref = ?', account.id, source.kind, source.ref)?.id;
      const lines = replaceLines(store, account.id, {
        from, to, days, syncId, origin: 'api', wanted,
        origins: result.spendFromBalance ? ['api', 'legacy', 'import'] : ['api', 'legacy', 'import', 'balance'],
        nobody: ids.get('none\n') ?? null, finished: (day) => settled(day) && !elsewhere(day), stays: keepers(result, wanted, sourceOf),
      });
      outcome.added += lines.added;
      outcome.changed += lines.changed;
      outcome.removed += lines.removed;

      for (const key of new Set([...lines.before.keys(), ...lines.after.keys()])) {
        const [day, unit] = key.split('\n');
        const was = lines.before.get(key) ?? 0n;
        const is = lines.after.get(key) ?? 0n;
        if (was === is || !settled(day) || elsewhere(day)) continue;
        store.insert('revisions', { account_id: account.id, day, unit, before: was, after: is, seen_at: checkedAt, sync_id: syncId });
        outcome.revised++;
      }

      for (const day of list) {
        if (!days(day)) continue;
        saveCoverage(store, account.id, day, { ...answered.get(day), checkedAt });
        if (answered.get(day).state === 'partial') outcome.partialDays++;
      }

      if (result.revenue.length || store.get('SELECT 1 AS yes FROM revenue_days WHERE account_id = ? LIMIT 1', account.id)) {
        for (const day of list) if (days(day)) store.run('DELETE FROM revenue_days WHERE account_id = ? AND day = ?', account.id, day);
        for (const r of result.revenue) {
          if (days(r.day)) store.insert('revenue_days', { account_id: account.id, source_id: idOf(r.source), day: r.day, type: r.type, unit: r.unit, amount: r.amount, sync_id: syncId });
        }
      }
    }

    // Nobody can know a day that is still to come. It was read while the clock was wrong.
    if (sure) store.run("DELETE FROM coverage WHERE account_id = ? AND day > ? AND reason IS NOT 'file'", account.id, today);
    const moved = saveReadings(store, account.id, result, { now, sure });
    if (result.spendFromBalance && moved) {
      const lines = deriveSpend(store, account.id, { fromDay: moved, syncId, now });
      outcome.added += lines.added;
      outcome.changed += lines.changed;
      outcome.removed += lines.removed;
      outcome.partialDays += lines.partialDays;
    }
    return outcome;
  });
}

const encodeParts = (parts) => (parts ? JSON.stringify(Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, String(v)]))) : null);
const decodeParts = (text) => (text ? Object.fromEntries(Object.entries(JSON.parse(text)).map(([k, v]) => [k, BigInt(v)])) : null);

const READING = `id, unit, at, until, balance IS NULL AS unreadable, ${partsSql('balance')}, parts, legacy`;
const toReading = (r) => ({
  id: r.id,
  unit: r.unit,
  at: r.at,
  until: r.until,
  balance: r.unreadable ? null : fromParts(r.whole, r.part),
  parts: decodeParts(r.parts),
  legacy: Boolean(r.legacy),
});

const EVENT = `id, unit, at, kind, origin, note, sure, ${partsSql('amount')}`;
const toEvent = ({ whole, part, sure, ...e }) => ({ ...e, sure: Boolean(sure), amount: fromParts(whole, part) });
const eventsOf = (store, account, unit) => store.all(`SELECT ${EVENT} FROM balance_events WHERE account_id = ? AND unit = ? ORDER BY at, id`, account, unit).map(toEvent);

export const lastReading = (store, account, unit) => {
  const row = store.get(`SELECT ${READING} FROM readings WHERE account_id = ? AND unit = ? ORDER BY at DESC, id DESC LIMIT 1`, account, unit);
  return row ? toReading(row) : null;
};

/** The latest balance in every unit an account has one in. */
export const lastReadings = (store, account) =>
  store.all('SELECT DISTINCT unit FROM readings WHERE account_id = ? ORDER BY unit', account).map(({ unit }) => lastReading(store, account, unit));

/**
 * Balances read while the clock of this computer was ahead have a time that is still to come. As
 * the latest ones, every balance after them would be compared with the wrong one, and what was
 * spent would be counted again and again. What they say is right, so they stay, in their order,
 * right before the one that is read now. Only when the time is sure: with a clock that is behind,
 * all of the history would seem to be still to come.
 *
 * @returns {string|null}  the first day whose spend changes with that
 */
function bringBack(store, account, now) {
  const at = now.toISOString();
  let since = null;
  for (const { unit, first } of store.all('SELECT unit, MIN(at) AS first FROM readings WHERE account_id = ? AND until > ? GROUP BY unit', account, at)) {
    const before = store.get('SELECT until FROM readings WHERE account_id = ? AND unit = ? AND at < ? ORDER BY at DESC, id DESC LIMIT 1', account, unit, first);
    since = minDay(since, dayOf(new Date(Math.min(now, Date.parse(before?.until ?? at)))));
  }
  store.run('UPDATE readings SET at = MIN(at, ?), until = ? WHERE account_id = ? AND until > ?', at, at, account, at);
  return since;
}

// Returns the first day whose spend can have changed, or null when no balance was read.
function saveReadings(store, account, result, { now, sure }) {
  const at = now.toISOString();
  let since = sure ? bringBack(store, account, now) : null;
  for (const e of result.events) {
    const added = store.run(
      `INSERT INTO balance_events (account_id, unit, at, kind, amount, origin, ref, created_at) VALUES (?, ?, ?, ?, ?, 'provider', ?, ?) ON CONFLICT DO NOTHING`,
      account, e.unit, e.at, e.kind, e.amount, e.ref, at,
    ).changes;
    if (added) since = minDay(since, dayOf(new Date(e.at)));
  }

  const used = new Set(store.all('SELECT DISTINCT unit FROM readings WHERE account_id = ?', account).map((r) => r.unit));
  const inUse = (r) => used.has(r.unit) || r.amount !== 0n;
  // DeepSeek lists a wallet per currency. One that was never touched says nothing. Neither does an
  // empty one where the rest is billed: most accounts there never had money in it.
  const wallets = result.readings.some(inUse) ? result.readings.filter(inUse) : result.readings.slice(0, 1).filter((r) => r.after !== 'billed');
  for (const r of wallets) {
    const last = lastReading(store, account, r.unit);
    const parts = encodeParts(r.parts);
    // Never before the one that was read before it, whatever the clock says.
    const when = last?.until > at ? last.until : at;
    since = minDay(since, dayOf(new Date(last?.until ?? at)));
    const same = last && !last.legacy && last.balance === r.amount && encodeParts(last.parts) === parts && now - Date.parse(last.until) <= LONG_GAP_MS;
    if (same) store.update('readings', last.id, { until: when });
    else store.insert('readings', { account_id: account, unit: r.unit, at: when, until: when, balance: r.amount, parts });
  }
  return since;
}

const iso = (ms) => new Date(ms).toISOString();
/** The last balance that was over before a day began. */
const readingBefore = (store, account, unit, day) =>
  store.get('SELECT id, at, until FROM readings WHERE account_id = ? AND unit = ? AND at < ? AND until < ? ORDER BY at DESC, id DESC LIMIT 1', account, unit, iso(startOf(day)), iso(startOf(day)));

/** The balances from a day on, with the one before it. */
export function balancesSince(store, account, unit, day) {
  const first = readingBefore(store, account, unit, day);
  return store.all(`SELECT ${READING} FROM readings WHERE account_id = ? AND unit = ? AND (at, id) >= (?, ?) ORDER BY at, id`, account, unit, first?.at ?? '', first?.id ?? 0).map(toReading);
}

/**
 * The first day whose spend can change when it changes on `day`. An entry like a top-up goes to
 * one of the changes of the balance around its date, and another reading can move it to a better
 * one. So as long as an entry may belong to the change that leads into the day, go back further.
 */
function firstAffected(store, account, unit, events, day) {
  for (;;) {
    const earlier = readingBefore(store, account, unit, day);
    const next = earlier && store.get('SELECT at FROM readings WHERE account_id = ? AND unit = ? AND (at, id) > (?, ?) ORDER BY at, id LIMIT 1', account, unit, earlier.at, earlier.id);
    if (!next) return day;
    const starts = events.map((e) => reach(e.at).wide).filter(([from, to]) => from < Date.parse(next.at) && to >= Date.parse(earlier.until)).map(([from]) => from);
    if (!starts.length) return day;
    day = dayOf(new Date(Math.min(Date.parse(earlier.until), ...starts)));
  }
}

/**
 * Work out spend from balances again, from a day on. Called after a new reading and after a
 * top-up is entered, changed or removed. Days a file knows about are left alone.
 */
export function deriveSpend(store, account, { fromDay, syncId = null, now }) {
  const source = placeholderSource(store, account, now);
  const days = new Map();
  const wanted = [];
  const units = store.all('SELECT DISTINCT unit FROM readings WHERE account_id = ?', account).map(({ unit }) => ({ unit, events: eventsOf(store, account, unit) }));
  for (let day = null; day !== fromDay;) {
    day = fromDay;
    for (const { unit, events } of units) fromDay = firstAffected(store, account, unit, events, fromDay);
  }

  for (const { unit, events } of units) {
    for (const d of dailySpend(balancesSince(store, account, unit, fromDay), events, { fromDay })) {
      const known = days.get(d.day);
      if (!known) days.set(d.day, { state: d.state, reason: d.reason, knownMs: d.knownMs, checkedAt: d.checkedAt });
      else if (d.state === 'partial' || (d.state === 'spread' && known.state === 'complete')) {
        Object.assign(known, { state: d.state, reason: d.reason ?? known.reason, knownMs: Math.min(known.knownMs, d.knownMs) });
      }
      const cls = d.state === 'partial' ? 'incomplete' : 'estimated';
      const line = { day: d.day, source_id: source, unit, class: cls };
      if (d.amount !== 0n) wanted.push({ ...line, item: 'Measured from balance', kind: 'usage', amount: d.amount });
      if (d.promo !== 0n) wanted.push({ ...line, item: 'Granted credit used', kind: 'credit', amount: -d.promo });
    }
  }
  if (!days.size) return { added: 0, changed: 0, removed: 0, partialDays: 0 };
  const filed = new Set(store.all("SELECT day FROM coverage WHERE account_id = ? AND reason = 'file' AND day >= ?", account, fromDay).map((r) => r.day));

  const list = [...days.keys()].sort();
  const stored = coverageRows(store, account, list[0], list.at(-1));
  const lines = replaceLines(store, account, { from: fromDay, to: '9999-12-31', days: (day) => !filed.has(day), origins: ['balance'], wanted, origin: 'balance', syncId });
  let partialDays = 0;
  for (const day of list) {
    if (filed.has(day)) continue;
    const d = days.get(day);
    // What 0.1.0 could not measure on the day of the upgrade stays unknown.
    if (stored.get(day)?.reason === 'imported_partial') Object.assign(d, { state: 'partial', reason: 'imported_partial' });
    if (d.state === 'partial') partialDays++;
    saveCoverage(store, account, day, { ...d, knownMs: d.state === 'partial' ? d.knownMs : null });
  }
  return { ...lines, partialDays };
}

/** Whether the spend of an account is worked out from its balance, because its provider does not say it. */
export const isMeasured = (store, account) => Boolean(store.get("SELECT json_extract(state, '$.measured') AS yes FROM account_sync WHERE account_id = ?", account)?.yes);

/**
 * What is known about an account's days without its files. `stated` are the days its provider has
 * answered for. `measured` are those where only a balance was seen to fall: a file knows more.
 */
export function knownWithoutFiles(store, account, from, to) {
  const days = store.all("SELECT day FROM coverage WHERE account_id = ? AND day BETWEEN ? AND ? AND reason IS NOT 'file'", account, from, to).map((r) => r.day);
  const first = isMeasured(store, account) ? store.get('SELECT MIN(at) AS at FROM readings WHERE account_id = ? AND legacy = 0', account).at : null;
  if (!first) return { stated: new Set(days), measured: new Set(), measures: false };
  const billed = new Set(store.all("SELECT DISTINCT day FROM entries WHERE account_id = ? AND day BETWEEN ? AND ? AND origin IN ('api', 'legacy')", account, from, to).map((r) => r.day));
  const measured = new Set(days.filter((day) => day >= dayOf(new Date(first)) && !billed.has(day)));
  return { stated: new Set(days.filter((day) => !measured.has(day))), measured, measures: true };
}

/** Once after an update that found out that a provider had not answered for some days: what files say about them counts now. */
export function countFilesAgain(store, now) {
  store.write(() => {
    const provider = store.meta('count_files'); // asked in here, because another CostWire may have done it
    if (!provider) return;
    const files = store.all("SELECT i.account_id AS account, MIN(i.from_day) AS first, MAX(i.to_day) AS last FROM imports i JOIN accounts a ON a.id = i.account_id WHERE a.provider = ? AND i.kind = 'charges' AND i.undone_at IS NULL GROUP BY i.account_id", provider);
    for (const { account, first, last } of files) countFiles(store, account, first, last, now);
    store.run("DELETE FROM meta WHERE key = 'count_files'");
  });
}

/**
 * Make the ledger of an account say what its files say, for a range of days. What the provider
 * says about a day counts more than a file, and a file counts more than a balance. Call it inside
 * a transaction, after a file was added, taken out or put back.
 */
export function countFiles(store, account, from, to, now) {
  store.run("DELETE FROM entries WHERE account_id = ? AND origin = 'import' AND day BETWEEN ? AND ?", account, from, to);
  store.run("DELETE FROM coverage WHERE account_id = ? AND reason = 'file' AND day BETWEEN ? AND ?", account, from, to);
  if (knownWithoutFiles(store, account, from, to).measures) deriveSpend(store, account, { fromDay: from, now });
  const { stated, measured } = knownWithoutFiles(store, account, from, to);
  const files = store.all("SELECT id, at, from_day, to_day, mode FROM imports WHERE account_id = ? AND kind = 'charges' AND undone_at IS NULL AND from_day <= ? AND to_day >= ? ORDER BY id", account, to, from);
  if (!files.length) return;
  for (const day of eachDay(from, to)) {
    const about = files.filter((f) => f.from_day <= day && f.to_day >= day);
    if (!about.length || stated.has(day)) continue;
    const counts = about.slice(Math.max(0, about.findLastIndex((f) => f.mode === 'replace')));
    const { at } = counts.at(-1);
    // The day a file was made was not over yet. The balance goes on after it.
    if (measured.has(day)) {
      if (day >= dayOf(new Date(at))) continue;
      store.run("DELETE FROM entries WHERE account_id = ? AND day = ? AND origin = 'balance'", account, day);
    }
    for (const f of counts) {
      store.run(
        `INSERT INTO entries (account_id, source_id, day, item, unit, amount, kind, class, origin, raw, import_id)
         SELECT ?, source_id, day, item, unit, amount, kind, 'manual', 'import', raw, import_id FROM import_lines WHERE import_id = ? AND day = ? ORDER BY id`, account, f.id, day);
    }
    saveCoverage(store, account, day, { state: 'complete', reason: 'file', checkedAt: at });
  }
}

/** How the spend of one day was measured: the changes of the balance it is made of, the readings at their ends, and what was put in. */
export function measuredDay(store, account, unit, day) {
  const events = eventsOf(store, account, unit);
  const readings = balancesSince(store, account, unit, firstAffected(store, account, unit, events, day));
  const changes = dailySpend(readings, events, { fromDay: day, toDay: day })[0]?.intervals ?? [];
  const ends = new Set(changes.flatMap((c) => [c.fromId, c.toId]));
  return { changes, readings: readings.filter((r) => ends.has(r.id)), events: changes.flatMap((c) => c.events) };
}

/**
 * Everything put into an account's balance or taken out of it, the latest first. Where spend is
 * worked out from the balance, `fate` says what became of an entry (see engine/balance.mjs).
 */
export function balanceEntries(store, account) {
  const known = new Map();
  for (const { unit } of isMeasured(store, account) ? store.all('SELECT DISTINCT unit FROM balance_events WHERE account_id = ?', account) : []) {
    const events = eventsOf(store, account, unit);
    const first = dayOf(new Date(Math.min(...events.map((e) => reach(e.at).wide[0]))));
    for (const [e, fate] of fates(balancesSince(store, account, unit, firstAffected(store, account, unit, events, first)), events)) known.set(e.id, fate);
  }
  return store.all(`SELECT ${EVENT} FROM balance_events WHERE account_id = ? ORDER BY at DESC, id DESC`, account).map(toEvent).map(({ sure, ...e }) => ({ ...e, fate: known.get(e.id) ?? null }));
}
