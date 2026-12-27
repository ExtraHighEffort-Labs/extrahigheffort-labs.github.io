// Budgets: what things may cost, how much of it is used, and what a day may cost from here on.
import { MonthChart } from '../charts/month.js';
import { patch, post, refresh, remove } from '../lib/api.js';
import { useApp } from '../lib/app.js';
import { count, isZero, money, monthName, nearDay, plain, range, shortDay, usedPart } from '../lib/format.js';
import { useAction, useData } from '../lib/hooks.js';
import { cx, html, useState } from '../lib/html.js';
import { ask, go, href, useRoute } from '../lib/router.js';
import { BudgetBar, BudgetFace, expectedOf, isBlank, LEVEL, limitOf, missingFrom, spentOf, standing } from '../ui/budget.js';
import { Amount, Cadence, Check, Day, Field, FormDialog, Pick, Select, Text, useForm } from '../ui/form.js';
import { Icon } from '../ui/icon.js';
import { Confirm, Dialog, say } from '../ui/overlay.js';
import { Empty, Notice, Pending, Problem, rowTo } from '../ui/parts.js';
import { Head } from '../ui/shell.js';
import { Big, listed, Unconverted } from '../ui/spend.js';

export function Budgets({ id = null }) {
  const { query } = useRoute();
  const { can } = useApp();
  const list = useData('/budgets');
  const close = () => go(href('/budgets'), { replace: true });
  return html`<${Head} title="Budgets">${can && list.data?.length > 0 && html`<a class="button main" href=${href('/budgets', { add: 1 })}><${Icon} name="plus" size=${14} />Add</a>`}</${Head}>
    <div class="page"><${Pending} of=${list}>${() => html`<${List} list=${list.data} />`}</${Pending}></div>
    ${id && html`<${Sheet} key=${id} id=${id} onClose=${close} />`}
    ${query.add && can && html`<${BudgetForm} project=${query.project} account=${query.account} onClose=${() => ask({ add: null, project: null, account: null })} />`}`;
}

/** The first thing to know: is any of them in trouble? */
function summary(list) {
  const over = list.filter((b) => b.state === 'over');
  const heading = list.filter((b) => b.state === 'projected');
  const names = (some) => listed(some.map((b) => b.name));
  const parts = [
    over.length && `${names(over)} ${over.length === 1 ? 'is' : 'are'} over budget`,
    heading.length && `${names(heading)} ${heading.length === 1 ? 'is' : 'are'} on course to go over`,
  ].filter(Boolean);
  if (parts.length) return `${parts.join('. ')}.`;
  const gaps = [list.some((b) => b.unread > 0) && 'Not every day is fully known.', list.some((b) => b.unconverted.length + b.unconvertedAhead.length > 0) && 'Not everything has an exchange rate.'].filter(Boolean);
  if (gaps.length) return `As far as anybody can tell, ${list.length === 1 ? 'it stays' : 'all of them stay'} inside. ${gaps.join(' ')}`;
  return list.length === 1 ? 'On course to stay inside it.' : 'All of them are on course to stay inside.';
}

function List({ list }) {
  const { can } = useApp();
  const old = useData('/budgets', { archived: 1 });
  if (!list.length && !old.data?.length) {
    return html`<${Empty} title="Decide what things may cost" actions=${can && html`<a class="button main" href=${href('/budgets', { add: 1 })}>Add a budget</a>`}>
      A budget can cover everything, one project, one service or one account. CostWire shows how much is used, warns when it is on course to go over, and says what a day may cost to stay inside.</${Empty}>`;
  }
  const running = list.filter((b) => b.state !== 'waiting');
  return html`${running.length > 0 && html`<div class="surface budget-review"><div class="budget-totals">${[['Active',running.length],['Over limit',running.filter((b) => b.state === 'over').length],['Projected over',running.filter((b) => b.state === 'projected').length],['Missing data',running.filter((b) => b.unread || b.unconverted.length || b.unconvertedAhead.length).length]].map(([label, n]) => html`<div><span>${label}</span><strong>${n}</strong></div>`)}</div><p class="soft lede">${summary(running)}</p></div>`}
    ${list.length > 0 && html`<div class="table-box"><table class="table roomy budgets"><thead><tr><th scope="col" class="name">Budget</th><th scope="col">Used</th><th scope="col" class="n hide-2">Expected</th><th scope="col" class="n hide-1">A day may cost</th><th scope="col" class="n hide-1">It costs now</th></tr></thead>
      <tbody>${list.map((b) => html`<${Row} key=${b.uid} b=${b} />`)}</tbody></table></div>`}
    ${!list.length && html`<p class="soft">No budget is active.</p>`}
    ${old.data?.length > 0 && html`<details class="fold"><summary>${count(old.data.length, 'archived budget')}</summary><ul class="plain-list">${old.data.map((b) => html`<li key=${b.uid}><${BudgetFace} b=${b} class="small" /><a class="cut" href=${href(`/budgets/${b.uid}`)}>${b.name}</a><span class="num push soft">${limitOf(b)} ${b.cadence.toLowerCase()}</span></li>`)}</ul></details>`}`;
}

const about = (b, today) => {
  const what = b.scope === 'all' ? null : b.target.name === b.name ? null : b.target.name;
  const when = b.period === 'month' && b.every === 1 && b.window.from.endsWith('-01') ? monthName(b.window.from, { year: false }) : range(b.window.from, b.window.to, { today });
  return [what, when].filter(Boolean).join(', ');
};

function Row({ b }) {
  const { today } = useApp();
  const to = href(`/budgets/${b.uid}`);
  const waiting = b.state === 'waiting';
  return html`<tr ...${rowTo(to)}>
    <td class="name"><span class="row"><${BudgetFace} b=${b} /><span class="cut"><a href=${to}>${b.name}</a> <span class="quiet hide-3">${about(b, today)}</span></span></span></td>
    <td class="budget-cell wide">${waiting ? html`<span class="soft">${standing(b)}</span>` : html`<span class="row num"><strong class=${LEVEL[b.state]}>${spentOf(b)}</strong> <span class="quiet">of ${limitOf(b)}</span> <span class="push soft">${!isBlank(b) && usedPart(b.used / 100)}</span></span>
      <${BudgetBar} b=${b} /><span class=${cx('sub', LEVEL[b.state])}>${standing(b)}${missingFrom(b) && html`<span class="quiet">, ${missingFrom(b)}</span>`}</span>`}</td>
    <td class="n hide-2 soft">${!waiting && expectedOf(b)}</td>
    <td class="n hide-1">${!waiting && (isZero(b.sustainable) ? html`<span class="quiet">nothing</span>` : b.window.daysLeft ? money(b.sustainable, b.unit) : html`${money(b.available, b.unit)}<span class="sub">the rest of today</span>`)}</td>
    <td class="n hide-1 soft">${!waiting && (isBlank(b) && isZero(b.pace) ? 'unknown' : money(b.pace, b.unit))}</td></tr>`;
}

// ---------- One budget ----------

const ENDED = { kept: ['done', null, 'kept'], over: ['critical', 'bad', 'over'], unsure: ['info', 'soft', 'not fully known'] };

function Sheet({ id, onClose }) {
  const { can, today } = useApp();
  const page = useData(`/budgets/${id}`);
  const [open, setOpen] = useState(null);
  const back = () => setOpen(null);
  const b = page.data?.budget;
  const [archive, archiving] = useAction(async () => { await patch(`/budgets/${id}`, { archived: !b.archived }); await refresh(); say(b.archived ? `${b.name} counts again` : `${b.name} is archived`); });
  const [erase, erasing] = useAction(async () => { await remove(`/budgets/${id}`); onClose(); await refresh(); say(`The budget ${b.name} was deleted`); });
  if (page.error?.status === 404) return html`<${Dialog} side title="This budget is gone" onClose=${onClose}><p class="soft">It was deleted, or the link is incomplete.</p></${Dialog}>`;
  if (open === 'edit') return html`<${BudgetForm} budget=${b} onClose=${back} />`;
  if (open === 'delete') return html`<${Confirm} title=${`Delete the budget ${b.name}?`} yes="Delete" busy=${erasing.busy} error=${erasing.error} onYes=${erase} onClose=${back}><p>What was spent stays as it is. Only the budget goes, with how its earlier periods ended. Archive it to keep those.</p></${Confirm}>`;
  if (!b) return html`<${Dialog} side title="Budget" onClose=${onClose}><${Pending} of=${page}>${() => null}</${Pending}></${Dialog}>`;
  const footer = can && html`<button type="button" class="button edge" autofocus onClick=${() => setOpen('edit')}><${Icon} name="edit" size=${14} />Edit</button>
    <button type="button" class="button plain" disabled=${archiving.busy} onClick=${archive}>${b.archived ? 'Restore' : 'Archive'}</button>
    <button type="button" class="button plain push" onClick=${() => setOpen('delete')}>Delete…</button>`;
  const { window: w } = b;
  const { points, earlier } = page.data;
  return html`<${Dialog} side title=${b.name} lead=${html`<${BudgetFace} b=${b} />`} onClose=${onClose} footer=${footer}><div class="story">
    ${b.state === 'waiting' && html`<${Notice}>${b.note}. The budget waits until it stands on its own again.</${Notice}>`}
    <section>${spentOf(b) === 'unknown' ? html`<p class="big">Unknown</p>` : html`<${Big} value=${b.spent} unit=${b.unit} />`}
      <p class="soft">of <span class="num">${limitOf(b)}</span>, ${b.window.daysLeft ? `${range(w.from, w.to, { today })}, ${count(w.daysLeft, 'day')} left` : range(w.from, w.to, { today })}</p>
      <div class="budget-now"><${BudgetBar} b=${b} />${b.state !== 'waiting' && b.state !== 'ok' && html`<span class=${LEVEL[b.state]}>${standing(b)}</span>`}</div></section>
    <${Problem} error=${archiving.error} />
    ${points.length > 2 && html`<${MonthChart} title="So far" nowName="Spent" series=${{ unit: b.unit, points }} today=${today} limit=${b.amount} height=${170} />`}
    <dl class="facts-list">
      <dt>Expected</dt><dd class="num">${expectedOf(b)}${expectedOf(b) !== 'unknown' && ` by ${shortDay(w.to)}, ${usedPart(b.expected / 100)}`}</dd>
      ${!isZero(b.due) && html`<dt>Still due</dt><dd class="num">${money(b.due, b.unit)}<small>plans and fixed costs in this time</small></dd>`}
      <dt>${w.daysLeft ? 'A day may cost' : 'The rest of today may cost'}</dt><dd class="num">${isZero(b.sustainable) ? 'nothing more' : money(w.daysLeft ? b.sustainable : b.available, b.unit)}<small>${isZero(b.pace) ? (isBlank(b) ? 'what one costs now is not known' : 'nothing is used at the moment') : `${w.daysLeft ? 'it' : 'a whole day'} costs ${money(b.pace, b.unit)} now`}</small></dd>
      <dt>Counts</dt><dd>${b.scope === 'all' ? 'Everything' : b.target.name}<small>${b.basis === 'net' ? 'after credits' : 'before credits'}, ${b.includeExpenses ? 'with' : 'without'} fixed costs${b.converted ? '' : `, only what is in ${b.unit}`}</small></dd>
      <dt>Warns</dt><dd>${b.warnAt.length ? `at ${listed(b.warnAt.map((n) => `${n}%`))}, and when it is on course to go over` : 'when it is on course to go over'}</dd>
      <dt>Starts over</dt><dd>${b.cadence.toLowerCase()}<small>next on ${nearDay(nextDay(w.to), today)}</small></dd>
    </dl>
    ${b.unread > 0 && html`<${Notice} level="warning">${count(b.unread, 'day')} ${b.unread === 1 ? 'is' : 'are'} not fully known. The real amount can be higher.</${Notice}>`}
    <${Unconverted} rows=${b.unconverted} ahead=${b.unconvertedAhead} currency=${b.unit} />
    ${earlier.length > 0 && html`<section><h2>Before this</h2><ul class="due-list">${earlier.map((p) => { const [icon, tone, words] = ENDED[p.state] ?? ENDED.unsure; return html`<li key=${p.window.from} class="row"><span class="cut">${p.window.name}</span><span class="push num soft">${[!(isZero(p.spent) && p.unconverted.length) && spentOf(p), ...p.unconverted.map((r) => money(r.net, r.unit))].filter(Boolean).join(' + ')} of ${money(p.amount, p.unit, { places: 0 })}</span><span class=${cx('state ended', tone)}><${Icon} name=${icon} size=${14} />${words}</span></li>`; })}</ul></section>`}
  </div></${Dialog}>`;
}
const nextDay = (day) => new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);

const SCOPES = [['all', 'Everything'], ['project', 'A project'], ['provider', 'A service'], ['account', 'An account']];
const QUESTION = { project: 'project', provider: 'provider', account: 'account' };

export function BudgetForm({ budget = null, project = null, account = null, onClose }) {
  const { state } = useApp();
  const form = useForm(budget
    ? { scope: budget.scope, target: budget.target?.key ?? '', name: budget.name === budget.target?.name || (budget.scope === 'all' && budget.name === 'All spend') ? '' : budget.name, amount: budget.amount, currency: budget.unit, period: budget.period, every: budget.every, startsOn: budget.anchor.startsWith('2000-01-0') ? '' : budget.anchor, basis: budget.basis, includeExpenses: budget.includeExpenses, warnAt: budget.warnAt.join(', ') }
    : { scope: project ? 'project' : account ? 'account' : 'all', target: project ?? account ?? '', name: '', amount: '', currency: state.settings.view.currency ?? 'USD', period: 'month', every: 1, startsOn: '', basis: 'net', includeExpenses: true, warnAt: '80, 100' });
  const { values: v } = form;
  const { data: projects } = useData(v.scope === 'project' ? '/projects' : null);
  const { data: accounts } = useData(v.scope === 'account' || v.scope === 'provider' ? '/accounts' : null);
  const targets = {
    project: () => (projects?.projects ?? []).filter((p) => p.status === 'active' || p.key === v.target).map((p) => [p.key, p.name]),
    account: () => (accounts ?? []).map((a) => [a.uid, a.name]),
    provider: () => [...new Map((accounts ?? []).map((a) => [a.provider, a.providerName]))],
  }[v.scope]?.();
  const save = ({ warnAt, startsOn, target, ...rest }) => {
    const body = { ...rest, target: v.scope === 'all' ? null : target, every: Number(rest.every) || 1, startsOn: startsOn || null, warnAt: warnAt.split(/[\s,;%]+/).filter(Boolean) };
    return budget ? patch(`/budgets/${budget.uid}`, body) : post('/budgets', body);
  };
  return html`<${FormDialog} title=${budget ? 'Edit budget' : 'New budget'} form=${form} submit=${budget ? 'Save' : 'Add budget'} done=${budget ? 'Saved' : 'The budget was added'} onClose=${onClose} save=${save}>
    <div class="pair"><${Pick} form=${form} name="scope" label="What it is for" options=${SCOPES} onChange=${() => form.set('target', '')} autofocus=${!budget} />
      ${targets && html`<${Field} label=${{ project: 'Project', account: 'Account', provider: 'Service' }[v.scope]} name="target">${(p) => html`<${Select} ...${p} value=${v.target} options=${[['', 'Choose…'], ...targets]} onChange=${(x) => form.set('target', x)} />`}</${Field}>`}</div>
    <div class="pair"><${Amount} form=${form} label="May cost" /><${Cadence} form=${form} once=${null} label="Counted" /></div>
    ${(v.scope === 'all' || v.target) && html`<${LastTime} scope=${v.scope} target=${v.target} />`}
    <details class="fold" open=${Boolean(budget)}><summary>More</summary><div class="form">
      <${Text} form=${form} name="name" label="Name" optional maxlength="120" help="Without one it is called what it is for." />
      <div class="pair"><${Text} form=${form} name="warnAt" label="Warn at" help="Percentages, such as 50, 80, 100." /><${Day} form=${form} name="startsOn" label="A period starts on" optional help="Any day one starts on. Otherwise the first of the month, or Monday." /></div>
      <${Pick} form=${form} name="basis" label="Count" options=${[['net', 'What is left to pay after credits'], ['gross', 'Everything used, credits included']]} />
      <${Check} form=${form} name="includeExpenses" label="Count fixed costs too" /></div></details>
  </${FormDialog}>`;
}

/** What it cost before, so the amount is not a guess. */
function LastTime({ scope, target }) {
  const filter = scope === 'all' ? {} : { [QUESTION[scope]]: target };
  const now = useData('/spend', { period: 'month', group: 'class', ...filter });
  const last = useData('/spend', { period: 'last_month', group: 'class', ...filter });
  const main = now.data?.units.find((u) => u.unit === now.data.main);
  const then = last.data?.units.find((u) => u.unit === last.data.main);
  if (!main && !then) return null;
  const parts = [then && plain(then.total.net) > 0 && `${money(then.total.net, then.unit)} in ${monthName(last.data.period.from, { year: false })}`, main?.forecast && plain(main.forecast.net) > 0 && `about ${money(main.forecast.net, main.unit)} expected this month`].filter(Boolean);
  return parts.length > 0 && html`<p class="help num">For comparison: ${parts.join(', ')}.</p>`;
}
