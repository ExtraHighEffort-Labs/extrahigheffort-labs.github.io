// Planning pages share the project and month picker and never edit the ledger.
import { html, useState } from '../lib/html.js';
import { useApp } from '../lib/app.js';
import { plain } from '../lib/format.js';
import { useData } from '../lib/hooks.js';
import { ask, href, useRoute } from '../lib/router.js';
import { Icon } from '../ui/icon.js';
import { Head } from '../ui/shell.js';
import { Pending } from '../ui/parts.js';
import { cash, Field, Grid, ImportText, Metrics, pct, useSave } from '../ui/finance.js';
import { Model } from './simulator.js';

function Planning({ title, View, scope = true }) {
  const { today, can, state, workspace } = useApp();
  const { query: params } = useRoute();
  const filter = { month: params.month || today.slice(0, 7), project: params.project || '',
    currency: params.display || (params.currency !== 'none' && params.currency) || state.settings.view.currency || 'USD' };
  const query = useData('/planning', filter);
  const actions = useSave('/planning');
  const d = query.data;
  const goMonth = (month) => { if (month) ask({ month }); };
  return html`<${Head} title=${title}>
    ${scope && html`<div class="scope-pickers">
      <input class="input" aria-label="Month" type="month" max=${today.slice(0, 7)} value=${filter.month} onInput=${(e) => goMonth(e.target.value)} />
      <select class="input" aria-label="Currency" value=${filter.currency} onChange=${(e) => ask({ display: e.target.value })}>
        ${[...new Set(['USD','EUR','GBP','CAD', filter.currency, ...Intl.supportedValuesOf('currency')])].map((c) => html`<option value=${c}>${c}</option>`)}
      </select></div>`}
    ${!scope && html`<a class="button edge" href=${href('/costs')}><${Icon} name="costs"/>Fixed costs</a>`}
  </${Head}><div class="page finance">
    ${scope && d && !query.old && !query.error && html`<div class="record-line">
      <span class="source-label"><${Icon} name="book" size=${14}/>${workspace.selected?.name ?? 'All projects'}</span>
      <span>Recorded costs <strong>${cash(d.baseline.recorded, d.currency)}</strong></span>
      <span>Sales <strong>${cash(d.baseline.sales, d.currency)}</strong></span>
      <span class=${d.baseline.incomplete ? 'warn' : 'soft'}>${d.baseline.incomplete ? 'Partial coverage · total unknown' : `Through ${d.baseline.through}`}</span>
      ${Object.keys(d.baseline.classes).map((k) => html`<span class=${`origin origin-${k}`}>${k}</span>`)}
    </div>`}
    ${actions.notice}
    ${query.error ? html`<p role="alert">${query.error.message}</p>` : html`<${Pending} of=${query}>${() => html`<div class=${query.old ? 'fin-stack old' : 'fin-stack'} inert=${query.old || undefined}>
      <${View} key=${d.project} data=${d} goMonth=${goMonth} ...${actions} can=${can} />
    </div>`}</${Pending}>`}
  </div>`;
}

export const Simulator = () => html`<${Planning} title="Profitability simulator" View=${Model} />`;
export const Savings = () => html`<${Planning} title="Savings Center" View=${Ideas} scope=${false} />`;
export const Customers = () => html`<${Planning} title="Customer profitability" View=${Allocation} />`;

function Ideas({ data, save, can }) {
  const [reason, choose] = useState('');
  const filtered = data.ideas.filter((r) => !reason || r.reason === reason);
  const [review, set] = useState({ reason: 'idle', quote: '', evidence: '', expense: '' });
  const update = (key) => (v) => set({ ...review, [key]: v });
  const act = (id, state) => save({ kind: 'action', id, state }, 'Decision recorded. No account was changed.');
  return html`<section class="surface savings-heading"><div><h2>${data.ideas.length} open ${data.ideas.length === 1 ? 'opportunity' : 'opportunities'}</h2>
    <p class="soft">${data.project ? 'Only costs assigned entirely to this project. ' : ''}Estimates can overlap. Confirm the change at your provider first.</p></div>
    <label><span class="hear">Filter opportunities</span><select class="input" value=${reason} onChange=${(e) => choose(e.target.value)}>
      <option value="">All categories</option>${[...new Set(data.ideas.map((i) => i.reason))].map((k) => html`<option value=${k}>${data.reasons[k][0]}</option>`)}
    </select></label></section>
    ${reason && !filtered.length && html`<button type="button" class="button edge" onClick=${() => choose('')}>Show all opportunities</button>`}
    ${!data.ideas.length && html`<p class="fin-callout">No open suggestions. Add a <a href=${href('/costs')}>recurring cost</a> or compare a quote below. A quiet account alone cannot prove a service is unused.</p>`}
    <div class="idea-grid">${filtered.map((r) => html`<section class="fin-panel idea" key=${r.id}>
      <div class="idea-head"><span><${Icon} name="leaf" size=${14}/>${r.title}</span><span class="tag">${r.confidence} confidence</span></div>
      <h2>${r.name}</h2><div class="idea-estimate">
        <strong>${cash(r.monthly, r.unit)} / month · ${cash(r.annual, r.unit)} / year</strong></div>
      <p>${r.evidence}</p><details><summary>How to act on this</summary><p>${r.steps}</p><p class="soft">${r.tradeoff}</p></details>
      ${can && html`<div class="fin-row"><button type="button" class="button main" onClick=${() => act(r.id, 'implemented')}>Mark implemented</button>
        <button type="button" class="button edge" onClick=${() => act(r.id, 'snoozed')}>Snooze 30 days</button>
        <button type="button" class="button edge" onClick=${() => act(r.id, 'dismissed')}>Dismiss</button></div>`}
    </section>`)}</div>
    ${can && data.active.length > 0 && html`<section class="fin-panel"><h2>Check a replacement or cancellation</h2>
      <p class="soft">Use the same workload and currency. Enter zero only for a confirmed cancellation. A new quote replaces the previous one for this subscription.</p>
      <div class="fin-tools"><${Field} label="Subscription" value=${review.expense} set=${update('expense')} options=${[['', 'Select…'], ...data.active.map((r) => [r.uid, `${r.name} · ${cash(r.perMonth, r.unit)}/mo`])]} />
      <${Field} label="Reason" value=${review.reason} set=${update('reason')} options=${Object.entries(data.reasons).slice(2).map(([v, [title]]) => [v, title])} />
      <${Field} label=${review.reason === 'annual' ? 'Annual quote' : 'New monthly cost'} value=${review.quote} set=${update('quote')} inputMode="decimal" /></div>
      <${Field} label="Evidence (usage, plan or vendor quote)" value=${review.evidence} set=${update('evidence')} />
      <div><button type="button" class="button edge" disabled=${!can} onClick=${() => save({ kind: 'review', ...review })}>Compare prices</button></div></section>`}
    ${data.actions.length > 0 && html`<${Grid} title="Decisions and observed changes" cols=${['Subscription', 'Decision', 'Date', 'Estimate / mo', 'Saved / mo', 'Evidence', '']}
      rows=${data.actions.map((a) => [a.name, a.state, a.until || a.day, cash(a.monthly, a.unit), cash(a.observed, a.unit), a.state === 'implemented' ? a.source : '—',
        can && html`<button type="button" class="text-button" onClick=${() => act(a.id, 'reopen')}>Reopen</button>`])} />`}
    ${data.actions.filter((a) => a.state === 'implemented').map((a) => html`<${Verify} key=${a.id} action=${a} can=${can} save=${save} />`)}`;
}

function Verify({ action: a, can, save }) {
  const [actual, set] = useState(a.actual ?? '');
  const [note, explain] = useState(a.note ?? '');
  return html`<details class="fin-panel"><summary>Follow up · ${a.name} · ${a.title}</summary>
    <p>Baseline ${cash(a.baseline, a.unit)} per month. Compare the same workload over a full billing period. A negative saving means costs rose.</p>
    ${a.checked && html`<p>${a.checked} · ${a.note}</p>`}
    ${can && html`<div class="fin-tools">
      <${Field} label=${`Actual monthly cost (${a.unit})`} value=${actual} set=${set} />
      <${Field} label="Bill or usage evidence" value=${note} set=${explain} />
      <button type="button" class="button edge" onClick=${() => save({ kind: 'verify', id: a.id, actual, note })}>Record outcome</button>
    </div>`}</details>`;
}

const header = 'customer,tier,units,revenue,cac,weight';
const example = header + '\nHarbor,Studio,450,79,60,\nPine,Starter,270,19,24,\nElm,Free,80,0,,';
function CustomerRow({ append }) {
  const empty = { customer: '', tier: '', units: '', revenue: '', cac: '', weight: '' };
  const [row, change] = useState(empty);
  const [message, warn] = useState('');
  function add() {
    if (!row.customer.trim() || !row.tier.trim() || !/^\d+$/.test(row.units) || !/^\d+(\.\d{1,9})?$/.test(row.revenue)) {
      warn('Enter a customer, tier, whole unit count and revenue. Use 0 for a free customer.');
      return;
    }
    append(Object.values(row).map((s) => /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s).join(','));
    change(empty);
    warn('');
  }
  return html`<div><div class="fin-tools">
    ${Object.entries({ customer: 'Customer alias', tier: 'Tier', units: 'Units used', revenue: 'Net revenue', cac: 'CAC (optional)', weight: 'Weight (optional)' }).map(([k, label]) =>
      html`<${Field} label=${label} value=${row[k]} set=${(v) => change({ ...row, [k]: v })} />`)}
    <button type="button" class="button edge" onClick=${add}>Include customer</button>
  </div>${message && html`<p role="alert" class="bad">${message}</p>`}</div>`;
}

function Allocation({ data: d, save, can, goMonth }) {
  const [text, set] = useState(header + '\n');
  const [cost, price] = useState('');
  const [measure, select] = useState('request');
  const [basis, choose] = useState('ledger');
  const a = d.detail;
  const [page, turn] = useState(0);
  const current = Math.min(page, a ? Math.floor((a.people.length - 1) / 50) : 0);
  const recent = d.history.slice(-12);
  const max = Math.max(1, ...recent.flatMap((r) => [plain(r.sales), plain(r.cost)]));
  const money = (v) => cash(v, d.currency);
  const store = () => save({ kind: 'usage', text, cost, measure, basis, month: d.month, project: d.project, currency: d.currency });
  return html`${a ? html`<div class="fin-stack">
    <div class="record-line"><p>Allocated · ${d.current.basis} snapshot on ${d.current.day} · ${a.active} active · ${a.paying} paying</p>
      ${can && html`<button type="button" class="button edge" onClick=${() => { if (confirm('Remove this monthly allocation?')) save({ kind: 'remove', group: 'usage', id: d.current.id }, 'Allocation removed.'); }}>Remove allocation</button>`}</div>
    <${Metrics} items=${[['Per active user', money(a.perActive)], ['Per paying user', money(a.perPaying)], [`Per ${d.current.measure}`, money(a.perUnit)], ['Free users', money(a.freeCost)]]} />
    <${Metrics} items=${[['Net revenue', money(a.sales)], ['Allocated costs', money(a.cost)], ['Contribution', money(a.profit)], ['Margin', pct(a.margin)]]} />
    <${Grid} title="Tier economics" cols=${['Plan', 'Customers', 'Sales', 'Cost', 'Left', 'Margin']} rows=${a.tiers.map((r) => [r.tier, r.active, money(r.sales), money(r.cost), money(r.profit), pct(r.margin)])} />
    <${Grid} title="Customer economics" cols=${['Customer', 'Tier', 'Units', 'Cost per unit', 'Revenue', 'Allocated', 'Left', 'Margin', 'CAC payback (mo)']}
      rows=${a.people.slice(current * 50, current * 50 + 50).map((r) => [r.customer, r.tier, r.units, money(r.perUnit), money(r.revenue), money(r.cost), String(r.profit).startsWith('-') ? html`<span class="bad">Loss ${money(r.profit)}</span>` : money(r.profit), pct(r.margin), r.payback])} />
    ${a.people.length > 50 && html`<div class="fin-row"><button type="button" class="button edge" disabled=${!current} onClick=${() => turn(current - 1)}>Previous</button>Page ${current + 1} of ${Math.ceil(a.people.length / 50)}<button type="button" class="button edge" disabled=${(current + 1) * 50 >= a.people.length} onClick=${() => turn(current + 1)}>Next</button></div>`}
  </div>` : html`<section class="fin-panel"><h2>Allocate this month’s costs</h2>
    <p>Paste one line per active customer or import a CSV. Use aliases and net revenue after fees. Enter 0 for free users. Acquisition cost (CAC) is optional. Weights override usage shares.</p>
    <div class="fin-tools"><${Field} label="Unit" value=${measure} set=${select} options=${['request', 'generation', 'document', 'transaction']} />
      <${Field} label="Cost source" value=${basis} set=${choose} options=${[['ledger', 'Recorded costs'], ['manual', 'Manual allocation']]} />
      ${basis === 'manual' && html`<${Field} label=${`Cost in ${d.currency}`} value=${cost} set=${price} />`}
      <${ImportText} label="Import usage" set=${set} /></div>
    <${CustomerRow} append=${(line) => set((text.trim() || header) + '\n' + line + '\n')} />
    <${Field} type="textarea" rows="6" label="Monthly CSV" value=${text} set=${set} />
    <div class="fin-row">${can && html`<button type="button" class="button main" onClick=${store}>Save allocation</button>`}
    <button type="button" class="button edge" onClick=${() => { set(example); choose('manual'); price('80'); }}>Try invented data</button></div></section>`}
    ${recent.length > 1 && html`<figure class="fin-panel"><figcaption><i class="fin-key income"></i> Revenue and <i class="fin-key"></i> cost · select a saved month</figcaption>
      <div class="fin-bars" style=${{ gridTemplateColumns: `repeat(${recent.length},1fr)` }}>${recent.map((r) => html`<button type="button"
        aria-pressed=${r.month === d.month} aria-label=${`${r.month}, revenue ${money(r.sales)}, cost ${money(r.cost)}`} onClick=${() => goMonth(r.month)}>
        <span><i class="income" style=${{ height: `${100 * plain(r.sales) / max}%` }}></i><i style=${{ height: `${100 * plain(r.cost) / max}%` }}></i></span>${r.month.slice(5)}
      </button>`)}</div></figure>`}
    ${d.history.length > 0 && html`<${Grid} title="Monthly history" cols=${['Month', 'Active', 'Revenue', 'Cost', 'Left', 'Margin', 'Unit', 'Cost per unit']}
      rows=${d.history.map((r) => [r.month, r.active, money(r.sales), money(r.cost), money(r.profit), pct(r.margin), r.measure, money(r.perUnit)])} />`}`;
}
