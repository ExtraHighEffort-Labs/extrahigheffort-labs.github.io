// Where CostWire keeps its files.

import { existsSync, readFileSync, statSync } from '../../node/fs.js';
import os from '../../node/os.js';
import path from '../../node/path.js';
import { fileURLToPath } from '../../node/url.js';
import { parseEnv } from '../../node/util.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The user's own data folder, by the conventions of each system. */
export function userDataDir(env = process.env, platform = process.platform, home = os.homedir()) {
  if (platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'CostWire');
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'CostWire');
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'costwire');
}

// What a package or an archive leaves out.
const isSource = (root) => ['.git', 'test'].some((name) => existsSync(path.join(root, name)));

/**
 * COSTWIRE_DATA_DIR when set, the `data` folder of a source checkout that already holds data,
 * else the user's data folder. Data never lives inside an installed package, where an update
 * would delete it. In a source checkout a relative folder counts from there, as in 0.1.0: else each
 * command would have data of its own, depending on where it was typed.
 */
export function dataDir(env = process.env, root = ROOT) {
  const chosen = env.COSTWIRE_DATA_DIR || env.WHATSMYCOST_DATA_DIR;
  if (chosen) return isSource(root) ? path.resolve(root, chosen) : path.resolve(chosen);
  const local = path.join(root, 'data');
  if (['costwire.db', 'costs.json', 'keys.json'].some((name) => existsSync(path.join(local, name)))) return local;
  return userDataDir(env);
}

/** Whether a folder is inside the program's own. Who replaces the program by hand would delete it. */
export function isInProgram(folder, root = ROOT) {
  const way = path.relative(root, folder);
  return !way.startsWith('..') && !path.isAbsolute(way);
}

/**
 * Who else on this computer can get at a file or a folder: 'owner' when it belongs to somebody
 * else, 'write' when others may change it, 'read' when they may look into it, or null. Windows
 * keeps this in lists that Node cannot read, so there it is always null.
 */
export function openTo(file, { uid = process.getuid?.(), stat = statSync } = {}) {
  if (uid === undefined) return null;
  const { uid: owner, mode } = stat(file);
  if (owner !== uid) return 'owner';
  return mode & 0o022 ? 'write' : mode & 0o077 ? 'read' : null;
}

/**
 * Files with settings, the one that wins first: COSTWIRE_ENV_FILE when set, else .env next to a
 * source checkout and .env in the data folder. Never one in the folder a command happens to run
 * in: that belongs to another project.
 */
export function envFiles(env = process.env, root = ROOT) {
  if (env.COSTWIRE_ENV_FILE) return [path.resolve(env.COSTWIRE_ENV_FILE)];
  const own = path.join(root, '.env');
  return [own, path.join(dataDir({ ...readEnvFile(own), ...env }, root), '.env')];
}

function readEnvFile(file) {
  if (!existsSync(file)) return {};
  const bytes = readFileSync(file);
  // Windows PowerShell writes UTF-16 when text is sent to a file with ">".
  const text = bytes[0] === 0xff && bytes[1] === 0xfe ? bytes.toString('utf16le') : bytes.toString('utf8');
  return parseEnv(text.replace(/^\uFEFF/, ''));
}

/** The environment, with those files filled in. What is set in the environment itself wins. */
export const loadEnv = (env = process.env, root = ROOT) => Object.assign({}, ...envFiles(env, root).map(readEnvFile).reverse(), env);

/** The names a reverse proxy answers on, from DASHBOARD_HOSTS. */
export const proxyNames = (env) => String(env.DASHBOARD_HOSTS ?? '').split(',').map((name) => name.trim().toLowerCase()).filter(Boolean);

/** The same, when whoever reaches one of them needs no access token. */
export const openNames = (env) => (String(env.COSTWIRE_ACCESS_TOKEN ?? '').trim() ? [] : proxyNames(env));

/** Whether CostWire may only show. This protects something, so anything but a clear no counts as yes. */
export const isReadOnly = (env) => !/^(|0|no|off|false)$/i.test(String(env.COSTWIRE_READONLY || env.WHATSMYCOST_READONLY || '').trim()); // the second is the name from before CostWire
