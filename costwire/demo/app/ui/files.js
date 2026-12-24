// Files that were read. Every one of them can be taken out again, and put back.
import { post, refresh } from '../lib/api.js';
import { useApp } from '../lib/app.js';
import { count, longDay, money, nearDay, range } from '../lib/format.js';
import { useAction } from '../lib/hooks.js';
import { cx, html } from '../lib/html.js';
import { href } from '../lib/router.js';
import { Icon, Mark } from './icon.js';
import { say } from './overlay.js';
import { Problem } from './parts.js';

const listOf = new Intl.ListFormat('en', { type: 'conjunction' });
/** '$12.40 and €3' */
export const totalOf = (totals) => (totals.length ? listOf.format(totals.map((t) => money(t.amount, t.unit))) : 'nothing');

/** Take a file out of the totals, or put it back. */
async function turn(f, back) {
  await post(`/imports/${f.id}/${back ? 'redo' : 'undo'}`);
  await refresh();
  say(back ? `${f.file || 'The file'} counts again` : `${f.file || 'The file'} does not count any more`, { text: 'Undo', run: () => turn(f, !back).catch((error) => say(error.message)) });
}

/** What became of a file, when it is not simply counted. */
const became = (f, today) => (f.undoneAt ? `Taken out ${nearDay(f.undoneAt.slice(0, 10), today)}` : f.replacedBy ? `${f.replacedBy.file || 'A later file'} took its place` : null);

function Turn({ f, run, busy }) {
  const { can } = useApp();
  if (!can) return null;
  const words = f.undoneAt ? 'Put it back' : 'Take it out';
  return html`<button type="button" class="icon-button small" disabled=${busy} aria-label=${`${words}: ${f.file || 'the file'} of ${range(f.from, f.to)}`} data-tip=${words} onClick=${() => run(f, Boolean(f.undoneAt))}><${Icon} name=${f.undoneAt ? 'redo' : 'undo'} size=${14} /></button>`;
}

/** The files of one account, for a narrow place. */
export function FileList({ list }) {
  const { today } = useApp();
  const [run, { busy, error }] = useAction(turn);
  return html`<ul class="files">${list.map((f) => {
    const gone = became(f, today);
    return html`<li key=${f.id} class=${cx(gone && 'over')}><span><strong class="cut">${range(f.from, f.to, { today })}</strong><small class="cut" title=${`${f.file || 'A file'}, ${gone ? gone.toLowerCase() : `read ${nearDay(f.at.slice(0, 10), today)}`}`}>${gone ?? (f.file || `Read ${nearDay(f.at.slice(0, 10), today)}`)}</small></span><span class="num">${totalOf(f.totals)}</span><${Turn} f=${f} run=${run} busy=${busy} /></li>`;
  })}</ul><${Problem} error=${error} />`;
}

/** All files, with the service each one is from. */
export function FileTable({ list }) {
  const { today } = useApp();
  const [run, { busy, error }] = useAction(turn);
  return html`<${Problem} error=${error} /><div class="table-box"><table class="table roomy"><thead><tr><th scope="col" class="name">File</th><th scope="col" class="hide-2">Service</th><th scope="col" class="hide-3">Days</th><th scope="col" class="n hide-1">Lines</th><th scope="col" class="n">Total</th><th scope="col"><span class="hear">Take it out</span></th></tr></thead>
    <tbody>${list.map((f) => {
      const gone = became(f, today);
      return html`<tr key=${f.id} class=${cx(gone && 'quiet')}><td class="name"><span class="cut"><strong>${f.file || 'Without a name'}</strong></span><span class="sub">${gone ?? `Read ${longDay(f.at.slice(0, 10))}`}${f.rejectedCount > 0 && `, ${count(f.rejectedCount, 'line')} left out`}</span></td>
        <td class="hide-2 nowrap"><a class="row" href=${href(`/accounts/${f.account.key}`)}><${Mark} provider=${f.account.provider} />${f.account.name}</a></td><td class="hide-3 nowrap soft">${range(f.from, f.to, { today })}</td><td class="n hide-1 soft">${f.lines.toLocaleString('en-US')}</td><td class="n strong">${totalOf(f.totals)}</td><td class="actions"><${Turn} f=${f} run=${run} busy=${busy} /></td></tr>`;
    })}</tbody></table></div>`;
}
