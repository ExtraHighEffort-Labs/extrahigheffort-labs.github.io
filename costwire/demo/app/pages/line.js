// One line of a bill, explained: what it is, where it was read, how it was worked out, whose it
// is, and what is not certain about it.
import { useApp } from '../lib/app.js';
import { ago, count, counted, isZero, longDay, moment, money, percent, plain, shortDay, weekDay } from '../lib/format.js';
import { useData } from '../lib/hooks.js';
import { html } from '../lib/html.js';
import { href } from '../lib/router.js';
import { Badge, Icon, Mark } from '../ui/icon.js';
import { Dialog } from '../ui/overlay.js';
import { Notice, Pending } from '../ui/parts.js';
import { Big } from '../ui/spend.js';

const HOW = { manual: 'You assigned it', matched: 'Matched by name', imported: 'From an imported map', none: 'Not assigned to a project', rule: 'From an imported map' };
const ORIGIN = {
  api: 'Read from the provider’s billing data', balance: 'Worked out from how a balance changed', legacy: 'Brought over from CostWire 0.1.0', import: 'From a file you added', user: 'Entered by you',
};
const STATE = {
  complete: 'This day is complete.', spread: 'The provider gives a total for several days. It is spread over them.', settling: 'The provider may still correct this day.', open: 'This day is not over, so it can still grow.',
  partial: 'Only part of this day is known. The real amount is at least this.', missing: 'This day has not been read since it ended.', untracked: 'This day is before the first reading.',
};
const clock = (iso) => iso.slice(11, 16);

export function Line({ id, question, onClose }) {
  const line = useData(`/records/${id}`, Object.fromEntries(['method', 'expenses', 'currency'].filter((k) => question[k]).map((k) => [k, question[k]])));
  return html`<${Dialog} side title=${line.data?.item ?? 'One line'} onClose=${onClose}><${Pending} of=${line}>${() => html`<${Story} r=${line.data} />`}</${Pending}></${Dialog}>`;
}

function Story({ r }) {
  const { choices, now } = useApp();
  const cls = choices.classes.find((c) => c.id === r.class);
  const kind = choices.kinds.find((c) => c.id === r.kind);
  const credit = r.parts.reduce((sum, p) => sum + plain(p.credit), 0);
  const converted = r.parts.find((p) => p.original);
  const sourceKind = choices.sources.find((s) => s.id === r.source.kind)?.name;
  return html`<div class="story">
    <div><${Big} value=${r.amount} unit=${r.unit} /><p class="soft">${weekDay(r.day)}, ${r.day.slice(0, 4)}${r.kind !== 'usage' ? ` · ${kind?.name}` : ''}</p></div>
    ${r.kind === 'memo' && html`<${Notice}>For information only. This line is in no total.</${Notice}>`}
    ${r.coverage.state !== 'complete' && html`<${Notice} level=${['partial', 'missing'].includes(r.coverage.state) ? 'warning' : 'info'}>${STATE[r.coverage.state]}</${Notice}>`}

    <section><h2>Where it comes from</h2><dl class="facts-list">
      <dt>Service</dt><dd><a class="row" href=${href(`/accounts/${r.account.key}`)}><${Mark} provider=${r.provider.id} class="small" />${r.account.name}${r.account.name !== r.provider.name ? html` <span class="quiet">${r.provider.name}</span>` : ''}</a></dd>
      ${r.source.name && html`<dt>${sourceKind ?? 'Source'}</dt><dd>${r.source.name}${r.source.ref && r.source.ref !== r.source.name && html`<small><code>${r.source.ref}</code></small>`}</dd>`}
      ${r.used && html`<dt>Used</dt><dd>${counted(r.used.quantity, r.used.measure)}<small>as the provider counts it</small></dd>`}
      <dt>How sure</dt><dd>${cls?.name}<small>${cls?.about}</small></dd>
      <dt>Origin</dt><dd>${ORIGIN[r.origin] ?? r.origin}${r.basis?.how && html`<small>${r.basis.how}</small>`}</dd>
      ${r.file && html`<dt>File</dt><dd>${r.file.file || 'Without a name'}<small>${r.file.lines > 1 ? `Line ${r.file.line} and ${count(r.file.lines - 1, 'more line')} that ${r.file.lines === 2 ? 'says' : 'say'} the same, added up` : `Line ${r.file.line}`}</small></dd>`}
      ${r.raw !== null && html`<dt>${r.file ? 'As it is written' : 'As it was sent'}</dt><dd><code>${r.raw}</code><small>Kept as text, because it has more decimals than CostWire counts with.</small></dd>`}
      <dt>Read</dt><dd>${r.readAt ? html`${moment(r.readAt)}<small>${ago(r.readAt, now)}</small>` : 'Not known'}</dd>
    </dl></section>

    ${r.balance?.intervals.length > 0 && html`<${Measured} r=${r} />`}

    <section><h2>Whose it is</h2>
      <ul class="who">${r.projects.map((p) => html`<li key=${p.key}><${Badge} project=${p} /><span><a href=${p.key === 'none' ? href('/projects/assign') : href(`/projects/${p.key}`)}>${p.name}</a>${p.environment && html` <span class="quiet">${choices.environments.find((e) => e.id === p.environment)?.name}</span>`}
        <small>${HOW[p.how] ?? 'Assigned'}${p.through === 'account' ? ', through its account' : ''}. ${p.how === 'none' ? '' : 'This is your decision, not part of the bill.'}</small></span>${p.share < 1e6 && html`<span class="num push">${percent(p.share / 1e6, 2)}</span>`}</li>`)}</ul></section>

    ${(credit < 0 || converted || r.parts.length > 1) && html`<section><h2>In your numbers</h2><div class="table-box"><table class="table dense"><thead><tr><th scope="col" class="name">Project</th><th scope="col" class="n">Amount</th>${credit < 0 && html`<th scope="col" class="n">Credit</th>`}<th scope="col" class="n">Counts as</th></tr></thead>
      <tbody>${r.parts.map((p, i) => html`<tr key=${i}><td class="name"><span class="cut">${p.project.name}</span></td><td class="n">${money(p.amount, p.unit)}</td>${credit < 0 && html`<td class="n">${isZero(p.credit) ? '' : money(p.credit, p.unit)}</td>`}<td class="n strong">${money(p.net, p.unit)}</td></tr>`)}</tbody></table></div>
      ${converted && html`<p class="quiet">Converted at 1 ${converted.original.unit} = ${converted.original.rate} ${converted.unit}, the rate of ${longDay(converted.original.rateDay)}.</p>`}</section>`}

    ${r.revisions.length > 0 && html`<section><h2>It changed</h2><ul class="log">${r.revisions.map((v) => html`<li key=${v.at}><span class="quiet">${moment(v.at)}</span><span>All of ${shortDay(r.day)} went from ${money(v.before, r.unit)} to ${money(v.after, r.unit)}.</span></li>`)}</ul></section>`}

    ${r.limits.length > 0 && html`<section><h2>What ${r.provider.name} does not say</h2><ul class="bullets">${r.limits.map((t) => html`<li key=${t}>${t}</li>`)}</ul>
      ${r.provider.docs[0] && html`<p><a href=${r.provider.docs[0]} target="_blank" rel="noreferrer noopener">Their documentation<${Icon} name="out" size=${12} class="inline" /></a></p>`}</section>`}
  </div>`;
}

/** Steps that say nothing about spend, and why. */
const OUTCOME = { increase: 'money was added', unreadable: 'could not be read', imported: 'from CostWire 0.1.0' };

/** Spend that was measured: every step of the balance that day. */
function Measured({ r }) {
  return html`<section><h2>How it was measured</h2><p class="soft">${r.provider.name} does not say what each day cost, only what is left. What the balance lost between two readings was spent.</p>
    <div class="table-box"><table class="table dense"><thead><tr><th scope="col">From</th><th scope="col">To</th><th scope="col" class="n">Before</th><th scope="col" class="n">After</th><th scope="col" class="n">That day</th></tr></thead>
    <tbody>${r.balance.intervals.map((i) => html`<tr key=${i.from}><td class="nowrap">${i.from.slice(0, 10) === r.day ? '' : `${shortDay(i.from.slice(0, 10))}, `}${clock(i.from)}</td><td class="nowrap">${i.to.slice(0, 10) === r.day ? '' : `${shortDay(i.to.slice(0, 10))}, `}${clock(i.to)}</td><td class="n">${money(i.before, r.unit)}</td><td class="n">${money(i.after, r.unit)}${!isZero(i.added) && html`<span class="sub">${money(i.added, r.unit, { sign: true })} added</span>`}</td><td class="n strong">${i.share === null || i.share === undefined ? OUTCOME[i.outcome] ?? i.outcome : money(i.share, r.unit)}</td></tr>`)}</tbody></table></div>
    <p class="quiet">Times are in UTC, like the days of the bill.</p></section>`;
}
