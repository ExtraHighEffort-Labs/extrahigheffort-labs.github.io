// Opening, upgrading and writing to the database.
//
// SQLite comes with Node, so there is nothing to install. The file is in WAL mode: the
// dashboard can read while a sync writes, every sync is one transaction, and a process killed
// halfway leaves the last finished state.

import { chmodSync, copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from '../../node/fs.js';
import { randomBytes } from '../../node/crypto.js';
import path from '../../node/path.js';
import { setTimeout as sleep } from '../../node/timers-promises.js';
import { APPLICATION_ID, MIGRATIONS } from './schema.mjs';

// Node 22 and 24 print a warning the first time node:sqlite loads. It is about the module's
// API, not about SQLite, and it would be the first line every user sees. Only that one warning
// is held back.
const emitWarning = process.emitWarning;
process.emitWarning = (warning, ...rest) => {
  if (String(warning?.message ?? warning).includes('SQLite is an experimental feature')) return;
  emitWarning.call(process, warning, ...rest);
};
const sqlite = await import('../../node/sqlite.js');
process.emitWarning = emitWarning;

// Renamed in Node 26.11; the old name still works there, this keeps working if it goes away.
const Database = sqlite.DatabaseSync ?? sqlite.Database;

// How long to wait for another process that is writing, in milliseconds.
const PATIENCE = 10_000;
// A file that is younger than this and empty is one that another CostWire is making right now.
const JUST_MADE = 10_000;

// SQLite adds endings such as "-journal" to a name. What is longer than 260 characters with them,
// Windows only opens in its long form.
const LONG = 200;
const named = (file) => (file.length > LONG ? path.toNamespacedPath(file) : file);

export class StoreError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'StoreError';
    this.code = code;
  }
}

// SQLite's own error numbers, for the few that someone can do something about.
const TROUBLE = {
  5: 'Another CostWire is busy writing. Try again in a moment.',
  8: 'The data folder cannot be written to. Check its permissions.',
  10: 'The disk did not answer as it should. Nothing was saved.',
  11: 'The data file is damaged. Restore a backup with "costwire restore latest", or in the dashboard under Settings, Data and keys.',
  13: 'The disk is full. Nothing was saved.',
  14: 'The data file cannot be opened. Check that the data folder is there and that you may write in it.',
};

/** What a problem with the database means for the person using it, or null when it is a mistake in CostWire. */
export const storeProblem = (err) => (err instanceof StoreError ? err.message : TROUBLE[err?.errcode & 0xff] ?? null);

/** Whether an error means that the file itself is damaged. SQLite only notices when it reads that part of it. */
export const isDamage = (err) => (err instanceof StoreError ? err.code === 'damaged' : [11, 26].includes(err?.errcode & 0xff));

/** What can still be read of a damaged file, or else something in its place. */
export function unlessDamaged(read, other) {
  try {
    return read();
  } catch (err) {
    if (!isDamage(err)) throw err;
    return typeof other === 'function' ? other() : other;
  }
}

/**
 * Open a database, creating or upgrading it as needed.
 *
 * @param {string} file  a path, or ':memory:' (demo and tests)
 * @param {{ readOnly?: boolean, onUpgrade?: (db: object, from: number, to: number) => void, onEmpty?: () => void, migrations?: object[] }} [options]
 *   onUpgrade runs before an existing file is changed, so a copy can be made first. onEmpty runs
 *   when the file was there before and has nothing in it, and can refuse to begin a new one there
 */
export function openStore(file, { readOnly = false, onUpgrade, onEmpty, migrations = MIGRATIONS } = {}) {
  const memory = file === ':memory:';
  const found = memory ? null : statSync(file, { throwIfNoEntry: false });
  if (!memory && !readOnly) mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  if (!memory && !found && readOnly) throw new StoreError(`There is no CostWire data at ${file}.`, 'missing');

  const db = new Database(named(file), { readOnly, timeout: PATIENCE });
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -32000;');
    // Asked before anything is written to it, so that the next start finds it the same.
    if (found && formatOf(db) === 0 && Date.now() - found.mtimeMs > JUST_MADE) onEmpty?.();
    if (!memory && !readOnly) {
      // Deleted rows are overwritten. Otherwise an erased history could still be read from the file.
      db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA secure_delete = ON;');
      mine(file);
    }
    migrate(db, { file, readOnly, onUpgrade, migrations });
  } catch (err) {
    db.close();
    if (/not a database|malformed/i.test(err.message)) {
      throw new StoreError(`${file} is damaged or is not a CostWire database. Restore a backup with "costwire restore latest".`, 'damaged');
    }
    throw err;
  }
  return new Store(db, file, readOnly);
}

/** Which form of the data a database has: how many migrations it went through. */
const formatOf = (db) => db.prepare('PRAGMA user_version').get().user_version;

function migrate(db, { file, readOnly, onUpgrade, migrations }) {
  const version = formatOf(db);
  const latest = migrations.length;
  if (version === latest) return;
  if (version === 0 && db.prepare('SELECT 1 AS yes FROM sqlite_schema LIMIT 1').get()) {
    throw new StoreError(`${file} belongs to another program. Move it somewhere else, or choose another data folder.`, 'foreign');
  }
  if (version > latest) {
    throw new StoreError(`This data was written by a newer version of CostWire (format ${version}, this version reads ${latest}). Update CostWire, or restore a backup made before the update.`, 'newer');
  }
  if (readOnly) throw new StoreError('This data needs an upgrade first. Start CostWire once without read-only mode.', 'upgrade');
  if (version > 0) onUpgrade?.(db, version, latest);

  for (let v = version; v < latest; v++) {
    db.exec('BEGIN IMMEDIATE');
    try {
      // Another process may have upgraded while this one waited for the lock.
      if (formatOf(db) === v) {
        db.exec(migrations[v].sql);
        migrations[v].run?.(db);
        if (v === 0) {
          const put = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
          put.run('created_at', new Date().toISOString());
          put.run('revision', '0');
          // Keys the credential fingerprints, so they mean nothing outside this install.
          put.run('salt', randomBytes(32).toString('hex'));
        }
        db.exec(`PRAGMA user_version = ${v + 1}`);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw new StoreError(`Upgrading the data to format ${v + 1} failed and was undone: ${err.message}`, 'migration');
    }
  }
}

// ---- Copies ----------------------------------------------------------------------------------

/** Only for its owner. Some disks, such as most USB sticks, cannot keep that. "costwire doctor" says so then. */
function mine(file) {
  if (process.platform === 'win32') return;
  try {
    chmodSync(file, 0o600);
  } catch (err) {
    if (!['EPERM', 'EACCES', 'ENOTSUP', 'EINVAL', 'EROFS'].includes(err.code)) throw err;
  }
}

const verdict = (db) => db.prepare('PRAGMA quick_check(1)').get().quick_check;

/**
 * Take the name of a copy that is about to be made. Nobody else can have it as long as the
 * unfinished file is there, which only its owner can open from the first page on.
 */
function reserve(to) {
  const part = `${to}.part`;
  writeFileSync(part, '', { mode: 0o600, flag: 'wx' });
  if (!existsSync(to)) return part;
  rmSync(part, { force: true });
  throw new StoreError(`${to} is there already. Choose another name.`, 'EEXIST');
}

/** Check a copy and give it its name. */
function finish(part, to) {
  const copy = new Database(named(part));
  try {
    copy.exec('PRAGMA journal_mode = DELETE');
    if (verdict(copy) !== 'ok') throw new StoreError(TROUBLE[11], 'damaged');
  } finally {
    copy.close();
  }
  mine(part);
  renameSync(part, to);
}

/**
 * Copy a database while it is in use. The copy is a single file, and it only gets its name once
 * it is complete and SQLite has checked it. It never takes the place of another file: then this
 * fails with the code EEXIST.
 *
 * @param {{ check?: boolean }} [options]  check: false keeps damaged data the way it is
 */
export async function copyStore(db, to, { check = true } = {}) {
  const part = reserve(to);
  try {
    await sqlite.backup(db, named(part));
    if (check) finish(part, to);
    else renameSync(part, to);
  } catch (err) {
    rmSync(part, { force: true });
    throw err;
  }
}

/** The same without waiting, for the moment before an upgrade. */
export function copyStoreNow(db, to) {
  const part = reserve(to);
  try {
    db.prepare('VACUUM INTO ?').run(named(part));
    finish(part, to);
  } catch (err) {
    rmSync(part, { force: true });
    throw err;
  }
}

/**
 * What a database is made of: every table and index as it was made, without the notes in it.
 * SQLite's own (the statistics it keeps, the indexes behind a UNIQUE) say nothing new.
 */
const makeup = (db) => new Map(db.prepare('SELECT type, name, sql FROM sqlite_schema').all()
  .filter((o) => !(o.type === 'index' && o.sql === null) && !(o.type === 'table' && /^sqlite_stat[14]$/.test(o.name)))
  .map((o) => [`${o.type} ${o.name}`, String(o.sql).replace(/--[^\n]*/g, '').replace(/\s+/g, ' ')]));

/**
 * Something in a file to restore that no CostWire made, or null. A view in the place of a table,
 * or a trigger, could make it say anything, today and after every sync.
 */
function strangeIn(db) {
  const format = formatOf(db);
  if (format > MIGRATIONS.length) return null; // from a newer CostWire, which openStore() says
  const fresh = new Database(':memory:');
  try {
    for (const { sql, run } of MIGRATIONS.slice(0, format)) {
      fresh.exec(sql);
      run?.(fresh);
    }
    const known = makeup(fresh);
    const there = makeup(db);
    return [...there.keys()].find((name) => there.get(name) !== known.get(name)) ?? [...known.keys()].find((name) => !there.has(name)) ?? null;
  } finally {
    fresh.close();
  }
}

/**
 * Get a file ready to be restored: a copy in `folder`, checked and brought to today's format.
 * The file itself is only read. Throws a StoreError when it is not a CostWire database.
 */
export function prepareRestore(file, folder) {
  if (!existsSync(file)) throw new StoreError(`There is no file at ${file}.`, 'missing');
  const part = path.join(folder, `restore-${process.pid}-${newId('r')}.part`);
  const drop = () => { for (const end of ['', '-wal', '-shm', '-journal']) rmSync(`${part}${end}`, { force: true }); };
  try {
    copyFileSync(file, part);
    // A database copied by hand while it was in use keeps its latest changes next to it.
    if (existsSync(`${file}-wal`)) copyFileSync(`${file}-wal`, `${part}-wal`);
    let db;
    try {
      db = new Database(named(part));
      const own = db.prepare('PRAGMA application_id').get().application_id === APPLICATION_ID && formatOf(db) > 0;
      if (!own) throw new StoreError(`${path.basename(file)} is not a CostWire backup.`, 'foreign');
      if (verdict(db) !== 'ok') throw new StoreError(`${path.basename(file)} is damaged and cannot be restored.`, 'damaged');
      const strange = strangeIn(db);
      if (strange) throw new StoreError(`${path.basename(file)} is not as CostWire writes its backups (${strange.slice(0, 80)}), so it is not restored.`, 'foreign');
    } catch (err) {
      if (err instanceof StoreError) throw err;
      throw new StoreError(`${path.basename(file)} is not a CostWire backup.`, 'foreign');
    } finally {
      db?.close();
    }
    const store = openStore(part);
    const about = {
      accounts: store.get('SELECT COUNT(*) AS n FROM accounts').n, charges: store.get('SELECT COUNT(*) AS n FROM entries').n,
      first: store.get('SELECT MIN(day) AS day FROM entries').day, last: store.get('SELECT MAX(day) AS day FROM entries').day,
    };
    // Who was signed in, what was being read and which keys had to go was about that time and that computer.
    store.write(() => {
      for (const table of ['locks', 'loose_keys']) store.run(`DELETE FROM ${table}`);
      store.setSetting('sessions', null);
      // Whoever is reading a provider right now can tell by this that the data is another one.
      store.setMeta('restored', newId('r'));
    });
    store.db.exec('PRAGMA journal_mode = DELETE');
    store.close();
    return { file: part, about, drop };
  } catch (err) {
    drop();
    throw err;
  }
}

/**
 * Put a prepared file in the place of a database. SQLite writes it page by page as one change, so
 * this works while other programs have the database open: they see the old state or the new one.
 */
export async function putBack(prepared, to) {
  const from = new Database(named(prepared), { readOnly: true });
  try {
    for (const until = Date.now() + PATIENCE; ;) {
      try {
        await sqlite.backup(from, named(to));
        return;
      } catch (err) {
        // Somebody else is writing. Before Node 26 that comes as an error with the number 0.
        if (![0, 5, 6].includes(err.errcode)) throw err;
        if (Date.now() > until) throw new StoreError(TROUBLE[5], 'busy');
        await sleep(100);
      }
    }
  } finally {
    from.close();
  }
}

export class Store {
  #statements = new Map();
  #depth = 0;

  constructor(db, file, readOnly) {
    this.db = db;
    this.file = file;
    this.readOnly = readOnly;
  }

  /** The id something gets in links and exports. The demo counts instead, so that its links stay the same. */
  newId(prefix) {
    return newId(prefix);
  }

  /** A prepared statement, kept for the next call. */
  prepare(sql) {
    let statement = this.#statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.#statements.set(sql, statement);
    }
    return statement;
  }

  all(sql, ...params) {
    return this.prepare(sql).all(...params);
  }

  get(sql, ...params) {
    return this.prepare(sql).get(...params);
  }

  run(sql, ...params) {
    return this.prepare(sql).run(...params);
  }

  /** Insert an object as a row and return its id. */
  insert(table, row) {
    const keys = Object.keys(row);
    const sql = `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`;
    return Number(this.run(sql, ...keys.map((k) => row[k] ?? null)).lastInsertRowid);
  }

  update(table, id, row, idColumn = 'id') {
    const keys = Object.keys(row);
    if (!keys.length) return 0;
    return Number(this.run(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE ${idColumn} = ?`, ...keys.map((k) => row[k] ?? null), id).changes);
  }

  /**
   * Run a change as one transaction. Everything in it is saved, or nothing is. Calls inside
   * another transaction join it. With `seen: false` it is a change no page or report could show,
   * so what was worked out before still holds.
   */
  write(fn, { seen = true } = {}) {
    if (this.readOnly) throw new StoreError('This CostWire is read-only.', 'readonly');
    if (this.#depth > 0) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this.#depth++;
    try {
      const result = fn();
      if (result instanceof Promise) throw new TypeError('A transaction cannot wait for anything');
      if (seen) this.run("UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'revision'");
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    } finally {
      this.#depth--;
    }
  }

  /** Whether a change is going on that is not saved yet. */
  get writing() {
    return this.#depth > 0;
  }

  /** Changes with every write from any process that can be seen. Used to know when cached results are old. */
  get revision() {
    return this.get("SELECT value FROM meta WHERE key = 'revision'").value;
  }

  meta(key) {
    return this.get('SELECT value FROM meta WHERE key = ?', key)?.value ?? null;
  }

  setMeta(key, value) {
    this.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, String(value));
  }

  setting(key, fallback = null) {
    const row = this.get('SELECT value FROM settings WHERE key = ?', key);
    return row ? JSON.parse(row.value) : fallback;
  }

  setSetting(key, value) {
    if (value === null || value === undefined) this.run('DELETE FROM settings WHERE key = ?', key);
    else this.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
  }

  /**
   * Take a named lock for a while. Returns false when someone else holds it. The lock runs out
   * by itself, so a crashed process cannot block the next one. One that would last longer than
   * any can was taken while the clock was wrong, and does not count.
   */
  lock(name, owner, ms, now = Date.now()) {
    return this.write(() => {
      const held = this.get('SELECT owner, expires_at FROM locks WHERE name = ?', name);
      if (held && held.owner !== owner && held.expires_at > now && held.expires_at <= now + ms) return false;
      this.run('INSERT INTO locks (name, owner, expires_at) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at', name, owner, now + ms);
      return true;
    }, { seen: false });
  }

  unlock(name, owner) {
    this.write(() => this.run('DELETE FROM locks WHERE name = ? AND owner = ?', name, owner), { seen: false });
  }

  /** 'ok', or a list of problems. */
  check() {
    const problems = [];
    try {
      problems.push(...this.db.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check.replace(/\s+/g, ' ')).filter((t) => t !== 'ok'));
      for (const row of this.db.prepare('PRAGMA foreign_key_check').all()) problems.push(`${row.table} row ${row.rowid} points at a missing ${row.parent}`);
    } catch (err) {
      if (!isDamage(err)) throw err;
      problems.push(err.message);
    }
    return problems.length ? problems : 'ok';
  }

  /**
   * Bring everything into the one file now. SQLite writes changes to a log next to it first, and
   * until then the log can hold what was deleted.
   */
  fold() {
    if (this.readOnly || this.file === ':memory:') return;
    try {
      this.db.exec('PRAGMA busy_timeout = 500; PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // Someone else is still reading. It is done when CostWire stops.
    } finally {
      this.db.exec(`PRAGMA busy_timeout = ${PATIENCE}`);
    }
  }

  close() {
    this.#statements.clear();
    if (!this.db.isOpen) return;
    if (!this.readOnly && this.file !== ':memory:') {
      try {
        this.db.exec('PRAGMA optimize; PRAGMA wal_checkpoint(TRUNCATE);');
      } catch {
        // Someone else is still reading; SQLite folds the log in when they are done.
      }
    }
    this.db.close();
  }
}

/** A short random id: 'prj_4f9k2m8q1x'. */
export function newId(prefix) {
  const alphabet = '0123456789abcdefghjkmnpqrstvwxyz';
  let id = '';
  for (const byte of randomBytes(10)) id += alphabet[byte & 31];
  return `${prefix}_${id}`;
}
