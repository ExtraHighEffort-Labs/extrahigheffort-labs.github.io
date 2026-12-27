// All projects: what each costs, what it is allowed to cost, and what it brings in.
import { Spark } from '../charts/bars.js';
import { fileAddress, patch, post, refresh } from '../lib/api.js';
import { useApp } from '../lib/app.js';
import { count, isAny, isMoney, isUnknown, mainUnit, money, plain, usedPart } from '../lib/format.js';
import { useAction, useData } from '../lib/hooks.js';
import { cx, html, useState } from '../lib/html.js';
import { ask, go, href, useRoute } from '../lib/router.js';
import { FormDialog, Look, Pick, Text, useForm } from '../ui/form.js';
import { BudgetBar, LEVEL, limitOf, spentOf } from '../ui/budget.js';
import { Badge, Icon, Mark } from '../ui/icon.js';
import { Dialog, Item, say } from '../ui/overlay.js';
import { More } from '../ui/more.js';
import { Amounts, Change, Empty, Notice, Pending, Problem, rowTo, Tabs, useSort } from '../ui/parts.js';
import { PeriodPicker, periodOf } from '../ui/question.js';
import { Head } from '../ui/shell.js';
import { Gaps, listed, mixed, Unconverted } from '../ui/spend.js';
import { sayDone } from '../ui/undo.js';


/** The parts of this page that have an address of their own. */
export const ProjectTabs = ({ now }) => html`<${Tabs} label="Projects" now=${now} tabs=${[['list', 'All projects', href('/projects')], ['assign', 'Assign costs', href('/projects/assign')], ['changes', 'Changes', href('/projects/changes')]]} />`;

export function Projects() {
  const { query } = useRoute();
  const { can } = useApp();
  const question = { ...periodOf(query), currency: query.currency };
  const list = useData('/projects', question);
  const [open, setOpen] = useState(null);
  const close = () => setOpen(null);
  const { data } = list;
  return html`<${Head} title="Projects" tabs=${html`<${ProjectTabs} now="list" />`}>${data?.projects.length > 0 && html`<${PeriodPicker} period=${data.period} />`}
      ${can && data?.projects.length > 0 && html`<a class="button main" href=${href('/projects', { ...query, add: 1 })}><${Icon} name="plus" size=${14} />Add</a>`}
      <${More}>${(shut) => html`
        ${can && html`<${Item} icon="merge" close=${shut} disabled=${(data?.projects ?? []).length < 2} onClick=${() => setOpen('merge')}>Merge projects…</${Item}><hr />`}
        <a class="item" href=${fileAddress('/mapping/file')} download onClick=${shut}><${Icon} name="download" /><span>Save the project map</span></a>
        ${can && html`<${Item} icon="upload" close=${shut} onClick=${() => setOpen('import')}>Read a project map…</${Item}>`}`}</${More}>
    </${Head}>
    <div class="page"><${Pending} of=${list}>${() => html`<${List} p=${data} question=${question} old=${list.old} />`}</${Pending}></div>
    ${query.add && can && data && html`<${ProjectForm} others=${data.projects} onClose=${() => ask({ add: null })} />`}
    ${open === 'merge' && html`<${Merge} projects=${data.projects.filter((p) => p.status === 'active')} onClose=${close} />`}
    ${open === 'import' && html`<${ImportMap} onClose=${close} />`}`;
}

/** What income does for the costs, in a few words. */
function Covers({ unit }) {
  const net = plain(unit.net);
  const cost = plain(unit.cost);
  if (net <= 0 || cost <= 0) return null;
  return net >= cost ? html`<span class="sub">${money(unit.contribution, unit.unit)} left</span>` : html`<span class="sub">covers ${usedPart(net / cost)}</span>`;
}

function List({ p, question, old }) {
  const main = mainUnit(p.units, p.main);
  const unit = main?.unit ?? p.main;
  const of = (row) => row?.units.find((u) => u.unit === unit);
  const active = p.projects.filter((x) => x.status === 'active');
  const gone = p.projects.filter((x) => x.status !== 'active');
  const now = p.period.id === 'month';
  const budgets = now && active.some((x) => x.budget);
  const ahead = p.period.current && p.period.daysLeft > 0;
  const income = (x) => (x.money ?? []).filter((u) => plain(u.income) !== 0 || plain(u.net) !== 0);
  const earning = p.hasRevenue && active.some((x) => income(x).length);
  const [rows, Th] = useSort(active, {
    name: (r) => r.name, net: (r) => (isUnknown(of(r)) ? null : plain(of(r)?.total.net)), expected: (r) => (of(r)?.forecast ? plain(of(r).forecast.net) : null), budget: (r) => r.budget?.used ?? null,
    income: (r) => plain(income(r)[0]?.net), change: (r) => { const c = of(r)?.compare; return c && plain(c.before) ? plain(c.now) / plain(c.before) : null; },
  }, { key: 'net', down: true });
  if (!active.length && !gone.length) return html`<${First} unassigned=${p.unassigned} />`;
  const paid = (list) => list.filter((x) => isMoney(x.unit));
  const none = paid(p.unassigned?.units ?? []);
  const loose = of(p.unassigned);
  return html`<${Suggestions} list=${p.suggestions} />
    <div class=${cx('table-box', old && 'old')}><table class="table roomy"><thead><tr>
        <${Th} id="name" class="name">Project</${Th}><th scope="col" class="hide-2"><span class="hear">Per day</span></th>
        <${Th} id="change" class="n hide-3">Change</${Th}><${Th} id="net" class="n">Spent</${Th}>${ahead && html`<${Th} id="expected" class="n hide-2">Expected</${Th}>`}
        ${budgets && html`<${Th} id="budget" class="hide-1">Budget</${Th}>`}${earning && html`<${Th} id="income" class="n hide-1">Revenue</${Th}>`}</tr></thead>
      <tbody>${rows.map((r) => {
        const to = href(`/projects/${r.key}`, question);
        const u = of(r);
        const b = r.budget;
        return html`<tr key=${r.key} ...${rowTo(to)}>
          <td class="name"><span class="row"><${Badge} project=${r} /><span class="cut"><a href=${to}>${r.name}</a>${r.description && html` <span class="quiet">${r.description}</span>`}</span></span></td>
          <td class="hide-2">${u?.spark && html`<${Spark} grows values=${u.spark} width=${84} />`}</td>
          <td class="n hide-3">${u && html`<${Change} compare=${u.compare} />`}</td>
          <td class="n strong"><${Amounts} units=${paid(r.units)} main=${unit} /></td>
          ${ahead && html`<td class="n hide-2 soft">${paid(r.units).length > 0 && html`<${Amounts} expected units=${paid(r.units)} main=${unit} />`}</td>`}
          ${budgets && html`<td class="hide-1 budget-cell">${b && html`<${BudgetBar} b=${b} /><span class="sub num"><span class=${LEVEL[b.state]}>${spentOf(b)}</span> of ${limitOf(b)}</span>`}</td>`}
          ${earning && html`<td class="n hide-1">${income(r).map((x) => html`<span key=${x.unit}>${money(x.net, x.unit)}${!mixed(r.money) && html`<${Covers} unit=${x} />`}</span>`)}</td>`}</tr>`;
      })}
      ${none.some(isAny) && html`<tr class="apart" ...${rowTo(href('/projects/assign'))}><td class="name"><span class="row"><${Badge} /><span class="cut"><a href=${href('/projects/assign')}>Unassigned</a> <span class="quiet">Belongs to no project yet</span></span></span></td>
        <td class="hide-2">${loose?.spark && html`<${Spark} grows values=${loose.spark} width=${84} />`}</td><td class="n hide-3"><${Change} compare=${loose?.compare} /></td><td class="n strong"><${Amounts} units=${none} main=${unit} /></td>${ahead && html`<td class="n hide-2 soft"><${Amounts} expected units=${none} main=${unit} /></td>`}${budgets && html`<td class="hide-1"></td>`}${earning && html`<td class="hide-1"></td>`}</tr>`}</tbody>
      ${main && html`<tfoot><tr><th scope="row" class="name">Together</th><td class="hide-2"></td><td class="hide-3"></td><td class="n"><${Amounts} units=${paid(p.units)} main=${unit} /></td>${ahead && html`<td class="n hide-2"><${Amounts} expected units=${paid(p.units)} main=${unit} /></td>`}${budgets && html`<td class="hide-1"></td>`}${earning && html`<td class="hide-1"></td>`}</tr></tfoot>`}
    </table></div>
    <${Gaps} coverage=${p.coverage} />
    <${Unconverted} rows=${p.unconverted} ahead=${p.unconvertedAhead} currency=${p.main} />
    ${gone.length > 0 && html`<${Archived} list=${gone} />`}`;
}

const First = ({ unassigned }) => html`<${Empty} title="No projects yet" actions=${html`<a class="button main" href=${href('/projects', { add: 1 })}>Add a project</a>${unassigned && html`<a class="button edge" href=${href('/projects/assign')}>See what there is to assign</a>`}`}>
  A project is an app, a client or anything else you want to know the cost of. Give it API keys, workspaces, whole accounts and fixed costs, and it adds them up.</${Empty}>`;

function Archived({ list }) {
  const { can } = useApp();
  const [restore, { error }] = useAction(async (p) => { await patch(`/projects/${p.key}`, { archived: false }); await refresh(); say(`${p.name} is back`); });
  return html`<details class="fold"><summary>${count(list.length, 'archived project')}</summary><${Problem} error=${error} />
    <ul class="plain-list">${list.map((p) => html`<li key=${p.key}><${Badge} project=${p} /><a class="cut" href=${href(`/projects/${p.key}`)}>${p.name}</a>${can && html`<button type="button" class="button plain small push" onClick=${() => restore(p)}>Restore</button>`}</li>`)}</ul></details>`;
}

/** Sources whose name reads like a project. Nothing is moved without a yes. */
export function Suggestions({ list }) {
  const { choices, can } = useApp();
  const [answer, { busy, error }] = useAction(async (s, accept) => {
    const { change } = await post(`/mapping/suggestions/${encodeURIComponent(s.id)}`, { accept });
    await refresh();
    if (accept) sayDone(`${s.source.name} belongs to ${s.project.name} now`, change);
  });
  if (!list?.length || !can) return null;
  return html`<section class="suggest"><h2>${list.length === 1 ? 'This looks like it belongs together' : 'These look like they belong together'}</h2><ul>${list.map((s) => html`<li key=${s.id}>
      <${Mark} provider=${s.source.provider} /><span class="suggest-what"><strong>${s.source.name}</strong><${Icon} name="right" size=${13} /><${Badge} project=${s.project} class="small" /><strong>${s.project.name}</strong>${s.environment && html`<span class="soft">${choices.environments.find((e) => e.id === s.environment)?.name}</span>`}<small>${s.reason}</small></span>
      <span class="row push"><button type="button" class="button edge small" disabled=${busy} onClick=${() => answer(s, true)}>Assign</button><button type="button" class="button plain small" disabled=${busy} onClick=${() => answer(s, false)}>No</button></span></li>`)}</ul>
    <${Problem} error=${error} /></section>`;
}

// ---------- Windows ----------

export function ProjectForm({ project = null, others = [], onClose }) {
  const { choices } = useApp();
  const used = (color) => others.filter((p) => p.status === 'active' && p.color === color).length;
  const [free] = useState(() => choices.colors.slice(0, -1).reduce((best, c) => (used(c) < used(best) ? c : best)));
  const form = useForm({ name: project?.name ?? '', description: project?.description ?? '', color: project?.color ?? free, icon: project?.icon || 'box' });
  return html`<${FormDialog} title=${project ? 'Edit project' : 'New project'} form=${form} submit=${project ? 'Save' : 'Add project'} onClose=${onClose}
      save=${(v) => (project ? patch(`/projects/${project.key}`, v) : post('/projects', v))} done=${project ? 'Saved' : `${form.values.name} was added`} onDone=${project ? undefined : (r) => go(`/projects/${r.project}`)}>
    <${Text} form=${form} name="name" label="Name" autofocus maxlength="120" />
    <${Text} form=${form} name="description" label="What it is" optional maxlength="300" />
    <${Look} form=${form} />
  </${FormDialog}>`;
}

export function Merge({ projects, from = null, onClose }) {
  const form = useForm({ from: from ? [from] : [], into: '' });
  const { from: chosen, into } = form.values;
  const toggle = (key, on) => form.set('from', on ? [...chosen, key] : chosen.filter((k) => k !== key));
  const name = (key) => projects.find((p) => p.key === key)?.name;
  return html`<${FormDialog} title="Merge projects" form=${form} submit="Merge" blocked=${!chosen.length || !into} onClose=${onClose}
      save=${(v) => post('/projects/merge', v)} done=${() => `${listed(chosen.map(name))} counts as ${name(into)} now`} onDone=${(r) => go(`/projects/${r.project}`)}>
    <p class="soft">Everything the merged projects cost counts for the one you keep, in the past as well. You can separate them again at any time.</p>
    ${!from && html`<fieldset class="field"><legend class="label">Merge these</legend><div class="pick-list">${projects.map((p) => html`<label key=${p.key} class="item"><input type="checkbox" checked=${chosen.includes(p.key)} disabled=${p.key === into} onChange=${(e) => toggle(p.key, e.target.checked)} /><${Badge} project=${p} /><span class="cut">${p.name}</span></label>`)}</div></fieldset>`}
    <${Pick} form=${form} name="into" label="Into" options=${[['', 'Choose a project'], ...projects.filter((p) => !chosen.includes(p.key)).map((p) => [p.key, p.name])]} />
  </${FormDialog}>`;
}

const most = (names, n = 6) => `${listed(names.slice(0, n))}${names.length > n ? ` and ${names.length - n} more` : ''}`;

function ImportMap({ onClose }) {
  const [file, setFile] = useState(null);
  const [plan, setPlan] = useState(null);
  const [read, reading] = useAction(async (chosen) => {
    setPlan(null);
    let json;
    try { json = JSON.parse(await chosen.text()); } catch { throw Object.assign(new Error('This file is not JSON.'), { name: 'ApiError' }); }
    setFile(json);
    setPlan(await post('/mapping/import', { file: json }));
  });
  const [apply, applying] = useAction(async () => {
    const done = await post('/mapping/import', { file, apply: true });
    await refresh();
    sayDone('The project map was read', done.change);
    onClose();
  });
  const lines = plan && [
    [plan.created, (n) => `${count(n.length, 'project')} will be added: ${most(n)}.`],
    [plan.reused, (n) => `${count(n.length, 'project')} already here ${n.length === 1 ? 'is' : 'are'} used: ${most(n)}.`],
    [plan.moved, (n) => `${count(n.length, 'source')} will be assigned.`],
    [plan.waiting, (n) => `${count(n.length, 'source')} ${n.length === 1 ? 'is' : 'are'} not here yet: ${most(n.map((w) => w.name))}. ${n.length === 1 ? 'It is' : 'They are'} assigned when an account that has ${n.length === 1 ? 'it' : 'them'} is read.`],
  ].filter(([names]) => names.length);
  return html`<${Dialog} title="Read a project map" onClose=${onClose} footer=${html`<button type="button" class="button main" disabled=${!plan || applying.busy} onClick=${apply}>Use it</button><button type="button" class="button plain" onClick=${onClose}>Cancel</button>`}>
    <div class="form"><p class="soft">A map says which sources belong to which project. You can save one here, or bring the <code>projects.json</code> of CostWire 0.1.0.</p>
      <div class="field"><label for="map-file">File</label><input id="map-file" class="input" type="file" accept=".json,application/json" onChange=${(e) => e.target.files[0] && read(e.target.files[0])} /></div>
      <${Problem} error=${reading.error ?? applying.error} />
      ${lines && html`<ul class="bullets">${lines.map(([names, words]) => { const text = words(names); return html`<li key=${text}>${text}</li>`; })}${!lines.length && html`<li>Nothing in it is new.</li>`}</ul>`}
      ${plan?.problems.length > 0 && html`<${Notice} level="warning"><ul class="stack">${plan.problems.map((t) => html`<li key=${t}>${t}</li>`)}</ul></${Notice}>`}</div>
  </${Dialog}>`;
}
