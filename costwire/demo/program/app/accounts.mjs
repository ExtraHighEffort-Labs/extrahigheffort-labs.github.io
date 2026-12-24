// Accounts: connecting them, changing their key, and never mixing up two of them.
//
// Three things are kept apart. A provider is a company. An account is a wallet or an
// organization there, with a history of its own. A credential is only a way in, and may be
// replaced by one that opens a different account. So before a new key touches a history:
//
//   the provider names the account, and it is the same one   → the history goes on
//   the provider names another account                       → that account gets its own history
//   the provider cannot say                                  → the user is asked, or, when nobody
//                                                              is there to ask, it starts fresh
//
// Starting fresh is always safe: two histories can be joined later, and no spend is made up
// from the difference between two unrelated balances.

import { reach } from '../engine/balance.mjs';
import { parseAmount } from '../engine/money.mjs';
import { dayOf, isDay, isMoment, minDay } from '../engine/days.mjs';
import { readUnit } from '../engine/units.mjs';
import { wayFor, waysIn } from '../providers/contract.mjs';
import { OWN, PROVIDERS, providerName, RETIRED } from '../providers/index.mjs';
import { createHttp } from '../sync/http.mjs';
import { newId } from '../store/db.mjs';
import { countFiles, deriveSpend, isMeasured, lastReadings } from '../store/ledger.mjs';
import { envName } from '../secrets/index.mjs';
import { notFound, UserError } from './errors.mjs';
import { chooseStore, currentKey, dropKeys, keyRecord, retireKey, useKey } from './keys.mjs';

const ENVIRONMENTS = new Set(['production', 'staging', 'development']);
const LIVE = new Set(['active', 'paused']);

const row = (store, id) => store.get('SELECT * FROM accounts WHERE id = ?', id);
const rowByUid = (store, uid) => store.get('SELECT * FROM accounts WHERE uid = ?', String(uid ?? ''));
export const findAccount = (app, uid) => rowByUid(app.store, uid) ?? (() => { throw notFound('This account'); })();

const stamp = (app) => app.now().toISOString();

/** A provider CostWire knows, or a service somebody added files of. */
export const isProvider = (store, id) => PROVIDERS.has(id) || RETIRED.has(id) || (String(id).startsWith(OWN) && Boolean(store.get('SELECT 1 AS yes FROM accounts WHERE provider = ?', id)));

/** An account that never had a key: what it spent comes from files (see imports.mjs). */
export const fromFiles = (store, account) => account.status === 'file' || (account.status === 'archived' && !store.get('SELECT 1 AS yes FROM credentials WHERE account_id = ?', account.id)
  && Boolean(store.get("SELECT 1 AS yes FROM imports WHERE account_id = ? AND kind = 'charges'", account.id)));

/** Whether any of its files counts right now. */
export const hasFiles = (store, id) => Boolean(store.get("SELECT 1 AS yes FROM imports WHERE account_id = ? AND kind = 'charges' AND undone_at IS NULL", id));

/** Whether anything is known about what an account cost, or had left. */
export const hasHistory = (store, id) => ['coverage', 'readings', 'entries'].some((table) => Boolean(store.get(`SELECT 1 AS yes FROM ${table} WHERE account_id = ? LIMIT 1`, id)));

/**
 * Accounts that are not read any more, with a history nobody knows the owner of: a key opened them
 * that said nothing about it, or they came from 0.1.0, which never asked. A new key may well be for
 * one of them. Added next to it, every day that both know would count twice.
 */
const ownerless = (store, accounts) => accounts.filter((a) => !LIVE.has(a.status) && !a.identity && !fromFiles(store, a) && hasHistory(store, a.id));

/**
 * 'DeepSeek', then 'DeepSeek 2', … Never the name the provider has for the owner, which can be an
 * e-mail address: an account's name is in reports, and in a copy that others look at.
 */
function freeName(store, provider, wanted) {
  const taken = new Set(store.all('SELECT name FROM accounts').map((r) => r.name.toLowerCase()));
  const base = String(wanted ?? '').trim().slice(0, 80) || providerName(provider);
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
}

export function createAccount(app, { provider, name, identity = null, label = null, state = 'unknown', config = {}, environment = null, status = 'active', replaces = null }) {
  const at = stamp(app);
  const id = app.store.insert('accounts', {
    uid: app.store.newId('acc'), provider, name: freeName(app.store, provider, name), identity, identity_label: label, identity_state: state,
    environment, status, config: JSON.stringify(config), replaces, created_at: at, updated_at: at,
  });
  app.store.insert('account_sync', { account_id: id });
  return id;
}

export const setIdentity = (app, account, identity) =>
  app.store.update('accounts', account, { identity: identity.id, identity_label: identity.label ?? null, identity_state: 'verified', updated_at: stamp(app) });

// ---- Reading a form --------------------------------------------------------------------------

function readFields(provider, values) {
  const out = {};
  const way = wayFor(provider, values);
  for (const f of way.fields) {
    const value = String(values?.[f.name] ?? '').trim();
    if (!value) throw new UserError(`${f.label} is missing.`, { field: f.name });
    if (value.length > 20_000) throw new UserError(`${f.label} is too long.`, { field: f.name });
    out[f.name] = value;
  }
  const problem = way.problem?.(out);
  if (problem) throw new UserError(problem, { code: 'wrong_key', field: way.fields[0].name });
  return out;
}

export function readOptions(provider, options) {
  const out = {};
  for (const o of provider.options) {
    const value = String(options?.[o.name] ?? '').trim();
    if (!value && o.required) throw new UserError(`${o.label} is missing.`, { field: o.name });
    if (o.kind === 'switch') {
      if (/^(y|yes|true|on|1)$/i.test(value)) out[o.name] = 'yes';
    } else if (value) {
      if (o.choices && !o.choices.some((c) => c.value === value)) throw new UserError(`${o.label} is one of: ${o.choices.map((c) => c.value).join(', ')}.`, { field: o.name });
      out[o.name] = value.slice(0, 500);
    }
  }
  return out;
}

const readEnvironment = (value) => {
  if (value === undefined || value === null || value === '') return null;
  if (!ENVIRONMENTS.has(value)) throw new UserError('An environment is production, staging or development.', { field: 'environment' });
  return value;
};

/**
 * The options that are set in the environment, next to the key of an account and under the same
 * name: TWILIO_MAIN_ONLY__SHOP belongs to TWILIO_API_KEY__SHOP, and to no other account.
 *
 * @returns {Map<string, { variable: string, value: string }>}
 */
export function outsideOptions(app, provider, key) {
  const set = key?.store === 'env' ? provider.options.map((o) => [o.name, o.env ? envName(o, key.ref) : '']).map(([name, variable]) => [name, { variable, value: app.env[variable]?.trim() ?? '' }]) : [];
  return new Map(set.filter(([, { value }]) => value));
}

/** The options an account is read with. What the environment says comes before what was set in the dashboard. */
export const optionsOf = (app, provider, config, key) =>
  readOptions(provider, { ...config.options, ...Object.fromEntries([...outsideOptions(app, provider, key)].map(([name, { value }]) => [name, value])) });

/** An account in a question: by its name and, where that does not say it already, by whose it is. */
const known = ({ name, identity_label: label }) => `“${name}”${label && !name.toLowerCase().includes(label.toLowerCase()) ? ` (${label})` : ''}`;

/** A better sentence than the raw error, when the adapter has one. */
export function explain(provider, err) {
  let text = null;
  try {
    text = provider?.explain?.(err) ?? null;
  } catch {
    // An adapter that trips over its own error must not hide the real one.
  }
  return text ?? err.message;
}

export function openHttp(app, provider, credentials, signal) {
  if (app.demo) throw new UserError('This is the demo. It never contacts a provider.', { code: 'demo', status: 403 });
  const open = new Set(waysIn(provider).flatMap((way) => way.fields).filter((f) => f.secret === false).map((f) => f.name));
  return createHttp({
    hosts: provider.hosts,
    secrets: Object.values(credentials),
    open: Object.entries(credentials).filter(([name]) => open.has(name)).map(([, value]) => value),
    signal,
    transport: app.transport,
    timeoutMs: provider.timing.timeoutMs,
    perSecond: provider.timing.perSecond,
    clock: () => app.now().getTime(),
    ...(app.wait ? { wait: app.wait } : {}),
  });
}

async function checkKey(app, provider, credentials, options, today) {
  const http = openHttp(app, provider, credentials, AbortSignal.timeout(45_000));
  try {
    const checked = http.clean(await provider.check({ credentials, options, http, now: app.now(), range: { from: today, to: today } }));
    const identity = checked?.identity?.id ? { id: String(checked.identity.id), label: checked.identity.label ? String(checked.identity.label) : null } : null;
    return { identity, warnings: checked?.warnings ?? [] };
  } catch (err) {
    if (err instanceof UserError) throw err;
    // A mistake in CostWire goes to the log as it is, only without the key.
    if (err.name !== 'ProviderError') throw Object.assign(new Error(http.say(err.message)), { stack: http.trace(err) });
    throw new UserError(http.say(explain(provider, err)), { code: err.kind === 'auth' || err.kind === 'permission' ? 'refused' : 'check_failed', status: 422 });
  }
}

// ---- Connecting ------------------------------------------------------------------------------

/**
 * Connect a key: to a new account, or to the one it turns out to belong to.
 *
 * @param {object} input
 * @param {string} input.provider
 * @param {Record<string, string>} input.values   the credential's fields
 * @param {Record<string, string>} [input.options]
 * @param {string} [input.name]
 * @param {string} [input.environment]
 * @param {string} [input.store]     where to keep the key; the encrypted store when left out
 * @param {string} [input.account]   uid of the account whose key is being replaced
 * @param {'replace'|'same'|'different'} [input.answer]  the user's answer to an earlier question
 */
export async function connect(app, input) {
  const { store } = app;
  const provider = PROVIDERS.get(input.provider);
  if (!provider) throw new UserError('CostWire cannot connect to this provider.', { code: 'unknown_provider' });
  const values = readFields(provider, input.values);
  const options = readOptions(provider, input.options);
  const environment = readEnvironment(input.environment);
  const where = await chooseStore(app, input.store);

  const { identity, warnings } = await checkKey(app, provider, values, options, dayOf(app.now()));
  const ref = newId('key');
  const settle = () => {
    const key = keyRecord(app, provider, values, { store: where, ref });
    const target = input.account ? findAccount(app, input.account) : null;
    if (target && target.provider !== provider.id) throw new UserError(`${target.name} is a ${providerName(target.provider)} account.`);
    return { key, plan: decide(app, { provider, identity, print: key.print, target, answer: input.answer }) };
  };
  settle(); // what has to be asked is asked before the key is kept

  await app.secrets.set(where, ref, values);
  let id;
  let created;
  try {
    id = store.write(() => {
      // Again, because the accounts can have changed while the key was put away.
      const { key, plan } = settle();
      created = !plan.account;
      const account = plan.account ?? createAccount(app, {
        provider: provider.id, name: input.name ?? null, config: { options }, environment, replaces: plan.replaces ?? null,
        ...(identity ? { identity: identity.id, label: identity.label, state: 'verified' } : { state: plan.replaces ? 'confirmed' : 'unknown' }),
      });
      useKey(app, account, key);
      if (plan.account) {
        if (identity) setIdentity(app, account, identity);
        else if (plan.confirmed) store.update('accounts', account, { identity_state: 'confirmed' });
        const config = { ...JSON.parse(row(store, account).config), ...(input.options ? { options } : {}) };
        store.update('accounts', account, { status: 'active', config: JSON.stringify(config), updated_at: stamp(app) });
      }
      if (plan.replaces) {
        store.update('accounts', plan.replaces, { status: 'disconnected', updated_at: stamp(app) });
        retireKey(app, plan.replaces, 'replaced');
        setApart(store, plan.replaces);
      }
      return account;
    });
  } catch (err) {
    await app.secrets.remove(where, ref).catch(() => {});
    throw err;
  }
  return { account: row(store, id).uid, created, warnings, kept: await dropKeys(app) };
}

// Which account a key goes to. Throws a question when only the user can know.
function decide(app, { provider, identity, print, target, answer }) {
  const { store } = app;
  const ask = (kind, message, about) => new UserError(message, { code: 'question', status: 409, ask: { kind, account: about.uid, name: about.name, balance: balanceText(store, about.id) } });
  const askAboutFiles = (about) => ask('from_files', `“${about.name}” holds charges you added from files. Are they from the account of this key? Then the two become one, and no day is counted twice.`, about);
  const askWhose = (about) => ask('same_account', `Nobody wrote down whose account “${about.name}” is. Is it the one this key opens${identity.label ? ` (${identity.label})` : ''}? Then its history goes on, and no day is counted twice.`, about);
  const accounts = store.all('SELECT * FROM accounts WHERE provider = ? ORDER BY id', provider.id);

  if (identity) {
    const owner = accounts.find((a) => a.identity === identity.id);
    if (owner) {
      if (target && target.id !== owner.id && answer !== 'replace') {
        throw ask('replace_key', `This key belongs to ${known(owner)}, which is a different account than ${known(target)}. Use it for “${owner.name}”?`, owner);
      }
      if (!target && LIVE.has(owner.status) && currentKey(store, owner.id) && answer !== 'replace') {
        throw ask('replace_key', `${known(owner)} is already connected. Use this key for it from now on?`, owner);
      }
      return { account: owner.id };
    }
    // The same key before the provider could say whose it is.
    const same = accountByKey(store, provider.id, print);
    if (same && !same.identity && (!target || target.id === same.id)) return { account: same.id };
    // What was recorded before anybody could say whose it is, by a key that may be this one: 0.1.0
    // read these accounts, or the key of one that is still connected never worked here.
    const before = target ? null : ownerless(store, accounts).at(-1) ?? accounts.find((a) => LIVE.has(a.status) && !a.identity && hasHistory(store, a.id));
    if (before && answer !== 'different') {
      if (answer === 'same') return { account: before.id };
      throw askWhose(before);
    }
    const files = target ? null : accounts.find((a) => a.status === 'file');
    if (files && answer !== 'different') {
      if (answer === 'same') return { account: files.id };
      throw askAboutFiles(files);
    }
    if (!target) return {};
    if (target.identity) {
      if (answer !== 'different') throw ask('new_account', `This key belongs to a different account${identity.label ? ` (${identity.label})` : ''}, not to ${known(target)}. Add it as an account of its own? “${target.name}” is disconnected and keeps its history.`, target);
      return { replaces: target.id };
    }
  } else {
    const same = accountByKey(store, provider.id, print);
    if (same && (!target || target.id === same.id)) return { account: same.id };
    if (same && answer !== 'replace') throw ask('replace_key', `This key is already used by “${same.name}”. Keep it there?`, same);
    if (same) return { account: same.id };
  }

  // Nobody but the user can tell. Without a target, the account to ask about is one that was
  // disconnected and could be what this key reconnects.
  const about = target ?? accounts.filter((a) => (a.status === 'file' && hasHistory(store, a.id)) || ownerless(store, [a]).length).at(-1);
  if (!about || !hasHistory(store, about.id)) return about && target ? { account: about.id } : {};
  if (answer === 'same') return { account: about.id, confirmed: true };
  if (answer === 'different') return target && target.status !== 'file' ? { replaces: target.id } : {};
  if (about.status === 'file') throw askAboutFiles(about);
  if (identity) throw askWhose(about);
  throw ask('same_account', `${provider.name} does not say which account a key belongs to. Is this the same account as “${about.name}”?`, about);
}

const accountByKey = (store, provider, print) => store.get(
  `SELECT a.* FROM credentials c JOIN accounts a ON a.id = c.account_id WHERE a.provider = ? AND c.fingerprint = ? ORDER BY c.retired_at IS NOT NULL, c.id DESC LIMIT 1`, provider, print);

// The last balance of an account, to help someone recognize it.
function balanceText(store, id) {
  return lastReadings(store, id).filter((r) => r.balance !== null).map((r) => ({ unit: r.unit, amount: r.balance, at: r.until }));
}

// ---- Keys from the environment ---------------------------------------------------------------

/**
 * Make sure every key in the environment has an account. A key whose value changed is left to
 * the next sync, which finds out whose it is before saving anything (see sync/run.mjs).
 *
 * As long as files of 0.1.0 could not be read, this waits: accounts from here would take the place
 * of the ones in those files, and the old data would stay out for good.
 *
 * @returns {Array<{ provider: string, name: string, key: string, message: string, needs: string|null }>}
 *   keys that cannot be used yet, because a setting they need is not there
 */
export function adoptEnvironment(app) {
  const waiting = [];
  if (app.demo || app.readOnly || isHeldBack(app)) return waiting;
  const { store } = app;
  for (const provider of PROVIDERS.values()) {
    for (const { ref, values, names } of app.secrets.inEnvironment(provider)) {
      const key = keyRecord(app, provider, values, { store: 'env', ref });
      if (!placeFor(app, provider, key)) continue;
      try {
        optionsOf(app, provider, {}, key);
      } catch (err) {
        const option = provider.options.find((o) => o.name === err.field && o.env);
        waiting.push({ provider: provider.id, name: provider.name, key: names[0], message: err.message, needs: option ? envName(option, ref) : null });
        continue;
      }
      store.write(() => {
        // Asked again, now that nobody else can write: another CostWire may have started just now.
        const place = placeFor(app, provider, key);
        if (!place) return;
        const id = place.account ?? createAccount(app, { provider: provider.id, name: ref ? `${provider.name} ${ref.toLowerCase().replace(/_/g, ' ')}` : null, replaces: place.replaces });
        useKey(app, id, key);
        store.update('accounts', id, { status: 'active' });
      });
    }
  }
  return waiting;
}

/** Whether the keys in the environment have to wait for files of 0.1.0 (see start.mjs). */
export const isHeldBack = (app) => ['damaged', 'failed'].includes(app.startup?.legacy?.state);

/** The account a key from the environment goes to, or what a new one may take over from. Null when there is nothing to do. */
function placeFor({ store }, provider, { ref, print }) {
  const all = store.all('SELECT * FROM accounts WHERE provider = ? ORDER BY id', provider.id);
  const accounts = all.filter((a) => a.status !== 'archived');
  const keys = new Map(accounts.map((a) => [a.id, currentKey(store, a.id)]));
  if (accounts.some((a) => keys.get(a.id)?.store === 'env' && keys.get(a.id).ref === ref)) return null;
  // Keys added in the dashboard win over the variable without a name, as they did in 0.1.0.
  if (!ref && accounts.some((a) => keys.get(a.id))) return null;
  const used = accountByKey(store, provider.id, print);
  if (used) return used.status === 'active' && !keys.get(used.id) ? { account: used.id } : null; // else it was disconnected on purpose, or got another key in the dashboard
  // 0.1.0 had one key for each provider, in the variable without a name. Its account waits for that
  // key when it was brought in without one.
  const neverHadOne = (a) => a.status === 'disconnected' && !store.get('SELECT 1 AS yes FROM credentials WHERE account_id = ? LIMIT 1', a.id);
  const empty = ref ? null : accounts.find((a) => !a.identity && !keys.get(a.id) && (a.status === 'active' || neverHadOne(a)));
  if (empty) return { account: empty.id };
  // Nobody is here to ask whether that history, or files about this provider, are from the same account.
  return { account: null, replaces: (ownerless(store, all).at(-1) ?? accounts.find((a) => a.status === 'file'))?.id ?? null };
}

/**
 * Accounts that a key in the environment made and that were never read. Data of 0.1.0 can still be
 * brought in next to them: it takes them over.
 */
export const untouched = (store) => store.all(`SELECT a.*, c.ref FROM accounts a JOIN credentials c ON c.account_id = a.id AND c.retired_at IS NULL AND c.store = 'env'
  JOIN account_sync s ON s.account_id = a.id WHERE s.last_good_at IS NULL ORDER BY a.id`).filter((a) => !hasHistory(store, a.id));

/** Whether data of 0.1.0 can come in without anything being counted twice: it was not here yet, and nothing else is. */
export const hasRoomForOld = (store) => !store.get("SELECT 1 AS yes FROM imports WHERE kind = 'legacy' AND undone_at IS NULL")
  && store.get('SELECT COUNT(*) AS n FROM accounts').n === untouched(store).length;

// ---- Changing an account ---------------------------------------------------------------------

export function updateAccount(app, uid, patch) {
  const account = findAccount(app, uid);
  const change = {};
  if (patch.name !== undefined) {
    const name = String(patch.name).trim().slice(0, 80);
    if (!name) throw new UserError('An account needs a name.', { field: 'name' });
    change.name = name;
  }
  if (patch.environment !== undefined) change.environment = readEnvironment(patch.environment);
  if (patch.lowBalance !== undefined) {
    change.low_balance = patch.lowBalance === null || patch.lowBalance === '' ? null : String(positive(patch.lowBalance, 'lowBalance'));
  }
  if (patch.paused !== undefined) {
    if (!LIVE.has(account.status)) throw new UserError('Connect this account first.');
    change.status = patch.paused ? 'paused' : 'active';
  }
  if (patch.archived !== undefined) {
    if (patch.archived && LIVE.has(account.status)) throw new UserError('Disconnect this account before archiving it.');
    const filed = fromFiles(app.store, account);
    if (!patch.archived && filed && !hasFiles(app.store, account.id)) throw new UserError('None of its files counts right now. Put one back, or read another.');
    change.status = patch.archived ? 'archived' : filed ? 'file' : 'disconnected';
  }
  if (patch.options !== undefined) {
    if (typeof patch.options !== 'object' || !patch.options || Array.isArray(patch.options)) throw new UserError('Send the options as an object.', { field: 'options' });
    const provider = PROVIDERS.get(account.provider);
    if (provider) {
      const outside = outsideOptions(app, provider, currentKey(app.store, account.id));
      const fixed = Object.keys(patch.options).find((name) => outside.has(name));
      if (fixed) throw new UserError(`This is set by ${outside.get(fixed).variable}. Change it there.`, { field: fixed });
      const options = optionsOf(app, provider, patch, currentKey(app.store, account.id));
      for (const name of outside.keys()) delete options[name];
      change.config = JSON.stringify({ ...JSON.parse(account.config), options });
    }
  }
  app.store.write(() => {
    app.store.update('accounts', account.id, { ...change, updated_at: stamp(app) });
    if (change.name && account.provider.startsWith(OWN)) renameService(app.store, account.provider, change.name);
  });
  return account.uid;
}

/** A service nobody but its owner named: the name of its account is its name everywhere. */
function renameService(store, old, name) {
  if (store.get('SELECT COUNT(*) AS n FROM accounts WHERE provider = ?', old).n > 1) return;
  store.run('UPDATE accounts SET provider = ? WHERE provider = ?', `${OWN}${name}`, old);
  for (const table of ['credits', 'budgets']) store.run(`UPDATE ${table} SET target = ? WHERE scope = 'provider' AND target = ?`, `${OWN}${name}`, old);
}

function positive(value, field) {
  let amount;
  try {
    amount = parseAmount(value);
  } catch {
    throw new UserError('Enter an amount, like 25 or 12.50.', { field });
  }
  if (amount < 0n) throw new UserError('The amount cannot be negative.', { field });
  return amount;
}

/**
 * Stop reading an account and forget its key. Everything it recorded stays.
 *
 * @returns {Promise<{ account: string, kept: string|null }>}  kept: why its key could not be deleted yet
 */
export async function disconnect(app, uid) {
  const account = findAccount(app, uid);
  if (account.status === 'file') throw new UserError(`${account.name} has no key. What it spent comes from files.`);
  app.store.write(() => {
    retireKey(app, account.id, 'disconnected');
    app.store.update('accounts', account.id, { status: 'disconnected', updated_at: stamp(app) });
  });
  return { account: account.uid, kept: await dropKeys(app) };
}

/** Delete an account with everything it recorded. The only action that deletes history. */
export async function eraseAccount(app, uid, { confirm }) {
  const account = findAccount(app, uid);
  if (confirm !== account.name) throw new UserError(`Type the account's name, ${account.name}, to erase its history.`, { code: 'confirm', field: 'confirm' });
  const saved = await app.backup('before-erase');
  app.store.write(() => {
    const { id } = findAccount(app, uid); // its number can be another one, if a backup was put back meanwhile
    retireKey(app, id, 'erased');
    // Credits know an account and its sources by their numbers, budgets by its uid.
    app.store.run("DELETE FROM credits WHERE scope = 'source' AND target IN (SELECT CAST(id AS TEXT) FROM sources WHERE account_id = ?)", id);
    app.store.run("DELETE FROM credits WHERE scope = 'account' AND target = ?", String(id));
    app.store.run("DELETE FROM budgets WHERE scope = 'account' AND target = ?", uid);
    app.store.run('DELETE FROM accounts WHERE id = ?', id);
  });
  app.store.fold();
  return { backup: saved, kept: await dropKeys(app) };
}

// ---- Who is who ------------------------------------------------------------------------------

/**
 * Accounts where only the user can say if they are the same as another one: a key changed and the
 * provider does not tell whose the new one is, nobody knows whose the history before it was, or
 * there are files about the same provider.
 *
 * files: the other one is known from files. told: it is known whose the new one is. twice: some day
 * was charged in both.
 */
export const openQuestions = (store) => store.all(
  `SELECT a.id, a.uid, a.name, a.provider, o.uid AS old_uid, o.name AS old_name, o.status = 'file' AS files, a.identity IS NOT NULL AS told,
     EXISTS (SELECT 1 FROM coverage c WHERE c.account_id = a.id
       AND EXISTS (SELECT 1 FROM entries WHERE account_id = a.id AND day = c.day AND origin <> 'balance')
       AND EXISTS (SELECT 1 FROM entries WHERE account_id = o.id AND day = c.day AND origin <> 'balance')) AS twice
   FROM accounts a JOIN accounts o ON o.id = a.replaces
   WHERE (a.identity_state = 'unknown' OR o.status = 'file' OR (o.identity IS NULL AND o.identity_state = 'unknown')) AND a.status IN ('active', 'paused')`,
).map((q) => ({ ...q, files: q.files === 1, told: q.told === 1, twice: q.twice === 1 }));

/** Somebody said that the account after this one is another one, so it is not asked again. */
const setApart = (store, id) => store.run("UPDATE accounts SET identity_state = 'confirmed' WHERE id = ? AND identity IS NULL", id);

export async function answerIdentity(app, uid, answer) {
  const account = findAccount(app, uid);
  if (!account.replaces) throw new UserError('There is nothing to answer for this account.');
  if (answer === 'different') {
    // Files that turn out to be about something else are no earlier part of this account.
    const files = row(app.store, account.replaces).status === 'file';
    app.store.write(() => {
      app.store.update('accounts', account.id, { identity_state: account.identity ? 'verified' : 'confirmed', ...(files ? { replaces: null } : {}), updated_at: stamp(app) });
      if (!files) setApart(app.store, account.replaces);
    });
    return { account: account.uid };
  }
  if (answer !== 'same') throw new UserError('Answer with same or different.');
  return joinAccounts(app, { from: account.uid, into: row(app.store, account.replaces).uid });
}

/**
 * Join two histories that turn out to be one account. `into` keeps its name, projects and
 * settings; `from` hands over its key, readings and charges, and the credits and budgets entered
 * for it, and is gone afterwards. A backup is made first, because this cannot be taken back otherwise.
 */
export async function joinAccounts(app, { from, into }) {
  const both = () => {
    const a = findAccount(app, into);
    const b = findAccount(app, from);
    if (a.id === b.id) throw new UserError('Choose two different accounts.');
    // Files of a service that CostWire could not read then may belong to an account it reads now.
    if (a.provider !== b.provider && !b.provider.startsWith(OWN)) throw new UserError('Accounts at different providers cannot be the same account.');
    if (a.identity && b.identity && a.identity !== b.identity) throw new UserError(`${providerName(a.provider)} says these are two different accounts, so they cannot be joined.`);
    return [a, b];
  };
  both();
  const saved = await app.backup('before-join');
  const { store } = app;

  store.write(() => {
    const [a, b] = both(); // as they are now
    // What files say is counted again at the end, for the joined account.
    const files = store.get("SELECT MIN(from_day) AS first, MAX(to_day) AS last FROM imports WHERE kind = 'charges' AND account_id IN (?, ?)", a.id, b.id);
    store.run("DELETE FROM entries WHERE account_id IN (?, ?) AND origin = 'import'", a.id, b.id);
    store.run("DELETE FROM coverage WHERE account_id IN (?, ?) AND reason = 'file'", a.id, b.id);
    // Sources with the same provider id are the same source.
    for (const s of store.all('SELECT * FROM sources WHERE account_id = ?', b.id)) {
      const twin = store.get('SELECT id FROM sources WHERE account_id = ? AND kind = ? AND ref = ?', a.id, s.kind, s.ref);
      if (!twin) {
        store.update('sources', s.id, { account_id: a.id });
        continue;
      }
      for (const table of ['entries', 'import_lines']) store.run(`UPDATE ${table} SET source_id = ? WHERE source_id = ?`, twin.id, s.id);
      store.run('UPDATE OR IGNORE revenue_days SET source_id = ? WHERE source_id = ?', twin.id, s.id);
      store.run('UPDATE OR IGNORE source_names SET source_id = ? WHERE source_id = ?', twin.id, s.id);
      if (!store.get('SELECT 1 AS yes FROM assignments WHERE source_id = ?', twin.id)) store.run('UPDATE assignments SET source_id = ? WHERE source_id = ?', twin.id, s.id);
      store.run("UPDATE credits SET target = ? WHERE scope = 'source' AND target = ?", String(twin.id), String(s.id));
    }
    if (!store.get('SELECT 1 AS yes FROM assignments WHERE account_id = ?', a.id)) store.run('UPDATE assignments SET account_id = ? WHERE account_id = ?', a.id, b.id);
    store.run("UPDATE budgets SET target = ? WHERE scope = 'account' AND target = ?", a.uid, b.uid);
    // The same credit for both, at the same time, is one that was entered twice.
    const amount = (credit) => `(SELECT amount FROM credit_amounts WHERE credit_id = ${credit}.id ORDER BY from_day DESC LIMIT 1)`;
    store.run(`DELETE FROM credits WHERE scope = 'account' AND target = ? AND EXISTS (
      SELECT 1 FROM credits AS mine WHERE mine.scope = 'account' AND mine.target = ? AND mine.unit = credits.unit AND mine.period IS credits.period AND mine.every IS credits.every
        AND COALESCE(mine.starts_on, '') <= COALESCE(credits.ends_on, '9999') AND COALESCE(credits.starts_on, '') <= COALESCE(mine.ends_on, '9999')
        AND ${amount('mine')} = ${amount('credits')})`, String(b.id), String(a.id));
    store.run("UPDATE credits SET target = ? WHERE scope = 'account' AND target = ?", String(a.id), String(b.id));
    // Spend measured from balances is worked out again from the joined readings. Spend read from
    // a bill is there twice on days both of them read: the later reading stays.
    const measured = !store.get("SELECT 1 AS yes FROM entries WHERE account_id IN (?, ?) AND origin = 'api' LIMIT 1", a.id, b.id);
    for (const day of store.all('SELECT x.day AS day, x.checked_at AS mine, y.checked_at AS other FROM coverage x JOIN coverage y ON y.day = x.day AND y.account_id = ? WHERE x.account_id = ?', b.id, a.id)) {
      const loser = !measured && day.other > day.mine ? a.id : b.id;
      if (!measured) {
        store.run("DELETE FROM entries WHERE account_id = ? AND day = ? AND origin IN ('api', 'legacy')", loser, day.day);
        store.run('DELETE FROM revenue_days WHERE account_id = ? AND day = ?', loser, day.day);
      }
      store.run('DELETE FROM coverage WHERE account_id = ? AND day = ?', loser, day.day);
    }
    store.run("DELETE FROM entries WHERE account_id = ? AND origin = 'balance'", b.id);
    for (const table of ['entries', 'coverage', 'readings', 'revisions', 'revenue_days', 'syncs', 'imports']) store.run(`UPDATE ${table} SET account_id = ? WHERE account_id = ?`, a.id, b.id);
    store.run('UPDATE OR IGNORE balance_events SET account_id = ? WHERE account_id = ?', a.id, b.id);

    // The newer key opens the account from now on.
    const theirs = currentKey(store, b.id);
    if (theirs) {
      retireKey(app, a.id, 'replaced');
      store.update('credentials', theirs.id, { account_id: a.id });
    }
    const sync = store.get('SELECT * FROM account_sync WHERE account_id = ?', b.id);
    if (sync?.last_good_at) store.update('account_sync', a.id, { last_attempt_at: sync.last_attempt_at, last_good_at: sync.last_good_at, error: sync.error, error_kind: sync.error_kind, state: sync.state }, 'account_id');
    store.run('UPDATE accounts SET replaces = NULL WHERE replaces = ?', b.id);
    store.run('DELETE FROM accounts WHERE id = ?', b.id);
    store.update('accounts', a.id, {
      status: LIVE.has(b.status) ? b.status : a.status, updated_at: stamp(app),
      ...(a.identity ? {} : b.identity ? { identity: b.identity, identity_label: b.identity_label, identity_state: 'verified' } : { identity_state: 'confirmed' }),
    });
    const first = store.get('SELECT MIN(at) AS at FROM readings WHERE account_id = ? AND legacy = 0', a.id)?.at;
    if (measured && first) deriveSpend(store, a.id, { fromDay: dayOf(new Date(first)), now: app.now() });
    if (files.first) countFiles(store, a.id, files.first, files.last, app.now());
  });
  return { account: into, backup: saved, kept: await dropKeys(app) };
}

// ---- Money put in or taken out ---------------------------------------------------------------

const EVENT_KINDS = new Set(['top_up', 'grant', 'refund', 'expiry', 'adjustment']);

/**
 * Record a top-up, grant, refund or expiry the provider does not report. `at` is a moment, or a
 * day on the calendar of whoever made it.
 */
export function addBalanceEvent(app, uid, input) {
  const account = findAccount(app, uid);
  const kind = input.kind ?? 'top_up';
  if (!EVENT_KINDS.has(kind)) throw new UserError('Choose what happened to the balance.', { field: 'kind' });
  const unit = readUnit(input.unit);
  if (!unit) throw new UserError('Choose a currency.', { field: 'unit' });
  if (!isMoment(input.at)) throw new UserError('Enter when this happened.', { field: 'at' });
  const at = isDay(input.at) ? input.at : new Date(input.at).toISOString();
  if (reach(at).own[0] > app.now()) throw new UserError('This is in the future.', { field: 'at' });
  let amount;
  try {
    amount = parseAmount(input.amount);
  } catch {
    throw new UserError('Enter an amount, like 25 or 12.50.', { field: 'amount' });
  }
  if (amount === 0n || (amount < 0n && kind !== 'adjustment')) throw new UserError('Enter an amount above zero.', { field: 'amount' });
  if (kind === 'refund' || kind === 'expiry') amount = -amount;
  return app.store.write(() => {
    const id = app.store.insert('balance_events', { account_id: account.id, unit, at, kind, amount, origin: 'user', note: String(input.note ?? '').slice(0, 300), created_at: stamp(app) });
    remeasure(app, account.id, at);
    return id;
  });
}

const findEntry = (app, account, id) => {
  const event = app.store.get("SELECT id, at FROM balance_events WHERE id = ? AND account_id = ? AND origin = 'user'", Number(id), account.id);
  if (!event) throw notFound('This entry');
  return event;
};

/** Count an entry on its day although the balance shows nothing of it, or leave that to the balance again. */
export function updateBalanceEvent(app, uid, id, input) {
  const account = findAccount(app, uid);
  const event = findEntry(app, account, id);
  if (typeof input.sure !== 'boolean') throw new UserError('Say whether this entry is right.', { field: 'sure' });
  app.store.write(() => {
    app.store.update('balance_events', event.id, { sure: Number(input.sure) });
    remeasure(app, account.id, event.at);
  });
  return event.id;
}

export function removeBalanceEvent(app, uid, id) {
  const account = findAccount(app, uid);
  const event = findEntry(app, account, id);
  app.store.write(() => {
    app.store.run('DELETE FROM balance_events WHERE id = ?', event.id);
    remeasure(app, account.id, event.at);
  });
}

// An entry changes the spend of the whole stretch between two readings, which may have begun days earlier.
function remeasure(app, account, at) {
  if (!isMeasured(app.store, account)) return; // its bill says what was spent
  const from = new Date(reach(at).wide[0]);
  const before = app.store.get('SELECT MAX(until) AS until FROM readings WHERE account_id = ? AND until <= ?', account, from.toISOString())?.until;
  deriveSpend(app.store, account, { fromDay: minDay(dayOf(from), before ? dayOf(new Date(before)) : null), now: app.now() });
}
