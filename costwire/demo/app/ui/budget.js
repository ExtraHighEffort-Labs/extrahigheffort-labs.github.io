// Budgets, shown the same way everywhere: how much is used, and where it is heading.
import { abs, amount, count, isMoney, isZero, listed, money, rough, shortDay, usedPart } from '../lib/format.js';
import { html } from '../lib/html.js';
import { Icon, Badge, Mark } from './icon.js';
import { Meter } from './parts.js';

/** How bad it is, for the color of the bar and the words. */
export const LEVEL = { over: 'bad', projected: 'warn', warning: 'warn' };

/** Whether it may have been more than what was counted: days nobody could read, or charges without an exchange rate. */
export const isMinimum = (b) => b.unread > 0 || b.unconverted.length > 0;
/** Nothing was counted, and there may be something. That is not zero, so nobody can say how much of it is used. */
export const isBlank = (b) => isMinimum(b) && isZero(b.spent);
/** What is missing from it and from what it is heading for, in a few words. */
export function missingFrom(b) {
  const [spent, ahead] = [b.unconverted, b.unconvertedAhead].map((rows) => listed(rows.map((r) => money(r.net, r.unit))));
  const loose = [spent, ahead && `${ahead} still to come`].filter(Boolean).join(' and ');
  return [b.unread > 0 && `${count(b.unread, 'day')} not fully known`, loose && `${loose} without an exchange rate`].filter(Boolean).join(', ');
}
/** What was spent of it, and what it is heading for, as text. */
export const spentOf = (b) => (isBlank(b) ? 'unknown' : money(b.spent, b.unit));
export const expectedOf = (b) => (isBlank(b) && isZero(b.forecast) ? 'unknown' : rough(b.forecast, b.unit));

export const BudgetBar = ({ b }) => html`<${Meter} part=${b.used / 100} ahead=${b.expected / 100} level=${LEVEL[b.state]}
  label=${`${isBlank(b) ? 'Not known how much is' : usedPart(b.used / 100)} used${expectedOf(b) === 'unknown' ? '' : `, ${usedPart(b.expected / 100)} expected`}`} />`;

/** The budget itself is a round number most of the time. */
export const limitOf = (b) => money(b.amount, b.unit, isMoney(b.unit) && amount(b.amount) % 1_000_000_000n === 0n ? { places: 0 } : {});

/** Where it stands, in a few words. */
export function standing(b) {
  switch (b.state) {
    case 'waiting': return b.note;
    case 'over': return `${money(abs(amount(b.remaining)), b.unit)} over`;
    case 'projected': return `about ${money(b.over, b.unit)} over by ${shortDay(b.window.to)}`;
    case 'warning': return `${b.passed}% of it is used`;
    default: return b.window.daysLeft ? `${count(b.window.daysLeft, 'day')} left` : 'ends today';
  }
}

/** What a budget is for, as a picture. */
export function BudgetFace({ b, class: extra }) {
  if (b.scope === 'project') return html`<${Badge} project=${b.target} class=${extra} />`;
  if (b.scope === 'all') return html`<span class="mark" aria-hidden="true"><${Icon} name="spend" /></span>`;
  return html`<${Mark} provider=${b.target.provider} class=${extra} />`;
}
