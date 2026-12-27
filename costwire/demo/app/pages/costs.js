// Fixed costs: what no provider can report. Domains, servers, subscriptions, things bought once.
// An amount is either what is charged on a day or the same cost evened out. Each number says
// which of the two it is, and they are never added together.
import { patch, post, refresh, remove } from '../lib/api.js';
import { useApp } from '../lib/app.js';
import { add, inDays, isZero, longDay, money, monthName, nearDay, percent, plain, shortMonth } from '../lib/format.js';
import { useAction, useData } from '../lib/hooks.js';
import { cx, html, useState } from '../lib/html.js';
import { ask, go, href, useRoute } from '../lib/router.js';
import { fit } from '../ui/find.js';
import { Amount, Cadence, Day, FormDialog, Pick, Shares, sharesIn, sharesOut, Text, useForm } from '../ui/form.js';
import { Badge, Icon, Mark } from '../ui/icon.js';
import { Confirm, Dialog, Hint, say } from '../ui/overlay.js';
import { Empty, Facts, Pending, Problem, rowTo, useSort, Versions } from '../ui/parts.js';
import { Head } from '../ui/shell.js';
import { Big, listed } from '../ui/spend.js';

/** A picture for each kind, so a list of costs can be scanned. */
const KINDS = { hosting: 'cloud', server: 'server', domain: 'globe', certificate: 'lock', software: 'box', database: 'database', email: 'mail', proxy: 'shield', ai: 'bot', monitoring: 'chart', storage: 'disk', purchase: 'cart' };
const Kind = ({ cost }) => html`<${Mark} provider="fixed" icon=${KINDS[cost.category]} />`;

const STATES = {
  trial: ['clock', 'warn', (c, today) => `Trial until ${nearDay(c.trialUntil, today)}`],
  upcoming: ['calendar', 'soft', (c, today) => `Starts ${nearDay(c.startsOn, today)}`],
  paused: ['pause', 'soft', (c, today) => { const p = c.pauses.find((x) => x.from <= today && (!x.until || x.until > today)); return p?.until ? `Paused until ${nearDay(p.until, today)}` : 'Paused'; }],
  ended: ['done', 'soft', (c, today) => `Ended ${nearDay(c.endsOn, today)}`],
};

/** What is special about a cost right now, if anything. */
function State({ cost }) {
  const { today } = useApp();
  const [icon, tone, words] = STATES[cost.state] ?? [];
  if (words) return html`<span class=${cx('state', tone)}><${Icon} name=${icon} size=${13} />${words(cost, today)}</span>`;
  return cost.endsOn ? html`<span class="state soft"><${Icon} name="calendar" size=${13} />Until ${nearDay(cost.endsOn, today)}</span>` : null;
}

export function Costs({ id = null }) {
  const { query } = useRoute();
  const { can } = useApp();
  const list = useData('/expenses');
  const open = id && list.data?.expenses.find((e) => e.uid === id);
  const close = () => go(href('/costs'), { replace: true });
  return html`<${Head} title="Fixed costs"><a class="button edge" href=${href('/calendar')}><${Icon} name="calendar" size=${15}/>Calendar</a>${can && list.data?.expenses.length > 0 && html`<a class="button main" href=${href('/costs', { add: 1 })}><${Icon} name="plus" size=${14} />Add</a>`}</${Head}>
    <div class="page"><${Pending} of=${list}>${() => html`<${Board} d=${list.data} />`}</${Pending}></div>
    ${open && html`<${Sheet} key=${id} cost=${open} onClose=${close} />`}
    ${id && list.data && !open && html`<${Dialog} side title="This cost is gone" onClose=${close}><p class="soft">It was deleted, or the link is incomplete.</p></${Dialog}>`}
    ${query.add && can && html`<${CostForm} project=${query.project} onClose=${() => ask({ add: null, project: null })} />`}`;
}

/** The currency a page leads with: the one amounts are shown in, or the one most of the money is in. */
const leading = (totals, wanted) => totals.find((t) => t.unit === wanted) ?? totals.find((t) => t.unit === 'USD') ?? [...totals].sort((a, b) => plain(b.perYear) - plain(a.perYear))[0];

function Board({ d }) {
  if (!d.expenses.length) return html`<${First} />`;
  return html`<div class="board"><div class="board-main"><${Now} d=${d} /><${Table} list=${d.expenses} /></div>
    <aside class="board-rail" aria-label="What comes next"><${Due} d=${d} /></aside></div>`;
}

const First = () => {
  const { can } = useApp();
  return html`<${Empty} title="No fixed costs yet" actions=${can && html`<a class="button main" href=${href('/costs', { add: 1 })}>Add a cost</a>`}>
    Servers, domains, subscriptions and things you bought once have no API to ask. Add what they cost and how often, and they count next to what providers report.</${Empty}>`;
};

function Now({ d }) {
  const { state, today } = useApp();
  const main = leading(d.totals, state.settings.view.currency);
  const rest = d.totals.filter((t) => t !== main);
  const also = (pick) => rest.filter((t) => !isZero(pick(t))).map((t) => money(pick(t), t.unit)).join(' · ');
  const even = state.settings.view.expenses === 'spread';
  return html`<section class="now" aria-label="This month">
    <div class="now-main"><${Big} value=${main.charged} unit=${main.unit} /><p class="now-words">charged in ${monthName(today, { year: false })}</p></div>
    <${Facts} list=${[
      ['Still to come', money(main.due, main.unit)], ['A month, evened out', money(main.perMonth, main.unit)], ['A year', money(main.perYear, main.unit)],
    ]} />
    <div class="now-foot">${rest.length > 0 && html`<span class="num">In other currencies: ${also((t) => t.charged) || 'nothing'} so far this month, ${also((t) => t.due) || 'nothing'} still to come, ${also((t) => t.perMonth) || 'nothing'} a month evened out.</span>`}
      <span class="row tight">Your totals count them ${even ? 'evened out' : 'on the day they are charged'}.<${Hint} label="Charged or evened out"><p>A domain for $12 a year is charged once: $12 on one day. Evened out it is $1 a month.</p><p>Both are the same money, so CostWire uses one of them in every total. You choose which under <a href=${href('/settings/counting')}>Settings</a>. Trials count from the day they are paid for.</p></${Hint}></span></div>
  </section>`;
}

const GROUPS = [
  [null, (e) => ['active', 'trial', 'upcoming'].includes(e.state)],
  ['Paused', (e) => e.state === 'paused'],
  ['Paid once', (e) => e.state === 'once'],
];

function Table({ list }) {
  const { today } = useApp();
  const [typed, setTyped] = useState('');
  const shown = list.filter((e) => !typed.trim() || fit(`${e.name} ${e.vendor} ${e.categoryName}`, typed) !== null);
  const live = shown.filter((e) => e.state !== 'ended');
  const ended = shown.filter((e) => e.state === 'ended');
  const [rows, Th] = useSort(live, { name: (e) => e.name, price: (e) => plain(e.amount), month: (e) => (e.perMonth === null ? null : plain(e.perMonth)), next: (e) => e.next?.day ?? null }, { key: 'month', down: true });
  const groups = GROUPS.map(([name, test]) => [name, rows.filter(test)]).filter(([, some]) => some.length);
  return html`${list.length > 12 && html`<div class="tool-row"><input class="input find" type="search" placeholder="Find a cost" aria-label="Find a cost" value=${typed} onInput=${(e) => setTyped(e.target.value)} /></div>`}
    ${groups.length > 0 && html`<div class="table-box"><table class="table roomy costs"><thead><tr><${Th} id="name" class="name">Cost</${Th}><th scope="col" class="hide-2">For</th><${Th} id="price" class="n">Price</${Th}><${Th} id="month" class="n hide-2">A month</${Th}><${Th} id="next" class="n hide-3">Next</${Th}></tr></thead>
      ${groups.map(([name, some]) => html`<tbody key=${name ?? 'running'}>${name && html`<tr class="group"><th scope="rowgroup" colspan="5">${name}</th></tr>`}${some.map((e) => html`<${Row} key=${e.uid} e=${e} today=${today} />`)}</tbody>`)}</table></div>`}
    ${!shown.length && html`<p class="soft">No cost by that name.</p>`}
    ${ended.length > 0 && html`<details class="fold" open=${!live.length}><summary>${ended.length === 1 ? 'One cost that has ended' : `${ended.length} costs that have ended`}</summary>
      <ul class="plain-list">${ended.map((e) => html`<li key=${e.uid}><a class="cut" href=${href(`/costs/${e.uid}`)}>${e.name}</a><span class="quiet">${nearDay(e.endsOn, today)}</span></li>`)}</ul></details>`}`;
}

/** The pictures of the projects something is for, with their names for whoever cannot see them. */
function For({ shares }) {
  const { data } = useData('/projects');
  const known = new Map((data?.projects ?? []).map((p) => [p.key, p]));
  if (!shares.length) return null;
  return html`<span class="badges">${shares.slice(0, 4).map((s) => html`<${Badge} key=${s.project} project=${known.get(s.project) ?? { key: s.project, name: s.name }} class="small" tip />`)}${shares.length > 4 && html`<span class="quiet">+${shares.length - 4}</span>`}<span class="hear">${shares.map((s) => s.name).join(', ')}</span></span>`;
}

function Row({ e, today }) {
  const to = href(`/costs/${e.uid}`);
  const once = e.state === 'once';
  const what = e.vendor && !e.name.includes(e.vendor) ? e.vendor : e.categoryName;
  const steady = e.period === 'month' && e.every === 1;
  return html`<tr ...${rowTo(to)}>
    <td class="name"><span class="row"><${Kind} cost=${e} /><span class="cut"><a href=${to}>${e.name}</a> <span class="quiet">${what}</span></span></span>${(e.state !== 'active' && !once && e.state !== 'paused') || e.endsOn ? html`<span class="under-name"><${State} cost=${e} /></span>` : ''}</td>
    <td class="hide-2"><${For} shares=${e.shares} /></td>
    <td class="n"><strong>${money(e.amount, e.unit)}</strong>${!once && html`<span class="sub">${e.cadence.toLowerCase()}</span>`}</td>
    <td class=${cx('n hide-2', steady && 'quiet')}>${e.perMonth === null ? '' : money(e.perMonth, e.unit)}</td>
    <td class="n hide-3 soft">${once ? (e.startsOn > today ? nearDay(e.startsOn, today) : `paid ${nearDay(e.startsOn, today)}`) : e.next ? html`${nearDay(e.next.day, today)}<span class="sub">${inDays(e.next.day, today)}</span>` : ''}</td></tr>`;
}

const KIND = { trial_ends: 'trial ends', starts: 'starts', once: 'once' };

/** Everything due in the next 30 days, day by day. */
function Due({ d }) {
  const { today } = useApp();
  const soon = d.upcoming.filter((x) => inWindow(x.day, today, 30));
  const sums = [...Map.groupBy(soon, (x) => x.unit)].map(([unit, list]) => money(add(...list.map((x) => x.amount)), unit));
  return html`<section class="block"><h2>Due in the next 30 days</h2>
    ${soon.length ? html`<ul class="due-list">${soon.map((x) => html`<li key=${x.expense + x.day}><a href=${href(`/costs/${x.expense}`)}><span class="date"><small>${shortMonth(x.day)}</small>${Number(x.day.slice(8))}</span><span class="cut">${x.name}${KIND[x.kind] && html` <small>${KIND[x.kind]}</small>`}</span><span class="num">${money(x.amount, x.unit)}</span></a></li>`)}</ul>
      <p class="more soft">Together ${listed(sums)}</p>` : html`<p class="soft">Nothing.</p>`}</section>`;
}
const inWindow = (day, today, days) => Date.parse(day) - Date.parse(today) <= days * 86_400_000;

// ---------- One cost ----------

function Sheet({ cost: c, onClose }) {
  const { can, choices, today } = useApp();
  const [open, setOpen] = useState(null);
  const back = () => setOpen(null);
  const [resume, resuming] = useAction(async () => { await post(`/expenses/${c.uid}/resume`, {}); await refresh(); say(`${c.name} runs again`); });
  const [drop, dropping] = useAction(async (from) => { await remove(`/expenses/${c.uid}/prices/${from}`); await refresh(); say('The price was removed'); });
  // Charged again from the day it was paused on: then there was no pause.
  const [lift, lifting] = useAction(async (from) => { await post(`/expenses/${c.uid}/resume`, { on: from }); await refresh(); say('The pause was removed'); });
  const [erase, erasing] = useAction(async () => { await remove(`/expenses/${c.uid}`); onClose(); await refresh(); say(`${c.name} was deleted`); });
  if (open === 'edit') return html`<${CostForm} cost=${c} onClose=${back} />`;
  if (open === 'pause') return html`<${Pause} cost=${c} onClose=${back} />`;
  if (open === 'end') return html`<${End} cost=${c} onClose=${back} />`;
  if (open === 'delete') return html`<${Confirm} title=${`Delete ${c.name}?`} yes="Delete" busy=${erasing.busy} error=${erasing.error} onYes=${erase} onClose=${back}><p>It disappears from the past as well, and earlier months cost less than they did.</p>${c.period && html`<p>If you only stopped paying for it, give it a last day instead.</p>`}</${Confirm}>`;
  const recurring = Boolean(c.period);
  const environment = choices.environments.find((e) => e.id === c.environment)?.name;
  const running = recurring && c.state !== 'ended';
  const footer = can && html`<button type="button" class="button edge" autofocus onClick=${() => setOpen('edit')}><${Icon} name="edit" size=${14} />Edit</button>
    ${running && (c.state === 'paused' ? html`<button type="button" class="button plain" disabled=${resuming.busy} onClick=${resume}>Resume</button>` : html`<button type="button" class="button plain" onClick=${() => setOpen('pause')}>Pause…</button>`)}
    ${running && !c.endsOn && html`<button type="button" class="button plain" onClick=${() => setOpen('end')}>End it…</button>`}
    <button type="button" class="button plain push" onClick=${() => setOpen('delete')}>Delete…</button>`;
  return html`<${Dialog} side title=${c.name} lead=${html`<${Kind} cost=${c} />`} onClose=${onClose} footer=${footer}><div class="story">
    <section><${Big} value=${c.amount} unit=${c.unit} /><p class="soft">${recurring ? c.cadence.toLowerCase() : `paid once, on ${longDay(c.startsOn)}`}${recurring && !(c.period === 'month' && c.every === 1) && c.perMonth !== null ? html`, <span class="num">${money(c.perMonth, c.unit)}</span> a month evened out` : ''}</p><${State} cost=${c} /></section>
    <${Problem} error=${resuming.error ?? dropping.error ?? lifting.error} />
    <dl class="facts-list">
      ${c.next && html`<dt>${c.state === 'trial' ? 'First charge' : 'Next charge'}</dt><dd>${longDay(c.next.day)}, ${inDays(c.next.day, today)}<small>${money(c.next.amount, c.unit)}</small></dd>`}
      ${recurring && html`<dt>Since</dt><dd>${longDay(c.startsOn)}</dd>`}
      <dt>Paid so far</dt><dd class="num">${money(c.paid, c.unit)} <a class="text-quiet" href=${href('/spend', { expense: c.uid, period: recurring ? '12m' : undefined, from: recurring ? undefined : c.startsOn, to: recurring ? undefined : c.startsOn, view: 'lines' })}>Every charge</a></dd>
      ${c.perYear !== null && html`<dt>A year</dt><dd class="num">${money(c.perYear, c.unit)}</dd>`}
      <dt>Kind</dt><dd>${c.categoryName}${c.vendor && html`<small>${c.vendor}</small>`}</dd>
      ${environment && html`<dt>Used for</dt><dd>${environment}</dd>`}
      ${c.note && html`<dt>Note</dt><dd>${c.note}</dd>`}
    </dl>
    <section><h2>For</h2><${Payers} shares=${c.shares} /></section>
    ${c.prices.length > 1 && html`<section><h2>Prices</h2><${Versions} list=${c.prices} since=${c.priceFrom} unit=${c.unit} today=${today} what="price" busy=${dropping.busy} onDrop=${can && drop} /></section>`}
    ${c.pauses.length > 0 && html`<section><h2>Pauses</h2><ul class="due-list">${c.pauses.map((p) => html`<li key=${p.from} class="ends"><span class="row soft">${longDay(p.from)} ${p.until ? `to ${longDay(p.until)}` : 'until you resume it'}</span>${can && html`<button type="button" class="icon-button small push" aria-label=${`Remove the pause from ${longDay(p.from)}`} data-tip="Remove" disabled=${lifting.busy} onClick=${() => lift(p.from)}><${Icon} name="close" size=${13} /></button>`}</li>`)}</ul></section>`}
  </div></${Dialog}>`;
}

/** Whose cost it is, with each part when there are several. */
export function Payers({ shares }) {
  const { data } = useData('/projects');
  const known = new Map((data?.projects ?? []).map((p) => [p.key, p]));
  if (!shares.length) return html`<p class="soft">No project. It counts as unassigned.</p>`;
  return html`<ul class="due-list">${shares.map((s) => html`<li key=${s.project}><a href=${href(`/projects/${s.project}`)}><${Badge} project=${known.get(s.project) ?? { key: s.project, name: s.name }} class="small" /><span class="cut">${s.name}</span>${shares.length > 1 && html`<span class="num">${percent(s.share / 1e6, 2)}</span>`}</a></li>`)}</ul>`;
}

const USUAL = { domain: 'year', certificate: 'year', purchase: '' };

export function CostForm({ cost = null, project, onClose }) {
  const { choices, state, today } = useApp();
  const form = useForm(cost ? {
    name: cost.name, amount: cost.amount, currency: cost.unit, period: cost.period ?? '', every: cost.every ?? 1, startsOn: cost.startsOn, endsOn: cost.endsOn ?? '', trialUntil: cost.trialUntil ?? '',
    vendor: cost.vendor, category: cost.category, environment: cost.environment ?? '', note: cost.note, shares: sharesIn(cost.shares), from: '',
  } : {
    name: '', amount: '', currency: state.settings.view.currency ?? 'USD', period: 'month', every: 1, startsOn: today, endsOn: '', trialUntil: '',
    vendor: '', category: 'other', environment: '', note: '', shares: [{ project: project ?? null, share: '' }], from: '',
  });
  const { values: v } = form;
  const [cadence, setCadence] = useState(0);
  // What a connected provider bills is counted already.
  const accounts = useData(cost ? null : '/accounts');
  const words = ` ${v.name} ${v.vendor} `.toLowerCase().replace(/[^\p{L}\p{N}.]+/gu, ' ');
  const billed = accounts.data?.find((a) => ['active', 'paused'].includes(a.status) && a.about?.can.spend !== 'none' && words.includes(` ${a.providerName.toLowerCase()} `));
  const recurring = v.period !== '';
  const changed = cost && v.amount !== cost.amount && recurring;
  // How often it is charged has no history of its own, so changing that changes what was paid before.
  const turned = Boolean(cost?.period) && (v.period !== cost.period || (Number(v.every) || 1) !== (cost.every ?? 1));
  const save = ({ from, shares, amount: price, ...rest }) => {
    const body = { ...rest, every: Number(rest.every) || 1, endsOn: rest.endsOn || null, trialUntil: rest.trialUntil || null, environment: rest.environment || null, shares: sharesOut(shares) };
    if (!cost) return post('/expenses', { ...body, amount: price });
    return patch(`/expenses/${cost.uid}`, { ...body, ...(price === cost.amount ? {} : { amount: price, from: changed && from ? from : undefined }) });
  };
  // Domains are paid by the year and purchases once. Only a guess, and only before anyone chose.
  const guess = (category) => { if (!cost && !cadence) form.setAll((now) => ({ ...now, period: USUAL[category] ?? 'month', every: 1 })); };
  return html`<${FormDialog} title=${cost ? 'Edit cost' : 'New cost'} form=${form} submit=${cost ? 'Save' : 'Add cost'} done=${cost ? 'Saved' : `${v.name || 'The cost'} was added`} onClose=${onClose} save=${save}>
    <${Text} form=${form} name="name" label="What it is" autofocus maxlength="120" placeholder="Domain, server, subscription…"
      help=${billed && `${billed.providerName} is connected, and what is on its bill counts already. Add this only if it is on another one.`} />
    <${Pick} form=${form} name="category" label="Kind" options=${choices.categories} onChange=${guess} />
    <div class="pair"><${Amount} form=${form} label=${recurring ? 'Price' : 'Amount'} /><div onChange=${() => setCadence(1)}><${Cadence} form=${form} help=${turned && 'This changes what was charged before as well. If it is only from now on, end this cost and add a new one.'} /></div></div>
    ${changed && html`<${Day} form=${form} name="from" label="New price from" optional help=${cost.prices.length > 1 ? `Leave it empty to correct the price since ${longDay(cost.priceFrom)}.` : 'Leave it empty to correct the price for the past as well.'} />`}
    <${Day} form=${form} name="startsOn" label=${recurring ? 'First charged on' : 'Paid on'} help=${recurring ? renews(v) : null} />
    <${Shares} form=${form} />
    <details class="fold" open=${Boolean(cost && (cost.vendor || cost.trialUntil || cost.endsOn || cost.note || cost.environment))}><summary>More</summary><div class="form">
      ${recurring && html`<div class="pair"><${Day} form=${form} name="trialUntil" label="Free until" optional help="The first day you pay for." /><${Day} form=${form} name="endsOn" label="Last day" optional /></div>`}
      <div class="pair"><${Text} form=${form} name="vendor" label="From whom" optional maxlength="120" /><${Pick} form=${form} name="environment" label="Used for" optional options=${[['', 'Not set'], ...choices.environments.map((e) => [e.id, e.name])]} /></div>
      <${Text} form=${form} name="note" label="Note" optional area maxlength="1000" /></div></details>
  </${FormDialog}>`;
}

const ORDINAL = (n) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;
/** When it comes back, so nobody has to guess what the date is for. */
function renews({ period, every, startsOn }) {
  if (!/^\d{4}-\d\d-\d\d$/.test(startsOn)) return null;
  const day = Number(startsOn.slice(8));
  const many = Number(every) > 1;
  if (period === 'month' && !many) return `Charged again on the ${ORDINAL(day)} of every month${day > 28 ? ', or on its last day' : ''}.`;
  if (period === 'year' && !many) return `Charged again every ${nearDay(startsOn, startsOn)}.`;
  return 'Every charge is counted from this day.';
}

function Pause({ cost, onClose }) {
  const { today } = useApp();
  const form = useForm({ from: today, until: '' });
  return html`<${FormDialog} title=${`Pause ${cost.name}`} form=${form} submit="Pause" done=${`${cost.name} is paused`} onClose=${onClose} save=${(v) => post(`/expenses/${cost.uid}/pause`, { from: v.from, until: v.until || null })}>
    <p class="soft">Nothing is charged while it is paused.</p>
    <div class="pair"><${Day} form=${form} name="from" label="From" autofocus /><${Day} form=${form} name="until" label="Resumes on" optional /></div>
  </${FormDialog}>`;
}

function End({ cost, onClose }) {
  const { today } = useApp();
  const form = useForm({ on: today });
  return html`<${FormDialog} title=${`End ${cost.name}`} form=${form} submit="End it" done=${`${cost.name} ends`} onClose=${onClose} save=${(v) => post(`/expenses/${cost.uid}/cancel`, v)}>
    <p class="soft">It is not charged again after this day. What was paid until then stays in your history.</p>
    <${Day} form=${form} name="on" label="Last day" autofocus />
  </${FormDialog}>`;
}
