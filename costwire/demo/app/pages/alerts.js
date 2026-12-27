// Alerts: what needs a look, what was put aside, and what is over.
import { patch, post, refresh } from '../lib/api.js';
import { useApp } from '../lib/app.js';
import { ago, count, inDays, moment, money, nearDay } from '../lib/format.js';
import { useAction, useData } from '../lib/hooks.js';
import { html } from '../lib/html.js';
import { go, href, useRoute } from '../lib/router.js';
import { leadsTo, Snooze, useAside } from '../ui/alert.js';
import { Cause, hasCause } from '../ui/cause.js';
import { Icon } from '../ui/icon.js';
import { Dialog, say } from '../ui/overlay.js';
import { Empty, Pending, Problem, rowTo, Tabs, Tone } from '../ui/parts.js';
import { Head } from '../ui/shell.js';
import { listed } from '../ui/spend.js';

const SHOWS = [['open', 'Open'], ['snoozed', 'Snoozed'], ['dismissed', 'Dismissed'], ['past', 'Past']];
const at = (show, id) => href(id ? `/alerts/${id}` : '/alerts', show === 'open' ? {} : { show });

export function Alerts({ id = null }) {
  const { query } = useRoute();
  const alerts = useData('/alerts');
  const d = alerts.data;
  // An address of one alert opens the list it is in, wherever that is by now.
  const show = SHOWS.find(([s]) => s === query.show)?.[0] ?? (id && d && SHOWS.find(([s]) => d[s].some((a) => String(a.id) === id))?.[0]) ?? 'open';
  return html`<${Head} title="Alerts" tabs=${html`<${Tabs} label="Alerts" now=${show} tabs=${SHOWS.map(([s, name]) => [s, name, at(s), d && s !== 'past' ? d[s].length || null : null])} />`}>
      <a class="button edge" href=${href('/desktop')}>Notifications</a><a class="button edge" href=${href('/settings/alerts')}><${Icon} name="sliders" size=${14} />What to look for</a></${Head}>
    <div class="page"><${Pending} of=${alerts}>${() => html`<div class="board alerts"><div class="board-main"><${List} show=${show} list=${d[show]} /></div><${Watching} kinds=${d.kinds} /></div>`}</${Pending}></div>
    ${id && d && html`<${Sheet} key=${id} id=${id} a=${SHOWS.flatMap(([s]) => d[s]).find((a) => String(a.id) === id)} onClose=${() => go(at(query.show ?? 'open'), { replace: true })} />`}`;
}

const NONE = {
  open: ['Nothing needs a look', 'CostWire checks after every sync. What it finds shows up here, and goes away by itself once it is over.'],
  snoozed: ['Nothing is snoozed', 'An alert you snooze waits here and comes back on the day you chose, or sooner if it gets worse.'],
  dismissed: ['Nothing is dismissed', 'An alert you dismiss stays here while it is still true. It only comes back if it gets worse.'],
  past: ['Nothing is over yet', 'Alerts that solved themselves, or that you solved, are kept here for half a year.'],
};

function List({ show, list }) {
  const { can } = useApp();
  const [clear, clearing] = useAction(async (some) => {
    for (const a of some) await post(`/alerts/${a.id}/dismiss`);
    await refresh();
    say(`${count(some.length, 'alert')} dismissed`, { text: 'Undo', run: async () => { for (const a of some) await post(`/alerts/${a.id}/reopen`).catch(() => {}); await refresh(); } });
  });
  if (!list.length) return html`<${Empty} title=${NONE[show][0]}>${NONE[show][1]}</${Empty}>`;
  if (show !== 'open') return html`<ul class="alert-list">${list.map((a) => html`<${Row} key=${a.id} a=${a} show=${show} />`)}</ul>`;
  const groups = [['Needs attention', list.filter((a) => a.severity !== 'info')], ['Good to know', list.filter((a) => a.severity === 'info')]].filter(([, some]) => some.length);
  return html`${groups.map(([name, some]) => html`<section key=${name} class="block"><div class="block-head"><h2>${name}</h2>
      ${can && name === 'Good to know' && some.length > 1 && html`<button type="button" class="text-quiet push" disabled=${clearing.busy} onClick=${() => clear(some)}>Dismiss these ${some.length}</button>`}</div>
    <ul class="alert-list">${some.map((a) => html`<${Row} key=${a.id} a=${a} show="open" />`)}</ul></section>`)}
    <${Problem} error=${clearing.error} />`;
}

function when(a, show, { now, today }) {
  if (show === 'open') return ago(a.since, now);
  if (show === 'snoozed') return `back ${inDays(a.snoozedUntil.slice(0, 10), today)}`;
  if (show === 'dismissed') return `dismissed ${ago(a.changedAt, now)}`;
  const [from, to] = [a.since.slice(0, 10), a.changedAt.slice(0, 10)];
  return a.watched ? (from === to ? nearDay(to, today) : `${nearDay(from, today)} to ${nearDay(to, today)}`) : 'not looked for any more';
}

function Row({ a, show }) {
  const app = useApp();
  const [aside, { busy, error }] = useAside();
  const to = at(show, a.id);
  return html`<li ...${rowTo(to)} class=${show === 'past' ? 'over' : undefined}>
    ${show === 'past' ? html`<span class="quiet"><${Icon} name="done" /></span>` : html`<${Tone} level=${a.severity} />`}
    <div class="what"><a href=${to}>${a.title}</a><p class="soft">${a.detail}</p>${error && html`<p class="bad" role="alert">${error.message}</p>`}</div>
    <span class="when quiet num">${when(a, show, app)}</span>
    ${app.can && show !== 'past' && html`<span class="row tight does">${show === 'open' ? html`<${Snooze} button=${html`<${Icon} name="snooze" />`} onPick=${(days) => aside(a, 'snooze', days)} />
        <button type="button" class="icon-button" aria-label=${`Dismiss: ${a.title}`} data-tip="Dismiss" disabled=${busy} onClick=${() => aside(a, 'dismiss')}><${Icon} name="check" /></button>`
      : html`<button type="button" class="icon-button" aria-label=${`Open again: ${a.title}`} data-tip="Open again" disabled=${busy} onClick=${() => aside(a, 'reopen')}><${Icon} name="undo" /></button>`}</span>`}
  </li>`;
}

const HOW = { low: 'far', normal: 'clearly', high: 'somewhat' };

/** What is looked for, so that silence means something. */
function Watching({ kinds }) {
  const { state } = useApp();
  const s = state.settings.alerts;
  const off = kinds.filter((k) => s.off.includes(k.id));
  const named = [
    ['balance', `A balance that lasts less than ${count(s.runwayDays, 'day')}`],
    ['quota', `An allowance that is ${s.quotaPercent}% used, or runs out too early`],
    ['budget', 'A budget that is on course to go over'],
    ['spike', `A day that costs ${HOW[s.sensitivity]} more than usual`],
    ['renewal', `A yearly renewal or the end of a trial, ${count(s.renewalDays, 'day')} ahead`],
  ].filter(([id]) => !s.off.includes(id));
  const others = kinds.length - off.length - named.length;
  return html`<aside class="board-rail" aria-label="What CostWire looks for"><section class="block"><h2>What it looks for</h2>
    <ul class="bullets">${named.map(([key, text]) => html`<li key=${key}>${text}</li>`)}${others > 0 && html`<li>And ${count(others, 'other kind')} of trouble</li>`}</ul>
    ${off.length > 0 && html`<p class="soft">Turned off: ${listed(off.map((k) => k.name.toLowerCase()))}.</p>`}
    <p class="fine-print">Alerts stay in this window. CostWire sends nothing to anyone.</p></section></aside>`;
}

// ---------- One alert ----------

/** Something that was read off the data: an amount, a moment, or words. */
const fact = (e) => (e.amount !== undefined ? money(e.amount, e.unit) : /^\d{4}-\d\d-\d\dT/.test(e.text) ? moment(e.text) : e.text);

const RANK = { critical: 0, warning: 1, info: 2 };

/** What a step in its history was, next to the one before it. */
function happened(h, before) {
  if (h.state === 'snoozed') return 'Snoozed';
  if (h.state === 'dismissed') return 'Dismissed';
  if (h.state === 'resolved') return 'Over';
  if (!before) return 'First seen';
  if (before.state === 'resolved') return 'Happened again';
  if (RANK[h.severity] < RANK[before.severity]) return h.severity === 'critical' ? 'Became urgent' : 'Got worse';
  return 'Open again';
}

function Sheet({ id, a, onClose }) {
  const { state, can, now, today } = useApp();
  const history = useData(a ? `/alerts/${id}/history` : null);
  const [aside, { busy, error }] = useAside(onClose);
  const { off } = state.settings.alerts;
  const [stop, stopping] = useAction(async () => {
    await patch('/settings', { alerts: { off: [...off, a.kind] } });
    onClose();
    await refresh();
    say('CostWire does not look for this any more', { text: 'Undo', run: async () => { await patch('/settings', { alerts: { off } }); await refresh(); } });
  });
  if (!a) return html`<${Dialog} side title="This alert is gone" onClose=${onClose}><p class="soft">It has been over for more than half a year, or the link is incomplete.</p></${Dialog}>`;
  const [to, words] = leadsTo(a.action);
  const open = a.state === 'open';
  const past = a.state === 'resolved';
  const footer = can && !past && (open ? html`<a class="button main" href=${to} autofocus>${words}</a>
      <${Snooze} class="button edge" align="start" button=${html`<${Icon} name="snooze" size=${14} /><span>Snooze</span>`} onPick=${(days) => aside(a, 'snooze', days)} />
      <button type="button" class="button plain push" disabled=${busy} onClick=${() => aside(a, 'dismiss')}><${Icon} name="check" size=${14} />Dismiss</button>`
    : html`<button type="button" class="button edge" autofocus disabled=${busy} onClick=${() => aside(a, 'reopen')}><${Icon} name="undo" size=${14} />Open again</button><a class="button plain" href=${to}>${words}</a>`);
  const steps = history.data ?? [];
  return html`<${Dialog} side title=${a.title} lead=${past ? html`<span class="quiet"><${Icon} name="done" size=${18} /></span>` : html`<${Tone} level=${a.severity} size=${18} />`} onClose=${onClose} footer=${footer}><div class="story">
    <section><p>${a.detail}</p>${past && html`<p class="soft">${a.watched ? `This was over on ${nearDay(a.changedAt.slice(0, 10), today)}.` : 'CostWire does not look for this any more, so it cannot say if it is over.'}</p>`}
      ${a.state === 'snoozed' && html`<p class="soft">Snoozed until ${moment(a.snoozedUntil)}.</p>`}${a.state === 'dismissed' && html`<p class="soft">Dismissed. It comes back if it gets worse.</p>`}</section>
    <${Problem} error=${error ?? stopping.error} />
    ${hasCause(a) && html`<${Cause} id=${a.id} />`}
    ${!past && html`<section><h2>What to do</h2><p class="soft">${a.action.text}${(!can || !open) && html` <a href=${to}>${words}</a>`}</p></section>`}
    ${a.evidence.length > 0 && html`<section><h2>What this is based on</h2><dl class="sum">${a.evidence.map((e, i) => html`<dt key=${i}>${e.label}</dt><dd>${fact(e)}</dd>`)}</dl></section>`}
    ${steps.length > 0 && html`<section><h2>What happened</h2><ul class="log">${steps.map((h, i) => html`<li key=${i}><span class="quiet num">${moment(h.at)}</span><span>${happened(h, steps[i - 1])}${h.title !== a.title && html`<small>${h.title}</small>`}</span></li>`)}</ul>
      ${a.times > 1 && html`<p class="fine-print">This happened ${a.times} times so far. The last time began ${ago(a.since, now)}.</p>`}</section>`}
    <p class="fine-print">Kind: ${a.kindName}.${can && !off.includes(a.kind) && html` <button type="button" class="text-quiet" disabled=${stopping.busy} onClick=${stop}>Do not look for these any more</button>`}</p>
  </div></${Dialog}>`;
}
