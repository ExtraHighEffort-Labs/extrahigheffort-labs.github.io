// One open CostWire: its database, its keys, its clock. Everything else gets this passed in,
// so a test, the demo and the real thing differ only in what is in here.

import { existsSync, mkdirSync, readdirSync, rmSync } from '../../node/fs.js';
import path from '../../node/path.js';
import { copyStore, copyStoreNow, isDamage, openStore, StoreError, unlessDamaged } from '../store/db.mjs';
import { bookShelf } from '../store/book.mjs';
import { countFilesAgain } from '../store/ledger.mjs';
import { openSecrets } from '../secrets/index.mjs';

// How many backups stay. The weekly ones are counted apart, so that they never push out one that
// somebody made, or that was made before something was removed.
const KEEP_WEEKLY = 4;
const KEEP_OTHERS = 20;

/**
 * @param {object} options
 * @param {string|null} options.dataDir   null keeps everything in memory (demo, tests)
 * @param {Record<string, string>} [options.env]
 * @param {boolean} [options.readOnly]
 * @param {boolean} [options.demo]        never reads keys, never contacts a provider
 * @param {() => Date} [options.now]
 * @param {typeof fetch} [options.transport]
 */
export function openApp({ dataDir, env = {}, readOnly = false, demo = false, now = () => new Date(), transport, wait, secrets, log, migrations }) {
  const onDisk = dataDir ? path.join(dataDir, 'costwire.db') : null;
  // Read-only without a database: nothing is written, so what is shown is kept in memory.
  const file = onDisk && (!readOnly || existsSync(onDisk)) ? onDisk : ':memory:';
  const folder = dataDir ? path.join(dataDir, 'backups') : null;
  // By the second, and a later one when that is taken: what is there may be nowhere else.
  const nameFor = (label) => {
    for (let at = now().getTime(); ; at += 1000) {
      const to = path.join(folder, `costwire-${nameOfTime(at)}-${label}.db`);
      if (!existsSync(to) && !existsSync(`${to}.part`)) return to;
    }
  };
  const store = openStore(file, {
    readOnly: readOnly && file === onDisk,
    migrations,
    onUpgrade(db, from) {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      for (;;) {
        try {
          return void copyStoreNow(db, nameFor(`before-format-${from + 1}`));
        } catch (err) {
          if (err.code !== 'EEXIST') throw err; // another CostWire that started just now took that name
        }
      }
    },
    // Such as after a power cut. Taken for a new one, it would look as if nothing had ever been there.
    onEmpty() {
      if (hasBackups(dataDir)) throw new StoreError(`${file} is empty, although there are backups of it. Restore a backup with "costwire restore latest", or delete this file to start from nothing.`, 'damaged');
    },
  });
  if (!store.readOnly && unlessDamaged(() => store.meta('count_files'), null)) countFilesAgain(store, now());
  const whichData = () => unlessDamaged(() => store.meta('restored') ?? '', '');
  let harmed = null;
  const stop = new AbortController();
  const copying = new Set();
  const app = {
    store,
    dataDir,
    file,
    env,
    readOnly,
    demo,
    now,
    transport,
    wait,
    log,
    signal: stop.signal,
    running: null, // the sync of every account, while there is one
    runs: new Set(), // every sync that is going on (see sync/run.mjs)
    clockOff: 0, // what to add to the time here to get the one the last provider gave, in milliseconds
    /** Whether part of the data could not be read, as long as no backup took its place, here or from another CostWire. */
    get damaged() {
      return harmed === whichData();
    },
    set damaged(yes) {
      harmed = yes ? whichData() : null;
    },
    secrets: secrets ?? openSecrets({ dataDir, env: demo ? {} : env }),
    book: bookShelf(store),

    /**
     * Copy the database while it is in use. The copy holds no credentials, because the
     * database never does. Returns the file, or null when there is nothing on disk to copy.
     */
    async backup(label = 'manual', target = null) {
      if (file === ':memory:') return null;
      mkdirSync(target ? path.dirname(target) : folder, { recursive: true, mode: 0o700 });
      if (target) rmSync(`${target}.part`, { force: true }); // of one that was cut off
      for (;;) {
        const to = target ?? nameFor(label);
        const copy = copyStore(store.db, to);
        copying.add(copy);
        try {
          await copy;
          app.damaged = false;
          if (!target) prune(folder);
          return to;
        } catch (err) {
          app.damaged = isDamage(err);
          if (target || err.code !== 'EEXIST') throw err; // else another CostWire took that name just now
        } finally {
          copying.delete(copy);
        }
      }
    },

    /** Stop every sync and wait until the last one has put its papers away. */
    async stopSyncs() {
      for (const run of app.runs) run.cancel();
      await Promise.allSettled([...app.runs].map((run) => run.done));
    },

    /** Stop reading providers, finish a copy that is being made, and close the database. Safe to call twice. */
    async close() {
      stop.abort(new DOMException('CostWire is closing', 'AbortError'));
      await app.stopSyncs();
      await Promise.allSettled(copying);
      store.close();
    },
  };
  return app;
}

/** The names backups get. Files someone put in the folder under another name are left alone. */
export const BACKUP_NAME = /^costwire-(\d{4}-\d{2}-\d{2})-(\d{2})-(\d{2})-(\d{2})-([a-z0-9-]+)\.db$/;

/** A moment in the name of a file. */
export const nameOfTime = (at) => new Date(at).toISOString().slice(0, 19).replace(/[:T]/g, '-');

/** Whether a data folder has backups, whatever became of the data itself. */
export function hasBackups(dataDir) {
  const folder = path.join(dataDir, 'backups');
  return existsSync(folder) && readdirSync(folder).some((name) => BACKUP_NAME.test(name));
}

// Named by date, so the oldest sort first.
function prune(folder) {
  const own = readdirSync(folder).filter((f) => BACKUP_NAME.test(f)).sort();
  const weekly = own.filter((f) => BACKUP_NAME.exec(f)[5] === 'weekly');
  const others = own.filter((f) => !weekly.includes(f));
  for (const name of [...weekly.slice(0, -KEEP_WEEKLY), ...others.slice(0, -KEEP_OTHERS)]) rmSync(path.join(folder, name), { force: true });
}
