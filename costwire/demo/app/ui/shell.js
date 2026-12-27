// The frame around every page: where you can go, whether things are being read, and what this
// CostWire is (the demo, a read-only copy).
import { ago, count } from '../lib/format.js';
import { again, ApiError, forget, post, refresh } from '../lib/api.js';
import { useApp, useTitle } from '../lib/app.js';
import { useAction } from '../lib/hooks.js';
import { cx, html, useEffect, useId, useLayoutEffect, useRef } from '../lib/html.js';
import { beside, go, href, useRoute } from '../lib/router.js';
import { Badge, Icon, Logo } from './icon.js';
import { say } from './overlay.js';
import { Notice } from './parts.js';

export const PLACES = [
  ['overview', 'Overview', '/'],
  ['spend', 'Spend', '/spend'],
  ['projects', 'Projects', '/projects'],
  ['accounts', 'Accounts', '/accounts'],
  ['costs', 'Fixed costs', '/costs'],
  ['revenue', 'Revenue', '/revenue'],
  ['budgets', 'Budgets', '/budgets'],
  ['alerts', 'Alerts', '/alerts'],
  ['sliders', 'Simulator', '/simulate'],
  ['leaf', 'Savings Center', '/savings'],
  ['user', 'Customers', '/customers'],
  ['calendar', 'Calendar', '/calendar'],
  ['receipt', 'Invoices', '/invoices'],
  ['chart', 'Financial review', '/brief'],
  ['reports', 'Reports', '/reports'],
  ['screen', 'Desktop & alerts', '/desktop'],
  ['settings', 'Settings', '/settings'],
];
export const placesFor = (state) => PLACES.filter(([id]) => id !== 'revenue' || state.showRevenue);

const under = (path, root) => (root === '/' ? path === '/' : path === root || path.startsWith(`${root}/`));

const GROUPS = [
  ['Business', ['projects', 'revenue', 'user']],
  ['Expenses', ['spend', 'costs', 'receipt', 'calendar']],
  ['Planning', ['sliders', 'budgets']],
  ['Optimization', ['leaf', 'alerts']],
  ['Reporting', ['reports']],
  ['System', ['accounts', 'settings']],
];

function Switcher({ close }) {
  const { workspace: w } = useApp();
  if (!w.list.length) return null;
  return html`<div class="switch-project">
    ${w.selected ? html`<${Badge} project=${w.selected} />` : html`<${Icon} name="projects" size=${16} />`}
    <span class="cut">${w.selected?.name ?? 'All projects'}</span><${Icon} name="both" size=${14} />
    <select aria-label="Switch project" value=${w.key} onChange=${(e) => { close?.(); go(href(w.switchTo(e.target.value))); }}>
      <option value="">All projects</option>
      ${w.list.filter((p) => p.status !== 'archived' || p.key === w.key).map((p) => html`<option value=${p.key}>${p.name}</option>`)}
    </select>
  </div>`;
}

function Links({ state, onGo }) {
  const { path } = useRoute();
  const { workspace: w } = useApp();
  const base = useId();
  const wrong = state.alerts.critical + state.alerts.warning;
  const list = placesFor(state);
  const parent = path === '/brief' ? '/reports' : path === '/desktop' ? '/settings' : path;
  const active = (route) => w.isDetail ? route === '/' : under(parent, route);
  const link = (icon) => {
    const item = list.find(([id]) => icon === id);
    if (!item) return null;
    const [id, name, to] = item;
    return html`<li key=${id} class=${`to-${id}`}>
      <a href=${href(w.to(to))} aria-current=${active(to) ? 'page' : undefined} onClick=${onGo}><${Icon} name=${id} /><span>${name}</span>
        ${id === 'alerts' && wrong > 0 && html`${' '}<span class=${cx('tally', state.alerts.critical && 'bad')}>${wrong}<span class="hear"> need attention</span></span>`}
      </a></li>`;
  };
  return html`<div class="nav-groups"><ul>${link('overview')}</ul>
    ${GROUPS.map(([name, icons]) => {
      const id = `${base}-${name}`;
      const closed = w.groups.includes(name);
      const here = list.find(([k, , route]) => icons.includes(k) && active(route));
      return html`<div key=${id} class="nav-group">
        <button type="button" aria-expanded=${!closed} aria-controls=${id} onClick=${() => w.setClosed(closed ? w.groups.filter((k) => k !== name) : [...w.groups, name])}>
          ${name}<${Icon} name=${closed ? 'right' : 'down'} size=${12} /></button>
        <ul id=${id} hidden=${closed}>${icons.map(link)}</ul>
        ${closed && here && html`<ul>${link(here[0])}</ul>`}
      </div>`;
    })}
  </div>`;
}

/** Whether everything is read, and a way to read it now. */
function Reading() {
  const { state, can } = useApp();
  const { sync } = state;
  const [read] = useAction(async () => { await post('/sync'); await again('/state'); });
  const [stop] = useAction(async () => { await post('/sync/cancel'); await again('/state'); });
  if (!state.counts.connected) return null;
  if (sync.running) {
    const all = sync.runs.flatMap((r) => r.accounts);
    const done = all.filter((a) => a.state !== 'waiting' && a.state !== 'reading').length;
    const now = all.find((a) => a.state === 'reading');
    return html`<div class="reading"><span class="spin"><${Icon} name="sync" size=${14} /></span><span class="cut">${all.length > 1 ? `${done} of ${all.length} read` : `Reading ${now?.name ?? ''}…`}</span><button type="button" class="icon-button small push" aria-label="Stop reading" data-tip="Stop reading" onClick=${stop}><${Icon} name="close" size=${14} /></button></div>`;
  }
  return html`<div class="reading">${sync.failing > 0 ? html`<a class="cut warn" href=${href('/accounts')}>${count(sync.failing, 'account')} cannot be read</a>` : html`<span class="cut quiet">${sync.lastGoodAt ? `Read ${ago(sync.lastGoodAt, state.now)}` : 'Not read yet'}</span>`}
    ${can && !state.demo && html`<button type="button" class="icon-button small push" aria-label="Read all accounts now" data-tip="Read all accounts now" onClick=${read}><${Icon} name="sync" size=${14} /></button>`}</div>`;
}

const Keys = () => html`<kbd aria-hidden="true">${/Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '') ? '⌘' : 'Ctrl'} K</kbd>`;

export function Side({ onSearch }) {
  const { state } = useApp();
  return html`<nav class="sidebar" aria-label="Pages">
    <a class="brand" href=${href('/')}><${Logo} /><span>CostWire</span>${state.demo && html`${' '}<span class="tag">Demo</span>`}</a>
    <${Switcher} />
    <button type="button" class="jump" aria-keyshortcuts="Control+K Meta+K" onClick=${onSearch}><${Icon} name="search" size=${14} /><span>Search</span><${Keys} /></button>
    <${Links} state=${state} />
    <${Reading} />
  </nav>`;
}

/** On a small screen: the same, behind a button. */
export function TopBar({ onSearch }) {
  const { state } = useApp();
  const drawer = useRef(null);
  const { key } = useRoute();
  useEffect(() => { if (drawer.current?.open) drawer.current.close(); }, [key]);
  const wrong = state.alerts.critical + state.alerts.warning;
  return html`<div class="topbar">
    <button type="button" class="icon-button" aria-label=${wrong ? `Menu, ${count(wrong, 'alert')}` : 'Menu'} onClick=${() => drawer.current.showModal()}><${Icon} name="menu" size=${18} />${wrong > 0 && html`<i class="mark-new"></i>`}</button>
    <a class="brand" href=${href('/')}><${Logo} /><span>CostWire</span>${state.demo && html`${' '}<span class="tag">Demo</span>`}</a>
    <button type="button" class="icon-button push" aria-label="Go to…" onClick=${onSearch}><${Icon} name="search" size=${18} /></button>
    <dialog ref=${drawer} class="drawer" aria-label="Pages" onClick=${(e) => { if (e.target === drawer.current) drawer.current.close(); }}>
      <div><div class="row"><a class="brand" href=${href('/')}><${Logo} /><span>CostWire</span></a><button type="button" class="icon-button push" aria-label="Close" onClick=${() => drawer.current.close()}><${Icon} name="close" /></button></div>
      <nav aria-label="Pages"><${Switcher} close=${() => drawer.current.close()} /><${Links} state=${state} onGo=${() => drawer.current.close()} /></nav><${Reading} /></div>
    </dialog>
  </div>`;
}

/** One line at the top that says what this is, when it is not the real thing. */
export function Banner() {
  const { state, theme, chooseTheme } = useApp();
  const [reset, { busy }] = useAction(async () => { await post('/demo/reset'); await forget(); go('/'); say('The demo starts over'); });
  const { leave } = document.documentElement.dataset;
  if (state.demo) {
    return html`<div class="banner demo-strip"><${Icon} name="flask" size=${14} /><span>Demo workspace<span class="if-room"> · Every name and amount here is invented.</span></span>
      <button type="button" class="text-button" disabled=${busy} onClick=${reset}>Start over</button>${leave && html`<a href=${leave}>Leave the demo</a>`}
      <div class="theme-pair">${[['light','sun'],['dark','moon']].map(([name, icon]) => html`<button type="button" aria-label=${`Use ${name} theme`} aria-pressed=${theme === name} onClick=${() => chooseTheme(name)}><${Icon} name=${icon} size=${14}/></button>`)}</div>
    </div>`;
  }
  if (state.readOnly) return html`<div class="banner"><span>This is a read-only copy. You can look at everything and change nothing.</span></div>`;
  return null;
}

const removed = ({ kept }) => {
  if (kept) throw new ApiError(kept);
  return 'Deleted from this computer';
};
/** What a notice can do by itself: where to ask, with what, what it says meanwhile and afterwards. */
const STEPS = {
  protect_keys: ['/keys/protect', {}, 'Encrypting…', ({ moved }) => (moved === 1 ? 'The key is encrypted now' : `${moved} keys are encrypted now`)],
  delete_keys: ['/keys/delete', {}, 'Deleting…', removed],
  delete_spare_keys: ['/keys/delete', { spare: true }, 'Deleting…', removed],
};

function OneNotice({ n }) {
  const [hide] = useAction(async () => { await post(`/notices/${encodeURIComponent(n.id)}/dismiss`); await refresh(); });
  const [address, body, meanwhile, done] = STEPS[n.action?.do] ?? [];
  const [act, { busy, error }] = useAction(async () => {
    const text = done(await post(address, body));
    await refresh();
    say(text);
  });
  return html`<${Notice} level=${n.tone}><div><strong>${n.title}</strong><p class="soft">${n.text}</p>
    ${n.report?.rejected.length > 0 && html`<details class="fold"><summary>What was left out</summary><ul class="bullets">${n.report.rejected.map((r, i) => html`<li key=${i}>${r.where}: ${r.why}</li>`)}</ul></details>`}
    ${error && html`<p class="wrong" role="alert">${error.message}</p>`}</div>
    ${(n.action || n.id) && html`<div class="form-foot">${address ? html`<button type="button" class="button edge small" disabled=${busy} onClick=${() => act()}>${busy ? meanwhile : n.action.text}</button>` : n.action && html`<a class="button edge small" href=${href(`/${n.action.go}`)}>${n.action.text}</a>`}
      ${n.id && html`<button type="button" class="button plain small" onClick=${() => hide()}>${n.action ? 'Not now' : 'Got it'}</button>`}</div>`}</${Notice}>`;
}

/** Things to say once about CostWire itself, or only those of one kind. Money has alerts. */
export function Notices({ kind }) {
  const { state, can } = useApp();
  const list = state.notices.filter((n) => !kind || n.kind === kind);
  if (!can || !list.length) return null;
  return html`<div class="notices">${list.map((n) => html`<${OneNotice} key=${n.id ?? n.title} n=${n} />`)}</div>`;
}

let first = true;

/**
 * The head of a page.
 * @param {{ title: string, back?: [string, string], lead?: any, children?: any, tabs?: any }} props
 */
export function Head({ title, windowTitle, back, lead, children, tabs }) {
  const box = useRef(null);
  const { path } = useRoute();
  const { workspace } = useApp();
  useTitle(windowTitle ?? title);
  // After going to another page a screen reader starts at its title, as after loading one. A window
  // that closes gives the focus back to what opened it.
  const was = useRef(null);
  useLayoutEffect(() => {
    if (!first && !(was.current && beside(was.current, path))) box.current?.focus({ preventScroll: true });
    first = false;
    was.current = path;
  }, [path]);
  return html`<header class=${cx('head', tabs && 'has-tabs')}>
    <div class="head-row">
      ${back && html`<a class="back" href=${href(back[1], back[2])}><${Icon} name="back" size=${14} /><span>${back[0]}</span></a>`}
      ${lead}<h1 ref=${box} tabindex="-1">${title}</h1>
      ${children && html`<div class="head-end">${children}</div>`}
    </div>${workspace.global && workspace.selected && html`<div class="scope-note"><${Icon} name="globe" size=${13} /> Workspace-wide view · <a href=${href(workspace.to('/'))}>Return to ${workspace.selected.name}</a></div>`}${tabs}
  </header>`;
}
