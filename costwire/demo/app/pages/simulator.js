// Price changes recalculate in this tab. Only explicit saves write assumptions.
import { simulate, previewPrice } from '/costwire/demo/program/engine/simulation.mjs';
import { html, useMemo, useState } from '../lib/html.js';
import { cash, Field, Grid, pct } from '../ui/finance.js';
import { amount } from '../lib/format.js';
import { Performance } from '../charts/performance.js';
import { Icon } from '../ui/icon.js';
import { PriceImpact } from '../charts/impact.js';

const examples = [
  ['Orbit', 'Swift', '0.002'], ['Orbit', 'Reason', '0.012'], ['Lumen', 'Small', '0.0015'],
];
const start = {
  currency: 'USD', provider: 'Orbit', model: 'Swift', rate: '0.002',
  tiers: [{ name: 'Starter', customers: '120', price: '12', usage: '600' }, { name: 'Studio', customers: '25', price: '39', usage: '4000' }],
  free: '300', freeUsage: '60', growth: '8', churn: '3', fee: '2.9', perPayment: '0.30',
  hosting: '240', limit: '500', upgrade: '180', overhead: '95', target: '65',
};

function Trajectory({ result, money }) {
  const { months } = result;
  const first = months.findIndex((m) => m.profit >= 0n);
  const capacity = months.findIndex((m) => m.upgrades > 0);
  const points = months.map((r, i) => ({ name: `Month ${i + 1}`, tick: `M${i + 1}`, ...r }));
  return html`<${Performance} title="12-month projection" unit=${result.unit} points=${points} marker=${first}
      lines=${[['revenue', 'Revenue'], ['cost', 'Costs & fees']]}
      footer=${html`<div class="perf-foot"><span class=${first < 0 ? 'warn' : 'good'}>${first < 0 ? 'No profitable month in year one' : `Break-even · month ${first + 1}`}</span>
        <span>${capacity < 0 ? 'Within base capacity' : `Hosting upgrade · month ${capacity + 1}`}</span></div>`} />
    <details class="surface model-detail"><summary>Monthly breakdown</summary>
      <${Grid} title="Year one" cols=${['Month', 'Paying', 'Free', 'Revenue', 'Usage', 'Fixed', 'Fees', 'Left', 'Margin']}
        rows=${months.map((r, n) => [n + 1, r.customers, r.free, ...[r.revenue, r.usage, r.fixed, r.fees, r.profit].map(money), pct(r.margin)])} /></details>`;
}

function Assumptions({ title, icon, children }) {
  const [expanded, toggle] = useState(true);
  return html`<section class="model-control"><h2><button type="button" aria-expanded=${expanded} onClick=${() => toggle(!expanded)}>
    <${Icon} name=${icon} size=${16}/>${title}<${Icon} name=${expanded ? 'up' : 'down'} size=${14}/></button></h2>
    <div hidden=${!expanded} class="control-body">${children}</div></section>`;
}

function TierEditor({ tiers, onChange, remove }) {
  const keys = [['name','Tier'],['price','Price / mo'],['customers','Paying'],['usage','Units each']];
  return html`<div class="tier-editor">
    <div class="tier-labels" aria-hidden="true">${keys.map(([,label]) => html`<span>${label}</span>`)}</div>
    ${tiers.map((t, i) => html`<div class="tier-row">${keys.map(([key, label]) => html`<label><span>${label}</span>
      <input class="input" type="text" inputmode=${key === 'name' ? 'text' : key === 'price' ? 'decimal' : 'numeric'} aria-label=${`${label}, tier ${i + 1}`} value=${t[key]} onInput=${(e) => onChange(i, { [key]: e.target.value })}/></label>`)}
      <button type="button" class="icon-button small" disabled=${tiers.length === 1} aria-label=${`Drop tier ${i + 1}`} onClick=${() => remove(i)}><${Icon} name="close" size=${14} /></button></div>`)}
  </div>`;
}

function Results({ result, input, scenarios, load, remove, baseline, preview }) {
  const { unit, limits, annual, months, cases } = result;
  const money = (v) => cash(v, unit);
  const [period, choose] = useState('year');
  const m = period === 'year' ? annual : months[0];
  const baseTier = input.tiers[0];
  const hit = limits.price != null && amount(baseTier.price) >= limits.price;
  const reference = baseline.currency === unit && (baseline.baseline.recorded != null || baseline.baseline.sales != null);
  const limitsText = { empty: 'No first-tier customers', loss: 'Loss even at zero', unmetered: 'No cost limit', above: 'Above one billion' };
  const row = (title, y, currency) => [title, currency, cash(y.revenue, currency), cash(y.cost, currency), cash(y.profit, currency), pct(y.margin)];
  return html`<div class="fin-stack model-results">
    <div class="fin-row model-period"><h2>Projected contribution</h2>
      ${[['month', 'First month'], ['year', 'Year one']].map(([id, name]) => html`<button type="button" class="button edge" aria-pressed=${period === id} onClick=${() => choose(id)}>${name}</button>`)}</div>
    <${PriceImpact} model=${input} result=${m} preview=${preview} period=${period} />
    <${Trajectory} result=${result} money=${money} />
    <section class="model-advice">
      <${Icon} name="bolt" size=${18}/>
      <div><h2>${limits.price === null ? 'Check the target margin' : hit ? 'Your price covers the target' : 'Your price falls short'}</h2>
        <p>${limits.price == null ? 'Check paying customers, processing fees and the target margin. This setup has no payable solution in range.' :
          `At ${money(baseTier.price)} per month for ${baseTier.name}, the first month’s margin is ${pct(months[0].margin)}. The lowest price for a ${input.target}% margin is ${money(limits.price)} with other tiers fixed.`}</p>
      </div></section>
    ${reference && html`<${Grid} title="Recorded vs. hypothetical" cols=${['Basis', 'Revenue', 'Expenses', 'Payment fees']}
      rows=${[[`${baseline.month}${baseline.baseline.incomplete ? ' · partial' : ''}`, money(baseline.baseline.sales), money(baseline.baseline.recorded), money(baseline.baseline.fees)],
        ['Scenario · month 1', money(months[0].revenue), money(months[0].usage + months[0].fixed), money(months[0].fees)]]} />`}
    <section class="fin-panel"><h2>Break-even & limits</h2>
      <p>Vary one input in month one. Other tiers stay fixed.</p>
      <dl class="fin-limits">${[
        [`${input.tiers[0].name} price at ${input.target}% margin`, limits.price == null ? 'No solution' : money(limits.price)],
        ['Paying customers to break even', limits.totalCustomers == null ? 'No solution' : `${limits.totalCustomers} total (${limits.customers} ${input.tiers[0].name})`],
        ['Included units per first-tier customer', limits.usage ?? limitsText[limits.usageState]],
        ['Free users before a loss', limits.free ?? limitsText[limits.freeState]],
        ['Maximum acquisition cost · 12 months', limits.cac == null ? 'No sustainable spend' : money(limits.cac)],
      ].map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>
      <p class="soft">Acquisition cost uses average contribution and survival after churn. Counts stop at one billion. Check the capacity jump before expanding.</p>
    </section>
    <${Grid} title="Year one · growth sensitivity" cols=${['Case', 'Growth', 'Sales', 'Costs', 'Left', 'Margin']}
      rows=${cases.map((r) => [r.name, pct(r.growth), money(r.revenue), money(r.cost), money(r.profit), pct(r.margin)])} />
    <p class="soft">Best and worst rank annual contribution at the chosen growth and five percentage points on either side, within 0–100%.</p>
    ${scenarios.length > 0 && html`<${Grid} title="Compare saved years" cols=${['Scenario', 'Unit', 'Sales', 'Costs', 'Left', 'Margin', '']}
      rows=${[[...row('Current', annual, unit), ''], ...scenarios.map((s) => {
        const other = simulate(s.input);
        return [...row(html`<button type="button" class="text-button" onClick=${() => load(s)}>${s.name}</button>`, other.annual, other.unit),
          remove && html`<button type="button" class="text-button" aria-label=${`Remove ${s.name}`} onClick=${() => remove(s.id)}>Remove</button>`];
      })]} />`}
  </div>`;
}

export function Model({ data, save, can, busy }) {
  const [input, change] = useState(start);
  const [name, rename] = useState('Launch');
  const [source, select] = useState('');
  const [draft, hold] = useState(null);
  const [pane, setPane] = useState('inputs');
  const [lift, price] = useState(0);
  const [tier, setTierIndex] = useState(0);
  const update = (patch) => { price(0); change({ ...input, ...patch }); };
  const result = useMemo(() => { try { return simulate(input); } catch (e) { return { error: e.message }; } }, [input]);
  const chosen = Math.min(tier, input.tiers.length - 1);
  const trial = useMemo(() => {
    if (!lift || result.error) return { model: input, result };
    try {
      const model = previewPrice(input, chosen, lift);
      return { model, result: simulate(model) };
    } catch (e) { return { model: input, result, error: e.message }; }
  }, [input, chosen, lift, result]);
  const preview = { original: input, base: result, lift, price, chosen, error: trial.error,
    pick: (i) => { price(0); setTierIndex(i); },
    apply: () => { if (!trial.error) { change(trial.model); price(0); } } };
  const field = (key, label, max) => html`<div><${Field} label=${label} inputMode="decimal" value=${input[key]} set=${(v) => update({ [key]: v })} />
    ${max && html`<input aria-label=${`Adjust ${label}`} type="range" min="0" max=${max} step=${max === 100 ? '0.1' : '1'} value=${input[key]} onInput=${(e) => update({ [key]: e.target.value })} />`}</div>`;
  const setTier = (i, patch) => update({ tiers: input.tiers.map((r, n) => n === i ? { ...r, ...patch } : r) });
  const steps = input.steps ?? [];
  const setStep = (i, patch) => update({ steps: steps.map((r, n) => n === i ? { ...r, ...patch } : r) });
  const choose = (v) => {
    if (v === 'custom') return update({ provider: '', model: '', rate: '' });
    const [provider, model, rate] = examples[v];
    update({ provider, model, rate });
  };
  const selected = examples.findIndex(([p, m, rate]) => input.provider === p && input.model === m && input.rate === rate);
  const load = (s) => {
    price(0); setTierIndex(0);
    if (!source) hold({ input, name });
    select(s.id);
    change(s.input);
    rename(s.name);
  };
  const restore = () => {
    if (!source || !draft) return;
    price(0); setTierIndex(0);
    select(''); change(draft.input); rename(draft.name);
  };
  return html`<div class="fin-stack simulator">
    <div class="fin-row scenario-actions"><strong class="scenario-tag"><${Icon} name="flask" size=${14}/>Hypothetical · ${input.currency}</strong>
      <button type="button" class="button edge" disabled=${data.baseline.recorded == null || String(data.baseline.recorded).startsWith('-')} onClick=${() => update({
        currency: data.currency, hosting: data.baseline.recorded, overhead: '0', upgrade: '0', steps: [], rate: '0', provider: 'Included',
        model: data.baseline.incomplete ? 'Partial recorded costs' : 'Recorded total',
        reference: `${data.month} · ${data.baseline.incomplete ? 'Partial cost only, total unknown' : 'Recorded amount'} · ${cash(data.baseline.recorded, data.currency)} as fixed cost`,
      })}>${data.baseline.incomplete ? 'Model the recorded portion' : 'Use recorded cost as fixed'}</button>
      <button type="button" class="button edge" onClick=${() => { price(0); setTierIndex(0); change(start); rename('Launch'); select(''); hold(null); }}>Restart example</button>
      ${can && html`<div class="fin-tools fin-save"><${Field} label="Scenario name" value=${name} set=${rename} />
        <button type="button" class="button main" disabled=${busy || !!result.error || !!lift} onClick=${async () => {const kept = await save({ kind: 'scenario', input, name, project: data.project }); if (kept) { select(''); hold(null); }}}>Save scenario</button></div>`}
    </div>
    ${data.scenarios.length > 0 && html`<div class="scenario-tabs" role="group" aria-label="Saved scenarios">
      <button type="button" aria-pressed=${!source} onClick=${restore}>Working model</button>
      ${data.scenarios.map((s) => html`<button type="button" aria-pressed=${source === s.id} onClick=${() => load(s)}>${s.name} · ${s.input.currency}</button>`)}
    </div>`}
    <div class="mobile-panes" role="group" aria-label="Simulator view">${[['inputs','Assumptions'],['results','Results']].map(([id,label]) => html`<button type="button" aria-pressed=${pane === id} onClick=${() => setPane(id)}>${label}</button>`)}</div>
    ${input.reference && html`<p class="fin-callout">Starting point · ${input.reference}. Adjust the assumptions below for anything missing.</p>`}
    <div class=${`fin-model view-${pane}`}>
      <div class="surface model-controls">
      <${Assumptions} title="Subscription tiers" icon="projects">
      <${TierEditor} tiers=${input.tiers} onChange=${setTier} remove=${(i) => update({ tiers: input.tiers.filter((_, n) => n !== i) })} />
      <button type="button" class="button edge" disabled=${input.tiers.length >= 12} onClick=${() => update({ tiers: [...input.tiers, { name: 'Team', price: '49', customers: '10', usage: '1000' }] })}>+ New tier</button></${Assumptions}>
      <${Assumptions} title="Audience & targets" icon="user"><div class="fin-fields">
        ${field('growth', 'Monthly growth %', 100)}${field('churn', 'Monthly churn %', 100)}
        ${field('free', 'Free users', 5000)}${field('freeUsage', 'Units / free user')}
        ${field('target', 'Target margin %', 100)}
        <${Field} label="Scenario currency" value=${input.currency} set=${(currency) => update({ currency })} /></div>
        <p class="soft">Changing currency relabels assumptions. No rates are fetched.</p></${Assumptions}>
      <${Assumptions} title="AI and usage" icon="bot">
        ${data.baseline.rates.length > 0 && html`<${Field} label="Observed average before credits" value=""
          options=${[['', 'Use a recorded rate…'], ...data.baseline.rates.map((r, i) => [String(i), `${r.provider} / ${r.model} · ${r.rate} ${data.currency} per ${r.measure}`])]}
          set=${(v) => { if (v) {
            const { provider, model, rate } = data.baseline.rates[v];
            update({ provider, model, rate, currency: data.currency });
          } }} />`}
        <${Field} label="Illustrative rates" value=${selected < 0 ? 'custom' : String(selected)} set=${choose} options=${[...examples.map(([p, m, rate], i) => [String(i), `${p} / ${m} · ${rate}`]), ['custom', 'Your own price']]} />
        <div class="fin-fields">${['provider', 'model'].map((key) => html`<${Field} label=${key === 'provider' ? 'Provider' : 'Model'} value=${input[key]} set=${(v) => update({ [key]: v })} />`)}
          ${field('rate', 'Price per unit')}</div><p class="soft">Use one consistent unit, such as a generation. Example models and prices are invented.</p></${Assumptions}>
      <${Assumptions} title="Monthly costs" icon="server"><div class="fin-fields">
        ${field('hosting', 'Hosting / base')}${field('overhead', 'Other operations')}
        ${field('limit', 'Users included')}${field('upgrade', 'Extra above limit')}
        ${field('fee', 'Processor %')}${field('perPayment', 'Per payment')}</div>
        ${steps.map((step, i) => html`<fieldset class="fin-fields"><legend>Capacity step ${i + 2}</legend>
          <${Field} label="Above this many users" value=${step.limit} set=${(limit) => setStep(i, { limit })} />
          <${Field} label="Extra per month" value=${step.upgrade} set=${(upgrade) => setStep(i, { upgrade })} />
          <button type="button" class="text-button" onClick=${() => update({ steps: steps.filter((_, n) => i !== n) })}>Drop step ${i + 2}</button>
        </fieldset>`)}
        <button type="button" class="button edge" disabled=${steps.length >= 11} onClick=${() => update({ steps: [...steps, { limit: '', upgrade: '' }] })}>+ Capacity step</button>
        <p class="soft">Free and paying users count toward capacity. Each crossed step adds to the monthly bill.</p></${Assumptions}>
    </div>
    ${result.error ? html`<p role="alert" class="bad fin-callout">${result.error}</p>` :
      html`<${Results} result=${trial.result} preview=${preview} baseline=${data} input=${trial.model} scenarios=${data.scenarios} load=${load} remove=${can && ((id) => confirm('Remove this scenario?') && save({ kind: 'remove', group: 'scenario', id }, 'Scenario removed.').then((ok) => { if (ok && source === id) restore(); }))} />`}
    </div>
    ${!result.error && html`<button type="button" class="quick-total" onClick=${() => {setPane(pane === 'inputs' ? 'results' : 'inputs'); document.getElementById('main').scrollIntoView({ block: 'start' }); }}>
      <span>Year one · ${cash(trial.result.annual.profit, result.unit)} · ${pct(trial.result.annual.margin)}</span>${pane === 'inputs' ? 'Results' : 'Assumptions'} <${Icon} name="up" size=${14}/></button>`}
    </div>`;
}
