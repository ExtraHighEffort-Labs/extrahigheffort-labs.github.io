// The page starts here.
import { forget, post } from './lib/api.js';
import { Provided, useLive } from './lib/app.js';
import { useWorkspace } from './lib/workspace.js';
import { useAction, useData } from './lib/hooks.js';
import { html, render, useEffect, useLayoutEffect, useState } from './lib/html.js';
import { fits, href, startRouter, useRoute } from './lib/router.js';
import { Icon, Logo } from './ui/icon.js';
import { Tips, Toasts } from './ui/overlay.js';
import { Palette } from './ui/palette.js';
import { Empty, Safe } from './ui/parts.js';
import { Banner, Head, Side, TopBar } from './ui/shell.js';
import { Account } from './pages/account.js';
import { Accounts } from './pages/accounts.js';
import { Assign, Changes } from './pages/assign.js';
import { Connect, ConnectProvider } from './pages/connect.js';
import { Costs } from './pages/costs.js';
import { Import } from './pages/import.js';
import { Revenue } from './pages/revenue.js';
import { Changes as WhatChanged } from './pages/changes.js';
import { Budgets } from './pages/budgets.js';
import { Alerts } from './pages/alerts.js';
import { Reports } from './pages/reports.js';
import { Settings } from './pages/settings.js';
import { Overview } from './pages/overview.js';
import { Project } from './pages/project.js';
import { Projects } from './pages/projects.js';
import { Spend } from './pages/spend.js';
import { Customers, Savings, Simulator } from './pages/planning.js';
import { Brief, Calendar, Desktop } from './pages/visibility.js';
import { Invoices } from './pages/invoices.js';

const ROUTES = [
  ['/', Overview],
  ['/simulate', Simulator],
  ['/savings', Savings],
  ['/customers', Customers],
  ['/calendar', Calendar],
  ['/invoices', Invoices],
  ['/brief', Brief],
  ['/desktop', Desktop],
  ['/spend', Spend],
  ['/spend/changes', WhatChanged],
  ['/projects', Projects],
  ['/projects/assign', Assign],
  ['/projects/changes', Changes],
  ['/projects/:id', Project],
  ['/accounts', Accounts],
  ['/accounts/connect', Connect],
  ['/accounts/connect/:provider', ConnectProvider],
  ['/accounts/import', Import],
  ['/accounts/:id', Account],
  ['/costs', Costs],
  ['/costs/:id', Costs],
  ['/revenue', Revenue],
  ['/revenue/:id', Revenue],
  ['/budgets', Budgets],
  ['/budgets/:id', Budgets],
  ['/alerts', Alerts],
  ['/alerts/:id', Alerts],
  ['/reports', Reports],
  ['/reports/:kind', Reports],
  ['/settings', Settings],
  ['/settings/:section', Settings],
];

const Lost = () => html`<${Head} title="Nothing here" /><div class="page"><${Empty} title="There is no page at this address" actions=${html`<a class="button edge" href=${href('/')}>Go to the overview</a>`}>It may have been removed, or the link is incomplete.</${Empty}></div>`;

function Page() {
  const { path } = useRoute();
  for (const [pattern, View] of ROUTES) {
    const values = fits(pattern, path);
    if (values) return html`<${Safe} at=${path}><${View} ...${values} /></${Safe}>`;
  }
  return html`<${Lost} />`;
}

/** For a dashboard behind an access token. */
function SignIn() {
  const [token, setToken] = useState('');
  const [enter, { busy, error }] = useAction(async () => { await post('/session', { token }); await forget(); });
  return html`<main class="door"><form class="form" onSubmit=${(e) => { e.preventDefault(); enter(); }}>
    <${Logo} size=${28} /><h1>This CostWire asks for its access token</h1>
    <p class="soft">Whoever runs it set one in <code>COSTWIRE_ACCESS_TOKEN</code>.</p>
    <div class="field"><label for="token">Access token</label><input id="token" class="input key" type="password" autocomplete="current-password" autofocus required value=${token} onInput=${(e) => setToken(e.target.value)} aria-describedby=${error ? 'token-wrong' : undefined} aria-invalid=${error ? 'true' : undefined} />
      ${error && html`<p id="token-wrong" class="wrong" role="alert"><${Icon} name="critical" size=${14} />${error.message}</p>`}</div>
    <div class="form-foot"><button class="button main" disabled=${busy}>Open</button></div>
  </form></main>`;
}

const Gone = ({ error }) => html`<main class="door"><div class="form"><${Logo} size=${28} /><h1>CostWire does not answer</h1><p class="soft">${error.message} Start it again with <code>costwire</code>, or <code>npm start</code> in its folder. This page comes back by itself.</p></div></main>`;

function App() {
  const { state, error, updated } = useLive();
  const workspace = useWorkspace(state);
  const [appearance, setAppearance] = useState(() => {
    try { return localStorage.getItem('costwire:theme'); } catch { return null; }
  });
  const theme = appearance ?? (state?.demo ? 'dark' : 'system');
  useLayoutEffect(() => {
    document.querySelector('meta[name="color-scheme"]').content = theme === 'system' ? 'light dark' : theme;
  }, [theme]);
  const chooseTheme = (next) => {
    setAppearance(next);
    try {
      if (next === 'system' && !state.demo) localStorage.removeItem('costwire:theme');
      else localStorage.setItem('costwire:theme', next);
    } catch { /* Current window only. */ }
  };
  const { data: choices } = useData('/choices');
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    const key = (event) => {
      if (event.key.toLowerCase() !== 'k' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
      event.preventDefault();
      setSearching((on) => on || !document.querySelector('dialog[open]'));
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);
  if (error?.code === 'token') return html`<${SignIn} />`;
  if (!state && error) return html`<${Gone} error=${error} />`;
  if (!state || !choices) return html`<p class="hear" role="status">Loading</p>`;
  const app = { state, workspace, theme, chooseTheme, choices, today: state.today, now: state.now, demo: state.demo, readOnly: state.readOnly, can: !state.readOnly };
  const search = () => setSearching(true);
  return html`<${Provided} value=${app}>
    <a class="skip" href="#main" onClick=${(e) => { e.preventDefault(); document.getElementById('main').focus(); }}>Skip to the page</a>
    <div class="shell">
      <${Side} onSearch=${search} />
      <div class="content">
        <${TopBar} onSearch=${search} />
        <${Banner} />
        ${error && html`<div class="banner bad" role="alert"><${Icon} name="critical" size=${14} /><span>${error.message} What you see is from before.</span></div>`}
        ${updated && html`<div class="banner" role="status"><span>CostWire was updated to ${state.version}.</span><button type="button" class="text-button" onClick=${() => location.reload()}>Load the new version</button></div>`}
        <main id="main" tabindex="-1" data-section=${workspace.section}><${Page} /></main>
      </div>
    </div>
    ${searching && html`<${Palette} onClose=${() => setSearching(false)} />`}
    <${Toasts} /><${Tips} />
  </${Provided}>`;
}

startRouter();
render(html`<${App} />`, document.getElementById('app'));
