// What every provider adapter looks like. `docs/adding-a-provider.md` walks through writing one.
//
// An adapter knows one provider's API and nothing else. It does not store anything, does not
// know about projects or credits, and never decides what a missing number means: it hands over
// what the provider said, says which days that covers, and lists what it could not read.

import { abs, AmountError, LARGEST, ONE, parseAmount, parseDetailed } from '../engine/money.mjs';
import { isDay, isMoment } from '../engine/days.mjs';
import { readUnit } from '../engine/units.mjs';

/**
 * @typedef {object} Provider
 * @property {string} id            lower-case letters and digits, never changes
 * @property {string} name
 * @property {'ai'|'cloud'|'hosting'|'messaging'|'payments'|'developer'} category
 * @property {'postpaid'|'prepaid'|'quota'} billing   what its main number is: a bill, a balance, an allowance
 * @property {string[]} hosts       the only hosts its credentials are ever sent to
 * @property {Credential} credential
 * @property {Option[]} [options]   settings that are not secret (an organization, a dataset)
 * @property {Capabilities} can
 * @property {string[]} limits      what it cannot tell you, in plain words, shown to the user
 * @property {Timing} [timing]
 * @property {string} [charges]     what reading this provider costs, when it is not free
 * @property {'fixtures'|'live'} [verified]  how far this adapter has been tested
 * @property {string} checkedOn     the day its official documentation was last read
 * @property {string[]} docs        official pages the adapter is based on
 * @property {(ctx: Context) => Promise<Checked>} check   one cheap call that proves the key works
 * @property {(ctx: Context) => Promise<Result>} sync   has three minutes for one account, so cap the number of pages
 * @property {(err: Error) => string|null} [explain]      a better message for a refusal
 *
 * @typedef {object} Credential
 * @property {string} type          what the provider calls it: 'Admin key'
 * @property {Array<{ name: string, label: string, env: string, older?: string, secret?: boolean, placeholder?: string, multiline?: boolean, help?: string }>} fields
 *   `older` is the variable CostWire 0.1.0 read. It still works, but other programs use it as well, so it usually holds a key that can do more than read
 * @property {string} create        page to create it on
 * @property {string} revoke        page to revoke it on
 * @property {string[]} steps       how to create one with the least access
 * @property {Array<{ permission: string, why: string, optional?: boolean }>} needs   optional: works without it, with less
 * @property {string[]} reads       what CostWire reads with it
 * @property {'read-only'|'limited'|'full'} power   what the key could do in someone else's hands
 * @property {string} warning       the same in one plain sentence
 * @property {(text: string) => boolean} [looksLike]     recognizes the key by its shape
 * @property {(values: Record<string, string>) => string|null} [problem]  why this is the wrong kind of key
 * @property {Credential} [alternative]   another way in, with fields of its own. What it leaves out is taken from this one
 *
 * @typedef {object} Option
 * @property {string} name
 * @property {string} label
 * @property {string} [env]
 * @property {boolean} [required]
 * @property {'switch'} [kind]        on or off: the adapter gets 'yes' or nothing
 * @property {Array<{ value: string, label: string }>} [choices]   the only values it can have, the usual one first
 * @property {string} [placeholder]
 * @property {string} [help]
 *
 * @typedef {object} Capabilities
 * @property {'reported'|'allocated'|'estimated'|'none'} spend   money, per day
 * @property {string} [usage]       what it counts per day when that is not money: 'emails', 'credits'
 * @property {string[]} splitBy     what spend is split by: ['project', 'model']
 * @property {boolean} balance
 * @property {boolean} quota
 * @property {boolean} [revenue]
 * @property {number} historyDays   how far back a first sync can reach
 * @property {boolean} identity     whether the provider says which account a key belongs to
 *
 * @typedef {object} Timing
 * @property {number} [settleHours]   after a day ends, how long until its total is final
 * @property {number} [lagHours]      how far figures trail real time
 * @property {number} [firstDays]     how many days to read on the first sync
 * @property {number} [refreshDays]   how many days to read again on every sync
 * @property {number} [minMinutes]    shortest time between automatic syncs, when reading costs money or data moves slowly
 * @property {number} [perSecond]     highest request rate the provider allows
 * @property {number} [timeoutMs]     for one request
 *
 * @typedef {object} Context
 * @property {Record<string, string>} credentials
 * @property {Record<string, string>} options
 * @property {ReturnType<import('../sync/http.mjs').createHttp>} http
 * @property {{ from: string, to: string }} range   days to read, both included; `to` is today
 * @property {{ from: string, to: string }|null} older   days an earlier sync gave back as `unread`: read them after the range, as far as time allows
 * @property {Date} now
 *
 * @typedef {object} Checked
 * @property {{ id: string, label?: string }|null} identity   the provider's own id for the account
 * @property {string[]} [warnings]
 *
 * @typedef {object} Result
 * @property {{ id: string, label?: string }|{ unread: true }|null} [identity]   null: the provider does not say. unread: it did not answer this time
 * @property {SourceRecord[]} [sources]
 * @property {EntryRecord[]} [entries]
 * @property {Covered[]} [covered]      days the entries replace. Leave a day out if it was not read.
 * @property {ReadingRecord[]} [readings]
 * @property {boolean} [spendFromBalance]  true when balance changes are the only measure of spend
 * @property {EventRecord[]} [events]   top-ups, grants and refunds the provider lists
 * @property {QuotaRecord[]} [quotas]
 * @property {ResourceRecord[]} [resources]  running things that cost money while they exist
 * @property {RevenueRecord[]} [revenue]
 * @property {string[]} [keeps]   kinds of charges the answer may not have all of: the fee of a plan that has ended,
 *   tax when the invoices cannot be read. One that was saved stays, unless the answer has one of the same source on
 *   that day. A charge of 0 says that there is none.
 * @property {Array<{ what: string, why: string, minor?: boolean }>} [gaps]   what could not be read this time. minor: no charge is missing, only a name or a limit
 * @property {{ from: string, to: string }|null} [unread]   days there was no time for. The next sync gets them back as `older`
 *
 * @typedef {object} SourceRecord
 * @property {string} kind     'project' | 'workspace' | 'api_key' | 'subaccount' | 'domain' | 'service' | …
 * @property {string} id       the provider's id
 * @property {string} name
 * @property {'production'|'staging'|'development'} [environment]
 * @property {boolean} [byName]   the id could not be read this time, so `id` is the name as well
 *
 * @typedef {object} EntryRecord
 * @property {string} day
 * @property {{ kind: string, id: string }|null} source   null: the provider does not say
 * @property {string} item     what was bought: a model, a service, a category
 * @property {string|number|bigint} amount   text or number in whole units, or BigInt billionths
 * @property {string} unit     'USD', or 'credits', 'emails'
 * @property {'usage'|'fee'|'purchase'|'tax'|'discount'|'credit'|'refund'|'adjustment'|'memo'} [kind]
 *   fee: charged once a period, like a plan or a seat. purchase: charged once and not again
 * @property {'reported'|'allocated'|'estimated'} [class]
 * @property {string|number} [quantity]   how much was used, when the provider says it for exactly this charge
 * @property {string} [measure]   what `quantity` counts, in the plural: 'tokens', 'requests', 'GB hours'. The two belong together
 * @property {Basis} [basis]
 *
 * @typedef {object} Basis    how an amount was worked out, when the provider did not state it
 * @property {'usage_share'|'time_share'|'remainder'} rule
 * @property {string} total     the amount that was divided
 * @property {string} [measure] what it was divided by: 'output tokens', 'hours'
 * @property {string|number} [part]
 * @property {string|number} [whole]
 * @property {string} [match]   how closely usage matched the charge
 * @property {string} [line]    the provider's own description of the charge
 *
 * @typedef {object} Covered
 * @property {string} from
 * @property {string} to
 * @property {'complete'|'partial'} [state]
 * @property {string} [reason]   for 'partial': truncated | refused | unreadable | unpublished
 *
 * @typedef {object} ReadingRecord
 * @property {string} unit
 * @property {string|number|bigint} amount
 * @property {string} [label]
 * @property {Record<string, string|number|bigint>} [parts]   { granted, toppedUp } when both are given
 * @property {string} [pays]      what it can pay for, when that is not everything the account spends: 'inference'
 * @property {'stops'|'billed'} [after]   what happens when it is used up: requests fail, or the rest is billed. Follows from `billing` when left out
 *
 * @typedef {object} EventRecord
 * @property {string} id
 * @property {string} at        ISO moment
 * @property {'top_up'|'grant'|'refund'|'expiry'|'adjustment'} kind
 * @property {string|number|bigint} amount   positive adds to the balance
 * @property {string} unit
 *
 * @typedef {object} QuotaRecord
 * @property {string} id
 * @property {string} label
 * @property {number} used
 * @property {number} limit
 * @property {string} unit
 * @property {string} period    'day' | 'month' | 'billing period' | …
 * @property {string|null} [resetsAt]
 * @property {boolean} [spend]  true when the quota is a money limit
 * @property {string} [covers]  what it counts, when that is not the whole account: 'the AI Gateway'
 * @property {'stops'|'billed'|'notice'} [after]   what happens at the limit: requests fail, the rest is billed, or someone gets a message
 *
 * @typedef {object} ResourceRecord
 * @property {string} id
 * @property {string} name
 * @property {string} kind      'GPU instance', 'volume'
 * @property {'running'|'stopped'} state
 * @property {string|null} [perHour]   decimal text, in `unit`
 * @property {string} [unit]
 * @property {{ kind: string, id: string }} [source]
 *
 * @typedef {object} RevenueRecord
 * @property {string} day
 * @property {{ kind: string, id: string }|null} source
 * @property {'income'|'refund'|'discount'|'passed_on'|'fee'} type   passed_on: taken for someone else, like the share of a seller or sales tax
 * @property {string|number|bigint} amount    positive, or below zero for what is taken back, like a refund that failed
 * @property {string} unit
 */

const CATEGORIES = new Set(['ai', 'cloud', 'hosting', 'messaging', 'payments', 'developer']);
const POWERS = ['read-only', 'limited', 'full'];
const TIMING = { settleHours: 0, lagHours: 0, firstDays: 92, refreshDays: 35, minMinutes: 0, perSecond: null, timeoutMs: 30_000 };

/** Check an adapter's description when it is loaded, so a mistake fails the tests, not a user. */
export function defineProvider(def) {
  const need = (ok, what) => {
    if (!ok) throw new TypeError(`Provider "${def?.id ?? '?'}": ${what}`);
  };
  need(/^[a-z][a-z0-9]{0,31}$/.test(def?.id ?? ''), 'id must be lower-case letters and digits');
  need(def.name && CATEGORIES.has(def.category), 'name and category are required');
  need(['postpaid', 'prepaid', 'quota'].includes(def.billing), 'billing must be postpaid, prepaid or quota');
  need(Array.isArray(def.hosts) && def.hosts.length && def.hosts.every((h) => /^[a-z0-9.-]+$/.test(h)), 'hosts must list host names');
  const { alternative, ...main } = def.credential ?? {};
  const ways = [main, ...(alternative ? [{ ...main, looksLike: undefined, problem: undefined, ...alternative }] : [])].map((c) => {
    need(c.fields?.length && c.fields.every((f) => f.name && f.label && /^[A-Z][A-Z0-9_]*$/.test(f.env ?? '') && (!f.older || /^[A-Z][A-Z0-9_]*$/.test(f.older))), 'credential.fields need name, label and env');
    need(c.type && c.create && c.revoke && c.steps?.length && c.needs?.length && c.reads?.length && c.warning, 'credential must say how to create, limit and revoke it');
    need(POWERS.includes(c.power), 'credential.power must be read-only, limited or full');
    return { ...c, fields: c.fields.map((f) => ({ secret: true, ...f })) };
  });
  need(def.can && ['reported', 'allocated', 'estimated', 'none'].includes(def.can.spend), 'can.spend is required');
  need(Array.isArray(def.limits) && Array.isArray(def.docs) && def.docs.length && isDay(def.checkedOn), 'limits, docs and checkedOn are required');
  need(typeof def.check === 'function' && typeof def.sync === 'function', 'check and sync must be functions');
  return Object.freeze({
    ...def,
    options: def.options ?? [],
    verified: def.verified ?? 'fixtures',
    timing: Object.freeze({ ...TIMING, ...def.timing }),
    credential: Object.freeze({ ...ways[0], ...(ways[1] ? { alternative: Object.freeze(ways[1]) } : {}) }),
  });
}

/** The ways to connect a provider: the one to recommend, then the other one if it has two. */
export const waysIn = ({ credential }) => [credential, ...(credential.alternative ? [credential.alternative] : [])];

/** The way these values belong to: the first with a field for each of them. */
export const wayFor = (provider, values) =>
  waysIn(provider).find((way) => Object.keys(values ?? {}).every((name) => way.fields.some((f) => f.name === name))) ?? provider.credential;

const KINDS = new Set(['usage', 'fee', 'purchase', 'tax', 'discount', 'credit', 'refund', 'adjustment', 'memo']);
const ENTRY_CLASSES = new Set(['reported', 'allocated', 'estimated']);
const PLACEHOLDER = { kind: 'none', ref: '' };

/**
 * Turn an adapter's answer into exact, checked records.
 *
 * A line whose amount cannot be read is not dropped quietly and not counted as zero: it is
 * listed in `rejected`, and its day is marked partial, so totals say "at least".
 *
 * @param {Result} result
 * @param {{ range: { from: string, to: string }, billing?: Provider['billing'] }} context
 */
export function readResult(result, { range, billing = 'prepaid' }) {
  const rejected = [];
  const reject = (what, why, record) => rejected.push({ what, why, day: isDay(record?.day) ? record.day : null, item: typeof record?.item === 'string' ? record.item.slice(0, 120) : null });

  const sources = new Map();
  for (const s of result.sources ?? []) {
    if (!s?.kind || s.id === undefined || s.id === null || s.id === '') {
      reject('source', 'has no id', s);
      continue;
    }
    const ref = String(s.id);
    sources.set(`${s.kind}\n${ref}`, { kind: s.kind, ref, name: String(s.name ?? '').trim() || ref, environment: s.environment ?? null, ...(s.byName ? { byName: true } : {}) });
  }
  const sourceOf = (source) => {
    if (!source) return PLACEHOLDER;
    const ref = String(source.id);
    const key = `${source.kind}\n${ref}`;
    if (!sources.has(key)) sources.set(key, { kind: source.kind, ref, name: ref, environment: null });
    return { kind: source.kind, ref };
  };

  const amountOf = (value) => (typeof value === 'bigint' ? { amount: value, exact: true } : parseDetailed(value));

  /** Every line fits into a record, but what they add up to may not. */
  const dropTooLarge = (what, records) => {
    for (const [key, record] of records) {
      if (abs(record.amount) <= LARGEST) continue;
      records.delete(key);
      reject(what, 'amount is too large', record);
    }
  };

  // How much was used is a help, not a charge. One that cannot be read is unknown, and the amount still counts.
  const quantityOf = ({ quantity, measure }) => {
    const name = typeof measure === 'string' ? measure.trim().slice(0, 40) : '';
    if (!name || quantity === undefined || quantity === null || quantity === '') return null;
    try {
      const { amount } = parseDetailed(quantity);
      return amount >= 0n ? { quantity: amount, measure: name } : null;
    } catch (err) {
      if (!(err instanceof AmountError)) throw err;
      return null;
    }
  };

  const keeps = result.keeps ?? [];
  if (!keeps.every((kind) => KINDS.has(kind))) throw new TypeError(`Adapter wants to keep an unknown kind: ${keeps.join(', ')}`);
  const none = [];

  // Lines that share a day, source, item, unit, kind and class are one line of the ledger.
  const entries = new Map();
  const free = []; // what was used and cost nothing: it counts toward what the rest of the same line used
  for (const e of result.entries ?? []) {
    if (!isDay(e?.day)) {
      reject('entry', 'has no readable date', e);
      continue;
    }
    const unit = readUnit(e.unit);
    if (!unit) {
      reject('entry', 'has no readable currency', e);
      continue;
    }
    const kind = e.kind ?? 'usage';
    const cls = e.class ?? 'reported';
    if (!KINDS.has(kind) || !ENTRY_CLASSES.has(cls)) throw new TypeError(`Adapter returned an unknown kind or class: ${kind}, ${cls}`);
    let parsed;
    try {
      parsed = amountOf(e.amount);
    } catch (err) {
      if (!(err instanceof AmountError)) throw err;
      reject('entry', err.message.toLowerCase(), e);
      continue;
    }
    const item = String(e.item ?? '').trim() || 'Usage';
    const used = quantityOf(e);
    const keyOf = (source) => [e.day, source.kind, source.ref, item, unit, kind, cls].join('\n');
    if (parsed.amount === 0n) {
      if (used) free.push([keyOf(e.source ? { kind: e.source.kind, ref: String(e.source.id) } : PLACEHOLDER), used]);
      if (keeps.includes(kind)) none.push({ day: e.day, source: e.source ? { kind: e.source.kind, ref: String(e.source.id) } : PLACEHOLDER, item });
      continue;
    }
    const source = sourceOf(e.source);
    const key = keyOf(source);
    const known = entries.get(key);
    if (known) {
      known.amount += parsed.amount;
      known.used = addUsed(known.used, used);
      known.raw = null;
      if (e.basis && known.basis && !sameBasis(e.basis, known.basis)) known.basis = { ...known.basis, merged: (known.basis.merged ?? 1) + 1 };
    } else {
      entries.set(key, { day: e.day, source, item, unit, amount: parsed.amount, kind, class: cls, raw: parsed.exact || typeof e.amount === 'bigint' ? null : String(e.amount), basis: e.basis ?? null, used });
    }
  }
  for (const [key, used] of free) {
    const known = entries.get(key);
    if (known) known.used = addUsed(known.used, used);
  }
  for (const e of entries.values()) {
    const { used } = e;
    delete e.used;
    Object.assign(e, storable(used));
  }
  dropTooLarge('entry', entries);

  const covered = (result.covered ?? []).map((c) => {
    if (!isDay(c.from) || !isDay(c.to) || c.from > c.to) throw new TypeError('Adapter returned an invalid range of days');
    return { from: c.from, to: c.to, state: c.state ?? 'complete', reason: c.reason ?? null };
  });
  for (const e of entries.values()) {
    if (!covered.some((c) => e.day >= c.from && e.day <= c.to)) throw new TypeError(`Adapter returned a charge on ${e.day}, outside the days it says it covers`);
  }

  const readings = [];
  for (const r of result.readings ?? []) {
    const unit = readUnit(r.unit);
    try {
      if (!unit) throw new AmountError('Balance has no readable currency', r.unit);
      const parts = r.parts ? Object.fromEntries(Object.entries(r.parts).map(([name, value]) => [name, amountOf(value).amount])) : null;
      readings.push({ unit, amount: amountOf(r.amount).amount, label: r.label ?? 'Balance', parts, pays: r.pays ?? null, after: r.after ?? (billing === 'postpaid' ? 'billed' : 'stops') });
    } catch (err) {
      if (!(err instanceof AmountError)) throw err;
      reject('balance', err.message.toLowerCase(), r);
    }
  }

  const events = [];
  for (const e of result.events ?? []) {
    const unit = readUnit(e.unit);
    try {
      if (!unit || !e.id || !isMoment(e.at)) throw new AmountError('Top-up has no id, date or currency', e.id);
      events.push({ ref: String(e.id), at: new Date(e.at).toISOString(), kind: e.kind, amount: amountOf(e.amount).amount, unit });
    } catch (err) {
      if (!(err instanceof AmountError)) throw err;
      reject('top-up', err.message.toLowerCase(), e);
    }
  }

  const revenue = new Map();
  for (const r of result.revenue ?? []) {
    const unit = readUnit(r.unit);
    try {
      if (!unit || !isDay(r.day)) throw new AmountError('Revenue has no readable date or currency', r.day);
      const { amount } = amountOf(r.amount);
      if (!covered.some((c) => r.day >= c.from && r.day <= c.to)) throw new TypeError(`Adapter returned revenue on ${r.day}, outside the days it says it covers`);
      const source = sourceOf(r.source);
      const key = [r.day, source.kind, source.ref, r.type, unit].join('\n');
      if (revenue.has(key)) revenue.get(key).amount += amount;
      else revenue.set(key, { day: r.day, source, type: r.type, unit, amount });
    } catch (err) {
      if (!(err instanceof AmountError)) throw err;
      reject('revenue', err.message.toLowerCase(), r);
    }
  }
  dropTooLarge('revenue', revenue);

  // An allowance without a limit is none.
  const quotas = [];
  for (const q of (result.quotas ?? []).filter((one) => Number.isFinite(one.used) && Number.isFinite(one.limit) && one.limit > 0)) {
    try {
      for (const value of [q.used, q.limit]) parseAmount(value, { sum: true });
      quotas.push({ ...q, resetsAt: isMoment(q.resetsAt) ? new Date(q.resetsAt).toISOString() : null });
    } catch (err) {
      if (!(err instanceof AmountError)) throw err;
      reject('allowance', err.message.toLowerCase(), { item: q.label });
    }
  }

  return {
    identity: result.identity?.id ? { id: String(result.identity.id), label: result.identity.label ? String(result.identity.label) : null } : result.identity?.unread ? { unread: true } : null,
    sources: [...sources.values()],
    entries: [...entries.values()],
    keeps,
    none,
    covered,
    readings,
    events,
    revenue: [...revenue.values()],
    quotas,
    resources: result.resources ?? [],
    spendFromBalance: Boolean(result.spendFromBalance),
    gaps: result.gaps ?? [],
    unread: result.unread ?? null,
    rejected,
    range,
  };
}

/**
 * Whether an amount is its quantity times the price of a unit, to a thousandth. It is not when one of
 * them was rounded or a discount was taken off, and a price worked out from the two would then be
 * another one every day.
 */
export function isPriced({ quantity, price, amount }) {
  try {
    const [exact, billed] = [parseAmount(quantity) * parseAmount(price), parseAmount(amount) * ONE];
    return abs(billed - exact) * 1000n <= abs(billed);
  } catch (err) {
    if (!(err instanceof AmountError)) throw err;
    return false;
  }
}

/** What two charges of one line used together, or null when that is not known of both. */
export const addUsed = (a, b) => (a && b && a.measure === b.measure ? { quantity: a.quantity + b.quantity, measure: a.measure } : null);

/** A quantity as it is stored. Nothing for a charge says nothing about its price, and one that is too large has no place. */
export const storable = (used) => (used && used.quantity > 0n && used.quantity <= LARGEST ? { quantity: used.quantity, measure: used.measure } : { quantity: null, measure: null });

const sameBasis = (a, b) => JSON.stringify(a) === JSON.stringify(b);
