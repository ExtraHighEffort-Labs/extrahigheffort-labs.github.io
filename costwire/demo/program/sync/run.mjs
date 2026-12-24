// Reading providers.
//
// Every account is read on its own: its own time limit, its own retries, its own transaction.
// Every provider has a queue of its own, so one that is down holds up nobody else. Two CostWire
// processes never read the same account at once, and nothing half-read is saved.
//
// Before anything is saved, the answer has to belong to the account it is saved to. If the key
// changed since last time and the provider cannot confirm it is the same account, the answer
// goes to a new account that starts fresh.

import { randomUUID } from '../../node/crypto.js';
import { addDays, dayOf, maxDay, minDay, monthStart } from '../engine/days.mjs';
import { PROVIDERS, providerName } from '../providers/index.mjs';
import { readResult, waysIn } from '../providers/contract.mjs';
import { envName } from '../secrets/index.mjs';
import { saveResult } from '../store/ledger.mjs';
import { adoptEnvironment, createAccount, explain, hasHistory, openHttp, optionsOf, setIdentity } from '../app/accounts.mjs';
import { UserError } from '../app/errors.mjs';
import { currentKey, dropKeys, isItsKey, keyRecord, useKey } from '../app/keys.mjs';
import { mapLimit } from './http.mjs';

const AT_ONCE = 3; // accounts of one provider
const AND = new Intl.ListFormat('en', { type: 'conjunction' });
const ACCOUNT_MS = 3 * 60_000;
const DEEP_EVERY_DAYS = 7;
const DEEP_DAYS = 92;
const KEEP_SYNCS_DAYS = 180;

const owner = `${process.pid}-${randomUUID().slice(0, 8)}`;

/**
 * Days to read: all of this month, and everything that was not final yet at the last good sync,
 * however long ago that was. Once a week it goes further back, for corrections.
 *
 * @param {{ again?: boolean }} [options]  again: as far as the first time, because the account is asked something else now
 */
export function rangeFor(provider, sync, now, { again = false } = {}) {
  const today = dayOf(now);
  const { firstDays, refreshDays } = provider.timing;
  const first = addDays(today, 1 - firstDays);
  let from = first;
  // An answer without a single day, such as one to a key that may only read the plan, is no first time.
  if (sync.last_good_at && sync.history_from) {
    from = minDay(monthStart(today), addDays(dayOf(new Date(sync.last_good_at)), 1 - refreshDays));
    if (isDeep(sync, now)) from = minDay(from, addDays(today, 1 - Math.min(DEEP_DAYS, firstDays)));
    if (again) from = minDay(from, first);
  }
  return { from: maxDay(from, reachOf(provider, today)), to: today };
}

/** The first day a provider still answers for, as far as it says so. */
const reachOf = ({ can }, today) => (can.historyDays > 0 ? addDays(today, 1 - can.historyDays) : null);

// A time that is still to come was written down while the clock was wrong. What was read then is
// read again, and nothing waits for it.
const isDeep = (sync, now) => {
  const last = Date.parse(JSON.parse(sync.state || '{}').deepAt);
  return !(last <= now) || now - last >= DEEP_EVERY_DAYS * 86_400_000;
};

/** Accounts an automatic run may read now: not paused, not asked to wait, not read too recently. */
function isDue(provider, sync, now) {
  if (Date.parse(sync.last_attempt_at) > now) return true;
  if (sync.retry_after && Date.parse(sync.retry_after) > now) return false;
  const wait = provider.timing.minMinutes * 60_000;
  // Measured from the last attempt: a paid request that failed was paid for too. Without a
  // connection nothing was sent, so a computer that was offline does not have to wait.
  return !wait || !sync.last_attempt_at || sync.error_kind === 'network' || now - Date.parse(sync.last_attempt_at) >= wait;
}

/**
 * Read accounts and save what they say.
 *
 * @param {object} app
 * @param {{ accounts?: string[]|null, trigger?: 'manual'|'auto'|'connect'|'cli', signal?: AbortSignal }} [options]
 *   accounts: uids; every active account when left out
 * @returns {Promise<{ results: Array<{ account: string, name: string, provider: string, outcome: string, message?: string }> }>}
 */
export function runSync(app, { accounts = null, trigger = 'manual', signal } = {}) {
  // A second click while a full run is going joins it.
  if (!accounts && app.running) return app.running;
  const stop = new AbortController();
  // What the dashboard shows while it is going on: every account with how far it is.
  const run = { trigger, startedAt: app.now().toISOString(), all: !accounts, accounts: new Map(), cancel: () => stop.abort(new DOMException('Stopped', 'AbortError')) };
  app.runs.add(run);
  run.done = work(app, run, { accounts, trigger, signal: AbortSignal.any([app.signal, stop.signal, ...(signal ? [signal] : [])]) }).finally(() => {
    app.runs.delete(run);
    if (app.running === run.done) app.running = null;
  });
  if (!accounts) app.running = run.done;
  return run.done;
}

async function work(app, run, { accounts, trigger, signal }) {
  if (app.demo || app.readOnly) return { results: [] };
  adoptEnvironment(app);
  const { store } = app;
  const now = app.now();
  const chosen = store.all("SELECT a.*, s.last_attempt_at, s.last_good_at, s.history_from, s.error_kind, s.retry_after, s.state FROM accounts a JOIN account_sync s ON s.account_id = a.id WHERE a.status IN ('active', 'paused') ORDER BY a.id")
    .filter((a) => (accounts ? accounts.includes(a.uid) : a.status === 'active'))
    .filter((a) => PROVIDERS.has(a.provider))
    .filter((a) => trigger !== 'auto' || isDue(PROVIDERS.get(a.provider), a, now));

  const keys = new Map(chosen.map((a) => [a.id, currentKey(store, a.id)]));
  const { found, failed } = await app.secrets.getMany(
    chosen.filter((a) => keys.get(a.id)).map((a) => ({ id: a.id, store: keys.get(a.id).store, ref: keys.get(a.id).ref, provider: PROVIDERS.get(a.provider) })),
  );

  for (const a of chosen) run.accounts.set(a.uid, { account: a.uid, name: a.name, provider: a.provider, state: 'waiting' });
  const done = new Map();
  await Promise.all([...Map.groupBy(chosen, (a) => a.provider).values()].map((queue) => mapLimit(queue, AT_ONCE, async (account) => {
    const shown = run.accounts.get(account.uid);
    shown.state = 'reading';
    const result = await syncOne(app, account, {
      key: keys.get(account.id), values: found.get(account.id), storeError: failed.get(account.id), trigger, signal,
    });
    Object.assign(shown, { state: result.outcome, message: result.message ?? null });
    done.set(account.id, result);
  })));
  const results = chosen.map((a) => done.get(a.id));
  if (results.length) {
    store.write(() => store.run('DELETE FROM syncs WHERE started_at < ?', new Date(now - KEEP_SYNCS_DAYS * 86_400_000).toISOString()));
    await app.afterSync?.();
  }
  await dropKeys(app);
  return { results };
}

async function syncOne(app, account, { key, values, storeError, trigger, signal }) {
  const { store } = app;
  const provider = PROVIDERS.get(account.provider);
  const lock = `sync:${account.id}`;
  const report = (outcome, message, extra) => ({ account: account.uid, name: account.name, provider: account.provider, outcome, ...(message ? { message } : {}), ...extra });
  if (!store.lock(lock, owner, ACCOUNT_MS + 60_000)) return report('busy', 'Another CostWire is reading this account right now.');

  const started = app.now();
  const { unread, asked: before } = JSON.parse(account.state);
  let range = rangeFor(provider, account, started);
  let http = null;
  // What is saved has the provider's time, if the clock of this computer shows another one.
  const right = (at) => new Date(at.getTime() + (http?.clockOff ?? 0));
  // While the provider thinks, another CostWire can put a backup in the place of the data, where the
  // number of this account may be that of another one. Or it erases the account, or joins it to another.
  const data = store.meta('restored');
  const isGone = () => store.meta('restored') !== data || !store.get('SELECT 1 AS yes FROM accounts WHERE id = ? AND uid = ?', account.id, account.uid);
  const gone = () => report('cancelled', 'The data was changed while this account was being read, so nothing was saved.');
  try {
    if (!values || !isItsKey(app, provider, values, key)) {
      const names = waysIn(provider).map((way) => AND.format(way.fields.map((f) => envName(f, key?.ref))));
      const message = storeError ? `The saved key could not be read: ${storeError.message}`
        : !key ? 'No key is connected.'
          : key.store === 'env' ? `The environment has no ${names.join(' (or ')}${names.length > 1 ? ')' : ''} any more.`
            : values ? 'The saved key is not the one this account was connected with, so it was not used. Connect it again.'
              : app.secrets.isHere(key.store) ? `The key is gone from ${app.secrets.name(key.store)}. Connect it again.`
                : 'The key stayed on the computer this data came from. Connect it again.';
      throw Object.assign(new Error(message), { kind: 'no_key' });
    }
    const options = settingsOf(app, provider, account, key);
    // Another setting can mean another part of the bill, such as only the main account. The days
    // that were read with the old one would keep what no longer belongs to them.
    const asked = JSON.stringify(Object.entries(options).sort());
    if (before && before !== asked) range = rangeFor(provider, account, started, { again: true });
    // Days an earlier sync had no time for, unless this one reads them anyway.
    const left = unread && { from: maxDay(unread.from, reachOf(provider, range.to)), to: minDay(unread.to, addDays(range.from, -1)) };
    const older = left && left.from <= left.to ? left : null;
    const limit = AbortSignal.timeout(ACCOUNT_MS);
    http = openHttp(app, provider, values, signal ? AbortSignal.any([signal, limit]) : limit);
    const answer = http.clean(await provider.sync({ credentials: values, options, http, range, older, now: started }));
    const result = readResult(answer, { range, billing: provider.billing });
    app.clockOff = http.clockOff ?? app.clockOff;
    const context = { trigger, range, started: right(started), now: right(app.now()), sure: http.clockOff !== null, requests: http.requests, asked };

    return store.write(() => {
      if (isGone()) return gone();
      const target = whose(app, provider, account, { key, values, identity: result.identity, entries: result.entries });
      const { outcome, saved } = saveAnswer(store, { id: target.id, provider: account.provider }, result, { ...context, deep: target.fresh || isDeep(account, context.started) });
      return report(outcome, result.gaps[0]?.why, { ...(target.id !== account.id ? { movedTo: store.get('SELECT uid FROM accounts WHERE id = ?', target.id).uid } : {}), added: saved.added, changed: saved.changed, requests: http.requests });
    });
  } catch (err) {
    const cancelled = err.kind === 'cancelled';
    // Mistakes in CostWire itself are shown as they are, with where to report them.
    const said = err.kind ? explain(provider, err) : `CostWire could not read the answer from ${providerName(account.provider)}: ${err.message}`;
    const message = http ? http.say(said) : said;
    if (!err.kind) app.log?.(http ? http.trace(err) : err);
    return store.write(() => {
      if (isGone()) return gone();
      store.insert('syncs', { account_id: account.id, started_at: right(started).toISOString(), finished_at: right(app.now()).toISOString(), trigger, outcome: cancelled ? 'cancelled' : 'error', from_day: range.from, to_day: range.to, detail: JSON.stringify({ message }) });
      if (!cancelled) store.update('account_sync', account.id, { last_attempt_at: right(started).toISOString(), error: message, error_kind: err.kind ?? 'internal', retry_after: err.retryAt ? right(new Date(err.retryAt)).toISOString() : null }, 'account_id');
      return report(cancelled ? 'cancelled' : 'error', message, { kind: err.kind ?? 'internal' });
    });
  } finally {
    store.unlock(lock, owner);
  }
}

/** What the provider needs besides the key. Without it nothing is asked, and the message says where it goes. */
function settingsOf(app, provider, account, key) {
  try {
    return optionsOf(app, provider, JSON.parse(account.config), key);
  } catch (err) {
    const option = err instanceof UserError && provider.options.find((o) => o.name === err.field);
    if (!option) throw err;
    throw Object.assign(new Error(`${err.message} Enter it on the page of this account, under More, Edit${key.store === 'env' && option.env ? `, or set ${envName(option, key.ref)}` : ''}.`), { kind: 'settings' });
  }
}

/**
 * Put away what a provider answered: the charges, the run, and what the account's page shows
 * besides charges. The demo saves its made-up answers with this too. `sure`: the time is the
 * provider's own, and not just what the clock of this computer shows.
 */
export function saveAnswer(store, account, result, { trigger, range, started, now, sure = false, requests, asked, deep }) {
  const syncId = store.insert('syncs', { account_id: account.id, started_at: started.toISOString(), trigger, from_day: range.from, to_day: range.to });
  const saved = saveResult(store, account, result, { syncId, now, sure });
  const outcome = result.gaps.some((g) => !g.minor) || result.rejected.length || saved.partialDays ? 'partial' : 'ok';
  store.update('syncs', syncId, {
    finished_at: now.toISOString(), outcome, added: saved.added, changed: saved.changed, removed: saved.removed,
    detail: JSON.stringify({ requests, revised: saved.revised, gaps: result.gaps, rejected: result.rejected.slice(0, 20), rejectedCount: result.rejected.length }),
  });
  const before = store.get('SELECT state, history_from FROM account_sync WHERE account_id = ?', account.id);
  store.update('account_sync', account.id, {
    last_attempt_at: started.toISOString(), last_good_at: now.toISOString(), error: null, error_kind: null, retry_after: null,
    history_from: result.covered.map((c) => c.from).reduce(minDay, before.history_from),
    state: JSON.stringify({
      quotas: result.quotas, resources: result.resources, gaps: result.gaps, unread: result.unread, rejected: result.rejected.length,
      balances: Object.fromEntries(result.readings.map((r) => [r.unit, { label: r.label, pays: r.pays, after: r.after }])),
      deepAt: deep ? now.toISOString() : JSON.parse(before.state).deepAt, asked, measured: result.spendFromBalance,
    }),
  }, 'account_id');
  return { outcome, saved };
}

// Kinds of source whose ids no two accounts have in common.
const OWN_IDS = new Set(['project', 'workspace', 'api_key', 'subaccount', 'instance']);

/** Whether some charges are for a project or a key that an account knows already, by its id. */
function sharesSource(store, id, entries) {
  const known = new Set(store.all("SELECT kind, ref FROM sources WHERE account_id = ? AND ref <> ''", id).filter((s) => OWN_IDS.has(s.kind)).map((s) => `${s.kind}\n${s.ref}`));
  return known.size > 0 && entries.some((e) => known.has(`${e.source.kind}\n${e.source.ref}`));
}

/**
 * The account an answer belongs to. Normally the one that was read. When a key in the
 * environment (or in a file) was changed outside CostWire, possibly another one.
 */
function whose(app, provider, account, { key, values, identity, entries }) {
  const { store } = app;
  const newKey = keyRecord(app, provider, values, { store: key.store, ref: key.ref });
  const same = newKey.print === key.fingerprint;
  const at = app.now().toISOString();

  if (identity?.unread) {
    if (same) return { id: account.id };
    throw Object.assign(new Error(`The key has changed, and ${provider.name} did not say whose account it opens. CostWire asks again on the next sync.`), { kind: 'unavailable' });
  }
  if (identity) {
    if (account.identity === identity.id) {
      if (!same) useKey(app, account.id, newKey, 'replaced');
      if (identity.label && identity.label !== account.identity_label) store.update('accounts', account.id, { identity_label: identity.label });
      return { id: account.id };
    }
    const other = store.get('SELECT * FROM accounts WHERE provider = ? AND identity = ?', provider.id, identity.id);
    if (!account.identity && same) {
      if (other) throw Object.assign(new Error(`This key opens the same account as “${other.name}”. Join the two, or disconnect one.`), { kind: 'duplicate' });
      setIdentity(app, account.id, identity);
      return { id: account.id };
    }
    if (other) {
      if (currentKey(store, other.id)) throw Object.assign(new Error(`The key now opens “${other.name}”, which is already connected. Disconnect one of them.`), { kind: 'duplicate' });
      hand(other.id);
      return { id: other.id };
    }
    // Nothing was read here yet, such as with a key that was mistyped at first. Or it was, by a
    // CostWire that never asked whose it is, and the bill is split by the same projects or keys.
    if (!account.identity && (!hasHistory(store, account.id) || sharesSource(store, account.id, entries))) {
      useKey(app, account.id, newKey, 'replaced');
      setIdentity(app, account.id, identity);
      return { id: account.id };
    }
    return { id: fresh({ identity: identity.id, label: identity.label, state: 'verified' }), fresh: true };
  }
  if (same) return { id: account.id };
  // An account that never recorded anything has no history to protect.
  if (!hasHistory(store, account.id)) {
    useKey(app, account.id, newKey, 'replaced');
    return { id: account.id };
  }
  return { id: fresh({ state: 'unknown' }), fresh: true };

  function hand(to) {
    store.run("UPDATE credentials SET retired_at = ?, retired_reason = 'other account' WHERE account_id = ? AND retired_at IS NULL", at, account.id);
    store.update('accounts', account.id, { status: 'disconnected', updated_at: at });
    useKey(app, to, newKey, 'replaced');
    store.update('accounts', to, { status: 'active', updated_at: at });
  }
  function fresh(more) {
    // Whoever answered this before did it about another key.
    if (!account.identity) store.update('accounts', account.id, { identity_state: 'unknown' });
    const id = createAccount(app, { provider: provider.id, config: JSON.parse(account.config), environment: account.environment, replaces: account.id, ...more });
    hand(id);
    return id;
  }
}
