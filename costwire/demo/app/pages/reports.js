// Reports: the same numbers laid out to be printed, kept, or opened in a spreadsheet.
import { fileAddress } from '../lib/api.js';
import { useApp } from '../lib/app.js';
import { count, isZero, longDay, moment, money } from '../lib/format.js';
import { useData } from '../lib/hooks.js';
import { cx, html } from '../lib/html.js';
import { ask, href, useRoute } from '../lib/router.js';
import { Check, Select } from '../ui/form.js';
import { Icon, Logo } from '../ui/icon.js';
import { Item, Menu } from '../ui/overlay.js';
import { Empty, Pending, Segments, Tabs, Tone } from '../ui/parts.js';
import { Filters, PeriodPicker, periodOf } from '../ui/question.js';
import { Head } from '../ui/shell.js';
import { NothingYet } from '../ui/spend.js';

const FILTER = ['project', 'provider', 'account', 'environment', 'class'];
const VIEW = ['basis', 'estimates', 'incomplete', 'expenses', 'currency'];
const only = (query, keys) => Object.fromEntries(keys.filter((k) => query[k] !== undefined).map((k) => [k, query[k]]));
/** What some reports have no use for is not offered there. When it was asked for before, the report says that it was not used. */
const OFFERED = { budgets: ['project', 'provider', 'account'], unassigned: ['provider', 'account', 'environment', 'class'], revenue: ['project', 'environment', 'class'] };
const SHORT = { credits: 'Credits', revenue: 'Revenue' };
/** What is shown at once. Nobody reads more on a screen, and a file has all of it. */
const ROWS = 200;

export function Reports({ kind = 'summary' }) {
  const { query } = useRoute();
  const { choices, state } = useApp();
  const question = { ...periodOf(query), ...only(query, [...FILTER, ...VIEW]) };
  const page = useData(`/reports/${kind}`, { ...question, rows: ROWS });
  const doc = page.data;
  const kinds = choices.reports.filter((r) => r.id !== 'revenue' || state.showRevenue || kind === 'revenue');
  return html`<${Head} title="Reports" windowTitle=${doc?.title} tabs=${html`<${Tabs} label="Reports" now=${kind} tabs=${kinds.map((r) => [r.id, SHORT[r.id] ?? r.name, href(r.id === 'summary' ? '/reports' : `/reports/${r.id}`, question)])} />`}>
      <a class="button edge" href=${href('/brief')}><${Icon} name="chart" size=${15}/>Financial review</a>
      ${doc && html`<${Save} doc=${doc} kind=${kind} question=${question} />`}<${PeriodPicker} period=${doc?.period} /></${Head}>
    <div class="page">
      <div class="row wrap report-tools"><${Filters} only=${OFFERED[kind] ?? FILTER} />${kind !== 'budgets' && html`<${Options} kind=${kind} />`}</div>
      <${Pending} of=${page}>${() => html`<${Sheet} doc=${doc} old=${page.old} question=${question} />`}</${Pending}>
    </div>`;
}

/** Files, and the printer. A PDF is one of the printers of every browser. */
function Save({ doc, kind, question }) {
  const file = (more) => fileAddress(`/reports/${kind}/file`, { ...question, ...more });
  const full = doc.tables.filter((t) => t.count);
  return html`<${Menu} class="button edge" align="end" button=${html`<${Icon} name="download" size=${14} /><span>Save<span class="if-room"> or print</span></span><${Icon} name="down" size=${12} />`}>${(close) => html`
      <${Item} icon="print" close=${close} onClick=${() => requestAnimationFrame(() => print())}>Print, or save as PDF</${Item}>
      <div class="pop-title">For a spreadsheet, as CSV</div>
      ${full.map((t) => html`<a key=${t.id} class="item" href=${file({ format: 'csv', table: t.id })} download onClick=${close}><span class="cut">${t.name}</span><span class="end">${count(t.count, 'row')}</span></a>`)}
      <div class="pop-title">For a program, as JSON</div>
      <a class="item" href=${file({ format: 'json' })} download onClick=${close}><span class="cut">The whole report</span></a>`}</${Menu}>`;
}

const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'JPY', 'CNY', 'INR'];

/** How amounts are counted in this report. What differs from the usual stands next to the filters. */
function Options({ kind }) {
  const { query } = useRoute();
  const { state } = useApp();
  const usual = state.settings.view;
  const v = { basis: query.basis ?? 'net', expenses: query.expenses ?? usual.expenses, currency: query.currency ?? '', estimates: query.estimates !== '0', incomplete: query.incomplete !== '0' };
  const set = (key, value, normal) => ask({ [key]: value === normal ? null : value });
  const form = { values: v, set: (name, on) => ask({ [name]: on ? null : '0' }) };
  const other = [
    ['basis', v.basis === 'gross' && 'Before credits'], ['expenses', v.expenses !== usual.expenses && (v.expenses === 'spread' ? 'Fixed costs evened out' : 'Fixed costs when charged')],
    ['currency', query.currency && (query.currency === 'none' ? 'Every currency by itself' : `In ${query.currency}`)], ['estimates', !v.estimates && 'Without estimates'], ['incomplete', !v.incomplete && 'Without incomplete amounts'],
  ].filter(([, name]) => name);
  return html`<div class="filters"><${Menu} class="button edge small" button=${html`<${Icon} name="sliders" size=${13} /><span>Options</span>`}>${() => html`<div class="options">
      ${kind !== 'credits' && kind !== 'revenue' && kind !== 'expenses' && html`<div class="option"><span class="label">Amounts</span><${Segments} label="Amounts" value=${v.basis} options=${[['net', 'After credits'], ['gross', 'Before credits']]} onChange=${(x) => set('basis', x, 'net')} /></div>`}
      ${kind !== 'expenses' && html`<div class="option"><span class="label">Fixed costs count</span><${Segments} label="Fixed costs count" value=${v.expenses} options=${[['charged', 'When charged'], ['spread', 'Evened out']]} onChange=${(x) => set('expenses', x, usual.expenses)} /></div>`}
      <label class="option"><span class="label">Currency</span><${Select} value=${v.currency} onChange=${(x) => set('currency', x, '')} options=${[['', usual.currency ? `${usual.currency}, as in Settings` : 'Every currency by itself'], ...(usual.currency ? [['none', 'Every currency by itself']] : []), ...CURRENCIES.filter((c) => c !== usual.currency).map((c) => [c, `Everything in ${c}`])]} /></label>
      <${Check} form=${form} name="estimates" label="Count estimated amounts" /><${Check} form=${form} name="incomplete" label="Count amounts that are only a minimum" />
    </div>`}</${Menu}>
    ${other.map(([key, name]) => html`<span key=${key} class="chip"><span class="cut">${name}</span><button type="button" aria-label=${key === 'currency' ? `Clear currency filter · ${name}` : `Undo: ${name}`} onClick=${() => ask({ [key]: null })}><${Icon} name="close" size=${12} /></button></span>`)}</div>`;
}

// ---------- The report itself ----------

/** Zero says nothing in these columns. A dash is easier to skip than another 0.00. */
const REST = new Set(['credits', 'credit', 'refunds', 'discounts', 'passedOn', 'fees']);
/** A line has some twenty columns in a file. These are the ones to read. */
const READ = { records: ['day', 'provider', 'account', 'project', 'item', 'class', 'amount', 'credit', 'net'] };

function Sheet({ doc, old, question }) {
  const { demo, state } = useApp();
  const warnings = doc.notes.filter((n) => n.tone !== 'info');
  const more = doc.notes.filter((n) => n.tone === 'info');
  const units = [...Map.groupBy(doc.figures, (f) => f.unit)];
  const filled = doc.tables.filter((t) => t.rows.length);
  const hasGaps = doc.tables.some((t) => t.id === 'sources' && t.rows.some((row) => row.unknown));
  return html`<article class=${cx('report', old && 'old')}>
    <header><div class="paper-only letterhead"><${Logo} size=${18} /><strong>CostWire</strong><span class="push">${moment(doc.generatedAt)}</span></div>
      <h2>${doc.title}</h2><p class="soft">${doc.about}</p><p class="paper-only soft">${counted(doc)}</p>
      ${demo && html`<p class="paper-only soft">Made with the demo. Every name and amount is invented.</p>`}</header>
    ${units.map(([unit, list]) => html`<dl key=${unit} class="figures">${list.map((f) => html`<div key=${f.id}><dt>${f.name}</dt><dd>${f.value === null ? html`<span class="quiet">Unknown</span>` : value(f.value, f, f.unit)}</dd>${f.note && html`<dd class="note">${f.note}</dd>`}</div>`)}</dl>`)}
    ${warnings.length > 0 && html`<ul class="report-notes">${warnings.map((n, i) => html`<li key=${i}><${Tone} level="warning" size=${14} /><span>${n.text}</span></li>`)}</ul>`}
    ${filled.map((t) => html`<${Table} key=${t.id} t=${t} kind=${doc.report} question=${question} />`)}
    ${!filled.some((t) => t.id !== 'sources') && !doc.figures.length && (state.empty ? html`<${NothingYet} />` : hasGaps ? html`<${Empty} title="Nothing is recorded here">Something may have been spent all the same: not every day could be read.</${Empty}>`
    : html`<${Empty} title="There is nothing to report here">Nothing in this period fits what you asked for.</${Empty}>`)}
    <footer>${more.map((n, i) => html`<p key=${i}>${n.text}</p>`)}<p>${doc.code && `Report ${doc.code}. The same code on two copies means the same content. `}CostWire ${doc.version}.</p></footer>
  </article>`;
}

/** What was chosen, in words, for the paper copy: there is no menu to look at. */
function counted({ options: o, report }) {
  const only = o.filters.map((f) => `only ${f.name.toLowerCase()} ${f.values.map((x) => x.name).join(', ')}`);
  return (report === 'budgets' ? ['Every budget as it counts itself', ...only] : [
    report !== 'expenses' && (o.basis === 'net' ? 'Amounts after credits' : 'Amounts before credits'), report !== 'expenses' && (o.fixedCosts === 'spread' ? 'fixed costs evened out' : 'fixed costs on the day they were charged'),
    o.currency && `converted to ${o.currency}`, !o.estimates && 'without estimated amounts', !o.incomplete && 'without incomplete amounts', ...only,
  ]).filter(Boolean).join(', ').replace(/^./, (c) => c.toUpperCase());
}

function value(v, { type, id, unknown }, unit) {
  if (v === null && unknown) return html`<span class="quiet">unknown</span>`;
  if (v === null || v === undefined || v === '') return '';
  if (type === 'money') return REST.has(id) && isZero(v) ? html`<span class="quiet">–</span>` : money(v, unit);
  if (type === 'percent') return `${id === 'change' && v > 0 ? '+' : ''}${v.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`.replace(/^-/, '−');
  if (type === 'number') return v.toLocaleString('en-US');
  if (type === 'day') return longDay(v);
  if (type === 'time') return moment(v);
  return v;
}

const NUMBERS = new Set(['money', 'percent', 'number']);

function Table({ t, kind, question }) {
  const wanted = READ[t.id];
  const priced = t.columns.some((c) => c.type === 'money');
  // An amount is written with its currency, so a column for it would say everything twice.
  const columns = t.columns.filter((c) => (wanted ? wanted.includes(c.id) : !(priced && (c.type === 'unit' || c.id === 'originalUnit'))));
  const amount = (row, c) => (c.type === 'money' ? row[c.unit ?? 'unit'] : null);
  const cell = (row, before, c, i) => {
    const text = value(row[c.id], c, amount(row, c));
    // The name of a group is read once. A screen reader still hears it in every row.
    const same = i === 0 && c.type === 'text' && before && before[c.id] === row[c.id] && t.columns[1]?.type === 'text';
    return html`<td key=${c.id} class=${cx(NUMBERS.has(c.type) && 'n', c.type === 'day' && 'nowrap', c.type === 'text' && 'words')}>${same ? html`<span class="hear">${text}</span>` : text}</td>`;
  };
  return html`<section class="block"><h2>${t.name}</h2>${t.note && html`<p class="fine-print">${t.note}</p>`}
    <div class="table-box wide-table" tabindex="0" role="region" aria-label=${t.name}><table class="table dense paper"><thead><tr>${columns.map((c) => html`<th key=${c.id} scope="col" class=${NUMBERS.has(c.type) ? 'n' : undefined}>${c.name}</th>`)}</tr></thead>
      <tbody>${t.rows.map((row, i) => html`<tr key=${i}>${columns.map((c, n) => cell(row, t.rows[i - 1], c, n))}</tr>`)}</tbody>
      ${t.totals.length > 0 && t.rows.length > 1 && html`<tfoot>${t.totals.map((sum, i) => html`<tr key=${sum.unit}>${columns.map((c, n) => (n === 0 ? html`<th key=${c.id} scope="row">${i === 0 ? 'Total' : html`<span class="hear">Total</span>`}</th>` : html`<td key=${c.id} class="n">${sum[c.id] === undefined ? '' : value(sum[c.id], c, sum.unit)}</td>`))}</tr>`)}</tfoot>`}</table></div>
    ${t.count > t.rows.length && html`<p class="fine-print">The first ${t.rows.length.toLocaleString('en-US')} of ${t.count.toLocaleString('en-US')} rows. ${html`<a href=${fileAddress(`/reports/${kind}/file`, { ...question, format: 'csv', table: t.id })} download>The CSV file</a>`} has all of them.</p>`}</section>`;
}
