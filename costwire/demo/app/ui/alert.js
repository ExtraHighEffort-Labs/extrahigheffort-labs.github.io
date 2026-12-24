// Alerts the way other pages show them, and what can be done with one.
import { post, refresh } from '../lib/api.js';
import { useAction } from '../lib/hooks.js';
import { html } from '../lib/html.js';
import { href } from '../lib/router.js';
import { Item, Menu, say } from './overlay.js';
import { Tone } from './parts.js';

const OPENS = { accounts: 'Open the account', budgets: 'Open the budget', projects: 'Open the project', costs: 'Open the cost', credits: 'Open the credit', spend: 'See the spend' };

/** The page where something can be done about it: [address, what to call the way there]. */
export function leadsTo({ go }) {
  const [what] = /^[a-z]+/.exec(go) ?? [''];
  const to = what === 'credits' ? href('/accounts', { view: 'credits', credit: go.slice('credits/'.length) }) : href(`/${go}`);
  return [to, OPENS[what] ?? 'Open'];
}

/** A few alerts next to what they are about. */
export const AlertsShort = ({ list }) => html`<ul class="alerts-short">${list.map((a) => html`<li key=${a.id}><${Tone} level=${a.severity} size=${15} /><a href=${href(`/alerts/${a.id}`)}>${a.title}</a></li>`)}</ul>`;

const LATER = [[1, 'Until tomorrow'], [3, 'For 3 days'], [7, 'For a week'], [30, 'For a month']];

/** Put an alert aside or take it back. Every way out has a way back. */
export function useAside(then) {
  return useAction(async (a, what, days) => {
    await post(`/alerts/${a.id}/${what}`, days ? { days } : {});
    then?.(what);
    await refresh();
    const undo = { text: 'Undo', run: async () => { await post(`/alerts/${a.id}/reopen`).catch((error) => say(error.message)); await refresh(); } };
    if (what === 'dismiss') say('Dismissed. It comes back if it gets worse.', undo);
    if (what === 'snooze') say(days === 1 ? 'Snoozed until tomorrow' : `Snoozed for ${days} days`, undo);
    if (what === 'reopen') say('It is open again');
  });
}

export const Snooze = ({ onPick, ...button }) => html`<${Menu} label="Snooze" align="end" ...${button}>${(close) => html`<div class="pop-title">Show it again later</div>
  ${LATER.map(([days, name]) => html`<${Item} key=${days} close=${close} onClick=${() => onPick(days)}>${name}</${Item}>`)}`}</${Menu}>`;
