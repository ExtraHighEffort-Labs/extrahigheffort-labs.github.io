// Go anywhere by typing: pages, projects, accounts, and the things people do most.
import { useApp } from '../lib/app.js';
import { address } from '../lib/api.js';
import { useData } from '../lib/hooks.js';
import { html, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from '../lib/html.js';
import { go } from '../lib/router.js';
import { fit } from './find.js';
import { Badge, Icon, Mark } from './icon.js';
import { placesFor } from './shell.js';

export function Palette({ onClose }) {
  const { state, can, workspace } = useApp();
  const id = useId();
  const box = useRef(null);
  const [typed, setTyped] = useState('');
  const [at, setAt] = useState(0);
  const { data: projects } = useData('/projects');
  const { data: accounts } = useData('/accounts');
  useLayoutEffect(() => { const d = box.current; d.showModal(); return () => { if (d.open) d.close(); }; }, []);

  const all = useMemo(() => [
    ...placesFor(state).map(([icon, name, to]) => ({ group: 'Pages', name, to: workspace.to(to), icon: html`<${Icon} name=${icon} />` })),
    ...(projects?.projects ?? []).filter((p) => p.status === 'active').map((p) => ({ group: 'Projects', name: p.name, to: `/projects/${p.key}`, icon: html`<${Badge} project=${p} />` })),
    ...(accounts ?? []).map((a) => ({ group: 'Accounts', name: a.name, more: a.name === a.providerName ? '' : a.providerName, to: `/accounts/${a.uid}`, icon: html`<${Mark} provider=${a.provider} />` })),
    ...(can ? [
      ['Connect an account', '/accounts/connect'], ['Read a file', '/accounts/import'], ['Add a fixed cost', '/costs?add=1'], ['Add a project', '/projects?add=1'], ['Add a budget', '/budgets?add=1'], ['Add a credit', '/accounts?view=credits&add=1'], ['Add revenue', '/revenue?add=1'],
    ].map(([name, to]) => ({ group: 'Do', name, to, icon: html`<${Icon} name="plus" />` })) : []),
    { group: 'Do', name: 'Assign costs to projects', to: '/projects/assign', icon: html`<${Icon} name="projects" />` },
    { group: 'Do', name: 'What changed since last month', to: '/spend/changes', icon: html`<${Icon} name="spend" />` },
    { group: 'Do', name: 'Every line of this month', to: address('/spend', { view: 'lines' }), icon: html`<${Icon} name="receipt" />` },
  ], [state.showRevenue, projects, accounts, can, workspace]);

  const found = useMemo(() => {
    const rated = all.map((x, i) => ({ ...x, i, rate: fit(`${x.name} ${x.more ?? ''}`, typed) })).filter((x) => x.rate !== null);
    if (!typed.trim()) return rated.filter((x) => x.group !== 'Accounts' || rated.length < 40);
    return rated.sort((a, b) => a.rate - b.rate || a.i - b.i).slice(0, 12);
  }, [all, typed]);
  useEffect(() => { document.getElementById(`${id}-${at}`)?.scrollIntoView({ block: 'nearest' }); }, [at]);

  const open = (x) => { if (!x) return; box.current.close(); go(x.to); };
  const keys = (event) => {
    const by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (by && found.length) { event.preventDefault(); setAt((at + by + found.length) % found.length); }
    if (event.key === 'Enter') { event.preventDefault(); open(found[at]); }
  };
  return html`<dialog ref=${box} class="palette" aria-label="Go to" onClose=${onClose} onClick=${(e) => { if (e.target === box.current) box.current.close(); }}>
    <div>
      <div class="palette-field"><${Icon} name="search" /><input type="text" autofocus autocomplete="off" spellcheck=${false} placeholder="A page, project or account" value=${typed}
        role="combobox" aria-expanded="true" aria-controls=${`${id}-list`} aria-activedescendant=${found.length ? `${id}-${at}` : undefined} aria-label="Go to" aria-autocomplete="list"
        onInput=${(e) => { setTyped(e.target.value); setAt(0); }} onKeyDown=${keys} /></div>
      <div id=${`${id}-list`} role="listbox" aria-label="Places" class="palette-list">${found.map((x, i) => html`
        ${!typed.trim() && x.group !== found[i - 1]?.group && html`<div class="pop-title" role="presentation">${x.group}</div>`}
        <div key=${x.to + x.name} id=${`${id}-${i}`} role="option" aria-selected=${String(i === at)} class="item" onPointerMove=${() => at !== i && setAt(i)} onClick=${() => open(x)}>${x.icon}<span class="cut">${x.name}</span><span class="end">${x.more || (typed.trim() ? x.group : '')}</span></div>`)}
        ${!found.length && html`<p class="quiet" role="status">Nothing by that name.</p>`}</div>
    </div>
  </dialog>`;
}
