// Money coming in, and whether each project pays for itself. Never called a profit: what is left
// here still has to cover everything CostWire does not know about.
import { patch, post, refresh, remove } from '../lib/api.js';
import { useApp } from '../lib/app.js';
import { abs, amount, inDays, isNegative, isZero, longDay, mainUnit, money, monthName, nearDay, percent, plain, range, rough, shortDay, usedPart } from '../lib/format.js';
import { useAction, useData } from '../lib/hooks.js';
import { cx, html, useState } from '../lib/html.js';
import { ask, go, href, useRoute } from '../lib/router.js';
import { PairChart } from '../charts/pairs.js';
import { Amount, Cadence, Day, FormDialog, Pick, Text, useForm } from '../ui/form.js';
import { Badge, Icon, Mark } from '../ui/icon.js';
import { Confirm, Dialog, say } from '../ui/overlay.js';
import { Empty, Facts, Meter, Pending, rowTo, useSort } from '../ui/parts.js';
import { Filters, periodOf, PeriodPicker } from '../ui/question.js';
import { Head } from '../ui/shell.js';
import { Big, costOf, Gaps, hasCost, hasGaps, listed, mixed, Unconverted } from '../ui/spend.js';

export function Revenue({ id = null }) {
  const { query } = useRoute();
  const { can } = useApp();
  const d = useData('/revenue', { ...periodOf(query), project: query.project, currency: query.currency });
  const open = id && d.data?.entries.find((e) => e.uid === id);
  const close = () => go(href('/revenue', query), { replace: true });
  return html`<${Head} title="Revenue">${d.data?.enabled && html`<${PeriodPicker} period=${d.data.period} />`}${can && d.data?.enabled && html`<a class="button main" href=${href('/revenue', { ...query, add: 1 })}><${Icon} name="plus" size=${14} />Add</a>`}</${Head}>
    <div class="page"><${Pending} of=${d}>${() => (d.data.enabled ? html`<${Board} d=${d.data} old=${d.old} query=${query} />` : html`<${First} />`)}</${Pending}></div>
    ${open && html`<${Sheet} key=${id} entry=${open} onClose=${close} />`}
    ${id && d.data && !open && html`<${Dialog} side title="This entry is gone" onClose=${close}><p class="soft">It was deleted, or the link is incomplete.</p></${Dialog}>`}
    ${query.add && can && html`<${RevenueForm} project=${query.project} onClose=${() => ask({ add: null })} />`}`;
}

const First = () => {
  const { can } = useApp();
  return html`<${Empty} title="See which projects pay for themselves" actions=${can && html`<a class="button main" href=${href('/revenue', { add: 1 })}>Add income</a><a class="button edge" href=${href('/accounts/connect/stripe')}>Connect Stripe</a>`}>
    Add what a project brings in, by hand or from Stripe, and CostWire sets it against what the project costs. This is optional. If you only watch costs, you never need this page.</${Empty}>`;
};

/** A currency in which nothing came in or was spent. Something may still be expected. */
const isIdle = (u) => isZero(u.income) && isZero(u.net) && !hasCost(u);

function Board({ d, old, query }) {
  const { state } = useApp();
  const main = mainUnit(d.units.map((u) => ({ ...u, money: true })), query.display ?? state.settings.view.currency);
  const months = d.months.find((m) => m.unit === main?.unit);
  // Months before the first amount say nothing.
  const from = months?.points.findIndex((p) => !isZero(p.net) || !isZero(p.cost)) ?? -1;
  const points = from < 0 ? [] : months.points.slice(Math.min(from, months.points.length - 2));
  return html`<div class="board">
    <div class=${cx('board-main', old && 'old')}>
      ${query.project !== undefined && html`<${Filters} only=${['project']} />`}
      <${Now} d=${d} main=${main} />
      ${points.length > 1 && html`<${PairChart} title="Month by month" unit=${months.unit} points=${points} names=${['Came in, after fees', 'Costs']} onPick=${(p) => ask({ period: null, from: null, to: null, month: p.day.slice(0, 7) })} pickText="Click to see this month" />`}
      ${[].concat(query.project ?? []).length !== 1 && html`<${Projects} d=${d} main=${main} />`}
      <${Entries} d=${d} />
    </div>
    <aside class="board-rail" aria-label="How it is worked out">${main && !isIdle(main) && html`<${Sum} d=${d} u=${main} />`}<${Counts} /></aside>
  </div>`;
}

/** 'in December', 'from Dec 1 to 12' */
const during = (period, today) => (period.id === 'month' ? 'this month' : /-01$/.test(period.from) && period.to.slice(0, 7) === period.from.slice(0, 7) && period.to !== period.from ? `in ${monthName(period.from, { year: period.from.slice(0, 4) !== today.slice(0, 4) })}` : range(period.from, period.to, { today }));

function Now({ d, main }) {
  const { today } = useApp();
  const when = during(d.period, today);
  const missing = hasGaps(d.coverage);
  const rates = html`<${Unconverted} rows=${d.unconverted.flatMap((u) => [!isZero(u.amount) && { unit: u.unit, net: u.amount, as: 'in revenue' }, !isZero(u.cost) && { unit: u.unit, net: u.cost, as: 'in costs' }].filter(Boolean))} ahead=${d.unconverted.filter((u) => !isZero(u.costAhead)).map((u) => ({ unit: u.unit, net: u.costAhead }))} currency=${d.view.currency} />`;
  const ahead = main && [
    !isZero(main.scheduled) && ['Still to come in', money(main.scheduled, main.unit)],
    d.period.daysLeft > 0 && !isZero(main.forecastCost) && [`Costs by ${shortDay(d.period.to)}`, rough(main.forecastCost, main.unit)],
  ];
  const rest = d.units.filter((u) => u.unit !== main?.unit && !isIdle(u));
  const foot = (missing || rest.length > 0) && html`<div class="now-foot"><${Gaps} coverage=${d.coverage} />
      ${rest.length > 0 && html`<span class="num">In other currencies: ${rest.map((u) => (u.contribution === null ? `unknown in ${u.unit}` : `${money(abs(amount(u.contribution)), u.unit)} ${isNegative(u.contribution) ? 'short' : 'left'}`)).join(' · ')}</span><a class="text-quiet" href=${href('/settings/currency')}>Show everything in one currency</a>`}</div>`;
  if (!main || isIdle(main)) {
    return html`<section class="now" aria-label="What is left">
      <div class="now-main"><p class="soft">${d.unconverted.length ? `Nothing ${when} is in ${d.view.currency}.` : missing ? `Nothing is recorded ${when}. Something may have been spent all the same.` : `Nothing came in and nothing was spent ${when}.`}</p></div>
      ${main && html`<${Facts} list=${ahead} />`}${foot}${rates}</section>`;
  }
  const { breakEven, contribution } = main;
  const running = d.period.daysLeft > 0;
  return html`<section class="now" aria-label="What is left">
    <div class="now-main">${contribution === null ? html`<p class="big">Unknown</p>` : html`<${Big} value=${abs(amount(contribution))} unit=${main.unit} />`}
      <p class="now-words">${contribution === null ? `what is left ${when}, because the costs are not known yet` : isNegative(contribution) ? `short ${when}: costs are higher than what came in` : `left after costs ${when}${main.margin === null ? '' : `, ${percent(main.margin)} of sales`}`}</p></div>
    <${Facts} list=${[
      contribution === null && ['Came in, after fees', money(main.net, main.unit)],
      breakEven && !isZero(breakEven.sales) && [running ? `Break-even for the whole ${d.period.id === 'month' ? 'month' : 'period'}` : 'Break-even', money(breakEven.sales, main.unit), `in sales, ${isZero(breakEven.left) ? 'reached' : d.period.current ? `${money(breakEven.left, main.unit)} to go` : 'not reached'}`],
      ...ahead,
    ]} />
    ${foot}${rates}
  </section>`;
}

/** The sum behind the big number, line by line. */
function Sum({ d, u }) {
  const taken = [['Refunds', u.refunds], ['Discounts', u.discounts], ['Passed on', u.passedOn]].filter(([, v]) => !isZero(v));
  const { query } = useRoute();
  const minus = (v) => money(-amount(v), u.unit);
  return html`<section class="block"><h2>How it adds up</h2><dl class="sum">
    <dt>Income</dt><dd>${money(u.income, u.unit)}</dd>
    ${taken.map(([name, v]) => html`<dt key=${name}>${name}</dt><dd>${minus(v)}</dd>`)}
    ${taken.length > 0 && html`<dt class="step-sum">Sales</dt><dd class="step-sum">${money(u.sales, u.unit)}</dd>`}
    ${!isZero(u.fees) && html`<dt>Payment fees</dt><dd>${minus(u.fees)}</dd>`}
    <dt><a href=${href('/spend', { ...periodOf(query), project: query.project })}>Costs</a> after credits</dt><dd>${u.cost === null ? 'unknown' : minus(u.cost)}</dd>
    <dt class="step-sum">${u.contribution !== null && isNegative(u.contribution) ? 'Short' : 'Left'}</dt><dd class="step-sum">${u.contribution === null ? 'unknown' : money(u.contribution, u.unit)}</dd></dl></section>`;
}

function Counts() {
  const { choices } = useApp();
  return html`<section class="block"><h2>This is not your profit</h2>
    <p class="soft">These are not in it:</p><ul class="bullets">${choices.revenue.excluded.map((t) => html`<li key=${t}>${t}</li>`)}</ul></section>`;
}

function Projects({ d, main }) {
  const earning = d.projects.filter((p) => p.hasRevenue);
  const others = d.projects.filter((p) => !p.hasRevenue && p.units.some(hasCost));
  const first = (p) => p.units.find((u) => u.unit === main.unit) ?? p.units[0];
  const known = (value) => (value === null ? null : plain(value));
  const [rows, Th] = useSort(earning, { name: (p) => p.project.name, net: (p) => plain(first(p).net), cost: (p) => known(first(p).cost), left: (p) => known(first(p).contribution) }, { key: 'left', down: true });
  const { query } = useRoute();
  if (!main || !d.projects.some((p) => p.hasRevenue || p.units.some(hasCost))) return null;
  const two = earning.filter((p) => mixed(p.units));
  return html`<section class="block"><h2>By project</h2>
    ${earning.length > 0 ? html`<div class="table-box"><table class="table roomy"><thead><tr><${Th} id="name" class="name">Project</${Th}><${Th} id="net" class="n hide-2">Came in</${Th}><${Th} id="cost" class="n hide-2">Costs</${Th}><${Th} id="left" class="n">Left</${Th}><th scope="col" class="hide-1">Costs covered</th></tr></thead>
      <tbody>${rows.map((p) => html`<${ProjectRow} key=${p.project.key} p=${p} query=${query} />`)}</tbody></table></div>` : html`<p class="soft">Nothing came in for a project in this time.</p>`}
    ${two.length > 0 && html`<p class="fine-print">${listed(two.map((p) => p.project.name))} ${two.length === 1 ? 'earns' : 'earn'} in one currency and ${two.length === 1 ? 'pays' : 'pay'} in another. <a href=${href('/settings/currency')}>Choose one currency</a> to see what is left.</p>`}
    ${others.length > 0 && html`<details class="fold small-fold"><summary>${others.length === 1 ? 'One other only costs money' : `${others.length} others only cost money`}</summary><ul class="plain-list">${others.map((p) => html`<li key=${p.project.key}><${Badge} project=${p.project} class="small" /><a class="cut" href=${href(p.project.key === 'none' ? '/projects/assign' : `/projects/${p.project.key}`)}>${p.project.name}</a><span class="num push soft">${p.units.filter(hasCost).map(costOf).join(' · ')}</span></li>`)}</ul></details>`}
  </section>`;
}

/** The amounts of a row under each other. The ones that are zero are left out, the ones nobody knows are not. */
const each = (units, pick, keep = (u) => pick(u) === null || !isZero(pick(u))) => {
  const some = units.filter(keep);
  return some.length ? some.map((u, i) => html`<span key=${u.unit} class=${cx('num', i && 'sub', pick(u) === null && 'quiet')}>${pick(u) === null ? 'unknown' : money(pick(u), u.unit)}</span>`) : html`<span class="quiet">—</span>`;
};

function ProjectRow({ p, query }) {
  const none = p.project.key === 'none';
  const to = href(none ? '/projects/assign' : `/projects/${p.project.key}`, periodOf(query));
  const units = p.units.filter((u) => !isIdle(u));
  const apart = mixed(units);
  const one = !apart && units.length === 1 ? units[0] : null;
  const free = !units.some(hasCost);
  const part = one && plain(one.cost) > 0 ? plain(one.net) / plain(one.cost) : null;
  const words = part === null ? null : part < 1 ? usedPart(Math.max(0, part)) : part >= 100 ? 'over 100 times' : part < 1.05 ? 'just' : `${part.toLocaleString('en-US', { maximumFractionDigits: 1 })} times`;
  return html`<tr ...${rowTo(to)}>
    <td class="name"><span class="row"><${Badge} project=${p.project} /><a class="cut" href=${to}>${none ? 'No project' : p.project.name}</a></span></td>
    <td class="n hide-2">${each(units, (u) => u.net)}</td>
    <td class="n hide-2">${each(units, (u) => u.cost)}</td>
    <td class="n"><strong>${apart ? html`<span class="quiet">two currencies</span>` : each(units, (u) => u.contribution, () => true)}</strong></td>
    <td class="hide-1 cover-cell">${part === null ? html`<span class="quiet">${free ? 'No costs' : '—'}</span>` : part >= 1 ? html`<span class="state"><span class="good"><${Icon} name="check" size=${14} /></span><span class="num">${words}</span></span>` : html`<span class="row"><${Meter} part=${Math.max(0, part)} level="warn" label=${`What came in covers ${words} of the costs`} /><span class="num">${words}</span></span>`}</td></tr>`;
}

// ---------- What was entered, and what is read ----------

function Entries({ d }) {
  const { today, choices } = useApp();
  const { query } = useRoute();
  const { data: accounts } = useData('/accounts');
  const [all, setAll] = useState(false);
  const mine = d.entries.filter((e) => !query.project || [].concat(query.project).includes(e.project?.key ?? 'none'));
  const reading = query.project ? [] : (accounts ?? []).filter((a) => a.about?.can.revenue);
  const types = Object.fromEntries(choices.revenueTypes.map((t) => [t.id, t.name]));
  const again = mine.filter((e) => e.period && e.state !== 'ended');
  const once = mine.filter((e) => !e.period);
  const ended = mine.filter((e) => e.period && e.state === 'ended');
  const shown = all ? once : once.slice(0, 8);
  const row = (e) => {
    const to = href(`/revenue/${e.uid}`, query);
    return html`<tr key=${e.uid} ...${rowTo(to)}><td class="name"><span class="row"><${Badge} project=${face(d, e)} /><span class="cut"><a href=${to}>${e.name}</a>${e.type !== 'income' && html` <span class="quiet">${types[e.type].toLowerCase()}</span>`}</span></span></td>
      <td class="hide-2 soft nowrap">${e.period ? e.cadence : ''}</td><td class="n hide-3 soft">${e.next ? html`${nearDay(e.next.day, today)}<span class="sub">${inDays(e.next.day, today)}</span>` : nearDay(e.day, today)}</td><td class="n"><strong>${money(e.type === 'income' ? e.amount : -amount(e.amount), e.unit)}</strong></td></tr>`;
  };
  return html`<section class="block"><h2>Where it comes from</h2>
    ${reading.length > 0 && html`<ul class="plain-list">${reading.map((a) => html`<li key=${a.uid}><${Mark} provider=${a.provider} /><a class="cut" href=${href(`/accounts/${a.uid}`)}>${a.name}</a><span class="quiet push">read from ${a.providerName}</span></li>`)}</ul>`}
    ${again.length + once.length > 0 && html`<div class="table-box"><table class="table roomy"><thead><tr><th scope="col" class="name">Entered by you</th><th scope="col" class="hide-2">How often</th><th scope="col" class="n hide-3">Date</th><th scope="col" class="n">Amount</th></tr></thead>
      <tbody>${again.map(row)}${shown.map(row)}</tbody></table></div>`}
    ${once.length > shown.length && html`<p class="more"><button type="button" class="text-quiet" onClick=${() => setAll(true)}>Show all ${once.length} single amounts</button></p>`}
    ${!mine.length && !reading.length && html`<p class="soft">Nothing entered${query.project ? ' for this project' : ''} yet.</p>`}
    ${ended.length > 0 && html`<details class="fold small-fold"><summary>${ended.length === 1 ? 'One that has ended' : `${ended.length} that have ended`}</summary><ul class="plain-list">${ended.map((e) => html`<li key=${e.uid}><a class="cut" href=${href(`/revenue/${e.uid}`, query)}>${e.name}</a><span class="quiet">${range(e.day, e.endsOn, { today })}</span><span class="num push">${money(e.amount, e.unit)}</span></li>`)}</ul></details>`}
  </section>`;
}
const face = (d, e) => (e.project ? d.projects.find((p) => p.project.key === e.project.key)?.project ?? e.project : null);

function Sheet({ entry: e, onClose }) {
  const { can, choices, today } = useApp();
  const { data } = useData('/projects');
  const [open, setOpen] = useState(null);
  const back = () => setOpen(null);
  const [erase, erasing] = useAction(async () => { await remove(`/revenue/${e.uid}`); onClose(); await refresh(); say(`${e.name} was deleted`); });
  if (open === 'edit') return html`<${RevenueForm} entry=${e} onClose=${back} onDone=${({ revenue }) => { if (revenue !== e.uid) go(href(`/revenue/${revenue}`), { replace: true }); }} />`;
  if (open === 'end') return html`<${End} entry=${e} onClose=${back} />`;
  if (open === 'delete') return html`<${Confirm} title=${`Delete ${e.name}?`} yes="Delete" busy=${erasing.busy} error=${erasing.error} onYes=${erase} onClose=${back}><p>${e.period ? 'It disappears from every month it counted in. If it only stopped, give it a last day instead.' : 'It disappears from the month it counted in.'}</p></${Confirm}>`;
  const project = e.project && (data?.projects.find((p) => p.key === e.project.key) ?? e.project);
  const type = choices.revenueTypes.find((t) => t.id === e.type).name;
  const footer = can && html`<button type="button" class="button edge" autofocus onClick=${() => setOpen('edit')}><${Icon} name="edit" size=${14} />Edit</button>
    ${e.period && e.state !== 'ended' && !e.endsOn && html`<button type="button" class="button plain" onClick=${() => setOpen('end')}>End it…</button>`}
    <button type="button" class="button plain push" onClick=${() => setOpen('delete')}>Delete…</button>`;
  return html`<${Dialog} side title=${e.name} onClose=${onClose} footer=${footer}><div class="story">
    <section><${Big} value=${e.amount} unit=${e.unit} /><p class="soft">${e.period ? `${type.toLowerCase()}, ${e.cadence.toLowerCase()}` : `${type.toLowerCase()} on ${longDay(e.day)}`}</p></section>
    <dl class="facts-list">
      ${e.next && html`<dt>Next</dt><dd>${longDay(e.next.day)}, ${inDays(e.next.day, today)}</dd>`}
      ${e.period && html`<dt>Since</dt><dd>${longDay(e.day)}</dd>`}
      ${e.endsOn && html`<dt>Last day</dt><dd>${longDay(e.endsOn)}</dd>`}
      <dt>Project</dt><dd>${project ? html`<a class="row" href=${href(`/projects/${project.key}`)}><${Badge} project=${project} class="small" />${project.name}</a>` : 'None'}</dd>
      ${e.note && html`<dt>Note</dt><dd>${e.note}</dd>`}
    </dl></div></${Dialog}>`;
}

const ABOUT = {
  income: 'What customers paid you, before fees.',
  refund: 'What you paid back. Enter it as a positive amount.',
  discount: 'What you took off the price, if the income is entered at its full price.',
  passed_on: 'Money that only passes through you: sales tax, or the part of your sellers.',
  fee: 'What the payment service or the app store kept.',
};

export function RevenueForm({ entry = null, project, onClose, onDone }) {
  const { choices, state, today } = useApp();
  const { data } = useData('/projects');
  const form = useForm(entry
    ? { name: entry.name, type: entry.type, amount: entry.amount, currency: entry.unit, period: entry.period ?? '', every: entry.every ?? 1, day: entry.day, endsOn: entry.endsOn ?? '', note: entry.note, project: entry.project?.key ?? '', from: '' }
    : { name: '', type: 'income', amount: '', currency: state.settings.view.currency ?? 'USD', period: '', every: 1, day: today, endsOn: '', note: '', project: [].concat(project ?? '')[0], from: '' });
  const { values: v } = form;
  const again = v.period !== '';
  const changed = entry?.period && again && (v.amount !== entry.amount || v.period !== entry.period || (Number(v.every) || 1) !== (entry.every ?? 1));
  const save = ({ from, ...rest }) => {
    const body = { ...rest, every: Number(rest.every) || 1, endsOn: rest.endsOn || null, project: rest.project || null };
    return entry ? patch(`/revenue/${entry.uid}`, changed && from ? { ...body, from } : body) : post('/revenue', body);
  };
  const projects = (data?.projects ?? []).filter((p) => p.status === 'active' || p.key === v.project);
  return html`<${FormDialog} title=${entry ? 'Edit entry' : 'New entry'} form=${form} submit=${entry ? 'Save' : 'Add'} done=${entry ? 'Saved' : `${v.name || 'The entry'} was added`} onClose=${onClose} onDone=${onDone} save=${save}>
    <${Text} form=${form} name="name" label="What it is" autofocus maxlength="120" placeholder="Retainer, subscriptions, a sale…" />
    <${Pick} form=${form} name="type" label="Kind" options=${choices.revenueTypes} help=${ABOUT[v.type]} />
    <div class="pair"><${Amount} form=${form} /><${Cadence} form=${form} /></div>
    ${changed && html`<${Day} form=${form} name="from" label="Applies from" optional help="Leave it empty to correct the past as well." />`}
    <div class="pair"><${Day} form=${form} name="day" label=${again ? 'First on' : 'Date'} />${again && html`<${Day} form=${form} name="endsOn" label="Last day" optional />`}</div>
    <${Pick} form=${form} name="project" label="For which project" options=${[['', 'No project'], ...projects.map((p) => [p.key, p.name])]} />
    <${Text} form=${form} name="note" label="Note" optional area maxlength="1000" />
  </${FormDialog}>`;
}

function End({ entry, onClose }) {
  const { today } = useApp();
  const form = useForm({ endsOn: today });
  return html`<${FormDialog} title=${`End ${entry.name}`} form=${form} submit="End it" done=${`${entry.name} ends`} onClose=${onClose} save=${(v) => patch(`/revenue/${entry.uid}`, v)}>
    <p class="soft">It is not counted again after this day. What came in until then stays.</p>
    <${Day} form=${form} name="endsOn" label="Last day" autofocus />
  </${FormDialog}>`;
}
