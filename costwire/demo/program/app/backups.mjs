// Copies of everything CostWire knows, and going back to one of them. Keys are in none of them.

import { existsSync, mkdirSync, readdirSync, renameSync, statSync } from '../../node/fs.js';
import path from '../../node/path.js';
import { copyStore, isDamage, prepareRestore, putBack, unlessDamaged } from '../store/db.mjs';
import { countFilesAgain } from '../store/ledger.mjs';
import { BACKUP_NAME, nameOfTime } from './context.mjs';
import { notFound, UserError } from './errors.mjs';
import { keepTrack, knownKeys } from './keys.mjs';

const WEEK_MS = 7 * 24 * 60 * 60_000;
const WHY = {
  manual: 'Made by you',
  weekly: 'Every week',
  'before-restore': 'Before restoring another backup',
  'before-erase': 'Before erasing an account',
  'before-join': 'Before joining two accounts',
};

const why = (label) => WHY[label] ?? (label.startsWith('before-format-') ? 'Before an update of CostWire' : 'Made by you');
const folderOf = (app) => path.join(app.dataDir, 'backups');
const onDisk = (app) => {
  if (app.file === ':memory:') throw new UserError('Nothing is kept on disk here, so there is nothing to copy or restore.', { code: 'memory' });
};

/** Every backup in the data folder, the latest first. */
export function listBackups(app) {
  if (app.file === ':memory:' || !existsSync(folderOf(app))) return [];
  return readdirSync(folderOf(app)).map((name) => [name, BACKUP_NAME.exec(name)]).filter(([, m]) => m).map(([name, m]) => ({
    name, at: `${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`, why: why(m[5]), bytes: statSync(path.join(folderOf(app), name)).size,
  })).sort((a, b) => b.name.localeCompare(a.name));
}

/** The latest backup. One from a time that is still to come was made while the clock was wrong, and does not count. */
export const latestOf = (app, now = app.now()) => listBackups(app).find((b) => Date.parse(b.at) <= now) ?? null;

export async function makeBackup(app, target = null) {
  onDisk(app);
  if (app.readOnly && !target) throw new UserError('This CostWire is read-only, so it keeps no backups. Name a file to save one there.');
  if (target && existsSync(target)) throw new UserError(`${target} already exists. Choose another name.`);
  const file = await app.backup('manual', target);
  return { file, name: path.basename(file), bytes: statSync(file).size };
}

/**
 * The copy of the week, unless there is a backup from the last seven days. Nobody has to think of
 * it, and what a balance said last month can never be read again.
 */
export async function weeklyBackup(app) {
  if (app.file === ':memory:' || app.readOnly) return null;
  const latest = latestOf(app);
  if (latest && app.now() - Date.parse(latest.at) < WEEK_MS) return null;
  if (!app.store.get('SELECT 1 AS yes FROM accounts UNION ALL SELECT 1 FROM expenses UNION ALL SELECT 1 FROM revenue UNION ALL SELECT 1 FROM projects')) return null; // nothing to lose yet
  return app.backup('weekly');
}

/** The path of a backup in the data folder. Only names CostWire gave are looked for. */
export function backupFile(app, name) {
  onDisk(app);
  const file = path.join(folderOf(app), String(name));
  if (!BACKUP_NAME.test(name) || !existsSync(file)) throw notFound('This backup');
  return file;
}

/** Where damaged data is kept. Something may still be saved from it. */
function damagedName(dataDir, now) {
  for (let at = now.getTime(); ; at += 1000) {
    const to = path.join(dataDir, `costwire-damaged-${nameOfTime(at)}.db`);
    if (!existsSync(to)) return to;
  }
}

/** Copy what is there now. What is damaged is no backup, so it is kept apart from them, as it is. */
async function setAside(app) {
  try {
    return { backup: await app.backup('before-restore'), aside: null };
  } catch (err) {
    if (!isDamage(err)) throw err;
    const aside = damagedName(app.dataDir, app.now());
    await copyStore(app.store.db, aside, { check: false });
    return { backup: null, aside };
  }
}

/**
 * Go back to a backup. What is there now is copied first, so this can be taken back too.
 * Keys stay where they are: an account whose key changed since the backup asks for it again.
 *
 * @returns {Promise<{ accounts: number, charges: number, first: string|null, last: string|null, backup: string|null, aside: string|null }>}
 *   aside: where the data from before is, when it was damaged and so could not become a backup
 */
export async function restoreBackup(app, file) {
  onDisk(app);
  const prepared = prepareRestore(file, app.dataDir);
  try {
    await app.stopSyncs();
    const before = await setAside(app);
    const revision = unlessDamaged(() => Number(app.store.revision), app.now().getTime());
    const keys = unlessDamaged(() => knownKeys(app.store), []);
    await putBack(prepared.file, app.file);
    app.store.write(() => {
      // Whatever is remembered about the old data has to be worked out again.
      app.store.setMeta('revision', Math.max(revision, Number(app.store.revision)));
      keepTrack(app, keys);
      countFilesAgain(app.store, app.now());
    });
    app.damaged = false;
    return { ...prepared.about, ...before };
  } finally {
    prepared.drop();
  }
}

/**
 * The same when the database cannot even be opened. The damaged files are moved aside and kept.
 *
 * @returns {Promise<{ accounts: number, charges: number, first: string|null, last: string|null, backup: null, aside: string|null }>}
 */
export async function replaceDamaged({ dataDir, file, now = new Date() }) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const prepared = prepareRestore(file, dataDir);
  try {
    const live = path.join(dataDir, 'costwire.db');
    const aside = existsSync(live) ? damagedName(dataDir, now) : null;
    // The log of the old one goes first, so that it never lies next to the new one.
    for (const end of ['-wal', '-shm', '']) if (existsSync(`${live}${end}`)) renameSync(`${live}${end}`, `${aside ?? damagedName(dataDir, now)}${end}`);
    renameSync(prepared.file, live);
    return { ...prepared.about, backup: null, aside };
  } finally {
    prepared.drop();
  }
}
