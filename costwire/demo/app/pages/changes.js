// What changed between two periods: which project, model or key it came from, and whether more was
// used or each unit cost more.
import { useApp } from '../lib/app.js';
import { range } from '../lib/format.js';
import { useData } from '../lib/hooks.js';
import { cx, html } from '../lib/html.js';
import { href, useRoute } from '../lib/router.js';
import { Change } from '../ui/cause.js';
import { Empty, Pending, Problem } from '../ui/parts.js';
import { AgainstPicker, Filters, PeriodPicker, questionOf } from '../ui/question.js';
import { Head } from '../ui/shell.js';
import { NothingYet } from '../ui/spend.js';

export function Changes() {
  const { state, today } = useApp();
  const { query } = useRoute();
  const question = questionOf(query);
  const found = useData(state.empty ? null : '/spend/changes', { ...question, against: query.against });
  const c = found.data;
  // Two periods that cannot be compared are no fault of the page: others can be chosen above.
  const refused = found.error?.status >= 400 && found.error.status < 500 ? found.error.message : null;
  const days = (d) => range(d.from, d.to, { today });
  // The arrows of the picker need whole periods, and only finished days are compared.
  const shown = useData(state.empty ? null : '/spend', { ...question, group: 'class' }).data?.period;
  return html`<${Head} title="What changed" back=${['Spend', '/spend', question]}>
      ${!state.empty && html`<${PeriodPicker} period=${shown} />${shown && html`<span class="quiet">and</span><${AgainstPicker} period=${shown} against=${found.old || refused ? null : c?.against} />`}`}</${Head}>
    <div class="page">${state.empty ? html`<${NothingYet} />` : html`<${Filters} />
      ${refused ? html`<${Empty} title="These two cannot be compared">${refused}</${Empty}>` : html`${c && found.error && found.error.code !== 'offline' && html`<${Problem} error=${found.error} />`}<${Pending} of=${found}>${() => html`<div class=${cx('compared-to', (found.old || found.error) && 'old')}>
        <p class="soft lede">${days(c.period)}, next to ${days(c.against)}. Only days that are over.</p>
        ${!c.changes.length && html`<${Empty} title="Nothing to compare">Nothing was charged in either of the two, or no account was read on all of these days.</${Empty}>`}
        <div class="story">${c.changes.map((change) => html`<${Change} key=${change.unit} change=${change} labels=${c.labels} today=${today} several=${c.changes.length > 1} title="What changed" />`)}
          ${c.certainty.length > 0 && html`<section><h2>How sure this is</h2><ul class="bullets">${c.certainty.map((text) => html`<li key=${text}>${text}</li>`)}</ul></section>`}</div></div>`}</${Pending}>`}`}</div>`;
}
