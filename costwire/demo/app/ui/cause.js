// What is behind an alert about unusual spend: where it came from, which part went up, and how
// far that can be relied on. The numbers and the sentences come from the server.
import { BarChart } from '../charts/bars.js';
import { useApp } from '../lib/app.js';
import { count, counted, money } from '../lib/format.js';
import { useData } from '../lib/hooks.js';
import { html, useState } from '../lib/html.js';
import { href } from '../lib/router.js';
import { Problem, Segments } from './parts.js';
import { face } from './rows.js';

/** The kinds of alerts CostWire can look into. */
export const hasCause = (a) => ['spike', 'step'].includes(a.kind) && a.state !== 'resolved';

export const SHORT = { project: 'Project', item: 'Model or item', source: 'Key', account: 'Account' };

export function Cause({ id }) {
  const { today, can } = useApp();
  const found = useData(`/alerts/${id}/investigation`);
  const c = found.data;
  // It can end while it is on screen, and a copy that is only looked at goes on listing it.
  if (found.error?.code === 'conflict') return html`<section><h2>What went up</h2><p class="soft">${found.error.message}</p></section>`;
  if (!c) return html`<section><h2>What went up</h2>${found.error ? html`<${Problem} error=${found.error} />` : html`<p class="waiting" aria-busy="true">Looking into it…</p>`}</section>`;
  return html`${c.changes.map((change) => html`<${Change} key=${change.unit} change=${change} labels=${c.labels} today=${today} several=${c.changes.length > 1} />`)}
    <section><h2>How sure this is</h2><ul class="bullets">${c.certainty.map((text) => html`<li key=${text}>${text}</li>`)}</ul></section>
    ${can && c.project && !c.project.budget && html`<p class="soft"><a href=${href('/budgets', { add: 1, project: c.project.key })}>Set a budget for ${c.project.name}</a> to be warned before it costs more than you want.</p>`}`;
}

/** An amount that is not known in full says so. */
const Amount = ({ value, unit, least, sign }) => (value === null ? html`<span class="quiet">unknown</span>` : html`${least && html`<span class="quiet">at least </span>`}${money(value, unit, { sign })}`);

/** How much was used, under what it cost. */
const Used = ({ used, side }) => used?.[side] && html`<span class="sub num">${counted(used[side].quantity, used.measure)}</span>`;

/** One change in one currency: in words, as a table that can be split another way, and day by day where it is about days. */
export function Change({ change, labels, today, several, title = 'What went up' }) {
  const { unit, cuts, days } = change;
  const [by, setBy] = useState(cuts[0].by);
  const cut = cuts.find((c) => c.by === by) ?? cuts[0];
  const points = days?.map((d) => ({ day: d.day, to: d.day, gross: d.amount, net: d.amount, expected: '0', expectedNet: '0', future: false, gap: d.gap, early: d.early }));
  return html`<section><h2>${title}${several ? `, in ${unit}` : ''}</h2>
      ${change.summary.map((text) => html`<p key=${text}>${text}</p>`)}
      ${cuts.length > 1 && html`<${Segments} label="Split by" value=${cut.by} onChange=${setBy} options=${cuts.map((c) => [c.by, SHORT[c.by]])} />`}
      <div class="table-box"><table class="table dense cause"><thead><tr><th scope="col" class="name">${SHORT[cut.by]}</th><th scope="col" class="n hide-4">${labels.usual}</th><th scope="col" class="n">${labels.now}</th><th scope="col" class="n">${days ? 'More' : 'Change'}</th></tr></thead>
        <tbody>${cut.rows.map((r) => {
          const [icon, small] = face(cut.by, r);
          return html`<tr key=${r.key}><td class="name"><span class="row">${icon}<span class="cut"><a href=${href(`/${r.go}`)}>${r.name}</a>${small && html` <span class="quiet">${small}</span>`}</span></span></td>
            <td class="n hide-4 soft">${r.isNew ? html`<span class="quiet">new</span>` : html`${money(r.usual, unit)}<${Used} used=${r.used} side="usual" />`}</td><td class="n"><${Amount} value=${r.now} unit=${unit} least=${r.least} /><${Used} used=${r.used} side="now" /></td><td class="n strong"><${Amount} value=${r.extra} unit=${unit} least=${r.least} sign /></td></tr>`;
        })}
        ${cut.rest && html`<tr key="rest"><td class="name quiet">${count(cut.rest.count, 'other')}</td><td class="n hide-4 soft">${money(cut.rest.usual, unit)}</td><td class="n"><${Amount} value=${cut.rest.now} unit=${unit} least=${cut.rest.least} /></td><td class="n strong"><${Amount} value=${cut.rest.extra} unit=${unit} least=${cut.rest.least} sign /></td></tr>`}</tbody></table></div>
    </section>
    ${points && html`<${BarChart} title="The last five weeks" series=${{ unit, points }} interval="day" today=${today} height=${130} />`}`;
}
