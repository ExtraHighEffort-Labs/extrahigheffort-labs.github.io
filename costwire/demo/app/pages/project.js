// One project: what it costs and where that comes from, how it stands against its budget, and
// what belongs to it.
import { BarChart } from '../charts/bars.js';
import { MonthChart } from '../charts/month.js';
import { patch, post, refresh, remove } from '../lib/api.js';
import { useApp } from '../lib/app.js';
import { partsOf } from '../lib/colors.js';
import { addMonths, ago, count, isNegative, isZero, mainUnit, money, monthEnd, monthName, monthStart, nearDay, percent, plain, range, rough, share, shortDay, usedPart } from '../lib/format.js';
import { useAction, useData, useRemembered } from '../lib/hooks.js';
import { cx, html, useEffect, useState } from '../lib/html.js';
import { go, href, useRoute } from '../lib/router.js';
import { Day, FormDialog, Text, useForm } from '../ui/form.js';
import { Badge, Icon, Mark } from '../ui/icon.js';
import { More } from '../ui/more.js';
import { Confirm, Hint, Item, Menu, say } from '../ui/overlay.js';
import { AlertsShort } from '../ui/alert.js';
import { BudgetBar, LEVEL, limitOf, spentOf, standing } from '../ui/budget.js';
import { Empty, Facts, Pending, Problem, Segments } from '../ui/parts.js';
import { PeriodPicker, periodOf } from '../ui/question.js';
import { Rows } from '../ui/rows.js';
import { Head } from '../ui/shell.js';
import { FinancialStrip, NextMoves, ScenarioLink, SpendingSummary, Trends, UnitPicker } from '../ui/insights.js';
import { Compared, costOf, hasCost, listed, mixed, Nothing, Others, Sureness, Total, Unconverted } from '../ui/spend.js';
import { Merge, ProjectForm, Suggestions } from './projects.js';

export function Project({ id }) {
  const { query } = useRoute();
  const { can, workspace, state } = useApp();
  const question = { ...periodOf(query), currency: query.currency };
  const financials = useData('/dashboard', { ...question, project: id, unit: query.display });
  const money = financials.data;
  const tabs = [['/', 'Summary'], ['/spend', 'Spend'], ...(state.showRevenue ? [['/revenue', 'Revenue']] : []), ['/customers', 'Customers'], ['/simulate', 'Pricing'], ['/savings', 'Savings'], ['/reports', 'Reports']];
  const page = useData(`/projects/${id}`, question);
  const others = useData('/projects');
  const [open, setOpen] = useState(null);
  const close = () => setOpen(null);
  const { data } = page;
  const p = data?.project;
  const current = money && !financials.old && !financials.error;
  const financial = current && state.showRevenue && money.summary.sales != null && workspace.mode !== 'costs';
  const otherUnit = current && !page.old && data?.series && query.display && money.unit !== data.series.unit;
  useEffect(() => { if (data?.movedTo) go(href(`/projects/${data.movedTo.key}`, question), { replace: true }); }, [data]);
  const [archive, archiving] = useAction(async () => { await patch(`/projects/${id}`, { archived: p.status === 'active' }); await refresh(); say(p.status === 'active' ? `${p.name} is archived` : `${p.name} is back`); });
  const [drop, dropping] = useAction(async () => { await remove(`/projects/${id}`); go('/projects', { replace: true }); await refresh(); say(`${p.name} was deleted`); });
  return html`<${Head} title=${p?.name ?? 'Project'} back=${['Projects', '/projects']} lead=${p && html`<${Badge} project=${p} />`} tabs=${html`<nav class="tabs" aria-label="Project views">${tabs.map(([to, label]) => html`<a href=${href(workspace.to(to, id))} aria-current=${to === '/' ? 'page' : undefined}>${label}</a>`)}</nav>`}>
      <${UnitPicker} data=${money} /><${PeriodPicker} period=${data?.period} /><${ScenarioLink} />
      ${can && p && html`<${More}>${(shut) => html`
        <${Item} icon="edit" close=${shut} onClick=${() => setOpen('edit')}>Edit…</${Item}>
        <${Item} icon="projects" close=${shut} href=${href('/projects/assign', { project: id })}>Change what belongs to it</${Item}><hr />
        <${Item} icon="split" close=${shut} disabled=${data.assigned.length < 2} onClick=${() => setOpen('split')}>Split…</${Item}>
        <${Item} icon="merge" close=${shut} disabled=${(others.data?.projects ?? []).length < 2} onClick=${() => setOpen('merge')}>Merge into another…</${Item}><hr />
        <${Item} icon=${p.status === 'active' ? 'archive' : 'restore'} close=${shut} onClick=${archive}>${p.status === 'active' ? 'Archive' : 'Restore'}</${Item}>
        <${Item} icon="remove" close=${shut} danger onClick=${() => setOpen('delete')}>Delete…</${Item}>`}</${More}>`}
    </${Head}>
    <div class="page project-page"><${Problem} error=${archiving.error} />
      ${financials.error && html`<p role="alert">${financials.error.message}</p>`}
      ${financial && html`<${FinancialStrip} data=${money} /><${Trends} data=${money} />`}
      ${otherUnit && !financial && html`<${SpendingSummary} data=${money} />`}
      ${otherUnit && html`<h2>All currencies · ${data.series.unit} chart</h2>`}
      <${Pending} of=${page}>${() => data.units && html`<${Board} d=${data} money=${financials.old ? null : money} question=${question} old=${page.old} />`}</${Pending}></div>
    ${open === 'edit' && html`<${ProjectForm} project=${p} onClose=${close} />`}
    ${open === 'merge' && html`<${Merge} projects=${others.data.projects.filter((x) => x.status === 'active' || x.key === id)} from=${id} onClose=${close} />`}
    ${open === 'split' && html`<${Split} d=${data} onClose=${close} />`}
    ${open === 'delete' && html`<${Confirm} title=${`Delete ${p.name}?`} yes="Delete" busy=${dropping.busy} error=${dropping.error} onYes=${drop} onClose=${close}><p>Only a project that nothing belongs to can be deleted. Archive it to keep its history and take it out of the lists.</p></${Confirm}>`}`;
}

function Board({ d, money: financial, question, old }) {
  const { today, state } = useApp();
  const main = mainUnit(d.units, d.main);
  const { project: p, period } = d;
  const facts = main && [
    period.current && period.daysLeft > 0 && [`Expected by ${shortDay(period.to)}`, rough(main.forecast?.net, main.unit)],
    !isZero(main.total.credits) && ['Before credits', money(main.total.gross, main.unit)],
  ];
  return html`<div class=${cx('board', old && 'old')}>
    <div class="board-main">
      ${(p.description || p.status !== 'active') && html`<p class="soft lede">${p.status !== 'active' && html`<strong>Archived. </strong>`}${p.description}</p>`}
      <${Suggestions} list=${d.suggestions} />
      ${main ? html`<section class="now" aria-label=${period.name}>
          <div class="now-main"><${Total} of=${main} /><p class="now-words">${period.id === 'month' ? 'this month' : range(period.from, period.through, { today })}${isZero(main.total.credits) ? '' : ', after credits'} <${Compared} compare=${main.compare} unit=${main.unit} question=${{ ...question, project: p.key }} /></p></div>
          <${Facts} list=${facts} />
          <div class="now-foot"><${Sureness} figures=${main.total} unit=${main.unit} question=${{ ...question, project: p.key }} coverage=${d.coverage} /><${Belonging} d=${d} unit=${main.unit} /><${Others} units=${d.units} main=${main} words="Also:" /></div>
          <${Unconverted} rows=${d.unconverted} ahead=${d.unconvertedAhead} currency=${d.main} /></section>
        <${Chart} d=${d} main=${main} question=${question} />
        <${Uses} d=${d} unit=${main.unit} question=${{ ...question, project: p.key }} />` : html`<${Quiet} d=${d} />`}
    </div>
    <aside class="board-rail" aria-label="About this project">
      ${financial && html`<${NextMoves} data=${financial} />`}<${Attention} list=${d.alerts} /><${Budget} d=${d} />${state.showRevenue && html`<${Revenue} d=${d} />`}<${Fixed} d=${d} /><${Members} d=${d} question=${question} />
    </aside>
  </div>`;
}

/** The provider says what was charged. That it belongs to this project is another matter, and somebody's word or a guess. */
function Belonging({ d, unit }) {
  const list = d.attribution.filter((a) => a.unit === unit && !isZero(a.net));
  if (!list.length) return null;
  const size = (rows) => rows.reduce((sum, a) => sum + Math.abs(plain(a.net)), 0);
  const guessed = list.filter((a) => a.id === 'matched');
  return html`<${Menu} class="text-quiet" button=${html`<span>${guessed.length ? `${share(size(guessed), size(list))} matched by name` : 'Assigned by you'}</span><${Icon} name="down" size=${12} />`}>
    <div class="hint wide-hint"><h3>Why it belongs to ${d.project.name}</h3>
      <dl class="pairs">${list.map((a) => html`<dt key=${a.id}><strong>${a.name}</strong><small>${a.about}</small></dt><dd>${money(a.net, unit)}</dd>`)}</dl>
      <p class="quiet">The provider says what was charged, not which project it was for.</p></div></${Menu}>`;
}

const Quiet = ({ d }) => (d.assigned.length || d.expenses.length
  ? html`<${Nothing} title="Nothing was spent in this period" unread="Nothing is recorded for this period" coverage=${d.coverage} unconverted=${d.unconverted} currency=${d.main}>As soon as something that belongs to it costs money, it shows up here.</${Nothing}>`
  : html`<${Empty} title="Nothing belongs to this project yet" actions=${html`<a class="button main" href=${href('/projects/assign', { to: d.project.key })}>Choose what belongs to it</a><a class="button edge" href=${href('/costs', { add: 1, project: d.project.key })}>Add a fixed cost</a>`}>
      Give it the API keys, workspaces or accounts it uses. Costs you know, such as a domain or a server, can be added by hand.</${Empty}>`);

const PER = { day: 'Per day', week: 'Per week', month: 'Per month' };
const VIEWS = [['so-far', 'So far'], ['per-day'], ['year', '12 months']];

function Chart({ d, main, question }) {
  const { today } = useApp();
  const [chosen, choose] = useRemembered('project-chart', 'so-far');
  const { from, to, current } = d.period;
  const whole = from === monthStart(from) && to === monthEnd(from);
  const kind = chosen === 'so-far' && !whole ? 'per-day' : chosen;
  const month = addMonths(monthStart(from), -1).slice(0, 7);
  const before = useData(kind === 'so-far' ? '/spend' : null, { project: d.project.key, month, group: 'class', unit: main.unit });
  const controls = html`<${Segments} label="What the chart shows" value=${kind} onChange=${choose} options=${VIEWS.filter(([id]) => id !== 'so-far' || whole).map(([id, name]) => [id, name ?? PER[d.interval]])} />`;
  const pick = (p) => go(href('/spend', { project: d.project.key, from: p.day, to: p.to > today ? today : p.to, group: 'item' }));
  if (kind === 'year') return html`<${BarChart} title="The last 12 months" series=${d.months} interval="month" today=${today} controls=${controls} parts=${partsOf('provider', d.months, d.months.providers)} height=${200} onPick=${pick} pickText="Click to see what it was" />`;
  if (kind === 'per-day') return html`<${BarChart} title=${PER[d.interval]} series=${d.series} interval=${d.interval} today=${today} controls=${controls} height=${200} onPick=${pick} pickText="Click to see what it was" />`;
  const budget = d.budgets.find((b) => b.period === 'month' && b.every === 1 && b.anchor.endsWith('-01') && b.unit === main.unit && b.basis === 'net' && b.includeExpenses);
  const then = before.data?.series;
  return html`<${MonthChart} title="Month so far" series=${d.series} today=${current ? today : to} controls=${controls} height=${200} limit=${budget?.amount} before=${then?.unit === main.unit && then.points.some((p) => !isZero(p.net)) ? then : null} beforeName=${monthName(`${month}-01`, { year: false })} />`;
}

const USES = [['provider', 'Services', 'providers'], ['account', 'Accounts', 'accounts'], ['source', 'Keys and workspaces', 'sources'], ['item', 'Models and items', 'items'], ['environment', 'Environments', 'environments']];

function Uses({ d, unit, question }) {
  const [group, setGroup] = useRemembered('project-uses', 'provider');
  const [, , key] = USES.find(([id]) => id === group);
  return html`<section class="block"><div class="block-head"><h2>What it uses</h2><${Segments} label="Split by" value=${group} options=${USES.map(([id, name]) => [id, name])} onChange=${setGroup} /></div>
    <${Rows} key=${group} group=${group} rows=${d[key]} period=${d.period} unit=${unit} question=${question} />
    ${group === 'item' && d.items.length >= 12 && html`<p class="more"><a href=${href('/spend', { ...question, group: 'item' })}>All of them</a></p>`}</section>`;
}

// ---------- The rail ----------

const Attention = ({ list }) => list.length > 0 && html`<section class="block"><h2>Needs a look</h2><${AlertsShort} list=${list} /></section>`;

function Budget({ d }) {
  const { can } = useApp();
  if (!d.budgets.length) return can && d.project.status === 'active' && html`<section class="block"><h2>Budget</h2><p class="soft">None yet. <a href=${href('/budgets', { add: 1, project: d.project.key })}>Set one</a></p></section>`;
  return html`<section class="block"><h2>${d.budgets.length === 1 ? 'Budget' : 'Budgets'}</h2><ul class="budget-list">${d.budgets.map((b) => html`<li key=${b.uid}><a href=${href(`/budgets/${b.uid}`)}>
    <span class="row"><strong class="cut">${b.window.name}</strong><span class="num push nowrap"><span class=${LEVEL[b.state]}>${spentOf(b)}</span> <span class="quiet">of ${limitOf(b)}</span></span></span>
    <${BudgetBar} b=${b} />
    <small class="soft">${['over', 'waiting'].includes(b.state) ? standing(b) : isZero(b.sustainable) ? '' : b.window.daysLeft ? `${money(b.sustainable, b.unit)} a day stays inside it, it is ${money(b.pace, b.unit)} now` : `${money(b.available, b.unit)} is left for the rest of today`}</small></a></li>`)}</ul></section>`;
}

function Revenue({ d }) {
  const { choices } = useApp();
  const units = d.money?.units ?? [];
  const rows = units.filter((u) => !isZero(u.income) || !isZero(u.net));
  if (!rows.length) return null;
  // What it pays in one currency cannot be taken off what it earns in another.
  const apart = mixed(units);
  return html`<section class="block"><h2 class="row">Revenue<${Hint} label="What this counts"><p>What came in, minus the costs CostWire knows. It is not your profit.</p><p>Not counted: ${choices.revenue.excluded.map((t) => t.charAt(0).toLowerCase() + t.slice(1)).join('; ')}.</p></${Hint}></h2>
    ${apart ? html`<dl class="pairs"><dt>Came in, after fees</dt><dd>${rows.map((u) => money(u.net, u.unit)).join(' · ')}</dd><dt>Costs from above</dt><dd>${units.filter(hasCost).map(costOf).join(' · ')}</dd></dl>
      <p class="soft">It earns in one currency and pays in another. <a href=${href('/settings/currency')}>Choose one currency</a> to see what is left.</p>`
    : rows.map((u) => html`<dl key=${u.unit} class="pairs"><dt>Came in, after fees</dt><dd>${money(u.net, u.unit)}</dd><dt>Costs from above</dt><dd>${costOf(u)}</dd>
      ${u.contribution !== null && html`<dt>${isNegative(u.contribution) ? 'Missing' : 'Left'}</dt><dd>${money(u.contribution, u.unit)}</dd>`}</dl>
      ${u.contribution === null && html`<p class="soft">What is left cannot be said before the costs are known.</p>`}
      ${plain(u.net) > 0 && plain(u.cost) > plain(u.net) && html`<p class="soft">Covers ${usedPart(plain(u.net) / plain(u.cost))} of the costs.</p>`}
      ${u.breakEven && !isZero(u.breakEven.left) && html`<p class="soft">${money(u.breakEven.left, u.unit)} more in sales would cover the whole period.</p>`}`)}
    <p class="more"><a href=${href('/revenue', { project: d.project.key })}>All revenue</a></p></section>`;
}

const Fixed = ({ d }) => {
  const { today } = useApp();
  const list = d.expenses.filter((e) => e.state !== 'ended');
  return list.length > 0 && html`<section class="block"><h2>Fixed costs</h2><ul class="due-list">${list.map((e) => {
    const share = e.shares.find((s) => s.project === d.project.key || d.project.includes.some((x) => x.key === s.project))?.share ?? 1e6;
    return html`<li key=${e.uid}><a href=${href(`/costs/${e.uid}`)}><span class="cut">${e.name}<small>${share < 1e6 ? `, ${percent(share / 1e6)} of ${money(e.amount, e.unit)}` : ''}</small></span><span class="num quiet">${e.next ? nearDay(e.next.day, today) : e.state === 'paused' ? 'paused' : ''}</span></a></li>`;
  })}</ul></section>`;
};

/** What belongs to it, account by account. */
function Members({ d, question }) {
  const { can, now, today } = useApp();
  const { period, unassigned } = d;
  const [separate, { error }] = useAction(async (p) => { await post(`/projects/${p.key}/separate`); await refresh(); say(`${p.name} stands on its own again`); });
  const groups = Map.groupBy(d.assigned, (a) => a.account);
  const read = new Map(d.freshness.map((f) => [f.name, f.lastGoodAt]));
  return html`<section class="block"><h2>Belongs to it</h2>
    ${groups.size ? html`<ul class="members">${[...groups].map(([account, list]) => html`<li key=${account}><${Mark} provider=${list[0].provider} /><div><span class="row"><strong class="cut">${account}</strong>${read.get(account) && html`<small class="push nowrap">${ago(read.get(account), now)}</small>`}</span>
      ${list.map((a) => html`<small key=${a.key + a.from}>${a.kind === 'account' ? 'The whole account' : a.name}${a.share < 1e6 && `, ${percent(a.share / 1e6, 2)}`}${a.environment && a.environment !== 'production' ? `, ${a.environment}` : ''}${a.origin === 'matched' ? ', matched by name' : ''}${a.from ? `, from ${shortDay(a.from)}` : ''}${a.until ? `, until ${shortDay(a.until)}` : ''}${a.through ? `, from ${a.through}` : ''}</small>`)}</div></li>`)}</ul>` : html`<p class="soft">Nothing yet.</p>`}
    ${unassigned.length > 0 && html`<p class="soft"><a href=${href('/spend', { ...question, project: 'none', group: 'source' })} class="num">${listed(unassigned.map((u) => money(u.net, u.unit)))}</a> ${period.id === 'month' ? 'this month' : `from ${range(period.from, period.through, { today })}`} ${unassigned.length === 1 ? 'belongs' : 'belong'} to no project.</p>`}
    ${can && html`<p class="more"><a href=${href('/projects/assign', { project: d.project.key })}>Change what belongs to it</a></p>`}
    ${d.project.includes.length > 0 && html`<h2 class="block-second">Merged into it</h2><${Problem} error=${error} /><ul class="plain-list">${d.project.includes.map((p) => html`<li key=${p.key}><${Badge} project=${p} /><span class="cut">${p.name}</span>${can && html`<button type="button" class="button plain small push" onClick=${() => separate(p)}>Separate</button>`}</li>`)}</ul>`}
  </section>`;
}

// ---------- Split ----------

function Split({ d, onClose }) {
  const { today } = useApp();
  const form = useForm({ name: '', items: [], from: '' });
  const { items } = form.values;
  const list = [...new Map(d.assigned.map((a) => [a.key, a])).values()];
  return html`<${FormDialog} title=${`Split ${d.project.name}`} form=${form} submit="Split" blocked=${!items.length} onClose=${onClose} save=${(v) => post(`/projects/${d.project.key}/split`, { ...v, from: v.from || null })}
      done=${`${form.values.name} is a project of its own now`} onDone=${(r) => go(`/projects/${r.project}`)}>
    <${Text} form=${form} name="name" label="Name of the new project" autofocus maxlength="120" />
    <fieldset class="field"><legend class="label">What moves to it</legend><div class="pick-list">${list.map((a) => html`<label key=${a.key} class="item"><input type="checkbox" checked=${items.includes(a.key)} onChange=${(e) => form.set('items', e.target.checked ? [...items, a.key] : items.filter((k) => k !== a.key))} /><${Mark} provider=${a.provider} /><span class="cut">${a.kind === 'account' ? `All of ${a.name}` : a.name} <span class="quiet">${a.account}</span></span></label>`)}</div></fieldset>
    <${Day} form=${form} name="from" label="From" optional max=${today} help="Leave it empty to move all of the history as well." />
    <p class="help">${count(items.length, 'source')} chosen.</p>
  </${FormDialog}>`;
}
