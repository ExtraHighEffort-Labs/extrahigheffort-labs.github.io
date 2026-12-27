// Where things stand: what this month costs, where it is heading, and what needs a look.
import { MonthChart } from '../charts/month.js';
import { BarChart, Spark } from '../charts/bars.js';
import { useApp } from '../lib/app.js';
import { post, refresh } from '../lib/api.js';
import { useAction, useData, useRemembered } from '../lib/hooks.js';
import { cx, html } from '../lib/html.js';
import { go, href, useRoute } from '../lib/router.js';
import { alsoCameTo, cameTo, isAny, isMoney, isUnknown, isZero, lasts, mainUnit, money, monthName, plain, rough, shortDay, shortMonth, usedPart } from '../lib/format.js';
import { AlertsShort } from '../ui/alert.js';
import { BudgetBar, LEVEL, limitOf, spentOf, standing } from '../ui/budget.js';
import { Badge, Icon, Mark } from '../ui/icon.js';
import { Change, Facts, Pending, rowTo, Segments } from '../ui/parts.js';
import { Head, Notices } from '../ui/shell.js';
import { Compared, listed, Nothing as Found, Others, Sureness, Total, Unconverted } from '../ui/spend.js';
import { Welcome } from './welcome.js';
import { periodOf, PeriodPicker } from '../ui/question.js';
import { FinancialStrip, ModePicker, NextMoves, Ranked, ScenarioLink, SpendingSummary, Trends, UnitPicker } from '../ui/insights.js';

const of = (list, unit) => list.find((u) => u.unit === unit) ?? null;

export function Overview() {
  const { state } = useApp();
  return state.empty ? html`<${Head} title="Welcome" windowTitle="Overview" /><div class="page"><${Notices} /><${Welcome} /></div>` : html`<${Now} />`;
}

function Now() {
  const { query } = useRoute();
  const { workspace, state } = useApp();
  const overview = useData('/overview');
  const scope = { ...periodOf(query), unit: query.display, currency: query.currency };
  const dashboard = useData('/dashboard', scope);
  const d = dashboard.data;
  const current = d?.period.id === 'month' && !query.currency && (!query.display || d.unit === overview.data?.main);
  const financial = state.settings.revenue !== 'off' && workspace.mode !== 'costs' && (workspace.mode === 'portfolio' || workspace.mode === 'business' || state.showRevenue);
  return html`<${Head} title="Overview">
      <${ModePicker}/><${UnitPicker} data=${d}/><${PeriodPicker} period=${d?.period}/><${ScenarioLink}/>
    </${Head}>
    <div class="page home-page"><${Notices} />
      <${Pending} of=${dashboard}>${() => dashboard.error ? html`<p role="alert">${dashboard.error.message}</p>` : html`<${Pending} of=${overview}>${() => html`
        <${Board} o=${overview.data} d=${d} current=${current} financial=${financial} old=${dashboard.old} />
      `}</${Pending}>`}</${Pending}>
    </div>`;
}

function Board({ o, d, current, financial, old }) {
  const { workspace: w } = useApp();
  const main = mainUnit(o.headline.month, o.main);
  const ranked = html`<${Ranked} data=${d} spendRows=${current ? o.projects : []} />`;
  const activity = html`<${Trends} data=${d} />`;
  const services = main && isMoney(main.unit);
  const spend = services ? html`<${Month} o=${o} main=${main} /><${Chart} o=${o} main=${main} />` : html`<${Nothing} o=${o} />`;
  return html`<div class=${cx('insight-stack', old && 'old')}>
    <${Setup} />
    ${financial && html`
      <${FinancialStrip} data=${d} />
      ${w.mode !== 'portfolio' && activity}
      <div class="trend-grid">${ranked}<${NextMoves} data=${d} /></div>
      ${w.mode === 'portfolio' && activity}`}
    ${!financial && !current && html`
      <${SpendingSummary} data=${d} />
      <section class="block"><h2>Expenses by project</h2><ul class="plain-list">
        ${d.ranking.filter((p) => p.cost !== null).toSorted((a,b) => plain(b.cost) - plain(a.cost)).map((p) => html`<li>
          <${Badge} project=${p} /><a class="cut" href=${href(p.key === 'none' ? '/projects/assign' : w.to('/', p.key))}>${p.name}</a>
          <span class="num push">${money(p.cost,d.unit)}</span></li>`)}
      </ul></section>`}
    ${!current && html`<div class="split-title"><h2>Current commitments & alerts</h2><a href=${href('/')}>Back to this month</a></div>`}
    <div class="board home-board">
      <div class="board-main">
        ${current && html`${spend}
          ${!financial && html`<${Projects} o=${o} unit=${main?.unit} />`}
          <${Services} o=${o} unit=${main?.unit} />`}
        ${!current && html`<${Coming} o=${o}/><${Budgets} o=${o}/>`}
      </div>
      <aside class="board-rail" aria-label="What to look at">
        <${Attention} o=${o} />${!financial && current && html`<${NextMoves} data=${d} />`}
        ${current && html`<${Coming} o=${o} /><${Budgets} o=${o} />`}<${Remaining} o=${o} />
      </aside>
    </div>
  </div>`;
}

const Nothing = ({ o }) => html`<${Found} title=${o.accounts.length ? 'No spend this month yet' : 'Nothing to add up yet'} unread="Nothing is recorded this month" coverage=${o.coverage} unconverted=${o.unconverted} currency=${o.main} units=${o.headline.month}
  actions=${html`<a class="button edge" href=${href('/accounts/connect')}>Connect an account</a><a class="button edge" href=${href('/costs', { add: 1 })}>Add a fixed cost</a>`}>
  ${o.accounts.length ? 'As soon as a provider reports a charge, it shows up here.' : 'Connect a provider to read what it charges, or add a cost you already know, such as a server or a domain.'}</${Found}>`;

function Month({ o, main }) {
  const { unit } = main;
  // Where nothing came of a currency it was zero. An amount of null is one nobody knows.
  const came = (list) => { const u = of(list, unit); return u?.net === null ? 'unknown' : money(u?.net ?? '0', unit); };
  const day = of(o.headline.perDay, unit);
  const credited = !isZero(main.total.credits);
  const { thin, without } = o.headline.basis;
  return html`<section class="now" aria-label="This month">
    <div class="now-main">
      <${Total} of=${main} />
      <p class="now-words">${credited ? 'this month, after credits' : 'this month'} <${Compared} compare=${main.compare} unit=${unit} question=${{}} /></p>
    </div>
    <${Facts} list=${[
      [`Expected by ${shortDay(o.period.to)}`, rough(main.forecast?.net, unit)], credited && ['Before credits', money(main.total.gross, unit)],
      ['A usual day', day ? rough(day.amount, unit) : '—'], ['Last 7 days', came(o.headline.week)], ['Today so far', came(o.headline.today)],
    ]} />
    <div class="now-foot"><${Sureness} figures=${main.total} unit=${unit} question=${{ period: 'month', unit }} coverage=${o.coverage} /><${Others} units=${o.headline.month} main=${main} />
      ${without.length > 0 && html`<span class="quiet">The forecast has no history yet for ${listed(without)}.</span>`}
      ${thin.length > 0 && html`<span class="quiet">The forecast rests on fewer than three full days for ${listed(thin)}.</span>`}</div>
    <${Unconverted} rows=${o.unconverted} ahead=${o.unconvertedAhead} currency=${o.main} />
  </section>`;
}

function Chart({ o, main }) {
  const [kind, setKind] = useRemembered('overview-chart', 'so-far');
  const before = useData('/spend', { period: 'last_month', group: 'class', unit: main.unit });
  const { today } = useApp();
  const all = o.budgets.find((b) => b.scope === 'all' && b.period === 'month' && b.every === 1 && b.anchor.endsWith('-01') && b.unit === main.unit && b.basis === 'net' && b.includeExpenses && b.state !== 'waiting');
  const then = before.data?.series;
  const controls = html`<${Segments} label="What the chart shows" value=${kind} onChange=${setKind} options=${[['so-far', 'So far'], ['per-day', 'Per day']]} />`;
  return kind === 'per-day'
    ? html`<${BarChart} title="Per day" series=${o.series} interval="day" today=${today} controls=${controls} height=${200} onPick=${(p) => go(href('/spend', { from: p.day, to: p.day, group: 'item' }))} pickText="Click to see what it was" />`
    : html`<${MonthChart} title="Month so far" series=${o.series} today=${today} controls=${controls} height=${200} limit=${all?.amount} limitName="Budget"
        before=${then?.unit === main.unit && then.points.some((p) => !isZero(p.net)) ? then : null} beforeName=${before.data ? monthName(before.data.period.from, { year: false }) : ''} />`;
}

/** A table of what costs most, the same for projects and services. */
function Costs({ title, all, rows, unit, icon, to, most = 8, footer }) {
  const value = (row) => plain(of(row.units, unit)?.total.net);
  const shown = rows.filter((r) => r.units.some((u) => isMoney(u.unit))).slice(0, most);
  return html`<section class="block" aria-label=${title}>
    <h2><a href=${href(all)}>${title}</a></h2>
    ${shown.length ? html`<div class="table-box"><table class="table"><thead><tr><th scope="col" class="name">${title === 'Projects' ? 'Project' : 'Service'}</th><th scope="col" class="hide-2"><span class="hear">Per day</span></th><th scope="col" class="n hide-4">Change</th><th scope="col" class="n">This month</th><th scope="col" class="n hide-2">Expected</th></tr></thead>
      <tbody>${shown.map((r) => {
        const u = of(r.units, unit) ?? r.units.find((x) => isMoney(x.unit));
        const rest = r.units.filter((x) => x !== u && isMoney(x.unit) && isAny(x));
        return html`<tr key=${r.key} ...${rowTo(href(to(r)))}>
          <td class="name"><span class="row">${icon(r)}<a class="cut" href=${href(to(r))}>${r.name}</a></span></td>
          <td class="hide-2">${u.unit === unit && value(r) > 0 && html`<${Spark} values=${u.spark} width=${56} height=${18} />`}</td>
          <td class="n hide-4 quiet"><${Change} compare=${u.compare} /></td>
          <td class=${cx('n', isUnknown(u) ? 'quiet' : 'strong')}>${cameTo(u)}${rest.map((x) => html`<span key=${x.unit} class="sub">${alsoCameTo(x)}</span>`)}</td>
          <td class="n hide-2 soft">${rough(u.forecast?.net, u.unit)}</td></tr>`;
      })}</tbody></table></div>` : html`<p class="quiet">Nothing yet.</p>`}
    ${footer}${rows.length > shown.length && html`<p class="more"><a href=${href(all)}>All ${rows.length}</a></p>`}
  </section>`;
}

const Projects = ({ o, unit }) => {
  const own = o.projects.filter((p) => p.key !== 'none');
  const none = o.projects.find((p) => p.key === 'none');
  const loose = (none?.units ?? []).filter((u) => isMoney(u.unit) && !isZero(u.total.net));
  return html`<${Costs} title="Projects" all="/projects" rows=${own} unit=${unit} icon=${(r) => html`<${Badge} project=${r} />`} to=${(r) => `/projects/${r.key}`}
    footer=${loose.length > 0 && html`<p class="loose"><a href=${href('/projects/assign')}>${listed(loose.map((u) => money(u.total.net, u.unit)))} ${loose.length === 1 ? 'belongs' : 'belong'} to no project yet</a></p>`} />`;
};

const Services = ({ o, unit }) => html`<${Costs} title="Services" all="/spend?group=provider" rows=${o.providers} unit=${unit} icon=${(r) => html`<${Mark} provider=${r.key} />`} to=${(r) => (r.key === 'fixed' ? '/costs' : `/spend?provider=${r.key}&group=account`)} />`;

// ---------- The rail ----------

const STEPS = [
  ['account', 'Connect an account', '/accounts/connect'], ['project', 'Say which app is which', '/projects/assign'], ['cost', 'Add your fixed costs', '/costs?add=1'], ['budget', 'Set a budget', '/budgets?add=1'],
];

/** What is worth doing in the first days. It goes away when it is done, or when someone says so. */
function Setup() {
  const { state, can, demo } = useApp();
  const { setup } = state;
  const [hide] = useAction(async () => { await post('/notices/setup/dismiss'); await refresh(); });
  if (!can || demo || setup.hidden || STEPS.every(([id]) => setup[id])) return null;
  return html`<section class="block"><div class="block-head"><h2>Next steps</h2><button type="button" class="text-quiet push" onClick=${hide}>Hide</button></div>
    <ul class="steps">${STEPS.map(([id, name, to]) => html`<li key=${id} class=${setup[id] ? 'done' : ''}>${setup[id] ? html`<${Icon} name="check" size=${14} /><span>${name}<span class="hear">, done</span></span>` : html`<i></i><a href=${href(to)}>${name}</a>`}</li>`)}</ul></section>`;
}

function Attention({ o }) {
  // What is urgent, then the last unusual days: those are worth knowing even when nothing is wrong.
  const urgent = o.alerts.filter((a) => a.severity !== 'info');
  const shown = [...urgent.slice(0, 5), ...o.alerts.filter((a) => a.kind === 'spike' && a.severity === 'info').slice(0, 1)];
  return html`<section class="block"><h2><a href=${href('/alerts')}>Needs a look</a></h2>
    ${shown.length ? html`<${AlertsShort} list=${shown} />` : html`<p class="fine"><${Icon} name="done" size=${15} />Nothing needs a look.</p>`}
    ${o.alerts.length > shown.length && html`<p class="more"><a href=${href('/alerts')}>All ${o.alerts.length}</a></p>`}
  </section>`;
}

/** Prepaid balances and allowances in one list: what runs out first is first. */
function Remaining({ o }) {
  const { state } = useApp();
  const soon = state.settings.alerts.runwayDays;
  const rows = [
    ...o.balances.map((b) => ({ key: `${b.account}${b.unit}`, account: b.account, provider: b.provider, name: b.name, what: money(b.amount, b.unit), days: b.runway.days ?? null, tight: b.after !== 'billed', low: b.low !== null && plain(b.amount) < plain(b.low) })),
    ...o.quotas.filter((q) => q.early || q.part >= 0.5).map((q) => ({ key: `${q.account}${q.id}`, account: q.account, provider: q.provider, name: q.name, what: `${usedPart(q.part)} used`, days: q.early ? q.runway.days : null, tight: q.after !== 'billed', full: q.part >= 1 })),
  ].sort((a, b) => (a.days ?? 1e9) - (b.days ?? 1e9));
  if (!rows.length) return null;
  const shown = rows.slice(0, 6);
  return html`<section class="block"><h2><a href=${href('/accounts')}>What is left</a></h2>
    <ul class="left-list">${shown.map((r) => html`<li key=${r.key}><a href=${href(`/accounts/${r.account}`)}><${Mark} provider=${r.provider} /><span class="cut">${r.name}</span><small class="num">${r.what}</small>
      <span class=${cx('num lasts', r.days !== null && r.tight && r.days < 2 ? 'bad' : r.days !== null && r.tight && r.days < soon ? 'warn' : 'soft')}>${r.full ? 'used up' : r.days === null ? '' : lasts(r.days)}</span></a></li>`)}</ul>
  </section>`;
}

function Budgets({ o }) {
  const rows = o.budgets.filter((b) => b.state !== 'waiting').slice(0, 5);
  if (!rows.length) return null;
  return html`<section class="block"><h2><a href=${href('/budgets')}>Budgets</a></h2>
    <ul class="budget-list">${rows.map((b) => html`<li key=${b.uid}><a href=${href(`/budgets/${b.uid}`)}>
      <span class="row"><strong class="cut">${b.name}</strong><span class="num push nowrap"><span class=${LEVEL[b.state]}>${spentOf(b)}</span> <span class="quiet">of ${limitOf(b)}</span></span></span>
      <${BudgetBar} b=${b} />
      ${LEVEL[b.state] && html`<small class=${LEVEL[b.state]}>${standing(b)}</small>`}</a></li>`)}</ul>
  </section>`;
}

function Coming({ o }) {
  const rows = o.upcoming.slice(0, 4);
  if (!rows.length) return null;
  return html`<section class="block"><h2><a href=${href('/costs')}>Due next</a></h2>
    <ul class="due-list">${rows.map((x) => html`<li key=${x.expense + x.day}><a href=${href(`/costs/${x.expense}`)}><span class="date"><small>${shortMonth(x.day)}</small>${Number(x.day.slice(8))}</span><span class="cut">${x.name}${x.kind === 'trial_ends' && html` <small>trial ends</small>`}</span><span class="num">${money(x.amount, x.unit)}</span></a></li>`)}</ul>
  </section>`;
}
