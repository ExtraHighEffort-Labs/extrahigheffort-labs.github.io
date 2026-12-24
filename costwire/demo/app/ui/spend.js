// Pieces about money that several pages show: the big number, how sure it is, and rows of a split.
import { useApp } from '../lib/app.js';
import { alsoCameTo, change, isAny, isUnknown, isZero, listed, money, otherUnits, plain, range, rough, share } from '../lib/format.js';
import { cx, html } from '../lib/html.js';
import { href } from '../lib/router.js';
import { Icon } from './icon.js';
import { Menu } from './overlay.js';
import { Change, Empty } from './parts.js';

/** The empty state of every page that adds things up. */
export function NothingYet() {
  const { can } = useApp();
  return html`<${Empty} title="Nothing to show yet" actions=${can && html`<a class="button main" href=${href('/accounts/connect')}>Connect an account</a><a class="button edge" href=${href('/costs', { add: 1 })}>Add a fixed cost</a>`}>As soon as CostWire knows of a charge, it shows up here.</${Empty}>`;
}

export { listed };

/** $477.46 with the cents smaller, so the size of the number is read first. */
export function Big({ value, unit, about }) {
  const text = money(value, unit);
  const [, whole, cents = '', after = ''] = /^(.*?)([.]\d+)?(\s?[A-Za-z ]+)?$/.exec(text) ?? [null, text];
  return html`<p class="big">${about && html`<span class="about" aria-label="about">≈</span>`}${whole}<span class="cents">${cents}${after}</span></p>`;
}

/** What a period came to, as the big number. */
export const Total = ({ of: u }) => (isUnknown(u) ? html`<p class="big">Unknown</p>` : html`<${Big} value=${u.total.net} unit=${u.unit} />`);

/** "20% more than Nov 1 to 17 without AWS", with the numbers behind it, and a way to what is behind those. */
export function Compared({ compare, unit, question = null }) {
  if (!compare || !change(compare)) return null;
  const { without, late } = compare;
  const days = (from, to) => range(from, to, { today: compare.until });
  const others = without.length > 2 ? `${without[0]} and ${without.length - 1} more` : listed(without);
  return html`<span class="compared"><${Change} compare=${compare} words /> <${Menu} class="text-quiet" button=${days(compare.from, compare.to)}>
    <div class="hint">
      <dl class="pairs"><dt>${days(compare.since, compare.until)}</dt><dd>${money(compare.now, unit)}</dd><dt>${days(compare.from, compare.to)}</dt><dd>${money(compare.before, unit)}</dd></dl>
      <p class="quiet">Finished days on both sides. Today is left out because it is not over.${without.length ? ` ${listed(without)} ${without.length === 1 ? 'is' : 'are'} left out too: a day is not fully known, or an amount has no exchange rate.` : ''}${late.length ? ` ${listed(late)} ${late.length === 1 ? 'reports' : 'report'} a day or two late, so the last days there are left out on both sides.` : ''}</p>
      ${question && html`<p><a href=${href('/spend/changes', question)}>What changed</a></p>`}
    </div></${Menu}>${others && html` <span class="quiet">without ${others}</span>`}</span>`;
}

const SURE = ['reported', 'allocated', 'estimated', 'manual', 'incomplete'];
const gapsIn = (coverage) => (coverage ?? []).filter((c) => c.gaps.length || c.never);
const LATE = 'Nothing has arrived for this time yet. Some providers need a day or two.';

/** Where the amounts come from, in a few words that open the whole story. */
export function Sureness({ figures, unit, question = {}, coverage = [] }) {
  const { choices } = useApp();
  const classes = figures?.classes ?? {};
  const whole = SURE.reduce((sum, id) => sum + Math.abs(plain(classes[id])), 0);
  const parts = SURE.filter((id) => !isZero(classes[id]));
  const gaps = gapsIn(coverage);
  // Every day was read, and nobody knows all the same: the provider has yet to say.
  if (!gaps.length && figures?.net === null) return html`<div class="sure quiet">${LATE}</div>`;
  if (!parts.length && !gaps.length) return null;
  const names = Object.fromEntries(choices.classes.map((c) => [c.id, c]));
  const words = parts.map((id) => `${share(Math.abs(plain(classes[id])), whole)} ${names[id].name.toLowerCase()}`);
  const from = parts.length > 0 && html`<${Menu} class="text-quiet" button=${html`<span>${listed(words)}</span><${Icon} name="down" size=${12} />`}>
    <div class="hint wide-hint">
      <h3>Where these amounts come from</h3>
      <ul class="sure-list">${parts.map((id) => html`<li key=${id}><a href=${href('/spend', { ...question, view: 'lines', class: id })}><span><strong>${names[id].name}</strong><small>${names[id].about}</small></span><span class="num">${money(classes[id], unit)}</span></a></li>`)}</ul>
      <p class="quiet">Before credits. Choose one to see its lines.</p>
    </div></${Menu}>`;
  return html`<div class="sure">${from}${gaps.length > 0 && html`<${Gaps} coverage=${gaps} />`}</div>`;
}

const GAP = { missing: 'not read', partial: 'known only in part', untracked: 'before the first reading', unfiled: 'not in a file yet' };
const QUIET = new Set(['untracked', 'unfiled']);

/** Days that are missing from the numbers above. An account that was only added later is no failure, and neither is a bill that has not come yet. */
export function Gaps({ coverage: given }) {
  const coverage = gapsIn(given);
  if (!coverage.length) return null;
  const failed = coverage.filter((c) => c.never || c.gaps.some((g) => !QUIET.has(g.state)));
  const quiet = coverage.filter((c) => !failed.includes(c));
  const filed = quiet.filter((c) => c.gaps.every((g) => g.state === 'unfiled')).length;
  const lacking = failed.length + quiet.filter((c) => c.gaps.some((g) => g.state === 'unfiled')).length;
  const text = failed.length ? (lacking === 1 ? `${failed[0].name} is not complete` : `${lacking} accounts are not complete`)
    : filed === quiet.length ? `${quiet.length === 1 ? quiet[0].name : `${filed} services`} ${filed === 1 ? 'waits' : 'wait'} for a file` : filed ? `${quiet.length} accounts are not known for every day` : quiet.length === 1 ? `${quiet[0].name} was added later` : `${quiet.length} accounts were added later`;
  return html`<${Menu} class=${cx('text-quiet', failed.length && 'warn')} button=${html`<${Icon} name=${failed.length ? 'warning' : 'info'} size=${13} /><span>${text}</span><${Icon} name="down" size=${12} />`}>
    <div class="hint wide-hint"><h3>Days that are not fully known</h3>
      <ul class="sure-list">${[...failed, ...quiet].map((c) => html`<li key=${c.account}><a href=${href(`/accounts/${c.account}`)}><span><strong>${c.name}</strong><small>${c.never ? 'Not read yet' : c.gaps.slice(0, 3).map((g) => `${range(g.from, g.to)} ${GAP[g.state] ?? ''}`).join(', ')}${c.gaps.length > 3 ? ` and ${c.gaps.length - 3} more` : ''}</small></span></a></li>`)}</ul>
      <p class="quiet">What was spent on these days is at least what is shown.</p></div></${Menu}>`;
}

/**
 * Where nothing is found. As long as days are missing, that does not mean nothing was spent, so it must not say so.
 * @param {object} props
 * @param {string} props.title           nothing was spent, in the words of the page
 * @param {string} [props.unread]        the same when that is not certain
 * @param {object[]} [props.coverage]    the days that are missing
 * @param {object[]} [props.unconverted] what was found and has no exchange rate
 * @param {string|null} [props.currency] the currency that was asked for
 * @param {object[]} [props.units]       amounts of null are known to be unknown
 */
export function Nothing({ title, unread = title, coverage, unconverted, currency, units = [], actions, children }) {
  const gaps = gapsIn(coverage);
  if (unconverted?.length) {
    return html`<div class="empty"><h2>No exchange rate to ${currency}</h2><p>${listed(unconverted.map((r) => money(r.net, r.unit)))} ${unconverted.length === 1 ? 'was' : 'were'} spent and cannot be shown in ${currency}.</p>
      ${gaps.length > 0 && html`<${Gaps} coverage=${gaps} />`}<div class="form-foot"><a class="button main" href=${href('/settings/currency')}>Add a rate</a>${actions}</div></div>`;
  }
  if (!gaps.length && units.some(isUnknown)) return html`<${Empty} title=${unread} actions=${actions}>${LATE}</${Empty}>`;
  if (!gaps.length) return html`<${Empty} title=${title} actions=${actions}>${children}</${Empty}>`;
  return html`<div class="empty"><h2>${unread}</h2><p>Something may have been spent all the same.</p><${Gaps} coverage=${gaps} />${actions && html`<div class="form-foot">${actions}</div>`}</div>`;
}

/** The other currencies and units, as one quiet line. Nothing is ever added across them. */
export function Others({ units, main, words = 'Also this month:' }) {
  const rest = otherUnits(units, main).filter(isAny);
  if (!rest.length) return null;
  return html`<span class="others num">${words} ${rest.map((u, i) => html`${i > 0 && ' · '}<span class="nowrap">${alsoCameTo(u)}</span>`)}</span>`;
}

/** Amounts that could not be turned into the chosen currency, and what is still to come of them. `as` says what they are where that is not clear. */
export function Unconverted({ rows = [], ahead = [], currency }) {
  const parts = [
    rows.length > 0 && `${listed(rows.map((r) => `${money(r.net, r.unit)}${r.as ? ` ${r.as}` : ''}`))} ${rows.length === 1 ? 'is' : 'are'} not in these totals`,
    ahead.length > 0 && `${listed(ahead.map((r) => rough(r.net, r.unit)))} still to come ${ahead.length === 1 ? 'is' : 'are'} not in the forecast`,
  ].filter(Boolean);
  if (!parts.length) return null;
  return html`<p class="warn unconverted"><${Icon} name="warning" size=${14} />${parts.join(', and ')}: there is no exchange rate to ${currency}. <a href=${href('/settings/currency')}>Add one</a></p>`;
}

/** Whether any day is missing from the amounts of these accounts. */
export const hasGaps = (coverage) => gapsIn(coverage).length > 0;

// ---------- Costs next to what came in: `cost` is null when nobody knows it ----------

/** What something cost, as text. */
export const costOf = (u) => (u.cost === null ? 'unknown' : money(u.cost, u.unit));
export const hasCost = (u) => u.cost === null || !isZero(u.cost);
/** Costs in a currency nothing is earned in cannot be taken off what is earned. */
export const mixed = (units) => units.some((u) => !isZero(u.net)) && units.some((u) => isZero(u.net) && hasCost(u));

/** The part of something in all of it, as a thin line under its name. */
export const Part = ({ value, of, color }) => html`<i class="part" style=${{ '--w': `${of > 0 ? Math.max(0.6, Math.min(100, (value / of) * 100)) : 0}%`, '--c': color }}></i>`;

/** A question about spend, as the address of the page that answers it. */
export const spendAt = (question) => href('/spend', question);
