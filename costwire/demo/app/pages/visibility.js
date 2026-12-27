// Dates, period reviews and local desktop delivery.
import { addMonths, eachDay, monthEnd, weekStart, diffDays } from '/costwire/demo/program/engine/days.mjs';
import { html, useState } from '../lib/html.js';
import { fileAddress } from '../lib/api.js';
import { useApp } from '../lib/app.js';
import { useData } from '../lib/hooks.js';
import { href } from '../lib/router.js';
import { Icon } from '../ui/icon.js';
import { Segments } from '../ui/parts.js';
import { Head } from '../ui/shell.js';
import { Pending } from '../ui/parts.js';
import { cash, Field, Grid, Metrics, pct, useSave } from '../ui/finance.js';

const dateLabel = (day) => new Intl.DateTimeFormat('en', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(day));
const windows = (data) => data.map((w) => [`Next ${w.days} days`, w.units.length
  ? w.units.map((u) => html`<div class="window-flow">
      ${u.out != null && html`<span><${Icon} name="fall" size=${13}/>${cash(u.out, u.unit)} out</span>`}
      ${u.income != null && html`<span class="good"><${Icon} name="rise" size=${13}/>${cash(u.income, u.unit)} in</span>`}
    </div>`) : 'No entries']);
const rows = (events, remove) => events.map((e) => [e.day, e.name, e.type, e.flow, e.amount == null ? 'Reminder' : cash(e.amount, e.unit),
  e.id && remove ? html`<button type="button" class="text-button" onClick=${() => remove(e.id)}>Remove</button>` : e.source]);
const eventCols = ['Due (UTC)', 'Name', 'Type', 'Flow', 'Scheduled', 'Source'];
export function Calendar() {
  const { today, can } = useApp();
  const [month, move] = useState(today.slice(0, 7));
  const [day, select] = useState('');
  const [view, setView] = useState('month');
  const [flow, setFlow] = useState('all');
  const query = useData('/calendar', { month });
  const { save, notice } = useSave('/calendar');
  const [input, set] = useState({ name: '', day: today, type: 'deadline', currency: 'USD', amount: '' });
  const field = (key, label, opt = {}) => html`<${Field} label=${label} value=${input[key]} set=${(v) => set({ ...input, [key]: v })} ...${opt} />`;
  const start = month + '-01';
  const change = (delta) => { move(addMonths(start, delta).slice(0, 7)); select(''); };
  return html`<${Head} title="Financial calendar"><a href=${href('/costs')}>Fixed costs</a></${Head}>
    <div class="page finance">${notice}<${Pending} of=${query}>${() => {
      const d = query.data;
      if (query.old) return html`<p role="status">Loading month…</p>`;
      const events = d.events.filter((e) => flow === 'all' || e.flow === flow);
      const list = events.filter((e) => !day || e.day === day);
      return html`<div class="fin-stack">
        <${Metrics} items=${windows(d.windows)} />
        <p class="soft">Scheduled cash from today. Payments are due on the dates shown. Reminders have no cash value.</p>
        <section class="fin-panel schedule-panel">
        <div class="fin-row calendar-top"><h2>${dateLabel(start)}</h2>
          <${Segments} label="Calendar view" value=${view} onChange=${setView} options=${[['month', 'Month'], ['agenda', 'Agenda']]} />
          <button type="button" class="button edge" aria-label="Previous month" onClick=${() => change(-1)}><${Icon} name="left" size=${15}/></button>
          <button type="button" class="button edge" onClick=${() => { move(today.slice(0, 7)); select(today); }}>Today</button>
          <button type="button" class="button edge" aria-label="Next month" onClick=${() => change(1)}><${Icon} name="right" size=${15}/></button>
        </div>
        <div class="cash-filters">${[['all','Everything'],['out','Payments'],['in','Income'],['reminder','Reminders']].map(([key, label]) => html`<button type="button" aria-pressed=${flow === key} onClick=${() => {setFlow(key);select('');}}><i class=${`event-dot flow-${key}`}></i>${label}</button>`)}</div>
        ${view === 'month' && html`<div class="fin-calendar">
          ${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((v) => html`<strong>${v}</strong>`)}
          ${eachDay(start, monthEnd(start)).map((key, i) => {
            const items = events.filter((e) => e.day === key);
            return html`<button type="button" style=${!i ? { gridColumnStart: 1 + diffDays(weekStart(start), start) } : undefined}
              aria-label=${`${key}, ${items.length} scheduled`} aria-current=${key === today ? 'date' : undefined} aria-pressed=${day === key}
              onClick=${() => { select(key === day ? '' : key); set({ ...input, day: key }); }}>
              <b>${Number(key.slice(-2))}</b> ${items.length > 0 && html`<small>${items.length}</small>`}
              ${items.slice(0, 2).map((e) => html`<span class=${`cal-event flow-${e.flow}`}>${e.flow === 'in' ? '+ ' : ''}${e.name}</span>`)}
            </button>`;
          })}</div>`}
        <p>Fixed costs accrued in ${dateLabel(start)} · ${d.accrual.map((a) => cash(a.amount, a.unit)).join(' / ') || 'No entries'}. <span class="soft">Spread over service days. Excluded from cash totals above.</span></p></section>
        ${day && html`<div><button type="button" class="text-button" onClick=${() => select('')}>Show full month</button></div>`}
        ${list.length ? html`<${Grid} title=${day || 'Scheduled movements'} cols=${eventCols} rows=${rows(list, can && ((remove) => save({ remove }, 'Calendar entry removed.')))} />` : html`<p class="fin-callout">No events for ${day || month}. Enter an invoice date or cancellation deadline, or schedule a recurring fixed cost.</p>`}
      </div>`;
    }}</${Pending}>
    ${can && html`<section class="fin-panel"><h2>New calendar entry</h2><p class="soft">Use for dates missing from your schedules. This entry only affects the calendar.</p>
      <div class="fin-tools">${field('name', 'Name')}${field('day', 'Due date', { type: 'date' })}
        ${field('type', 'Event', { options: [['deadline', 'Cancellation deadline'], ['trial', 'Trial ends'], ['domain', 'Domain renewal'], ['certificate', 'Certificate'], ['commitment', 'Infrastructure'], ['payment', 'Payment'], ['income', 'Expected income']] })}
        ${!['deadline', 'trial'].includes(input.type) && html`${field('amount', 'Amount')}${field('currency', 'Currency')}`}
        <button type="button" class="button main" onClick=${async () => { if (await save(input)) { move(input.day.slice(0, 7)); select(input.day); set({ ...input, name: '', amount: '' }); } }}>Save event</button>
      </div></section>`}</div>`;
}

export function Brief() {
  const [cycle, choose] = useState('month');
  const [saved, select] = useState('');
  const [privacy, mask] = useState('masked');
  const [section, include] = useState('all');
  const query = useData('/brief', { cycle, saved });
  return html`<${Head} title="Financial review"><a href=${href('/reports')}>All reports</a></${Head}>
    <div class="page finance"><div class="surface fin-tools export-tools">
      <${Field} label="Last closed period" value=${cycle} set=${(v) => { choose(v); select(''); }} options=${['week', 'month', 'quarter', 'year']} />
      <${Field} label="Report history" value=${saved} set=${select} options=${[['', 'Recalculate now'], ...(query.data?.history ?? [])]} />
      <${Field} label="Export privacy" value=${privacy} set=${mask} options=${[['masked', 'Hide names'], ['ratios', 'Hide names & amounts'], ['full', 'Include names']]} />
      <${Field} label="Export content" value=${section} set=${include} options=${[['all', 'Full review'], ['results', 'Results only']]} />
      ${!query.old && ['pdf', 'csv', 'svg'].map((format) => html`<a class="button edge" download href=${fileAddress('/brief/file', { cycle, saved, format, privacy, section })}>${format.toUpperCase()}</a>`)}
    </div>
    <${Pending} of=${query}>${() => {
      if (query.old) return html`<p role="status">Preparing the review…</p>`;
      const r = query.data.report;
      return html`<div class="fin-stack"><div class="fin-row"><h2>${r.period.from} – ${r.period.to}</h2><span class="soft">Compared with ${r.before.from} – ${r.before.to}</span></div>
        ${!r.units.length && html`<p class="fin-callout">No recorded activity in this period. Choose another period or enter costs and revenue.</p>`}
        ${r.units.map((u) => html`<section class="fin-panel"><h2>${u.unit} · ${u.partial ? 'Partial coverage' : Object.keys(u.classes).join(', ') || 'No recorded expenses'}</h2>
          <${Metrics} items=${[['Revenue', cash(u.revenue, u.unit)], ['Expenses', cash(u.cost, u.unit)], ['Fees', cash(u.fees, u.unit)], ['Left', cash(u.profit, u.unit)], ['Margin', pct(u.margin)]]} />
          ${u.partial && u.recorded != null && html`<p>Recorded portion ${cash(u.recorded, u.unit)} · ${Object.keys(u.classes).join(', ')}. The total remains unknown.</p>`}
          <p>Expense change ${cash(u.costChange, u.unit)} · Sales change ${cash(u.salesChange, u.unit)}</p></section>`)}
        ${r.projects.length > 0 && html`<${Grid} title="Projects · highest to lowest contribution by currency" cols=${['Project', 'Sales', 'Expenses', 'Left']} rows=${r.projects.map((p) => [p.name, cash(p.revenue, p.unit), cash(p.cost, p.unit), cash(p.profit, p.unit)])} />`}
        ${r.budgets.length > 0 && html`<${Grid} title="Budget periods" cols=${['Name', 'From', 'To', 'Spent', 'Limit', 'Status']} rows=${r.budgets.map((b) => [b.name, b.from, b.to, cash(b.spent, b.unit), cash(b.amount, b.unit), b.state])} />`}
        <p>Unusual activity in retained alert history · ${r.activity.map((a) => `${a.day.slice(0, 10)} ${a.kind}`).join(' / ') || 'No recorded alerts'}</p>
        <h2>Upcoming commitments as of ${r.day}</h2><${Metrics} items=${windows(r.windows)} />
        ${r.next.length > 0 && html`<details><summary>Next 90 days</summary><${Grid} title="Upcoming schedule" cols=${eventCols} rows=${rows(r.next)} /></details>`}
        ${r.savings.length > 0 && html`<${Grid} title="Possible savings · estimates may overlap" cols=${['Name', 'Opportunity', 'Monthly', 'Annual', 'Confidence']} rows=${r.savings.map((s) => [s.name, s.title, cash(s.monthly, s.unit), cash(s.annual, s.unit), s.confidence])} />`}
        <p><a href=${href('/desktop')}>Schedule local reports</a> · <a href=${href('/savings')}>Review savings</a></p>
      </div>`;
    }}</${Pending}></div>`;
}

export function Desktop() {
  const query = useData('/desktop');
  return html`<${Head} title="Desktop & alerts"><a class="button edge" href=${href('/settings/alerts')}>Alert rules</a></${Head}><div class="page finance"><${Pending} of=${query}>${() => html`<${Preferences} ...${query.data} />`}</${Pending}></div>`;
}

function Preferences({ options, categories, platform }) {
  const { demo, can } = useApp();
  const [p, set] = useState(options);
  const { save, notice, busy } = useSave('/desktop');
  const field = (key, label, type) => html`<${Field} label=${label} type=${type} value=${p[key]} set=${(v) => set({ ...p, [key]: v })} />`;
  const check = (label, checked, change) => html`<label class="preference"><input type="checkbox" class="switch" role="switch" disabled=${!can} checked=${checked} onChange=${(e) => change(e.target.checked)} /> ${label}</label>`;
  const option = (key, label) => check(label, p[key], (v) => set({ ...p, [key]: v }));
  return html`<section class="fin-panel preferences"><h2>Background activity</h2>
    <p>${demo ? 'Demo only. No desktop changes or notifications.' : 'Only runs while the local dashboard service is running.'} <a href=${href('/settings')}>Sync preferences</a></p>
    ${option('reports', 'Prepare weekly, monthly, quarterly and annual reports automatically')}
    ${option('tray', 'Show monthly figures in the system tray or menu bar')}
    ${platform !== 'linux' && option('floating', 'Keep a small financial overview on top')}
    <p class="soft">Desktop features use the server computer. Linux requires a compatible tray, Zenity and notify-send. For startup use <code>costwire autostart on</code> or <code>costwire autostart off</code>.</p></section>
    <section class="fin-panel preferences"><h2>Private notifications</h2><p>Only the event type appears. Quiet hours follow the computer’s local clock. Equal times disable the quiet period.</p>
      <div class="fin-fields">${Object.entries(categories).map(([key, label]) => check(label, p.categories.includes(key), (v) => set({ ...p, categories: v ? [...p.categories, key] : p.categories.filter((k) => k !== key) })))}</div>
      <div class="fin-tools">${field('currency', 'Currency')}${field('milestone', 'Monthly sales target')}${field('start', 'Quiet from', 'time')}${field('end', 'Until', 'time')}</div>
      <p class="soft">Margin alerts compare the last two closed months. Scheduled reports keep twelve snapshots per frequency in this database.</p>
      ${can && html`<div><button type="button" class="button main" disabled=${busy} onClick=${() => save(p)}>Save preferences</button></div>`}${notice}
    </section>`;
}
