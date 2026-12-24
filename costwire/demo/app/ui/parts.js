// Small pieces that many pages use.
import { alsoCameTo, cameTo, change, isSome, isUnknown, isZero, listed, longDay, money, otherUnits, rough } from '../lib/format.js';
import { Component } from '/costwire/demo/vendor/preact.js';
import { cx, html, useId, useState } from '../lib/html.js';
import { go } from '../lib/router.js';
import { Icon } from './icon.js';

/** The amounts of a row in its first unit, with the rest behind it: what was spent, or what is expected. */
export function Amounts({ units, main, expected }) {
  const first = units?.find((u) => u.unit === main) ?? units?.find((u) => u.money) ?? units?.[0];
  if (!first) return html`<span class="quiet">—</span>`;
  const rest = otherUnits(units, first);
  if (expected) return html`<span class="num">${rough(first.forecast?.net, first.unit)}</span>${rest.filter((u) => !isZero(u.forecast?.net)).map((u) => html`<span class="sub num">${rough(u.forecast.net, u.unit)}</span>`)}`;
  return html`<span class=${cx('num', isUnknown(first) && 'quiet')}>${cameTo(first)}</span>${rest.filter(isSome).map((u) => html`<span class="sub num">${alsoCameTo(u)}</span>`)}`;
}

/**
 * A few numbers with their names. In columns as wide as the longest number, so that two rows of
 * them line up and none runs into the next.
 * @param {{ list: Array<false|null|[string, string, string?]> }} props   name, number, and what is said after it
 */
export function Facts({ list }) {
  const shown = list.filter(Boolean);
  if (!shown.length) return null;
  return html`<dl class="facts" style=${{ '--longest': Math.max(...shown.map(([, value]) => value.length)) }}>${shown.map(([name, value, more]) => html`<div key=${name}><dt>${name}</dt><dd>${value}${more && html` <small>${more}</small>`}</dd></div>`)}</dl>`;
}

/** Who is not in a comparison, or only without their last days. */
const leftOut = ({ without = [], late = [] }) => [without.length && `Without ${listed(without)}`, late.length && `${listed(late)} without the last days`].filter(Boolean).join('. ');

/** How much more or less than before. Neutral on purpose: more is not always bad. */
export function Change({ compare, words = null }) {
  const c = change(compare);
  const out = c && !words && leftOut(compare);
  if (out) return html`<span class="partly" data-tip=${out}><${Changed} c=${c} /><i aria-hidden="true">*</i><span class="hear">. ${out}</span></span>`;
  return html`<${Changed} c=${c} words=${words} />`;
}

function Changed({ c, words }) {
  if (!c) return html`<span class="quiet">—</span>`;
  if (c.up === null) return html`<span class="quiet">${words ? 'the same as' : 'same'}</span>`;
  if (c.fresh) return html`<span class="quiet">${words ? 'after nothing in' : 'new'}</span>`;
  return html`<span class="state num soft"><${Icon} name=${c.up ? 'rise' : 'fall'} />${!words && html`<span class="hear">${c.up ? 'up' : 'down'}</span>`}${c.text}${words && (c.up ? ' more than' : ' less than')}</span>`;
}

const TONES = { critical: 'critical', warning: 'warning', info: 'info' };
export const TONE = { critical: 'bad', warning: 'warn', info: 'soft' };
export const Tone = ({ level, size = 16 }) => html`<span class=${TONE[level]}><${Icon} name=${TONES[level] ?? 'info'} size=${size} /><span class="hear">${{ critical: 'Critical: ', warning: 'Warning: ', info: '' }[level]}</span></span>`;

/**
 * How much of a limit is used.
 * @param {{ part: number, ahead?: number|null, level?: 'warn'|'bad'|null, label: string }} props
 *   part and ahead are shares of the limit; ahead is where it is heading
 */
export function Meter({ part, ahead = null, level = null, label }) {
  const width = (n) => ({ width: `${Math.max(n > 0 ? 1.5 : 0, Math.min(100, n * 100))}%` });
  return html`<span class=${cx('meter', level)} role="img" aria-label=${label}>${ahead !== null && ahead > part && html`<i class="ahead" style=${width(ahead)} />`}<i style=${width(part)} /></span>`;
}

/**
 * What something has cost or been worth over time, newest first. The first one stays; the others can be taken back.
 * @param {{ list: Array<{ from: string, amount: string }>, since: string, unit: string, today: string, what: string, busy?: boolean, onDrop?: ((from: string) => void)|null|false }} props
 *   list is oldest first; since is the day the one in force counts from
 */
export function Versions({ list, since, unit, today, what, busy, onDrop }) {
  const day = ({ from }, first) => (first && from === '2000-01-01' ? 'Before' : `${from === since && from <= today ? 'Since' : 'From'} ${longDay(from)}`);
  return html`<ul class="due-list">${[...list].reverse().map((v, i) => {
    const first = i === list.length - 1;
    return html`<li key=${v.from} class="ends"><span class="row"><span class="soft">${day(v, first)}</span> <span class="num push">${money(v.amount, unit)}</span></span>${onDrop && (first ? html`<span class="slot"></span>` : html`<button type="button" class="icon-button small" aria-label=${`Remove the ${what} from ${longDay(v.from)}`} data-tip="Remove" disabled=${busy} onClick=${() => onDrop(v.from)}><${Icon} name="close" size=${13} /></button>`)}</li>`;
  })}</ul>`;
}

export const Notice = ({ level = 'info', icon, children }) => html`<div class=${cx('notice', { critical: 'bad', warning: 'warn' }[level])}><${Icon} name=${icon ?? TONES[level]} /><div>${children}</div></div>`;

/** What went wrong, and a way to try again. */
export function Problem({ error, retry }) {
  if (!error) return null;
  return html`<div role="alert"><${Notice} level="critical"><span>${error.message}</span>${retry && html`<div class="form-foot"><button type="button" class="button edge small" onClick=${retry}>Try again</button></div>`}</${Notice}></div>`;
}

export const Empty = ({ title, children, actions }) => html`<div class="empty"><h2>${title}</h2>${children && html`<p>${children}</p>`}${actions && html`<div class="form-foot">${actions}</div>`}</div>`;

/** A page that has nothing yet: loading, or why it cannot be shown. */
export function Pending({ of, children }) {
  if (of.data !== undefined) return children();
  if (of.error?.code === 'offline') return html`<p class="waiting" aria-busy="true">Waiting for CostWire…</p>`; // the top of the window says why
  if (of.error) return html`<${Problem} error=${of.error} />`;
  return html`<p class="waiting" aria-busy="true">Loading…</p>`;
}

/** One of a few. */
export function Segments({ label, value, options, onChange, disabled }) {
  const name = useId();
  return html`<fieldset class="segments" disabled=${disabled}><legend class="hear">${label}</legend>${options.map(([id, text]) => html`<label key=${id}><input type="radio" name=${name} value=${id} checked=${value === id} onChange=${() => onChange(id)} /><span>${text}</span></label>`)}</fieldset>`;
}

/** Parts of a page, each with its own address. */
export const Tabs = ({ label, tabs, now }) => html`<nav class="tabs" aria-label=${label}>${tabs.map(([id, text, to, tally]) => html`<a key=${id} href=${to} aria-current=${id === now ? 'page' : undefined}>${text}${tally !== undefined && tally !== null && html` <span class="tally">${tally}</span>`}</a>`)}</nav>`;

/** A row that can be clicked anywhere. The link in it is what a keyboard uses. */
export const rowTo = (to) => ({ 'data-go': true, onClick: (event) => { if (!event.target.closest('a, button, input, select, label') && !String(getSelection())) go(to); } });

/** Rows in the order someone asked for: [sorted rows, a heading that sorts]. */
export function useSort(rows, by, initial) {
  const [order, set] = useState(initial);
  const value = by[order.key] ?? (() => 0);
  const sorted = [...rows].sort((a, b) => {
    const [x, y] = [value(a), value(b)];
    if (x === y) return 0;
    if (x === null || x === undefined) return 1; // what is not known goes last, whichever way
    if (y === null || y === undefined) return -1;
    return (typeof x === 'string' ? x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' }) : x - y) * (order.down ? -1 : 1);
  });
  const Head = ({ id, class: extra, children }) => {
    const on = order.key === id;
    return html`<th scope="col" class=${extra} aria-sort=${on ? (order.down ? 'descending' : 'ascending') : undefined}>
      <button type="button" class="sort" onClick=${() => set({ key: id, down: on ? !order.down : typeof (rows[0] && by[id](rows[0])) !== 'string' })}>${children}<${Icon} name=${on && !order.down ? 'ascending' : 'descending'} /></button></th>`;
  };
  return [sorted, Head];
}

/** Keeps a mistake in one part of a page from emptying all of it. */
export class Safe extends Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error) { console.error(error); }
  componentWillReceiveProps(next) { if (next.at !== this.props.at) this.setState({ error: null }); }
  render() {
    if (!this.state.error) return this.props.children;
    return html`<${Notice} level="critical"><strong>This part of the page could not be drawn.</strong><span class="soft">Your data is fine. Reload the page, and if it happens again, please report it: ${this.state.error.message}</span></${Notice}>`;
  }
}
