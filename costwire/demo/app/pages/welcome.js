// The overview of a CostWire that knows nothing yet: four ways to begin, and what happens with
// what you enter. Everything here can also be done later and from anywhere else.
import { useApp } from '../lib/app.js';
import { useData } from '../lib/hooks.js';
import { html } from '../lib/html.js';
import { href } from '../lib/router.js';
import { Icon, Mark } from '../ui/icon.js';
import { Empty } from '../ui/parts.js';

const Start = ({ icon, title, action, to, main, children, more }) => html`<li>
  <${Icon} name=${icon} size=${18} /><div><h3>${title}</h3><p>${children}</p>${more}</div><a class=${main ? 'button main' : 'button edge'} href=${to}>${action}</a></li>`;

export function Welcome() {
  const { state, can, workspace: { mode, setMode } } = useApp();
  const { data: catalog } = useData('/providers');
  if (!can) return html`<${Empty} title="Nothing here yet">This is a read-only copy of a CostWire that has nothing in it.</${Empty}>`;
  const store = catalog?.stores.find((s) => s.id === catalog.default);
  return html`<div class="board">
    <div class="board-main">
      <section class="begin"><h2>Know what your software costs. Discover what it could earn.</h2>
        <p>Pick a starting point. You can change your dashboard view at any time.</p></section>
      <div class="entry-choices">${[['costs', 'spend', 'Track spending'], ['business', 'sliders', 'Plan pricing'], ['portfolio', 'projects', 'Manage projects']].map(([value, icon, name]) =>
        html`<button type="button" aria-pressed=${mode === value} onClick=${() => setMode(value)}><${Icon} name=${icon} size=${20} />${name}</button>`)}</div>
      <div class="launch-note">${mode === 'business' ? 'Start with a price and test what you can include. You can use the simulator before connecting a service.' :
        mode === 'portfolio' ? html`<a href=${href('/projects', { add: 1 })}>Create your first project</a> to start assigning costs.` :
        'Connect a billing source, enter a fixed cost or import a file. All three work together.'}</div>
      <ul class=${`starts start-${mode}`}>
        <${Start} icon="sliders" title="Try a price" action="Simulate" to=${href('/simulate')}>Explore tiers and break-even with invented numbers. No account needed.</${Start}>
        <${Start} main icon="accounts" title="Connect an account" action="Connect an account" to=${href('/accounts/connect')}
          more=${catalog && html`<ul class="names" aria-label="What can be connected">${catalog.providers.map((p) => html`<li key=${p.id}><a href=${href(`/accounts/connect/${p.id}`)}><${Mark} provider=${p.id} class="small" />${p.name}</a></li>`)}</ul>`}>Paste a key or choose a service. You see what the key can do and where it is kept before anything is saved.</${Start}>
        <${Start} icon="costs" title="Add a fixed cost" action="Add one" to=${href('/costs', { add: 1 })}>A server, a domain, a subscription: what comes back every month or year, and what was paid once.</${Start}>
        <${Start} icon="file" title="Read a file" action="Choose a file" to=${href('/accounts/import')}>Most billing pages can export their charges as CSV. That also works for services CostWire cannot connect to, and for the months before today.</${Start}>
        <${Start} icon="show" title="Look around first" action="Open the demo" to="/demo/">Made-up apps, made-up amounts. The demo knows nothing about yours, and yours nothing about it.</${Start}>
      </ul>
    </div>
    <aside class="board-rail" aria-label="What happens with your data">
      <section class="block"><h2>What happens with your data</h2><dl class="facts-list stacked">
        ${state.data && html`<dt>Data</dt><dd>One folder on this computer<small><code>${state.data.folder}</code></small></dd>`}
        ${catalog && html`<dt>Keys</dt><dd>${store ? html`${store.name}<small>${store.note}</small>` : html`A text file, if you allow it<small>This computer offers nothing to encrypt keys with. One can also come from an environment variable, and is then not stored at all.</small>`}</dd>`}
        <dt>Online</dt><dd>Only the services you connect<small>And the European Central Bank for exchange rates, once you choose one currency for everything.</small></dd>
        <dt>Tracking</dt><dd>None<small>There is no account and no server of ours.</small></dd></dl></section>
      <section class="block"><h2>Before you paste a key</h2><p class="soft">Some services only hand out keys that can do more than read a bill. CostWire says which ones, what every permission is for, and how to take the key back.</p></section>
    </aside></div>`;
}
