// All spend, cut any way: a chart, a table that can be opened level by level, and in the end the
// single lines of the bill.
import { BarChart } from '../charts/bars.js';
import { MonthChart } from '../charts/month.js';
import { fileAddress } from '../lib/api.js';
import { useApp } from '../lib/app.js';
import { partsOf } from '../lib/colors.js';
import { addMonths, alsoCameTo, cameTo, isMoney, isSome, isUnknown, isZero, listed, longDay, mainUnit, money, monthEnd, monthName, monthStart, range, rough, shortDay } from '../lib/format.js';
import { useData } from '../lib/hooks.js';
import { cx, html } from '../lib/html.js';
import { ask, go, href, useRoute } from '../lib/router.js';
import { isGone, notRead } from '../ui/account.js';
import { Badge, Icon, Mark } from '../ui/icon.js';
import { Facts, Pending, rowTo, Segments, Tabs } from '../ui/parts.js';
import { Filters, PeriodPicker, questionOf } from '../ui/question.js';
import { CUTS, Rows, STACKED } from '../ui/rows.js';
import { Head } from '../ui/shell.js';
import { Compared, Gaps, Nothing, NothingYet, Others, Sureness, Total, Unconverted } from '../ui/spend.js';
import { Line } from './line.js';

export function Spend() {
  const { state } = useApp();
  const { query } = useRoute();
  const question = questionOf(query);
  const lines = query.view === 'lines';
  const cut = CUTS.some(([id]) => id === query.group) || ['category', 'expense'].includes(query.group) ? query.group : 'project';
  const spend = useData(lines ? null : '/spend', { ...question, group: cut, interval: query.interval, stack: STACKED.has(cut) ? 1 : null });
  const records = useData(lines ? '/records' : null, { ...question, item: query.item, offset: query.offset });
  const data = lines ? records.data : spend.data;
  const tab = (id) => href('/spend', { ...question, group: id === 'project' ? null : id });
  const extra = { category: ['category', 'Fixed costs by category'], expense: ['expense', 'Fixed costs'] }[cut];
  const tabs = [...CUTS, ...(extra ? [extra] : [])].map(([id, name]) => [id, name, tab(id)]).concat([['lines', 'Lines', href('/spend', { ...question, view: 'lines' })]]);
  const csv = lines && !['source', 'expense', 'kind', 'unit', 'item'].some((k) => query[k]) && fileAddress('/reports/records/file', { ...question, format: 'csv' });
  return html`<${Head} title="Spend" tabs=${html`<${Tabs} label="Split by" now=${lines ? 'lines' : cut} tabs=${tabs} />`}>
      ${csv && html`<a class="icon-button" href=${csv} download aria-label="Save as CSV" data-tip="Save as CSV"><${Icon} name="download" /></a>`}
      ${!state.empty && !lines && html`<a class="button edge" href=${href('/spend/changes', question)}>What changed</a>`}
      <${PeriodPicker} period=${data?.period} /></${Head}>
    <div class="page">
      ${!state.empty && html`<${Filters} />`}
      ${lines ? html`<${Pending} of=${records}>${() => html`<${Lines} r=${records.data} old=${records.old} question=${question} />`}</${Pending}>`
        : html`<${Pending} of=${spend}>${() => html`<${Cut} s=${spend.data} old=${spend.old} question=${question} />`}</${Pending}>`}
    </div>`;
}

function Cut({ s, old, question }) {
  const { today } = useApp();
  const main = mainUnit(s.units, s.series.unit);
  if (!main) return html`<${NotFound} question=${question} of=${s} currency=${s.main} />`;
  const { unit } = main;
  const credited = !isZero(main.total.credits);
  return html`<section class="now" aria-label="Together">
      <div class="now-main"><${Total} of=${main} /><p class="now-words">${s.period.through < s.period.from ? `${range(s.period.from, s.period.to, { today })}, which has not begun` : credited ? 'after credits' : range(s.period.from, s.period.through, { today })} <${Compared} compare=${main.compare} unit=${unit} question=${question} /></p></div>
      <${Facts} list=${[
        main.forecast && s.period.daysLeft > 0 && [`Expected by ${shortDay(s.period.to)}`, rough(main.forecast.net, unit)],
        credited && ['Before credits', money(main.total.gross, unit)], credited && ['Credits', money(main.total.credits, unit)],
      ]} />
      <div class="now-foot"><${Sureness} figures=${main.total} unit=${unit} question=${question} coverage=${s.coverage} /><${Others} units=${s.units} main=${main} words="Also:" /></div>
      <${Unconverted} rows=${s.unconverted} ahead=${s.unconvertedAhead} currency=${s.main} />
    </section>
    <${Chart} s=${s} old=${old} question=${question} unit=${unit} />
    ${s.rows.length ? html`<${Rows} key=${s.group} group=${s.group} rows=${s.rows} period=${s.period} unit=${unit} old=${old} question=${question} />` : html`<${NotFound} question=${question} of=${s} currency=${s.main} />`}`;
}

/** Nothing fits the question. Why that is depends on what is missing, and on whether an account is still read at all. */
function NotFound({ question, of: s, currency }) {
  const { data: accounts } = useData(question.account ? '/accounts' : null, { archived: 1 });
  if (useApp().state.empty) return html`<${NothingYet} />`;
  const gone = (accounts ?? []).filter((a) => [].concat(question.account ?? []).includes(a.uid) && isGone(a, s.period));
  return html`<${Nothing} title=${gone.length ? 'Nothing is recorded here' : 'Nothing was spent here'} unread="Nothing is recorded here" coverage=${s.coverage} unconverted=${s.unconverted} currency=${currency} units=${s.units} actions=${Object.keys(question).length > 0 && html`<a class="button edge" href=${href('/spend')}>Show this month, without filters</a>`}>
    ${gone.length ? notRead(gone) : 'No charge in this period fits what you asked for.'}</${Nothing}>`;
}

const INTERVALS = [['day', 'Day'], ['week', 'Week'], ['month', 'Month']];

function Chart({ s, old, question, unit }) {
  const { query } = useRoute();
  const { today } = useApp();
  const { from, to } = s.period;
  const whole = from === monthStart(from) && to === monthEnd(from);
  const days = s.series.points.length;
  const soFar = whole && query.chart === 'so-far';
  const { period: _, month: __, from: ___, to: ____, ...rest } = question;
  const before = useData(soFar ? '/spend' : null, { ...rest, month: addMonths(from, -1).slice(0, 7), group: 'class', unit });
  if (days < 2 && !whole) return null;
  const options = [...INTERVALS.filter(([id]) => id !== 'month' || !whole), ...(whole ? [['so-far', 'So far']] : [])];
  const controls = html`<${Segments} label="One bar for each" value=${soFar ? 'so-far' : s.interval} options=${options} onChange=${(id) => ask(id === 'so-far' ? { chart: id, interval: null } : { chart: null, interval: id })} />`;
  if (soFar) return html`<${MonthChart} title="Month so far" series=${s.series} today=${s.period.current ? today : to} old=${old} controls=${controls} before=${before.data?.series.unit === unit ? before.data.series : null} beforeName=${monthName(addMonths(from, -1), { year: false })} />`;
  return html`<${BarChart} title=${{ day: 'Per day', week: 'Per week', month: 'Per month' }[s.interval]} series=${s.series} interval=${s.interval} today=${today} old=${old} controls=${controls} height=${200} parts=${partsOf(s.group, s.series, s.rows)}
    onPick=${s.interval === 'day' && from === to ? undefined : (p) => go(href('/spend', { ...rest, from: p.day, to: p.to > today ? today : p.to, group: s.group === 'project' ? null : s.group }))} pickText="Click to look closer" />`;
}

// ---------- The single lines ----------

function Lines({ r, old, question }) {
  const { query } = useRoute();
  const { choices, state } = useApp();
  const classes = Object.fromEntries(choices.classes.map((c) => [c.id, c.name]));
  const kinds = Object.fromEntries(choices.kinds.map((c) => [c.id, c.name]));
  const currency = !question.currency || question.currency === 'none' ? state.settings.view.currency : question.currency;
  if (!r.count) return html`<${NotFound} question=${question} of=${r} currency=${currency} />`;
  const last = Math.min(r.count, r.offset + r.limit);
  const sums = [...r.units.filter((u) => isMoney(u.unit)), ...r.units.filter((u) => !isMoney(u.unit))].filter(isSome);
  return html`<div class="row wrap"><p class="soft"><span class="num">${r.count.toLocaleString('en-US')}</span> ${r.count === 1 ? 'line' : 'lines'}${sums.length > 0 && html`, together <strong class="num">${listed(sums.map((u) => (isUnknown(u) ? alsoCameTo(u) : cameTo(u))))}</strong>${sums.some((u) => !isZero(u.total.credits)) && ' after credits'}`}${r.records.every((x) => x.kind === 'memo') && ', for information only and in no total'}</p>
      <${Gaps} coverage=${r.coverage} />
      ${query.item && html`<span class="chip"><span class="quiet">What</span><span class="cut">${query.item}</span><button type="button" aria-label="Without this filter" onClick=${() => ask({ item: null, offset: null })}><${Icon} name="close" size=${12} /></button></span>`}
      <${Pager} r=${r} last=${last} /></div>
    <${Unconverted} rows=${r.unconverted} currency=${currency} />
    <div class=${cx('table-box', old && 'old')}><table class="table dense"><thead><tr><th scope="col" class="hide-3">Day</th><th scope="col" class="name">What</th><th scope="col" class="hide-2">From</th><th scope="col" class="hide-1">Project</th><th scope="col" class="hide-0">How sure</th><th scope="col" class="n">Amount</th></tr></thead>
      <tbody>${r.records.map((x, i) => {
        const to = x.id === null ? (x.expense ? href(`/costs/${x.expense.key}`) : href('/costs')) : href('/spend', { ...query, line: x.id });
        return html`<tr key=${`${x.id}${x.project.key}${i}`} ...${x.id === null ? rowTo(to) : { 'data-go': true, onClick: (e) => { if (!e.target.closest('a')) ask({ line: x.id }); } }}>
          <td class="nowrap soft hide-3">${longDay(x.day)}</td>
          <td class="name"><span class="row"><${Mark} provider=${x.account.provider ?? 'fixed'} /><span class="cut"><a href=${to}>${x.item}</a>${x.kind !== 'usage' && x.kind !== 'fixed' && html` <span class="quiet">${kinds[x.kind]}</span>`}</span></span><span class="under-name quiet only-3">${longDay(x.day)}</span></td>
          <td class="hide-2 soft"><span class="cut from">${x.kind === 'fixed' ? 'Fixed cost' : x.source.name === x.account.name || x.source.kind === 'none' ? x.account.name : `${x.source.name}, ${x.account.name}`}</span></td>
          <td class="hide-1"><span class="row">${html`<${Badge} project=${x.project} class="small" />`}<span class="cut">${x.project.name}</span></span></td>
          <td class="hide-0 soft">${classes[x.class]}</td>
          <td class="n strong">${money(x.net, x.unit)}${!isZero(x.credit) && html`<span class="sub">${money(x.amount, x.unit)} before credits</span>`}${x.original && html`<span class="sub">${money(x.original.amount, x.original.unit)}</span>`}</td></tr>`;
      })}</tbody></table></div>
    ${r.count > r.limit && html`<div class="row"><${Pager} r=${r} last=${last} /></div>`}
    ${query.line && html`<${Line} key=${query.line} id=${query.line} question=${question} onClose=${() => ask({ line: null })} />`}`;
}

function Pager({ r, last }) {
  if (r.count <= r.limit) return null;
  return html`<div class="pager push"><span class="quiet num">${(r.offset + 1).toLocaleString('en-US')} to ${last.toLocaleString('en-US')}</span>
    <button type="button" class="icon-button small" aria-label="Newer lines" disabled=${r.offset === 0} onClick=${() => ask({ offset: r.offset - r.limit || null, line: null })}><${Icon} name="left" size=${15} /></button>
    <button type="button" class="icon-button small" aria-label="Older lines" disabled=${last >= r.count} onClick=${() => ask({ offset: r.offset + r.limit, line: null })}><${Icon} name="right" size=${15} /></button></div>`;
}
