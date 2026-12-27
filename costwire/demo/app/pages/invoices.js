// A statement is compared twice, once for the editable preview and once when keeping a result.
import { addDays, monthStart } from '/costwire/demo/program/engine/days.mjs';
import { html, useState } from '../lib/html.js';
import { post, refresh } from '../lib/api.js';
import { useApp } from '../lib/app.js';
import { useAction, useData } from '../lib/hooks.js';
import { Icon } from '../ui/icon.js';
import { Head } from '../ui/shell.js';
import { Pending } from '../ui/parts.js';
import { cash, Field, Grid, ImportText, Metrics } from '../ui/finance.js';

const header = 'day,item,kind,amount,currency';
function Findings({ data: r }) {
  const show = (v) => cash(v, r.currency);
  const [only, set] = useState(false);
  const exceptions = r.lines.filter((l) => l.status !== 'matched');
  return html`<section class="fin-stack">
    <div class="fin-row"><h2>${r.name} · ${r.from} – ${r.to}</h2><strong class=${r.status === 'verified' ? 'good' : 'warn'}>${r.status}</strong></div>
    <${Metrics} items=${[['Statement total', show(r.invoice)], ['Imported lines', show(r.listed)], ['CostWire', show(r.recorded)], ['Difference', show(r.difference)]]} />
    ${r.problems.map((message) => html`<p class="warn">${message}</p>`)}
    <div class="fin-row"><strong>${r.lines.length - exceptions.length} of ${r.lines.length} lines matched</strong>
      ${exceptions.length > 0 && html`<button type="button" class="button edge" aria-pressed=${only} onClick=${() => set(!only)}>Exceptions only (${exceptions.length})</button>`}</div>
    <${Grid} title=${`Exact amounts in ${r.currency}`} cols=${['Date', 'Item', 'Type', 'Invoice', 'Recorded', 'Basis', 'FX source', 'Match']}
      rows=${(only ? exceptions : r.lines).map((l) => [l.day, l.item, l.kind, l.invoice, l.recorded, l.basis, l.original && `${l.original} · ${l.rateDay}`, l.status])} />
  </section>`;
}

export function Invoices() {
  const { today, can } = useApp();
  const [id, select] = useState('');
  const query = useData('/invoices', { id });
  const end = addDays(monthStart(today), -1);
  const [input, set] = useState({ name: '', from: monthStart(end), to: end, currency: 'USD', total: '', account: 'fixed', text: header + '\n' });
  const [preview, show] = useState(null);
  const [extracted, draft] = useState('');
  const [run, { busy, error }, clear] = useAction(async (action, file) => {
    if (action === 'pdf') {
      draft('');
      if (!file || file.size > 4 * 1024 * 1024) throw new Error('Choose a PDF up to 4 MB.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      const { text } = await post('/invoices/pdf', { data: btoa(binary) });
      draft(text);
      show(null);
    } else if (action === 'check') {
      select('');
      show(await post('/invoices/check', input));
    } else {
      const result = await post('/invoices', { ...input, recheck: action === 'recheck' });
      show(null);
      await refresh();
      select(result.id);
    }
  });
  const edit = (key) => (value) => { clear(); show(null); select(''); set({ ...input, [key]: value }); };
  const field = (key, label, opt = {}) => html`<${Field} label=${label} value=${input[key]} set=${edit(key)} disabled=${busy} ...${opt} />`;
  return html`<${Head} title="Invoice reconciliation" /><div class="page finance">
    <p class="soft">Match a provider statement with the recorded charges in its billing period. Comparisons stay local and never post adjustments.</p>
    <${Pending} of=${query}>${() => {
      const d = query.data;
      const repeated = d.history.some((h) => h.name === input.name.trim() && h.from === input.from && h.to === input.to && h.currency === input.currency.toUpperCase() && h.account === input.account);
      return html`<div class="fin-stack">
        ${can && html`<section class="fin-panel statement"><div class="panel-title"><h2>Statement details</h2><span class="local-mark"><${Icon} name="lock" size=${14}/>Processed locally</span></div>
          <div class="fin-tools">${field('account', 'Billing source', { options: [['fixed', 'All fixed costs'], ...d.accounts.map((a) => [a.uid, a.name])] })}
          ${field('name', 'Invoice reference')}${field('from', 'First day', { type: 'date' })}${field('to', 'Last day', { type: 'date' })}
          ${field('currency', 'Currency')}${field('total', 'Statement total')}</div>
          <h2>Invoice lines</h2><div class="fin-tools statement-files"><${ImportText} label="CSV or JSON lines" accept=".csv,.json" set=${edit('text')} />
            <label class="fin-field">Extract text from PDF<input type="file" accept=".pdf" disabled=${busy}
              onChange=${(e) => e.target.files?.length && run('pdf', e.target.files[0])} /></label></div>
          ${extracted && html`<p class="soft">Check every extracted line against the original. Copy the charges into the CSV below. Scans and some font encodings are unsupported.</p>
            <${Field} label="PDF draft" type="textarea" rows="7" value=${extracted} set=${draft} />
            <button type="button" class="button edge" onClick=${() => edit('text')(extracted.startsWith(header) ? extracted : header + '\n' + extracted)}>Use draft as CSV</button>`}
          ${field('text', 'Invoice lines', { type: 'textarea', rows: '5' })}
          <p class="soft">Use YYYY-MM-DD and the item name in CostWire. Enter refunds, credits and discounts as negatives. Include tax as a separate row. All amounts must use the statement currency.</p>
          <div class="fin-row"><button type="button" class="button main" disabled=${busy} onClick=${() => run('check')}>Check invoice</button>
          ${preview && html`<button type="button" disabled=${busy} class="button edge" onClick=${() => run(repeated ? 'recheck' : 'save')}>${repeated ? 'Keep new check' : 'Save comparison'}</button>`}
          ${error && html`<span role="alert" class="bad">${error.message}</span>`}</div>
        </section>`}
        ${(preview || (id && d.result && !query.old)) && html`<${Findings} key=${id || 'draft'} data=${preview ?? d.result} />`}
        ${d.history.length ? html`<${Grid} title="Reconciliation history · by billing end month" cols=${['Invoice', 'Month', 'Checked', 'Verified', 'Unverified', 'Exceptions', 'Status']}
          rows=${d.history.map((h) => [html`<button type="button" class="text-button" onClick=${() => { select(h.id); show(null); }}>${h.name}</button>`,
            h.to.slice(0, 7), h.day, h.verified == null ? '—' : cash(h.verified, h.currency), h.unverified == null ? '—' : cash(h.unverified, h.currency), h.exceptions, h.status])} />` :
          html`<p class="fin-callout">No saved comparisons. A verified match requires complete coverage, matching lines and an independent invoice total.</p>`}
      </div>`;
    }}</${Pending}></div>`;
}
