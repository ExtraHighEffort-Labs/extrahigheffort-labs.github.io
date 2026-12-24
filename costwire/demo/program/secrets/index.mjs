// Where credentials live. Never in the database, never in a backup, never in a command line.
//
//   windows         encrypted by Windows for the signed-in user (DPAPI), in secrets.dat
//   keychain        the macOS login keychain
//   secret-service  GNOME Keyring or KWallet, through secret-tool
//   file            plain text in credentials.json. Only when asked for, and always called that
//   env             environment variables or .env. CostWire reads them and never writes them
//
// The operating system's own tools do the work. They get secrets over a pipe, because a command
// line can be read by every other program on the computer.

import { spawn } from '../../node/child_process.js';
import { createHmac, randomBytes } from '../../node/crypto.js';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from '../../node/fs.js';
import path from '../../node/path.js';
import { waysIn } from '../providers/contract.mjs';

const SERVICE = 'CostWire';
const TIMEOUT = 20_000;

export class SecretError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'SecretError';
    this.code = code;
  }
}

/** Run a system tool with text on its standard input. Resolves to { code, stdout, stderr }. */
export function runTool(command, args, input = '') {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: toolEnv() });
    // Not spawn's own time limit: that one goes on, and keeps this program alive, when there is no such tool.
    const limit = setTimeout(() => child.kill(), TIMEOUT);
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (text) => { stdout += text; });
    child.stderr.setEncoding('utf8').on('data', (text) => { stderr += text; });
    child.on('error', (err) => { clearTimeout(limit); reject(err); });
    child.on('close', (code) => { clearTimeout(limit); resolve({ code, stdout, stderr }); });
    child.stdin.on('error', () => {}); // the tool may exit before reading everything
    child.stdin.end(input);
  });
}

// The tools need to find the user's session, not the keys that may be in the environment.
function toolEnv() {
  const keep = /^(path|pathext|systemroot|windir|systemdrive|temp|tmp|home|user|username|userprofile|localappdata|appdata|programdata|comspec|lang|lc_.*|display|wayland_display|dbus_session_bus_address|xdg_.*|psmodulepath|number_of_processors|processor_architecture)$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => keep.test(name)));
}

const HELD = new Set(['EPERM', 'EACCES', 'EBUSY']);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Write a file so that a crash leaves either the old one or the new one. */
export function writePrivate(file, text) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(temporary, text, { mode: 0o600, flag: 'wx', flush: true });
    // On Windows a file cannot be replaced while another program looks at it, such as a virus
    // scanner. That is mostly over in a moment.
    for (let wait = 10; ; wait *= 2) {
      try {
        renameSync(temporary, file);
        return;
      } catch (err) {
        if (!HELD.has(err.code) || wait > 160) throw err;
        pause(wait);
      }
    }
  } catch (err) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // The next start removes it (see clearLeftovers).
    }
    throw err;
  }
}

// What is written under another name first, and how long nothing has to happen to it until nobody
// can be writing it any more, in minutes. The first ones can hold every key as plain text, the
// others the whole history.
const UNFINISHED = [
  ['', /^(secrets\.dat|credentials\.json|keys\.json|running\.json)\.[0-9a-f]+\.tmp$/, 1],
  ['', /^restore-\d+-r_[0-9a-z]+\.part(-wal|-shm|-journal)?$/, 60],
  ['backups', /^costwire-[0-9a-z-]+\.db\.part(-journal)?$/, 60],
];

/** Remove what a crash in the middle of writing left behind. */
export function clearLeftovers(dataDir, now = Date.now()) {
  for (const [folder, name, minutes] of UNFINISHED) {
    const dir = path.join(dataDir, folder);
    for (const found of existsSync(dir) ? readdirSync(dir).filter((f) => name.test(f)) : []) {
      const file = path.join(dir, found);
      try {
        if (now - statSync(file).mtimeMs > minutes * 60_000) rmSync(file); // a younger one may be another CostWire's, writing right now
      } catch {
        // Another program has it open. The next start tries again.
      }
    }
  }
}

const readJson = (file, what) => {
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new SecretError(`${what} cannot be read: it is not valid JSON.`, 'damaged');
  }
};

/** Change a file that holds keys, or say why that did not work. */
function change(file, task) {
  try {
    task();
  } catch (err) {
    const why = HELD.has(err.code) ? 'another program has it open, or it is write-protected' : { ENOSPC: 'the disk is full', EROFS: 'nothing can be written there' }[err.code];
    throw why ? new SecretError(`${path.basename(file)} could not be changed: ${why}.`, 'unavailable') : err;
  }
}

const encode = (values) => Buffer.from(JSON.stringify(values), 'utf8').toString('base64');
/** Null for something that was cut short, or that CostWire did not write. */
const decode = (text) => {
  try {
    return JSON.parse(Buffer.from(text.trim(), 'base64').toString('utf8'));
  } catch {
    return null;
  }
};

// Reads lines from standard input: 'p' + base64 to protect, 'u' + base64 to unprotect. The
// script itself is the same every time and holds no secret.
const DPAPI = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$entropy = [Text.Encoding]::UTF8.GetBytes('${SERVICE}')
while (($line = [Console]::In.ReadLine()) -ne $null) {
  if ($line.Length -lt 2) { continue }
  try {
    $bytes = [Convert]::FromBase64String($line.Substring(1))
    if ($line[0] -eq 'p') { $out = [Security.Cryptography.ProtectedData]::Protect($bytes, $entropy, 'CurrentUser') }
    else { $out = [Security.Cryptography.ProtectedData]::Unprotect($bytes, $entropy, 'CurrentUser') }
    [Console]::Out.WriteLine([Convert]::ToBase64String($out))
  } catch { [Console]::Out.WriteLine('!') }
}`;

function windowsStore({ dataDir, run }) {
  const file = path.join(dataDir, 'secrets.dat');
  const exe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(DPAPI, 'utf16le').toString('base64')];
  const convert = async (lines) => {
    const { code, stdout } = await run(exe, args, `${lines.join('\n')}\n`);
    const out = stdout.split(/\r?\n/).filter(Boolean);
    if (code !== 0 || out.length !== lines.length) throw new SecretError('Windows could not open its data protection.', 'unavailable');
    return out;
  };
  const load = () => readJson(file, 'secrets.dat').entries ?? {};
  const save = (entries) => change(file, () => writePrivate(file, `${JSON.stringify({ about: 'CostWire credentials, encrypted by Windows for one user on one computer', entries }, null, 2)}\n`));
  return {
    async getMany(refs) {
      const entries = load();
      const present = refs.filter((ref) => entries[ref]);
      if (!present.length) return new Map();
      const out = await convert(present.map((ref) => `u${entries[ref]}`));
      return new Map(present.map((ref, i) => [ref, out[i] === '!' ? null : decode(out[i])]).filter(([, v]) => v));
    },
    async set(ref, values) {
      const [out] = await convert([`p${encode(values)}`]);
      if (out === '!') throw new SecretError('Windows could not encrypt the key.', 'unavailable');
      save({ ...load(), [ref]: out });
    },
    async remove(ref) {
      const { [ref]: gone, ...rest } = load();
      if (gone) save(rest);
    },
    async available() {
      return existsSync(exe);
    },
  };
}

const tooLong = (where) => new SecretError(`This key is too long for ${where}. Keep it in an environment variable instead.`, 'too_long');

function keychainStore({ run }) {
  const tool = '/usr/bin/security';
  // How it ends when there is no such item: errSecItemNotFound, -25300, as one byte.
  const NOT_THERE = 44;
  return {
    async getMany(refs) {
      const found = new Map();
      for (const ref of refs) {
        const { code, stdout } = await run(tool, ['find-generic-password', '-a', ref, '-s', SERVICE, '-w']);
        if (code !== 0 && code !== NOT_THERE) throw new SecretError('The macOS keychain did not open. It may be locked.', 'unavailable');
        const values = code === 0 && decode(stdout);
        if (values) found.set(ref, values);
      }
      return found;
    },
    async set(ref, values) {
      // `-i` takes the command from standard input, in lines of up to 4,096 characters. Base64 needs no quoting.
      const command = `add-generic-password -U -a ${ref} -s ${SERVICE} -w ${encode(values)}\n`;
      if (command.length > 4000) throw tooLong('the macOS keychain');
      const { code, stderr } = await run(tool, ['-i'], command);
      if (code !== 0 || /error|failed/i.test(stderr)) throw new SecretError('The macOS keychain did not accept the key.', 'unavailable');
    },
    async remove(ref) {
      const { code } = await run(tool, ['delete-generic-password', '-a', ref, '-s', SERVICE]);
      if (code !== 0 && code !== NOT_THERE) throw new SecretError('The macOS keychain did not delete it. It may be locked.', 'unavailable');
    },
    async available() {
      return existsSync(tool);
    },
  };
}

function secretServiceStore({ run }) {
  const attributes = (ref) => ['service', 'costwire', 'account', ref];
  return {
    async getMany(refs) {
      const found = new Map();
      for (const ref of refs) {
        const { code, stdout, stderr } = await run('secret-tool', ['lookup', ...attributes(ref)]);
        // Not found is the exit code 1 and not a word. A keyring that does not open says why.
        if (code !== 0 && (code !== 1 || stderr.trim())) throw new SecretError('The keyring did not open. It may be locked.', 'unavailable');
        const values = code === 0 && decode(stdout);
        if (values) found.set(ref, values);
      }
      return found;
    },
    async set(ref, values) {
      const text = encode(values);
      if (text.length > 8000) throw tooLong('the keyring'); // secret-tool reads 8,192 characters
      const { code } = await run('secret-tool', ['store', `--label=${SERVICE}`, ...attributes(ref)], text);
      if (code !== 0) throw new SecretError('The keyring did not accept the key. It may be locked.', 'unavailable');
    },
    async remove(ref) {
      // It ends with 1 and says nothing both when there was no such key and when the keyring is
      // locked. A search finds locked ones as well.
      await run('secret-tool', ['clear', ...attributes(ref)]);
      const { code, stdout } = await run('secret-tool', ['search', '--all', ...attributes(ref)]);
      if (code !== 0 || stdout.trim()) throw new SecretError('The keyring did not delete it. It may be locked.', 'unavailable');
    },
    async available() {
      try {
        // A keyring that answers says "not found": nothing printed, exit code 1.
        const { stderr } = await run('secret-tool', ['lookup', ...attributes('availability-check')]);
        return stderr.trim() === '';
      } catch {
        return false; // secret-tool is not installed
      }
    },
  };
}

// References that start with 'legacy:' are the keys CostWire 0.1.0 kept in keys.json. They are read
// where they are, so going back to 0.1.0 stays possible until they are moved.
const LEGACY = 'legacy:';

function fileStore({ dataDir }) {
  const file = path.join(dataDir, 'credentials.json');
  const legacyFile = path.join(dataDir, 'keys.json');
  return {
    async getMany(refs) {
      const own = refs.some((r) => !r.startsWith(LEGACY)) ? readJson(file, 'credentials.json') : {};
      const old = refs.some((r) => r.startsWith(LEGACY)) ? readJson(legacyFile, 'keys.json') : {};
      return new Map(refs.map((ref) => [ref, ref.startsWith(LEGACY) ? old[ref.slice(LEGACY.length)] : own[ref]]).filter(([, v]) => v));
    },
    async set(ref, values) {
      const kept = readJson(file, 'credentials.json');
      change(file, () => writePrivate(file, `${JSON.stringify({ ...kept, [ref]: values }, null, 2)}\n`));
    },
    async remove(ref) {
      const target = ref.startsWith(LEGACY) ? legacyFile : file;
      const key = ref.startsWith(LEGACY) ? ref.slice(LEGACY.length) : ref;
      const { [key]: gone, ...rest } = readJson(target, path.basename(target));
      if (!gone) return;
      change(target, () => (Object.keys(rest).length ? writePrivate(target, `${JSON.stringify(rest, null, 2)}\n`) : rmSync(target, { force: true, maxRetries: 5, retryDelay: 20 })));
    },
    async available() {
      return true;
    },
  };
}

// For the demo and for tests: keys that are gone when the program ends.
function memoryStore() {
  const kept = new Map();
  return {
    getMany: async (refs) => new Map(refs.filter((r) => kept.has(r)).map((r) => [r, { ...kept.get(r) }])),
    set: async (ref, values) => { kept.set(ref, { ...values }); },
    remove: async (ref) => { kept.delete(ref); },
    available: async () => true,
  };
}

const STORES = {
  windows: { name: 'Windows data protection', place: 'secrets.dat in the data folder, encrypted by Windows', encrypted: true, platform: 'win32', make: windowsStore, note: 'Encrypted by Windows. Only your Windows account on this computer can read it.' },
  keychain: { name: 'macOS Keychain', place: 'your login keychain', encrypted: true, platform: 'darwin', make: keychainStore, note: 'Kept in your login keychain.' },
  'secret-service': { name: 'System keyring', place: 'your desktop keyring', encrypted: true, platform: 'linux', make: secretServiceStore, note: 'Kept in your desktop keyring (GNOME Keyring or KWallet).' },
  file: { name: 'Plain text file', place: 'a plain text file in the data folder', encrypted: false, platform: null, make: fileStore, note: 'Not encrypted. Anyone who can read your files can read the key.' },
};

const MEMORY = { demo: { name: 'Memory', encrypted: false, forgets: true, platform: null, make: memoryStore, note: 'Forgotten when CostWire stops.' } };

/**
 * @param {{ dataDir: string|null, env?: Record<string, string>, platform?: string, run?: typeof runTool }} options
 *   without a data folder nothing is written anywhere
 */
export function openSecrets({ dataDir, env = process.env, platform = process.platform, run = runTool }) {
  const known = dataDir ? STORES : MEMORY;
  const made = new Map();
  const start = async (command, args, input) => {
    try {
      return await run(command, args, input);
    } catch (err) {
      throw err.code === 'ENOENT' ? new SecretError(`${path.basename(command)} was not found on this computer.`, 'unavailable') : err;
    }
  };
  const store = (id) => {
    if (!known[id]) throw new SecretError(`Unknown credential store "${id}".`, 'unknown');
    if (!made.has(id)) made.set(id, known[id].make({ dataDir, run: start }));
    return made.get(id);
  };
  // Data that came from a computer with another system names places that are not on this one.
  // There is nothing to find or to delete there, and no program is started to look for it.
  const isHere = (id) => !known[id]?.platform || known[id].platform === platform;
  let described = null;

  return {
    /** The stores of this computer, best first. `default` is the one that leaves nothing readable behind, when there is one. */
    async describe() {
      described ??= Promise.all(
        Object.entries(known).filter(([, s]) => !s.platform || s.platform === platform).map(async ([id, s]) => ({
          id, name: s.name, encrypted: s.encrypted, note: s.note, available: await store(id).available(),
        })),
      );
      const stores = await described;
      return { stores, default: stores.find((s) => s.available && (s.encrypted || known[s.id].forgets))?.id ?? null };
    },

    /**
     * Credentials for several accounts at once: starting the system's tool takes a moment, so it
     * is started once. One that is not there is in neither of the two results.
     *
     * @param {Array<{ id: number, store: string, ref: string, provider?: import('../providers/contract.mjs').Provider }>} wanted
     * @returns {Promise<{ found: Map<number, Record<string, string>>, failed: Map<number, Error> }>}  by id
     */
    async getMany(wanted) {
      const out = new Map();
      const failed = new Map();
      for (const [id, list] of Map.groupBy(wanted, (w) => w.store)) {
        if (id === 'env') {
          for (const w of list) {
            const found = envCredentials(env, w.provider).find((c) => c.ref === w.ref);
            if (found) out.set(w.id, found.values);
          }
          continue;
        }
        if (!isHere(id)) continue;
        try {
          const found = await store(id).getMany(list.map((w) => w.ref));
          for (const w of list) if (found.has(w.ref)) out.set(w.id, found.get(w.ref));
        } catch (err) {
          for (const w of list) failed.set(w.id, err);
        }
      }
      return { found: out, failed };
    },

    /** Save a credential and read it back, so a store that failed quietly is noticed now. */
    async set(id, ref, values) {
      await store(id).set(ref, values);
      const back = (await store(id).getMany([ref]).catch(() => new Map())).get(ref);
      if (!back || JSON.stringify(back) !== JSON.stringify(values)) {
        await store(id).remove(ref).catch(() => {});
        throw new SecretError(`${known[id].name} did not keep the key. Nothing was saved.`, 'unavailable');
      }
    },

    /** Delete a credential. Throws when it is still there afterwards. */
    async remove(id, ref) {
      if (id !== 'env' && isHere(id)) await store(id).remove(ref);
    },

    isHere,

    /**
     * Credentials set in the environment: one unnamed per provider, and any number of named ones.
     * `older` marks one in a variable that other programs use too.
     */
    inEnvironment: (provider) => envCredentials(env, provider),
    name: (id) => known[id]?.name ?? (id === 'env' ? 'Environment variable' : id),
    /** Where that is, in the middle of a sentence. */
    place: (id) => known[id]?.place ?? id,
    encrypted: (id) => known[id]?.encrypted ?? false,
    note: (id) => known[id]?.note ?? 'CostWire reads it there and never writes it.',
  };
}

/** OPENAI_ADMIN_KEY is the account without a name; OPENAI_ADMIN_KEY__WORK is one called "work". */
export const envName = (field, ref) => (ref ? `${field.env}__${ref}` : field.env);

function fromEnv(env, fields, ref) {
  const values = {};
  for (const f of fields) {
    const value = env[envName(f, ref)]?.trim();
    if (!value) return null;
    values[f.name] = value;
  }
  return values;
}

/** The variables a provider's key can be in: the recommended way first, the names of CostWire 0.1.0 last. */
function placesFor(provider) {
  const { fields } = provider.credential;
  const older = fields.some((f) => f.older) ? [{ older: true, fields: fields.map((f) => ({ ...f, env: f.older ?? f.env })) }] : [];
  return [...waysIn(provider).map((way) => ({ older: false, fields: way.fields })), ...older];
}

function envCredentials(env, provider) {
  const found = new Map();
  for (const { older, fields } of placesFor(provider)) {
    const first = fields[0].env;
    for (const name of Object.keys(env)) {
      if (name !== first && !(name.startsWith(`${first}__`) && /^[A-Za-z0-9_]{1,40}$/.test(name.slice(first.length + 2)))) continue;
      const ref = name === first ? '' : name.slice(first.length + 2);
      const values = fromEnv(env, fields, ref);
      if (values && !found.has(ref)) found.set(ref, { ref, values, names: fields.map((f) => envName(f, ref)), older });
    }
  }
  return [...found.values()].sort((a, b) => (a.ref < b.ref ? -1 : 1));
}

/**
 * Recognizes a key again without being able to give it away: a keyed hash that means nothing
 * outside this install.
 */
export function fingerprint(salt, provider, values) {
  const text = JSON.stringify(Object.keys(values).sort().map((k) => [k, values[k]]));
  return createHmac('sha256', Buffer.from(salt, 'hex')).update(`${provider}\n${text}`).digest('hex').slice(0, 32);
}

/** The last four characters, for telling two keys apart on screen. Nothing for short or long texts. */
export function hintOf(fields, values) {
  const field = fields.find((f) => f.secret !== false) ?? fields[0];
  const value = String(values[field.name] ?? '');
  return value.length >= 16 && !/\s/.test(value) ? value.slice(-4) : '';
}
