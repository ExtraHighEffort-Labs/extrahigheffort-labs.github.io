// Shared between the portfolio and the individual project. Chart, totals and table use the same scope.
import { html, useState } from '../lib/html.js';
import { useApp } from '../lib/app.js';
import { ask, href, useRoute } from '../lib/router.js';
import { amount, longDay, monthName, shortDay, shortMonth, range } from '../lib/format.js';
import { Performance, Mix, Trace } from '../charts/performance.js';
import { MoneyFlow } from '../charts/flow.js';
import { Badge, Icon } from './icon.js';
import { cash, pct } from './finance.js';
import { Change, Segments, rowTo } from './parts.js';
import { periodOf } from './question.js';
import { divRound, toFixed, ONE } from '/costwire/demo/program/engine/money.mjs';

export const MODES = [['auto', 'Automatic'], ['costs', 'Developer'], ['business', 'Founder'], ['portfolio', 'Portfolio']];
export function ModePicker() {
  const { workspace: w } = useApp();
  return html`<label class="choose-mode"><${Icon} name="sliders" size=${15}/><span class="hear">Dashboard view</span>
    <select value=${w.mode} onChange=${(e) => w.setMode(e.target.value)}>${MODES.map(([id, name]) => html`<option value=${id}>${name}</option>`)}</select>
    <${Icon} name="down" size=${12}/></label>`;
}

export function UnitPicker({ data }) {
  const { query } = useRoute();
  if (!data || data.view.currency) return null;
  const codes = [...new Set([...data.available, data.unit])];
  return codes.length > 1 && html`<label class="choose-mode unit-picker"><span class="hear">Display currency</span>
    <select value=${data.unit} onChange=${(e) => ask({ display: e.target.value === data.unit && !query.display ? null : e.target.value })}>
    ${codes.map((code) => html`<option value=${code}>${code}</option>`)}</select><${Icon} name="down" size=${12}/></label>`;
}

export const ScenarioLink = () => {
  const { workspace } = useApp();
  return html`<a class="button main" href=${href(workspace.to('/simulate'))}><${Icon} name="sliders" size=${15} />Simulate pricing</a>`;
};

function ComparedWith({ data: d, field }) {
  const now = amount(d.compared?.[field]);
  const before = amount(d.prior?.[field]);
  if (now === null || before === null || (field !== 'margin' && before <= 0n) || d.comparisonPartial) return null;
  const change = now - before;
  const rate = field === 'margin' ? change : divRound(change * 100n * ONE, before);
  return html`<span class=${`delta ${change === 0n ? '' : (change > 0n) !== (field === 'cost') ? 'gain' : 'decline'}`}>
    ${change !== 0n && html`<${Icon} name=${change > 0n ? 'rise' : 'fall'} size=${13}/>`}${toFixed(rate, 1)}${field === 'margin' ? ' pp' : '%'}</span>`;
}

function Stat({ data: d, field, title, note, icon, link }) {
  const v = d.summary[field];
  const values = d.points.map((p) => p.running[field]);
  const warning = d.partial && field !== 'sales';
  return html`<a class=${`stat s-${field}`} href=${link}>
    <div class="stat-label"><${Icon} name=${icon} size=${15}/>${title}</div>
    <div class="stat-line"><strong>${v == null ? 'Unknown' : field === 'margin' ? pct(v) : cash(v, d.unit)}</strong>
      <${Trace} values=${values} /></div>
    <div class="stat-note"><${ComparedWith} data=${d} field=${field} />${v == null ? 'Missing data' : warning ? 'Partial · recorded only' : note}</div>
  </a>`;
}

export function FinancialStrip({ data: d }) {
  const { workspace: w } = useApp();
  const { period, sources } = d;
  const to = (route) => href(w.to(route));
  return html`<${MoneyFlow} data=${d}><section aria-label="Financial summary" class="stat-wrap">
    <div class="stat-grid">
      <${Stat} data=${d} field="sales" title="Revenue" icon="revenue" link=${to('/revenue')} note="After refunds & discounts" />
      <${Stat} data=${d} field="cost" title="Expenses" icon="spend" link=${to('/spend')} note=${sources.includes('estimated') ? 'Includes estimates' : 'After credits'} />
      <${Stat} data=${d} field="left" title="Contribution" icon="chart" link=${to('/revenue')} note="After costs & fees" />
      <${Stat} data=${d} field="margin" title="Margin" icon="rise" link=${to('/simulate')} note="Contribution / revenue" />
    </div>
    <div class="basis-row"><span>${d.unit} · ${period.through < period.from ? 'Upcoming' : range(period.from, period.through, { today: period.today })}</span>
      ${d.partial && html`<span class="warn"><${Icon} name="warning" size=${13}/>Incomplete coverage</span>`}
      ${sources.map((source) => html`<span class=${`origin origin-${source}`}>${source}</span>`)}
      ${!d.comparisonPartial && period.before && html`<span>vs ${range(period.before.from, period.before.to, { today: period.today })} · completed days</span>`}
    </div>
  </section></${MoneyFlow}>`;
}

export function SpendingSummary({ data: d }) {
  const { workspace: w } = useApp();
  return html`<section class="surface"><div class="panel-title"><h2>Recorded expenses · ${d.unit}</h2>
    <a class="arrow-link" href=${href(w.to('/spend'))}>Inspect spend <${Icon} name="right" size=${13}/></a></div>
    <strong class="big">${cash(d.summary.cost, d.unit)}</strong>
    ${d.partial && html`<p class="warn">Partial coverage · total unknown</p>`}</section>
    <${Trends} data=${d} costsOnly />`;
}

export function Trends({ data: d, costsOnly = false }) {
  const [view, set] = useState('running');
  const { workspace: w } = useApp();
  const { query } = useRoute();
  const toSpend = (more) => href('/spend', { ...periodOf(query), project: w.key, currency: query.currency,
    unit: query.display && !d.view.currency ? d.unit : undefined, ...more });
  const points = d.points.map((p) => ({ ...p[view], partial: view === 'daily' ? p.partial : p.gap, name: d.monthly ? monthName(p.day) : longDay(p.day), tick: d.monthly ? shortMonth(p.day) : shortDay(p.day) }));
  const rows = d.services.map((r) => ({ ...r, to: toSpend({ provider: r.key, group: r.key === 'fixed' ? 'expense' : 'account' }), brand: true }));
  const controls = html`<${Segments} label="Financial series" value=${view} onChange=${set} options=${[['running', 'Cumulative'], ['daily', d.monthly ? 'Monthly' : 'Daily']]} />`;
  return html`<div class="trend-grid">
    <${Performance} title=${costsOnly ? 'Spending trend' : 'Revenue & costs'} unit=${d.unit} lines=${costsOnly ? [['cost', 'Expenses']] : [['sales', 'Revenue'], ['cost', 'Expenses']]} points=${points} controls=${controls}
      footer=${html`<div class="perf-foot">${!costsOnly && html`<span>Fees ${cash(d.summary.fees, d.unit)}</span>`}<span>${d.forecast != null && d.period.current ? `Forecast costs ≈ ${cash(d.forecast, d.unit)}` : 'Recorded activity'}</span></div>`} />
    <${Mix} rows=${rows} unit=${d.unit} partial=${d.partial} to=${toSpend({ group: 'provider' })} />
  </div>`;
}

export function Ranked({ data: d, spendRows = [] }) {
  const { query } = useRoute();
  const { workspace: w } = useApp();
  const [{ field, descending }, sort] = useState({ field: 'left', descending: true });
  const value = (v) => v == null ? '—' : cash(v, d.unit);
  const sorted = d.ranking.toSorted((a, b) => {
    const [x, y] = [amount(a[field]), amount(b[field])];
    if (x === y) return 0;
    if (x === null || y === null) return x === null ? 1 : -1;
    return (x > y) === descending ? -1 : 1;
  });
  const headings = [['name', 'Project'], ['sales', 'Revenue'], ['cost', 'Expenses'], ['left', 'Contribution'], ['margin', 'Margin']];
  return html`<section class="surface ranks">
    <div class="panel-title"><h2>Project performance</h2><a class="arrow-link" href=${href('/projects', periodOf(query))}>All projects <${Icon} name="right" size=${13}/></a></div>
    ${sorted.length ? html`<div class="rank-scroll" tabindex="0" role="region" aria-label="Project ranking"><table>
      <thead><tr>${headings.map(([key, name]) => html`<th scope="col" aria-sort=${field === key ? descending ? 'descending' : 'ascending' : undefined}>${key === 'name' ? name : html`<button type="button" onClick=${() => sort({ field: key, descending: field !== key || !descending })}>${name} ${field === key && html`<${Icon} name=${descending ? 'down' : 'up'} size=${12}/>`}</button>`}</th>`)}</tr></thead>
      <tbody>${sorted.map((p) => {
        const link = href(p.key === 'none' ? '/projects/assign' : w.to('/', p.key));
        const compare = spendRows.find((r) => r.key === p.key)?.units.find((u) => u.unit === d.unit)?.compare;
        return html`<tr ...${rowTo(link)}><th scope="row"><a href=${link}><${Badge} project=${p.key === 'none' ? null : p} /><span class="cut">${p.name}</span></a></th>
          <td>${value(p.sales)}</td><td>${value(p.cost)}${compare && html`<span class="sub"><${Change} compare=${compare} /></span>`}</td>
          <td class="strong">${value(p.left)}</td><td>${p.margin == null ? '—' : html`<span class=${amount(p.left) < 0n ? 'loss-mark' : 'earn-mark'}>${pct(p.margin)}</span>`}</td></tr>`;
      })}</tbody></table></div>
      <p class="mix-note">${d.partial ? 'Recorded amounts only. ' : ''}A dash means a required amount in ${d.unit} is missing.</p>` : html`<p class="soft">No project activity for these dates.</p>`}
  </section>`;
}

export function NextMoves({ data: d }) {
  const { workspace: w, state } = useApp();
  const a = d.customer;
  const suggestion = d.opportunity;
  const item = (icon, link, name, value, detail) => html`<a class="move" href=${href(w.to(link))}><span class="move-icon"><${Icon} name=${icon} /></span>
    <span><strong>${name}</strong><small>${detail}</small></span><b>${value}</b><${Icon} name="right" size=${13}/></a>`;
  return html`<section class="surface next-moves"><h2>Opportunities</h2>
    ${suggestion ? item('leaf', '/savings', 'Potential savings', `≈ ${cash(suggestion.monthly, d.unit)}/mo`, suggestion.title) :
      item('leaf', '/savings', 'Review costs', 'Compare', 'Check a replacement quote')}
    ${item('user', '/customers', a ? `${a.active} active customers` : 'Customer economics', a ? cash(a.perUnit, d.unit) : 'Allocate', a ? `Allocated cost per ${a.measure}` : 'Explore cost per customer')}
    ${state.showRevenue && d.breakEven != null && d.summary.sales != null && d.summary.cost != null ?
      item('sliders', '/simulate', 'Break-even sales', cash(d.breakEven, d.unit), d.partial ? 'Estimate · coverage gaps' : 'Using tracked costs & fees') :
      item('sliders', '/simulate', 'Pricing scenarios', 'Explore', 'Set a target margin')}
  </section>`;
}
