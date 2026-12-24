// The keys of accounts: where a new one goes, which one an account is read with, and getting rid
// of one that no account needs any more.
//
// A place where keys are kept can refuse to delete one: its file is open in another program, or
// the keyring is locked. So an account lets go of its key in the same step in which the key is put
// on a list, and the key leaves that list when it is really gone. CostWire tries again by itself,
// and says so as long as there is one.

import { fingerprint, hintOf } from '../secrets/index.mjs';
import { wayFor } from '../providers/contract.mjs';
import { PROVIDERS } from '../providers/index.mjs';
import { newId } from '../store/db.mjs';
import { UserError } from './errors.mjs';

const stamp = (app) => app.now().toISOString();

export const currentKey = (store, account) => store.get('SELECT * FROM credentials WHERE account_id = ? AND retired_at IS NULL', account);

/** What is remembered about a key: where it is, what kind it is, how to know it again. Never the key. */
export function keyRecord({ store }, provider, values, place) {
  const way = wayFor(provider, values);
  return { ...place, print: fingerprint(store.meta('salt'), provider.id, values), type: way.type, hint: hintOf(way.fields, values) };
}

/**
 * Is this what the account was connected with? Data can be changed outside CostWire, and then an
 * account must not send the key of another provider to its own. A key in the environment, or in
 * keys.json of 0.1.0, may be another one by now: those files belong to their owner.
 */
export function isItsKey(app, provider, values, key) {
  if (key.store === 'env') return true;
  if (key.ref.startsWith('legacy:')) return key.ref === `legacy:${provider.id}`;
  return keyRecord(app, provider, values, key).print === key.fingerprint;
}

/** The variables that hold a key of this account now, also when it is not read any more. */
export function variablesOf(app, account) {
  const provider = PROVIDERS.get(account.provider);
  if (!provider) return null;
  const prints = new Set(app.store.all('SELECT fingerprint FROM credentials WHERE account_id = ?', account.id).map((c) => c.fingerprint));
  const names = app.secrets.inEnvironment(provider).filter(({ ref, values }) => prints.has(keyRecord(app, provider, values, { store: 'env', ref }).print)).flatMap((c) => c.names);
  return names.length ? names.join(', ') : null;
}

// ---- Letting go of one -----------------------------------------------------------------------

const inUse = (store, key) => Boolean(store.get('SELECT 1 AS yes FROM credentials WHERE store = ? AND ref = ? AND retired_at IS NULL', key.store, key.ref));

const list = (app, { store, ref }, spare = 0) => app.store.run(
  'INSERT INTO loose_keys (store, ref, since, spare) VALUES (?, ?, ?, ?) ON CONFLICT (store, ref) DO UPDATE SET spare = MIN(spare, excluded.spare)', store, ref, stamp(app), spare);

/** Stop using the key of an account. Part of a change; dropKeys() deletes it afterwards. */
export function retireKey(app, account, reason) {
  const key = currentKey(app.store, account);
  if (!key) return;
  app.store.update('credentials', key.id, { retired_at: stamp(app), retired_reason: reason });
  if (key.store !== 'env') list(app, key); // what is in the environment is not CostWire's to delete
}

/** Point an account at a credential that is already stored. The one before it is retired. */
export function useKey(app, account, { store, ref, print, type, hint }, reason = 'replaced') {
  retireKey(app, account, reason);
  app.store.insert('credentials', { account_id: account, store, ref, fingerprint: print, type, hint, added_at: stamp(app) });
  app.store.run('UPDATE account_sync SET error = NULL, error_kind = NULL, retry_after = NULL WHERE account_id = ?', account);
}

/**
 * Delete the keys that nobody needs any more.
 *
 * @param {{ spare?: boolean }} [options]  spare: also those that belong to no account since a backup was put back
 * @returns {Promise<string|null>}  why one is still there, or null when all of them are gone
 */
export async function dropKeys(app, { spare = false } = {}) {
  const { store } = app;
  if (store.readOnly) return null;
  let kept = null;
  for (const key of store.all('SELECT store, ref, spare FROM loose_keys')) {
    if (key.spare && !spare) continue;
    if (!inUse(store, key)) {
      try {
        await app.secrets.remove(key.store, key.ref);
      } catch (err) {
        if (err.name !== 'SecretError') app.log?.(err);
        kept ??= err.name === 'SecretError' ? err.message : `${app.secrets.name(key.store)} did not delete it.`;
        continue;
      }
    }
    store.write(() => store.run('DELETE FROM loose_keys WHERE store = ? AND ref = ?', key.store, key.ref));
  }
  return kept;
}

/** Every key this data knows of, to be compared with after a backup was put in its place. */
export const knownKeys = (store) => store.all("SELECT store, ref, 1 AS spare FROM credentials WHERE retired_at IS NULL AND store <> 'env' UNION ALL SELECT store, ref, spare FROM loose_keys");

/** After a backup was put back: the keys that only the data before it knew belong to nobody now. */
export function keepTrack(app, known) {
  app.store.run('DELETE FROM loose_keys');
  for (const key of known) if (!inUse(app.store, key)) list(app, key, key.spare);
}

// ---- Where they are kept ---------------------------------------------------------------------

/** The place for a new key: the one somebody chose, or else the encrypted one. */
export async function chooseStore(app, wanted) {
  const { stores, default: best } = await app.secrets.describe();
  const id = wanted ?? best;
  if (!id) {
    throw new UserError('This computer has no keyring CostWire can use. Choose where to keep the key: in a plain text file, or in an environment variable you set yourself.', { code: 'choose_store', status: 409, ask: { kind: 'choose_store', stores } });
  }
  const store = stores.find((s) => s.id === id);
  if (!store?.available) throw new UserError(`${app.secrets.name(id)} is not available on this computer.`, { code: 'choose_store', status: 409, ask: { kind: 'choose_store', stores } });
  return id;
}

/** Move keys from a plain text file (or 0.1.0's keys.json) into the encrypted store. */
export async function protectKeys(app) {
  const { default: best } = await app.secrets.describe();
  if (!best) throw new UserError('This computer has no encrypted store CostWire can use.', { code: 'choose_store', status: 409 });
  const { store } = app;
  const keys = store.all("SELECT * FROM credentials WHERE store = 'file' AND retired_at IS NULL");
  const { found } = await app.secrets.getMany(keys.map((k) => ({ id: k.id, store: k.store, ref: k.ref })));
  let moved = 0;
  for (const key of keys) {
    if (!found.has(key.id)) continue;
    const ref = newId('key');
    await app.secrets.set(best, ref, found.get(key.id));
    store.write(() => {
      store.update('credentials', key.id, { store: best, ref });
      list(app, key);
    });
    moved++;
  }
  return { moved, store: best, kept: await dropKeys(app) };
}
