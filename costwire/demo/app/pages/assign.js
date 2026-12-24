// Whose cost is it? Every key, workspace and account with the project it belongs to. This decides
// where a cost is counted. It never changes what a provider billed.
import { post, refresh } from '../lib/api.js';
import { useApp } from '../lib/app.js';
import { ago, amount, count, isMoney, longDay, mainUnit, money, monthName, percent, plain, shortDay } from '../lib/format.js';
import { useAction, useData, useSettled } from '../lib/hooks.js';
import { cx, html, useEffect, useMemo, useState } from '../lib/html.js';
import { ask, href, useRoute } from '../lib/router.js';
import { fit } from '../ui/find.js';
import { Day, FormDialog, Shares, sharesIn, sharesOut, useForm } from '../ui/form.js';
import { Badge, Icon, Mark } from '../ui/icon.js';
import { Item, Menu } from '../ui/overlay.js';
import { Empty, Pending, Problem, Segments } from '../ui/parts.js';
import { Head } from '../ui/shell.js';
import { redo, sayDone, undo } from '../ui/undo.js';
import { ProjectTabs, Suggestions } from './projects.js';

const KINDS = { account: 'Account', none: 'Everything it bills' };
/** What holds today: assignments that ended are history. */
const current = (list, today) => list.filter((a) => !a.until || a.until > today);
const loose = (row, today) => !row.inherits && current(row.assigned, today).every((a) => a.project === null);

export function Assign() {
  const { can } = useApp();
  const map = useData('/mapping');
  const list = useData('/projects');
  return html`<${Head} title="Projects" windowTitle="Assign costs" tabs=${html`<${ProjectTabs} now="assign" />`}></${Head}>
    <div class="page"><${Pending} of=${map}>${() => list.data && html`<${Suggestions} list=${list.data.suggestions} /><${Whole} map=${map.data} projects=${list.data.projects} can=${can} />`}</${Pending}></div>`;
}

/** Accounts with what they split their bill by. An account that does not split is one row. */
function rowsOf(map) {
  return map.accounts.map((a) => {
    const sources = map.sources.filter((s) => s.account === a.uid);
    const whole = { ...a, kind: 'account', inherits: false };
    return sources.some((s) => s.kind !== 'none') ? { account: whole, rows: sources } : { account: whole, rows: null };
  });
}

function Whole({ map, projects, can }) {
  const { today, choices } = useApp();
  const { query } = useRoute();
  const [typed, setTyped] = useState('');
  const [chosen, setChosen] = useState([]);
  const [open, setOpen] = useState(null);
  const groups = useMemo(() => rowsOf(map), [map]);
  const all = groups.flatMap((g) => g.rows ?? [g.account]);
  const free = all.filter((r) => loose(r, today) && !(r.kind === 'account' && !r.spend.length && !r.assigned.length));
  const show = query.project || query.account ? 'all' : query.show ?? (free.length ? 'open' : 'all');
  const byKey = new Map(projects.map((p) => [p.key, p]));
  const fits = (r) => (show === 'open' ? free.includes(r) : true)
    && (!query.project || r.assigned.some((a) => a.project === query.project))
    && (!typed.trim() || fit(`${r.name} ${r.accountName ?? ''} ${r.providerName} ${r.ref ?? ''}`, typed) !== null);
  const shown = groups.filter((g) => !query.account || g.account.uid === query.account).map((g) => ({ ...g, rows: g.rows?.filter(fits), own: !g.rows && fits(g.account) })).filter((g) => g.own || g.rows?.length);
  const toggle = (key, on) => setChosen(on ? [...chosen, key] : chosen.filter((k) => k !== key));
  const picked = [...groups.map((g) => g.account), ...map.sources].filter((r) => chosen.includes(r.key));
  const [quick, { busy, error }] = useAction(async (rows, project) => {
    const items = rows.map((r) => r.key);
    const { change } = await post('/mapping', { items, to: project === null ? [] : [{ project }] });
    setChosen([]);
    await refresh();
    sayDone(`${rows.length === 1 ? rows[0].name : count(rows.length, 'source')} ${rows.length === 1 ? 'belongs' : 'belong'} to ${project === null ? 'no project' : byKey.get(project).name} now`, change);
  });
  const more = (rows) => setOpen(rows);
  const to = (rows, props) => html`<${ProjectMenu} projects=${projects} onPick=${(p) => quick(rows, p)} onMore=${() => more(rows)} busy=${busy} ...${props} />`;
  const kinds = Object.fromEntries(choices.sources.map((s) => [s.id, s.name]));
  const line = (r, inside) => html`<tr key=${r.key} class=${cx(inside && 'inside', chosen.includes(r.key) && 'is-chosen')}>
    ${can && html`<td class="tick"><input type="checkbox" aria-label=${`Choose ${r.name}`} checked=${chosen.includes(r.key)} onChange=${(e) => toggle(r.key, e.target.checked)} /></td>`}
    <td class="name"><span class="row">${!inside && html`<${Mark} provider=${r.provider} />`}<span class="cut"><strong>${r.name}</strong> <span class="quiet">${inside ? KINDS[r.kind] ?? kinds[r.kind] : r.providerName === r.name ? '' : r.providerName}</span></span></span></td>
    <td class="whose">${can ? to([r], { class: 'whose-button', button: html`<${Whose} row=${r} byKey=${byKey} today=${today} />` }) : html`<${Whose} row=${r} byKey=${byKey} today=${today} />`}</td>
    <td class="n hide-3"><${Spent} spend=${r.spend} /></td></tr>`;

  return html`<div class="tool-row">
      ${query.project ? html`<span class="chip"><span class="quiet">Project</span><span class="cut">${byKey.get(query.project)?.name ?? '…'}</span><button type="button" aria-label="Show all projects" onClick=${() => ask({ project: null })}><${Icon} name="close" size=${12} /></button></span>`
        : query.account ? html`<span class="chip"><span class="quiet">Account</span><span class="cut">${groups.find((g) => g.account.uid === query.account)?.account.name ?? '…'}</span><button type="button" aria-label="Show all accounts" onClick=${() => ask({ account: null })}><${Icon} name="close" size=${12} /></button></span>`
        : html`<${Segments} label="What to show" value=${show} onChange=${(v) => ask({ show: v })} options=${[['open', `Not assigned (${free.length})`], ['all', `All (${all.length})`]]} />`}
      <input class="input find" type="search" placeholder="Find a key, workspace or account" aria-label="Find a key, workspace or account" value=${typed} onInput=${(e) => setTyped(e.target.value)} />
      <p class="quiet push wide-only">Amounts are of the last 30 days, after credits.</p></div>
    <${Problem} error=${error} />
    ${shown.length ? html`<div class="table-box"><table class="table map"><thead><tr>${can && html`<th scope="col" class="tick"><span class="hear">Choose</span></th>`}<th scope="col" class="name">Source</th><th scope="col">Belongs to</th><th scope="col" class="n hide-3">30 days</th></tr></thead>
      ${shown.map((g) => html`<tbody key=${g.account.key}>
        ${g.rows ? html`<tr class="group">${can && html`<td class="tick"></td>`}<th scope="rowgroup" class="name"><span class="row"><${Mark} provider=${g.account.provider} /><span class="cut"><a href=${href(`/accounts/${g.account.uid}`)}>${g.account.name}</a>${g.account.providerName !== g.account.name && html` <span class="quiet">${g.account.providerName}</span>`}</span></span></th>
          <td class="whose">${can ? to([g.account], { class: 'whose-button', button: g.account.assigned.length ? html`<${Whose} row=${g.account} byKey=${byKey} today=${today} />` : html`<span class="quiet nowrap">Whole account…</span>` }) : g.account.assigned.length > 0 && html`<${Whose} row=${g.account} byKey=${byKey} today=${today} />`}</td><td class="n hide-3"></td></tr>${g.rows.map((r) => line(r, true))}` : line(g.account, false)}
      </tbody>`)}</table></div>`
      : html`<${Empty} title=${typed.trim() ? 'Nothing by that name' : show === 'open' ? 'Everything belongs to a project' : 'Nothing to assign yet'} actions=${can && !all.length && html`<a class="button main" href=${href('/accounts/connect')}>Connect an account</a>`}>${!typed.trim() && show !== 'open' && 'Connect an account first. What it splits its bill by shows up here: API keys, workspaces, domains and so on.'}</${Empty}>`}
    ${picked.length > 0 && html`<div class="pick-bar" role="region" aria-label="Chosen"><strong>${count(picked.length, 'source')} chosen</strong> <span class="quiet"><${Spent} spend=${together(picked)} /> in 30 days</span>
      <span class="row push"><button type="button" class="button plain small" onClick=${() => setChosen([])}>Clear</button>${to(picked, { class: 'button main small', align: 'end', button: html`Assign to<${Icon} name="down" size=${12} />` })}</span></div>`}
    ${open && html`<${AssignForm} rows=${open} preset=${query.to} onClose=${() => { setOpen(null); }} onDone=${() => setChosen([])} />`}`;
}

/** What several rows cost together. An account that is chosen with its own keys counts once. */
function together(rows) {
  const accounts = new Set(rows.filter((r) => r.kind === 'account').map((r) => r.uid));
  const sum = new Map();
  for (const r of rows) if (r.kind === 'account' || !accounts.has(r.account)) for (const s of r.spend) sum.set(s.unit, (sum.get(s.unit) ?? 0n) + amount(s.net));
  return [...sum].map(([unit, net]) => ({ unit, net }));
}

const Spent = ({ spend }) => {
  const list = spend.filter((s) => plain(s.net) !== 0);
  const main = mainUnit(list.map((s) => ({ ...s, money: isMoney(s.unit) })), 'USD');
  return main ? html`<span class="num">${money(main.net, main.unit)}</span>` : html`<span class="quiet">—</span>`;
};

/** The project of a row, with its part when there are several. */
function Whose({ row, byKey, today }) {
  const list = current(row.assigned, today);
  if (row.inherits) return html`<span class="quiet">With its account</span>`;
  if (!list.length || list.every((a) => a.project === null)) return html`<span class="no-project"><${Badge} class="small" />No project</span>`;
  const [first, ...rest] = list;
  return html`<span class="row"><${Badge} class="small" project=${byKey.get(first.project)} /><span class="cut">${first.name}</span>${first.share < 1e6 && html`<small class="num quiet">${percent(first.share / 1e6)}</small>`}${rest.length > 0 && html`<small class="quiet nowrap">+ ${rest.length}</small>`}${first.from && first.from > today && html`<small class="quiet nowrap">from ${shortDay(first.from)}</small>`}</span>`;
}

/** Choose a project from a list that can be searched. */
function ProjectMenu({ projects, onPick, onMore, busy, ...menu }) {
  const [typed, setTyped] = useState('');
  const list = projects.filter((p) => p.status === 'active' && fit(p.name, typed) !== null);
  return html`<${Menu} ...${menu}>${(close) => html`
    ${projects.length > 6 && html`<div class="pop-search"><input class="input" type="search" placeholder="Search" aria-label="Search projects" autofocus value=${typed} onInput=${(e) => setTyped(e.target.value)} /></div>`}
    ${list.map((p) => html`<button key=${p.key} type="button" class="item" disabled=${busy} onClick=${() => { close(); onPick(p.key); }}><${Badge} project=${p} /><span class="cut">${p.name}</span></button>`)}
    <hr /><button type="button" class="item" disabled=${busy} onClick=${() => { close(); onPick(null); }}><${Badge} /><span>No project of its own</span></button>
    <${Item} icon="split" close=${close} onClick=${onMore}>Several projects, or from a day on…</${Item}>`}</${Menu}>`;
}

function AssignForm({ rows, preset, onClose, onDone }) {
  const { today } = useApp();
  const now = rows.length === 1 ? current(rows[0].assigned, today) : [];
  const form = useForm({ shares: now.length ? sharesIn(now) : [{ project: preset ?? null, share: '' }], from: '' });
  const change = { items: rows.map((r) => r.key), to: sharesOut(form.values.shares), from: form.values.from || null };
  return html`<${FormDialog} wide title=${rows.length === 1 ? rows[0].name : `${rows.length} sources`} form=${form} submit="Assign" onClose=${onClose} save=${() => post('/mapping', change)}
      onDone=${(r) => { onDone(); sayDone('Assigned', r.change); }}>
    <${Shares} form=${form} environments />
    <${Day} form=${form} name="from" label="From" optional help="Leave it empty to count all of its history this way." />
    <${Preview} change=${change} />
  </${FormDialog}>`;
}

/** What the change would do to the totals, before anything is saved. */
function Preview({ change }) {
  const { today } = useApp();
  const asked = useSettled(JSON.stringify(change), 250);
  const [state, set] = useState({ data: null, error: null });
  useEffect(() => {
    let gone = false;
    post('/mapping/preview', JSON.parse(asked)).then((data) => !gone && set({ data, error: null }), (error) => !gone && set({ data: null, error }));
    return () => { gone = true; };
  }, [asked]);
  const { data, error } = state;
  if (error) return html`<p class="wrong" role="status"><${Icon} name="critical" size=${14} />${error.message}</p>`;
  if (!data) return html`<p class="waiting">Working it out…</p>`;
  if (!data.rows.length) return html`<p class="help" role="status">This changes nothing that was spent so far.</p>`;
  const step = (before, after, unit) => (before === after ? html`<span class="quiet">${money(after, unit)}</span>` : html`<span class="quiet">${money(before, unit)}</span> → <strong>${money(after, unit)}</strong>`);
  return html`<section aria-label="What this changes"><p class="label">What this changes</p><div class="table-box"><table class="table dense"><thead><tr><th scope="col" class="name">Project</th><th scope="col" class="n">${monthName(today, { year: false })}</th><th scope="col" class="n hide-3">Since ${longDay(data.first)}</th></tr></thead>
    <tbody>${data.rows.map((r) => html`<tr key=${r.project.key + r.unit}><td class="name"><span class="row"><${Badge} class="small" project=${r.project} /><span class="cut">${r.project.name}</span></span></td><td class="n">${step(r.monthBefore, r.monthAfter, r.unit)}</td><td class="n hide-3">${step(r.before, r.after, r.unit)}</td></tr>`)}</tbody></table></div>
    <p class="help">${count(data.days, 'day')} ${data.days === 1 ? 'is' : 'are'} counted differently. What the provider billed stays the same, and you can undo this.</p></section>`;
}

// ---------- What was changed ----------

export function Changes() {
  const { can, now } = useApp();
  const list = useData('/mapping/changes');
  return html`<${Head} title="Projects" windowTitle="Changes to projects" tabs=${html`<${ProjectTabs} now="changes" />`}></${Head}>
    <div class="page"><${Pending} of=${list}>${() => (list.data.length ? html`<div class="table-box narrow"><table class="table"><thead><tr><th scope="col" class="hide-3">When</th><th scope="col" class="name">What</th>${can && html`<th scope="col"><span class="hear">Undo</span></th>`}</tr></thead>
      <tbody>${list.data.map((c) => html`<tr key=${c.id} class=${c.undone ? 'undone' : undefined}><td class="nowrap soft hide-3">${ago(c.at, now)}</td><td class="wrap">${c.summary}${c.undone && html` <span class="quiet">Undone</span>`}<span class="sub only-3">${ago(c.at, now)}</span></td>
        ${can && html`<td class="actions"><button type="button" class="button plain small" aria-label=${`${c.undone ? 'Do it again' : 'Undo'}: ${c.summary}`} onClick=${() => (c.undone ? redo(c.id) : undo(c.id))}><${Icon} name=${c.undone ? 'redo' : 'undo'} size=${13} />${c.undone ? 'Do it again' : 'Undo'}</button></td>`}</tr>`)}</tbody></table></div>
      <p class="quiet">The last 200 changes are kept.</p>` : html`<${Empty} title="Nothing was changed yet">When you assign a cost, rename a project or merge two, it is written down here and can be undone.</${Empty}>`)}</${Pending}></div>`;
}
