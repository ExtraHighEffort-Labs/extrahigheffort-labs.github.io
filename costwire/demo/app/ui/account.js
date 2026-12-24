// What accounts look like wherever they are shown: how they are doing, what is left on them, and
// what their key could do. Every way of billing has words of its own.
import { useApp } from '../lib/app.js';
import { ago, inDays, isMoney, lasts, listed, money, nearDay, plain, usedPart } from '../lib/format.js';
import { cx, html } from '../lib/html.js';
import { Icon } from './icon.js';
import { Meter } from './parts.js';

const STATES = {
  error: ['critical', 'bad', 'Cannot be read'],
  stale: ['warning', 'warn', 'Not read lately'],
  never: ['clock', 'soft', 'Not read yet'],
  paused: ['pause', 'soft', 'Paused'],
  disconnected: ['unplug', 'soft', 'Disconnected'],
  archived: ['archive', 'soft', 'Archived'],
};

/** How an account is doing, when that is worth a word. One from files is known up to a day. */
export function AccountState({ account }) {
  const { today } = useApp();
  if (account.state === 'file') return html`<span class="state quiet"><${Icon} name="file" size=${14} />${account.files ? `From files, known until ${nearDay(account.files.to, today)}` : 'From files'}</span>`;
  const [icon, tone, words] = STATES[account.state] ?? [];
  return words ? html`<span class=${cx('state', tone)}><${Icon} name=${icon} size=${14} />${words}</span>` : null;
}

/** An account nobody reads any more, in a time that goes on after the last day anything is known about. */
export const isGone = (a, period) => !['active', 'paused', 'file'].includes(a.status) && (!a.until || period.through > a.until);
/** Nothing found there does not mean that it costs nothing. */
export const notRead = (accounts) => `${listed(accounts.map((a) => a.name))} ${accounts.length === 1 ? 'is' : 'are'} not read any more, so CostWire does not know whether ${accounts.length === 1 ? 'it still costs' : 'they still cost'} something.`;

/** Where the reading of an account stands right now, if anything is going on. */
export function useReading(uid) {
  const { state } = useApp();
  return state.sync.runs.flatMap((r) => r.accounts).find((a) => a.account === uid && (a.state === 'reading' || a.state === 'waiting'))?.state ?? null;
}

/** When an account was last read, or that it is being read. */
export function ReadAt({ account }) {
  const { now } = useApp();
  const reading = useReading(account.uid);
  if (reading) return html`<span class="state"><span class="spin"><${Icon} name="sync" size=${13} /></span>${reading === 'reading' ? 'Reading…' : 'Waiting…'}</span>`;
  return html`${account.lastGoodAt ? ago(account.lastGoodAt, now) : '—'}`;
}

/**
 * How long a balance lasts: [how serious, words].
 * What an empty balance does decides how serious that is: some providers stop, some send a bill.
 */
export function balanceLasts(b, { soon, today }) {
  if (b.amount === null) return ['warn', 'could not be read'];
  if (!b.current) return ['warn', `as of ${nearDay(b.readAt.slice(0, 10), today)}`];
  const stops = b.after !== 'billed';
  if (plain(b.amount) <= 0) return [stops ? 'bad' : 'soft', 'used up'];
  const { days, reason } = b.runway;
  if (days === undefined) return ['soft', { no_spend: 'not used lately', no_full_day: 'too new to say how long', part: `only for ${b.pays}` }[reason] ?? ''];
  return [!stops ? 'soft' : days < 2 ? 'bad' : days < soon || (b.low !== null && plain(b.amount) < plain(b.low)) ? 'warn' : 'soft', `lasts ${lasts(days)}`];
}

/**
 * How full an allowance is, for the color of its bar. The same rule as the alerts, and one that
 * looks further ahead: it will not last until it starts again. Without that day only a near end counts.
 */
export function quotaLevel(q, { quotaPercent, runwayDays }) {
  if (q.after === 'billed' || q.after === 'notice') return q.part >= 1 ? 'warn' : null;
  if (q.part >= 1) return 'bad';
  return q.part * 100 >= quotaPercent || (q.early && (q.resetsAt || q.runway.days < runwayDays)) ? 'warn' : null;
}
/** What happens to an allowance next: [how serious, words]. */
export function quotaLasts(q, { today, alerts }) {
  const again = q.resetsAt ? `starts again ${nearDay(q.resetsAt.slice(0, 10), today)}` : '';
  if (q.part >= 1) return [quotaLevel(q, alerts), again ? `used up, ${again}` : 'used up'];
  if (q.early) return [q.resetsAt || q.runway.days < alerts.runwayDays ? quotaLevel(q, alerts) : 'soft', `lasts ${lasts(q.runway.days)}`];
  return ['soft', again];
}
export const quotaUsed = (q) => (q.spend || isMoney(q.unit) ? `${money(String(q.used), q.unit)} of ${money(String(q.limit), q.unit, { places: 0 })}` : `${Number(q.used).toLocaleString('en-US', { maximumFractionDigits: 1 })} of ${Number(q.limit).toLocaleString('en-US')} ${q.unit}`);

/** What is left on an account, in one or two short lines. Nothing for a plain bill. */
export function Left({ account }) {
  const { state, today } = useApp();
  const { alerts } = state.settings;
  return html`${account.balances.map((b) => {
    const [tone, words] = balanceLasts(b, { soon: alerts.runwayDays, today });
    return html`<span key=${b.unit} class="left-line"><strong class="num">${money(b.amount, b.unit)}</strong> <span class=${tone}>${words}</span></span>`;
  })}${account.quotas.map((q) => {
    const [tone, words] = quotaLasts(q, { today, alerts });
    return html`<span key=${q.id} class="left-line"><${Meter} part=${q.part} level=${quotaLevel(q, alerts)} label=${`${q.label}: ${usedPart(q.part)} used`} /><span class="num">${quotaUsed(q)}</span>${words && html` <span class=${tone}>${words}</span>`}</span>`;
  })}`;
}

const POWER = {
  'read-only': ['safe', 'good', 'Can only read'],
  limited: ['shield', 'soft', 'Can do a little more than read'],
  full: ['warning', 'warn', 'Can do much more than read'],
};
/** What a key could do in someone else's hands. */
export function Power({ level, size = 14 }) {
  const [icon, tone, words] = POWER[level] ?? [];
  return words ? html`<span class=${cx('state', tone)}><${Icon} name=${icon} size=${size} />${words}</span>` : null;
}

export const BILLING = { prepaid: 'Paid in advance', quota: 'An allowance every month', postpaid: 'Billed after use' };

/** 'Dec 20, in 2 days' */
export const whenDay = (iso, today) => `${nearDay(iso.slice(0, 10), today)}, ${inDays(iso.slice(0, 10), today)}`;
