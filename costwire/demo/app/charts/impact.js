// A reversible price preview. All estimates come from the same twelve-month model.
import { html } from '../lib/html.js';
import { cash, pct } from '../ui/finance.js';

function Dial({ margin, target }) {
  const point = (p, r) => {
    const angle = (145 + p * 2.5) * Math.PI / 180;
    return [100 + r * Math.cos(angle), 92 + r * Math.sin(angle)];
  };
  const ray = (i, from, to, stroke, width) => {
    const [x1, y1] = point(i, from);
    const [x2, y2] = point(i, to);
    return html`<line x1=${x1} x2=${x2} y1=${y1} y2=${y2} stroke=${stroke} stroke-width=${width} stroke-linecap="round" />`;
  };
  return html`<div class="margin-dial">
    <svg viewBox="0 0 200 153" aria-hidden="true">
      ${Array.from({ length: 61 }, (_, i) => ray(i * 100 / 60, 69, 80, margin != null && i * 100 / 60 <= Number(margin) && Number(margin) > 0 ?
        `hsl(${216 - i * .97} 91% 71%)` : '#343f54', 2.9))}
      ${ray(Number(target), 63, 87, '#fff', 2.6)}
    </svg>
    <div><strong>${pct(margin)}</strong><span>Margin</span></div>
    <small>Target ${pct(target)}</small>
  </div>`;
}

export function PriceImpact({ model, result: r, preview, period }) {
  const { base, original, chosen, price, lift, error, pick, apply } = preview;
  const before = period === 'year' ? base.annual : base.months[0];
  const money = (v) => cash(v, base.unit);
  const delta = r.profit - before.profit;
  const tier = original.tiers[chosen];
  return html`<div class="impact-panel">
    <div class="impact-top">
      <div class="impact-income" role="status">
        <h3>${period === 'year' ? 'Year one' : 'First month'} · ${lift ? 'Price preview' : 'Working model'}</h3>
        <strong class="wire-total">${money(r.profit)}</strong>
        <p>${lift && !error ? html`<b class=${delta < 0n ? 'below' : 'above'}>${delta > 0n ? '+' : ''}${money(delta)}</b> vs. current price` : 'After all modeled costs'}</p>
        <dl><div><dt>Revenue</dt><dd>${money(r.revenue)}</dd></div><div><dt>Costs & fees</dt><dd>${money(r.cost)}</dd></div></dl>
      </div>
      <${Dial} margin=${r.margin} target=${model.target} />
    </div>
    <section class="price-lab">
      <div class="lab-line"><h3>Price explorer</h3>
        <select aria-label="Tier to explore" value=${chosen} onChange=${(e) => pick(Number(e.target.value))}>${original.tiers.map((t, i) => html`<option value=${i}>${t.name}</option>`)}</select>
        <span class="explore-amount">${money(model.tiers[chosen].price)} / mo</span>
        <strong>${lift > 0 ? '+' : ''}${lift}%</strong>
      </div>
      <input type="range" aria-label="Preview price change" aria-valuetext=${`${lift}%, ${money(model.tiers[chosen].price)} per month`}
        min="-50" max="100" step="1" value=${lift} onInput=${(e) => price(Number(e.target.value))} style=${{'--fill':`${(lift+50)/1.5}%`}} />
      <div class="lab-scale"><span>−50%</span><span>${money(tier.price)} now</span><span>+100%</span></div>
      ${error && html`<p role="alert">${error}</p>`}
      ${lift !== 0 && html`<div class="lab-line lab-apply"><span>Preview only · same customer counts</span>
        <button type="button" onClick=${() => price(0)}>Discard preview</button>
        <button type="button" disabled=${!!error} onClick=${apply}>Apply price</button></div>`}
    </section>
  </div>`;
}
