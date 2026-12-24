// Which project does a source belong to?
//
// A source is whatever a provider splits its bill by: an OpenAI project, a Claude API key, a
// Twilio subaccount, a sending domain. Sources are always identified by the provider's own id.
// Names are only used to guess, and the guess follows two rules:
//
//   1. CostWire acts on its own only when names match exactly, apart from capitals and the kind
//      of separator, and only one source on each provider has that name.
//   2. Anything less certain is a suggestion. Nothing is combined until someone says so.

const SEPARATORS = /[\s\p{Pd}_]+/gu;
const MARKS = /[\p{Cf}\p{Cc}]/gu; // zero-width and control characters

/**
 * What two names must share to be treated as the same name. Letters, marks, digits and symbols
 * of every script are kept, so 東京 and 大阪, "A+B" and "AB", "C++" and "C#" stay different.
 */
export const matchKey = (name) => fold(String(name ?? '').normalize('NFC'));

const fold = (text) => text.replace(MARKS, '').toUpperCase().toLowerCase().replace(SEPARATORS, ' ').trim();

/** A looser key, for suggestions only: "SupportBot", "support-bot" and "support.bot" share one. */
export const looseKey = (name) => fold(String(name ?? '').normalize('NFKC')).replace(/[\s.]+/g, '');

const ENVIRONMENTS = {
  production: ['production', 'prod', 'live', 'prd'],
  staging: ['staging', 'stage', 'stg', 'preview', 'preprod', 'uat'],
  development: ['development', 'dev', 'local', 'test', 'testing', 'sandbox', 'qa'],
};
const ENV_WORD = new Map(Object.entries(ENVIRONMENTS).flatMap(([env, words]) => words.map((w) => [w, env])));

/** 'Acme-Staging' → { base: 'Acme', environment: 'staging' }; null when the name has no such word. */
export function splitEnvironment(name) {
  const text = String(name ?? '').normalize('NFKC').trim();
  if (text.length > 200) return null; // whatever this is, it is not the name of an app
  const end = /^(.*?)[\s\p{Pd}_./:(]+([\p{L}]+)\)?$/u.exec(text);
  if (end && ENV_WORD.has(end[2].toLowerCase()) && end[1].trim()) {
    return { base: end[1].trim(), environment: ENV_WORD.get(end[2].toLowerCase()) };
  }
  const start = /^([\p{L}]+)[\s\p{Pd}_./:]+(.+)$/u.exec(text);
  if (start && ENV_WORD.has(start[1].toLowerCase()) && start[2].trim()) {
    return { base: start[2].trim(), environment: ENV_WORD.get(start[1].toLowerCase()) };
  }
  return null;
}

const GENERIC = new Set([
  'default', 'default project', 'default workspace', 'default account', 'default key', 'main', 'main account',
  'my project', 'my first project', 'new project', 'untitled', 'untitled project', 'unnamed', 'unknown', 'none', 'other',
  'project', 'workspace', 'account', 'key', 'api key', 'my key', 'my api key', 'new key', 'secret key', 'personal', 'team',
  'admin', 'root', 'test key', 'global', 'shared', 'api', 'app', 'server', 'backend', 'frontend',
]);

/**
 * Names that say nothing about which app the money went to. Spend under them stays unassigned
 * until someone decides. Covers defaults, bare environment names, and ids posing as names.
 */
export function isGeneric(name, { ref, providerName } = {}) {
  const key = matchKey(name);
  if (!key || !/[\p{L}\p{N}\p{S}]/u.test(key)) return true;
  if (GENERIC.has(key) || ENV_WORD.has(key)) return true;
  if (ref != null && key === matchKey(ref)) return true;
  if (providerName && (key === matchKey(providerName) || key === `${matchKey(providerName)} account`)) return true;
  if (/^(instance|volume|endpoint|key|project|workspace|machine|server|droplet|account)[ #:]*[0-9a-f-]+$/.test(key)) return true;
  if (/^[0-9a-f]{8}([ -]?[0-9a-f]{4}){3}[ -]?[0-9a-f]{12}$/.test(key)) return true; // a UUID
  return /^[\d\s.:/-]+$/.test(key);
}

/**
 * What CostWire may do on its own with sources that have no project yet.
 *
 * @param {Array<{ id: number, account: number, provider: string, name: string, ref: string, placeholder: boolean, providerName?: string }>} sources  every known source
 * @param {Array<{ id: number, name: string, aliases?: string[] }>} projects  active projects
 * @param {Set<number>} assigned  ids of sources that already have a project, or were left out on purpose
 * @returns {{ assign: Array<{ source: number, project: number }>, create: Array<{ name: string, sources: number[] }> }}
 */
export function autoAssign(sources, projects, assigned) {
  const groups = new Map();
  for (const s of sources) {
    if (s.placeholder || isGeneric(s.name, s)) continue;
    const key = matchKey(s.name);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  const byName = new Map();
  for (const p of projects) {
    for (const name of [p.name, ...(p.aliases ?? [])]) {
      const key = matchKey(name);
      if (!key) continue;
      byName.set(key, byName.has(key) && byName.get(key) !== p.id ? null : p.id); // null: two projects share it
    }
  }

  const assign = [];
  const create = [];
  for (const [key, list] of groups) {
    // Two sources with this name on one provider could be different apps. Leave both alone.
    const perProvider = new Map();
    for (const s of list) perProvider.set(s.provider, (perProvider.get(s.provider) ?? 0) + 1);
    const clear = list.filter((s) => perProvider.get(s.provider) === 1 && !assigned.has(s.id));
    if (!clear.length) continue;
    if (byName.has(key)) {
      const project = byName.get(key);
      if (project !== null) for (const s of clear) assign.push({ source: s.id, project });
    } else {
      create.push({ name: commonSpelling(clear), sources: clear.map((s) => s.id) });
    }
  }
  return { assign, create };
}

/** The most used spelling; ties go to the first one seen. */
export function commonSpelling(list) {
  const counts = new Map();
  for (const s of list) counts.set(s.name, (counts.get(s.name) ?? 0) + 1);
  return [...counts].reduce((best, entry) => (entry[1] > best[1] ? entry : best))[0].trim();
}

/**
 * Matches a person should decide on, each with the reason it was made.
 *
 * @returns {Array<{ kind: string, source: number, project: number|null, environment?: string, reason: string, others?: number[] }>}
 */
export function suggestions(sources, projects, assignedTo) {
  const out = [];
  const byKey = new Map();
  const byLoose = new Map();
  for (const p of projects) {
    for (const name of [p.name, ...(p.aliases ?? [])]) {
      if (matchKey(name)) byKey.set(matchKey(name), p);
      if (looseKey(name)) byLoose.set(looseKey(name), p);
    }
  }
  const sameName = new Map();
  for (const s of sources) {
    const key = matchKey(s.name);
    if (!s.placeholder && key) sameName.set(key, [...(sameName.get(key) ?? []), s]);
  }

  for (const s of sources) {
    if (s.placeholder) continue;
    const current = assignedTo.get(s.id) ?? null;
    const env = splitEnvironment(s.name);
    if (env) {
      const project = byKey.get(matchKey(env.base)) ?? byLoose.get(looseKey(env.base));
      if (project && project.id !== current) {
        out.push({ kind: 'environment', source: s.id, project: project.id, environment: env.environment, reason: `The name reads like the ${env.environment} environment of ${project.name}.` });
        continue;
      }
    }
    const exact = byKey.get(matchKey(s.name));
    if (exact && exact.id !== current && current === null) {
      const twins = (sameName.get(matchKey(s.name)) ?? []).filter((o) => o.id !== s.id && o.provider === s.provider);
      out.push({
        kind: twins.length ? 'duplicate_name' : 'same_name',
        source: s.id,
        project: exact.id,
        reason: twins.length
          ? `Another source on the same provider is also called “${s.name}”, so it was not matched for you.`
          : `Same name as ${exact.name}.`,
        ...(twins.length ? { others: twins.map((o) => o.id) } : {}),
      });
      continue;
    }
    if (exact || isGeneric(s.name, s)) continue;
    const loose = byLoose.get(looseKey(s.name));
    if (loose && loose.id !== current) {
      out.push({ kind: 'similar_name', source: s.id, project: loose.id, reason: `“${s.name}” and “${loose.name}” differ only in spacing.` });
    }
  }
  return out;
}

/** The assignments that are valid on a day. The day in `until` is the first one they are not valid on. */
export const validOn = (list, day) => (list ?? []).filter((a) => (!a.from || a.from <= day) && (!a.until || day < a.until));

/**
 * Who gets a charge: [{ project, share, environment, origin }] with shares in millionths.
 * An assignment of the source wins over one of its whole account; whatever is not handed out
 * stays unassigned (project null).
 *
 * @param {Array<{ project: number, share: number, environment?: string|null, from?: string|null, until?: string|null, origin: string }>} own
 * @param {Array} inherited  assignments of the account
 */
export function sharesOn(day, own, inherited) {
  let list = validOn(own, day);
  if (!list.length) list = validOn(inherited, day);
  const total = list.reduce((sum, a) => sum + a.share, 0);
  const shares = list.map((a) => ({ project: a.project, share: a.share, environment: a.environment ?? null, origin: a.origin }));
  if (total < 1_000_000) shares.push({ project: null, share: 1_000_000 - total, environment: null, origin: null });
  return shares;
}
