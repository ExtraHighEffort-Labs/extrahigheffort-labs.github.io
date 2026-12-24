// The table under every split of the spend. A row always leads one level down: from a project to
// its services, from a service to its accounts, and in the end to the single lines.
import { Spark } from '../charts/bars.js';
import { alsoCameTo, cameTo, isSome, isUnknown, plain, rough, share } from '../lib/format.js';
import { cx, html } from '../lib/html.js';
import { href } from '../lib/router.js';
import { Badge, Mark } from './icon.js';
import { Change, rowTo, useSort } from './parts.js';
import { periodOf } from './question.js';

export const CUTS = [
  ['project', 'Projects', 'Project'], ['provider', 'Services', 'Service'], ['account', 'Accounts', 'Account'], ['source', 'Keys and workspaces', 'Key or workspace'], ['item', 'Models and items', 'What'],
  ['environment', 'Environments', 'Environment'], ['kind', 'Kinds', 'Kind'], ['class', 'How sure', 'How sure'],
];
export const STACKED = new Set(['project', 'provider', 'account', 'environment', 'class', 'kind', 'category']);
/** What is one level below: the same charges, split further. */
const BELOW = { project: 'provider', provider: 'account', account: 'source', source: 'item', environment: 'project', kind: 'provider', class: 'provider', category: 'expense' };

/** The picture and the small print of a row. */
export function face(group, row) {
  switch (group) {
    case 'project': return [html`<${Badge} project=${row} />`, row.archived ? 'Archived' : null];
    case 'provider': return [html`<${Mark} provider=${row.key} />`, null];
    case 'account': return [html`<${Mark} provider=${row.provider ?? 'fixed'} />`, row.providerName && row.providerName !== row.name ? row.providerName : null];
    case 'source': return [html`<${Mark} provider=${row.provider ?? 'fixed'} />`, row.accountName ?? null];
    case 'item': return [html`<${Mark} provider=${row.provider ?? 'fixed'} />`, row.providerName];
    default: return [null, null];
  }
}

/** Where a row leads: the same charges, one level down. */
function under(group, row, question) {
  if (group === 'project' && row.key !== 'none') return href(`/projects/${row.key}`, periodOf(question));
  if (group === 'expense') return href(row.key === 'none' ? '/costs' : `/costs/${row.key}`);
  if (group === 'item') return href('/spend', { ...question, view: 'lines', item: row.name, provider: row.provider ?? undefined, kind: row.provider ? undefined : 'fixed' });
  if (['provider', 'account', 'source'].includes(group) && row.key === 'fixed') return href('/spend', { ...question, kind: 'fixed', group: 'expense' });
  const below = BELOW[group];
  return href('/spend', { ...question, [group === 'category' ? 'kind' : group]: group === 'category' ? 'fixed' : row.key, group: below });
}

/**
 * The rows of a split: what each costs, its part of all, how it moved, and where it leads.
 * @param {{ group: string, rows: object[], period: object, unit: string, question: object, old?: boolean }} props
 */
export function Rows({ group, rows: given, period, unit, question, old }) {
  const of = (row) => row.units.find((u) => u.unit === unit);
  const total = given.reduce((sum, r) => sum + Math.max(0, plain(of(r)?.total.net)), 0);
  const forecast = period.current && period.daysLeft > 0 && group !== 'item';
  const compared = given.some((r) => r.units.some((u) => u.compare));
  const [rows, Th] = useSort(given, {
    name: (r) => r.name, net: (r) => (of(r) && !isUnknown(of(r)) ? plain(of(r).total.net) : null), expected: (r) => (of(r)?.forecast ? plain(of(r).forecast.net) : null),
    change: (r) => { const c = of(r)?.compare; return c && plain(c.before) ? plain(c.now) / plain(c.before) : null; },
  }, { key: 'net', down: true });
  const spark = group !== 'item' && given.some((r) => of(r)?.spark);
  const single = CUTS.find(([id]) => id === group)?.[2] ?? { category: 'Category', expense: 'Cost' }[group];
  return html`<div class=${cx('table-box', old && 'old')}><table class="table"><thead><tr>
      <${Th} id="name" class="name">${single}</${Th}>${spark && html`<th scope="col" class="hide-2"><span class="hear">Trend</span></th>`}
      ${compared && html`<${Th} id="change" class="n hide-3">Change</${Th}>`}<th scope="col" class="hide-2">Part</th><${Th} id="net" class="n">Spent</${Th}>${forecast && html`<${Th} id="expected" class="n hide-3">Expected</${Th}>`}</tr></thead>
    <tbody>${rows.map((r) => {
      const [icon, small] = face(group, r);
      const u = of(r);
      const others = r.units.filter((x) => x !== u && isSome(x));
      const lead = u ?? (others.length ? null : r.units[0]);
      const to = under(group, r, question);
      return html`<tr key=${r.key} ...${rowTo(to)}>
        <td class="name"><span class="row">${icon}<span class="cut"><a href=${to}>${r.name}</a>${small && html` <span class="quiet">${small}</span>`}</span></span></td>
        ${spark && html`<td class="hide-2">${u?.spark && plain(u.total.net) > 0 && html`<${Spark} grows values=${u.spark} width=${84} />`}</td>`}
        ${compared && html`<td class="n hide-3">${u ? html`<${Change} compare=${u.compare} />` : ''}</td>`}
        <td class="hide-2 nowrap">${u && plain(u.total.net) > 0 && html`<span class="portion"><i style=${{ width: `${(plain(u.total.net) / total) * 100}%` }}></i></span><span class="num quiet">${share(plain(u.total.net), total)}</span>`}</td>
        <td class=${cx('n', isUnknown(lead) ? 'quiet' : 'strong')}>${lead && cameTo(lead)}${others.map((x) => html`<span key=${x.unit} class=${u ? 'sub' : ''}>${alsoCameTo(x)}</span>`)}</td>
        ${forecast && html`<td class="n hide-3 soft">${u?.forecast ? rough(u.forecast.net, unit) : r.units[0]?.forecast && !u ? rough(r.units[0].forecast.net, r.units[0].unit) : ''}</td>`}</tr>`;
    })}</tbody></table></div>`;
}
