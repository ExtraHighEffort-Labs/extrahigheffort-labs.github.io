// What a page is asked: which days, and which part of the spend. It is all in the address, so a
// view can be kept as a bookmark.
import { useApp } from '../lib/app.js';
import { addMonths, monthEnd, monthName, monthStart, range } from '../lib/format.js';
import { useData } from '../lib/hooks.js';
import { html, useMemo, useState } from '../lib/html.js';
import { ask, useRoute } from '../lib/router.js';
import { fit } from './find.js';
import { Badge, Icon, Mark } from './icon.js';
import { Item, Menu } from './overlay.js';

const PERIOD = ['period', 'month', 'from', 'to'];
export const FILTERS = ['project', 'provider', 'account', 'source', 'expense', 'environment', 'class', 'kind', 'unit'];
const pick = (query, keys) => Object.fromEntries(keys.filter((k) => query[k] !== undefined).map((k) => [k, query[k]]));
export const periodOf = (query) => pick(query, PERIOD);
export const questionOf = (query) => pick(query, [...PERIOD, ...FILTERS, 'method', 'expenses', 'currency']);
const NOTHING = { period: null, month: null, from: null, to: null, offset: null, line: null };
const list = (value) => (value === undefined || value === null ? [] : [].concat(value));

/** What a period is compared with: the one before it, a month, or any days. It is `against` in the address, and null here while the days are not known. */
export function AgainstPicker({ against, period }) {
  const { query } = useRoute();
  const { today } = useApp();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const months = Array.from({ length: 24 }, (_, i) => addMonths(monthStart(today), -i)).filter((m) => m !== monthStart(period.from));
  const shown = against ?? period.before ?? period;
  // What was typed for an earlier choice has nothing to do with the next one.
  const choose = (close, against) => { setFrom(''); setTo(''); close(); ask({ against }); };
  return html`<${Menu} class="button edge" align="end" button=${html`<span>${!query.against ? 'The time before' : against ? range(against.from, against.to, { today }) : 'Other days'}</span><${Icon} name="down" size=${12} />`}>${(close) => html`
    <${Item} close=${close} onClick=${() => choose(close, null)} end=${!query.against && html`<${Icon} name="check" size=${14} />`}>The time before</${Item}>
    <hr /><div class="period-own">
      <label class="field"><span class="label">Compare with a month</span><span class="select"><select class="input" value=${/^\d{4}-\d\d$/.test(query.against ?? '') ? query.against : ''} onChange=${(e) => choose(close, e.target.value)}><option value="" disabled>Choose…</option>${months.map((m) => html`<option key=${m} value=${m.slice(0, 7)}>${monthName(m)}</option>`)}</select><${Icon} name="down" size=${14} /></span></label>
      <form onSubmit=${(e) => { e.preventDefault(); choose(close, `${from || shown.from}..${to || shown.to}`); }}>
        <label class="field"><span class="label">From</span><input class="input" type="date" max=${to || undefined} value=${from || shown.from} onInput=${(e) => setFrom(e.target.value)} /></label>
        <label class="field"><span class="label">To</span><input class="input" type="date" min=${from || undefined} value=${to || shown.to} onInput=${(e) => setTo(e.target.value)} /></label>
        <button class="button edge">Compare</button></form>
    </div>`}</${Menu}>`;
}

/** Which days. Arrows go month by month when it is a whole month. */
export function PeriodPicker({ period, only }) {
  const { query } = useRoute();
  const { choices, today } = useApp();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const whole = period && period.from === monthStart(period.from) && period.to === monthEnd(period.from);
  const choose = (value) => ask({ ...NOTHING, ...value });
  const step = (by) => { const day = addMonths(period.from, by); choose(day === monthStart(today) ? {} : { month: day.slice(0, 7) }); };
  const chosen = query.month ?? query.from ?? query.period ?? 'month';
  const name = !period ? '…' : query.month || query.from || query.to ? range(period.from, period.to, { today }) : period.name;
  const months = Array.from({ length: 24 }, (_, i) => addMonths(monthStart(today), -i));
  return html`<div class="period">
    ${whole && html`<button type="button" class="icon-button small" aria-label="The month before" data-tip="The month before" onClick=${() => step(-1)}><${Icon} name="left" size=${15} /></button>`}
    <${Menu} class="button edge" align="end" button=${html`<span class="if-room"><${Icon} name="calendar" size=${14} /></span><span>${name}</span><${Icon} name="down" size=${12} />`}>${(close) => html`
      ${choices.periods.filter((p) => !only || only.includes(p.id)).map((p) => html`<${Item} key=${p.id} close=${close} onClick=${() => choose(p.id === 'month' ? {} : { period: p.id })} end=${chosen === p.id && html`<${Icon} name="check" size=${14} />`}>${p.name}</${Item}>`)}
      <hr /><div class="period-own">
        <label class="field"><span class="label">A month</span><span class="select"><select class="input" value=${query.month ?? ''} onChange=${(e) => { close(); choose({ month: e.target.value }); }}><option value="" disabled>Choose…</option>${months.map((m) => html`<option key=${m} value=${m.slice(0, 7)}>${monthName(m)}</option>`)}</select><${Icon} name="down" size=${14} /></span></label>
        <form onSubmit=${(e) => { e.preventDefault(); close(); choose({ from: from || period.from, to: to || today }); }}>
          <label class="field"><span class="label">From</span><input class="input" type="date" max=${to || undefined} value=${from || period?.from} onInput=${(e) => setFrom(e.target.value)} /></label>
          <label class="field"><span class="label">To</span><input class="input" type="date" min=${from || undefined} value=${to || (period && (period.to > today ? today : period.to))} onInput=${(e) => setTo(e.target.value)} /></label>
          <button class="button edge">Show</button></form>
      </div>`}</${Menu}>
    ${whole && html`<button type="button" class="icon-button small" aria-label="The month after" data-tip="The month after" disabled=${period.to >= today} onClick=${() => step(1)}><${Icon} name="right" size=${15} /></button>`}
  </div>`;
}

/** Everything a filter can be set to, with names and pictures. */
function useChoices(query) {
  const { choices } = useApp();
  const { data: projects } = useData('/projects');
  const { data: accounts } = useData('/accounts', { archived: 1 });
  const { data: mapping } = useData(query.source ? '/mapping' : null);
  const { data: expenses } = useData(query.expense ? '/expenses' : null);
  const lines = query.view === 'lines';
  return useMemo(() => {
    const providers = new Map((accounts ?? []).map((a) => [a.provider, a.providerName]));
    return {
      project: ['Project', [...(projects?.projects ?? []).map((p) => ({ id: p.key, name: p.name, icon: html`<${Badge} project=${p} />`, old: p.status !== 'active' })), { id: 'none', name: 'Unassigned', icon: html`<${Badge} />` }]],
      provider: ['Service', [...providers].map(([id, name]) => ({ id, name, icon: html`<${Mark} provider=${id} />` })).sort((a, b) => a.name.localeCompare(b.name))],
      account: ['Account', (accounts ?? []).map((a) => ({ id: a.uid, name: a.name, icon: html`<${Mark} provider=${a.provider} />`, old: a.status === 'archived' })).concat(list(query.account).includes('fixed') ? [{ id: 'fixed', name: 'Fixed costs', icon: html`<${Mark} provider="fixed" />` }] : [])],
      environment: ['Environment', [...choices.environments, { id: 'none', name: 'Not set' }].map((x) => ({ id: x.id, name: x.name }))],
      class: ['How sure', choices.classes.map((x) => ({ id: x.id, name: x.name }))],
      // Lines for information are in no total. They are only ever listed.
      kind: ['Kind', choices.kinds.filter((x) => x.id !== 'memo' || lines || list(query.kind).includes('memo')).map((x) => ({ id: x.id, name: x.name }))],
      source: ['Source', (mapping?.sources ?? []).map((s) => ({ id: String(s.id), name: s.name, icon: html`<${Mark} provider=${s.provider} />` }))],
      expense: ['Fixed cost', (expenses?.expenses ?? []).map((e) => ({ id: e.uid, name: e.name }))],
      unit: ['Counted in', []],
    };
  }, [projects, accounts, mapping, expenses, choices, lines, query.kind, query.account]);
}

/** Pick parts of the spend; what is picked stands next to it and can be taken off again. */
export function Filters({ only = ['project', 'provider', 'account', 'environment', 'class', 'kind'] }) {
  const { query } = useRoute();
  const all = useChoices(query);
  const [typed, setTyped] = useState('');
  const change = (key, id, on) => {
    const now = list(query[key]).filter((x) => x !== id);
    ask({ [key]: on ? [...now, id] : now, offset: null, line: null });
  };
  const active = FILTERS.flatMap((key) => list(query[key]).map((id) => ({ key, id, name: all[key][1].find((x) => x.id === id)?.name ?? (key === 'unit' ? id : '…') })));
  return html`<div class="filters">
    <${Menu} class="button edge small" button=${html`<${Icon} name="filter" size=${13} /><span>Filter</span>`}>${() => html`
      <div class="pop-search"><input class="input" type="search" placeholder="Search" aria-label="Search filters" autofocus value=${typed} onInput=${(e) => setTyped(e.target.value)} /></div>
      ${only.map((key) => {
        const [title, options] = all[key];
        const shown = options.filter((x) => (typed.trim() ? fit(x.name, typed) !== null : !x.old || list(query[key]).includes(x.id)));
        return shown.length > 0 && html`<fieldset key=${key}><legend class="pop-title">${title}</legend>${shown.map((x) => html`<label key=${x.id} class="item"><input type="checkbox" checked=${list(query[key]).includes(x.id)} onChange=${(e) => change(key, x.id, e.target.checked)} />${x.icon}<span class="cut">${x.name}</span></label>`)}</fieldset>`;
      })}`}</${Menu}>
    ${active.map((f) => html`<span key=${f.key + f.id} class="chip"><span class="quiet">${all[f.key][0]}</span><span class="cut">${f.name}</span><button type="button" aria-label=${`Without the filter ${f.name}`} onClick=${() => change(f.key, f.id, false)}><${Icon} name="close" size=${12} /></button></span>`)}
    ${active.length > 1 && html`<button type="button" class="text-quiet" onClick=${() => ask({ ...Object.fromEntries(FILTERS.map((k) => [k, null])), offset: null, line: null })}>Clear all</button>`}
  </div>`;
}
